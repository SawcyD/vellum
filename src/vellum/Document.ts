import type { WisprToken } from "@rbxts/wispr";
import { createNode, destroyNode, getServerNode, patchNode } from "@rbxts/wispr";
import type { WisprScope, WisprServerNode } from "@rbxts/wispr";

import type { AdapterInterface, EnvelopeMeta, HookMap, HookName, VellumConfig } from "../types";
import type { SchedulableDocument } from "../core/Scheduler";
import * as Logger from "../core/Logger";
import { pathOf, opSet } from "@rbxts/wispr";
import * as SessionLock from "../core/SessionLock";

/**
 * VellumDocument<T> — the user-facing handle to a loaded DataStore document.
 *
 * This class:
 * - Wraps the loaded data and metadata
 * - Tracks dirty state and timestamps
 * - Manages the associated Wispr server node (if any)
 * - Implements SchedulableDocument for the Scheduler
 * - Provides update(), save(), release(), and destroy() methods
 */
export class VellumDocument<T extends object> implements SchedulableDocument {
	private data: T;
	private meta: EnvelopeMeta;
	private dirty = false;
	private active = true;
	private pendingRelease = false;
	private _lastSaveTime: number;
	private _lastWriteTime: number;

	private readonly _storeName: string;
	private readonly _key: string;
	private readonly _sessionId: string;
	private readonly _adapter: AdapterInterface;
	private readonly _autosaveInterval: number;
	private readonly _hooks: HookMap<T>;
	private readonly _token: WisprToken<T> | undefined;
	private readonly _player: Player;

	private wisprNode: WisprServerNode<T> | undefined;

	constructor(
		data: T,
		meta: EnvelopeMeta,
		storeName: string,
		key: string,
		sessionId: string,
		adapter: AdapterInterface,
		config: VellumConfig<T>,
		player: Player,
	) {
		this.data = data;
		this.meta = meta;
		this._storeName = storeName;
		this._key = key;
		this._sessionId = sessionId;
		this._adapter = adapter;
		this._autosaveInterval = config.autosaveInterval ?? 30;
		this._hooks = config.hooks ?? {};
		this._token = config.token;
		this._player = player;

		const now = os.clock();
		this._lastSaveTime = now;
		this._lastWriteTime = now;

		// Create Wispr node if token is provided
		if (this._token !== undefined) {
			const scope: WisprScope = { kind: "player", player };
			this.wisprNode = createNode(this._token, scope, data);
			Logger.info("ENGINE", `Wispr node created for ${key}`);
		}
	}

	// ─── Public API ────────────────────────────────────────────

	/**
	 * Mutate the document's data.  The callback receives a mutable reference
	 * to the data.  After mutation, the document is marked dirty and Wispr
	 * is notified of the full state change.
	 */
	update(fn: (data: T) => void): void {
		if (!this.active) {
			Logger.errorMsg("ENGINE", `Cannot update released document: ${this._key}`);
			return;
		}

		this.fireHook("beforeSave", this.data, this.meta);
		fn(this.data);
		this.dirty = true;
		this._lastWriteTime = os.clock();

		// Sync to Wispr — replace entire state
		if (this.wisprNode !== undefined && this._token !== undefined) {
			// We patch the root with the full state snapshot
			patchNode(this._token, opSet(pathOf(), this.data));
		}

		Logger.info("ENGINE", `Document updated: ${this._key}`);
	}

	/**
	 * Get a read-only snapshot of the current data.
	 */
	read(): Readonly<T> {
		return this.data;
	}

	/**
	 * Get a copy of the current metadata.
	 */
	getMeta(): Readonly<EnvelopeMeta> {
		return { ...this.meta };
	}

	/**
	 * Manually trigger a save (normally automatic via Scheduler).
	 */
	save(): void {
		if (!this.active) return;

		this.fireHook("beforeSave", this.data, this.meta);

		const saved = SessionLock.saveWithLock(this._adapter, this._storeName, this._key, this._sessionId, this.data);

		if (saved) {
			this.markClean(os.clock());
			this.fireHook("afterSave", this.data, this.meta);
			Logger.info("SAVE", `Manual save succeeded: ${this._key}`);
		} else {
			Logger.errorMsg("SAVE", `Manual save failed (lock lost): ${this._key}`);
		}
	}

	/**
	 * Release this document: final save + release lock + destroy Wispr node.
	 * After calling this, the document is no longer usable.
	 */
	release(): void {
		if (!this.active) return;
		this.pendingRelease = true;

		this.fireHook("beforeRelease", this.data, this.meta);

		SessionLock.release(this._adapter, this._storeName, this._key, this._sessionId, this.data);

		this.cleanup();
		Logger.info("ENGINE", `Document released: ${this._key}`);
	}

	/**
	 * Destroy the document WITHOUT saving.
	 * Use when you want to discard unsaved changes.
	 */
	destroy(): void {
		if (!this.active) return;
		this.cleanup();
		Logger.info("ENGINE", `Document destroyed (no save): ${this._key}`);
	}

	/**
	 * Get the player associated with this document.
	 */
	getPlayer(): Player {
		return this._player;
	}

	// ─── SchedulableDocument Implementation ────────────────────

	getKey(): string {
		return this._key;
	}

	getStoreName(): string {
		return this._storeName;
	}

	getSessionId(): string {
		return this._sessionId;
	}

	getAdapter(): AdapterInterface {
		return this._adapter;
	}

	isDirty(): boolean {
		return this.dirty;
	}

	getLastSaveTime(): number {
		return this._lastSaveTime;
	}

	getLastWriteTime(): number {
		return this._lastWriteTime;
	}

	getData(): object {
		return this.data;
	}

	markClean(saveTime: number): void {
		this.dirty = false;
		this._lastSaveTime = saveTime;
	}

	isActive(): boolean {
		return this.active;
	}

	isPendingRelease(): boolean {
		return this.pendingRelease;
	}

	getAutosaveInterval(): number {
		return this._autosaveInterval;
	}

	// ─── Internal ──────────────────────────────────────────────

	private cleanup(): void {
		this.active = false;

		// Destroy Wispr node
		if (this._token !== undefined) {
			const existing = getServerNode(this._token);
			if (existing !== undefined) {
				destroyNode(this._token);
				Logger.info("ENGINE", `Wispr node destroyed for ${this._key}`);
			}
		}
	}

	private fireHook(hookName: HookName, data: T, meta: EnvelopeMeta): void {
		const hooks = this._hooks[hookName];
		if (hooks === undefined) return;

		for (const hook of hooks) {
			const [success, err] = pcall(() => hook(data, meta));
			if (!success) {
				Logger.errorMsg("ENGINE", `Hook "${hookName}" failed for ${this._key}: ${tostring(err)}`);
			}
		}
	}
}
