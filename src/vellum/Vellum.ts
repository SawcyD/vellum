import type { AdapterInterface, MigrationFn, VellumConfig } from "../types";
import { DataStoreAdapter } from "../datastore/Adapter";
import * as SessionLock from "../core/SessionLock";
import { reconcile } from "../core/Reconcile";
import { Scheduler } from "../core/Scheduler";
import { VellumDocument } from "./Document";
import * as Logger from "../core/Logger";

/**
 * Vellum — the top-level orchestrator for DataStore persistence.
 *
 * Usage:
 * ```ts
 * const ProfileDef = Vellum.define({ ... });
 * const doc = Vellum.load(ProfileDef, player);
 * doc.update(d => { d.coins += 100 });
 * Vellum.unload(ProfileDef, player);
 * ```
 */

// ─── Singleton state ───────────────────────────────────────S

const defaultAdapter: AdapterInterface = new DataStoreAdapter();
const scheduler = new Scheduler();

/** Map of "storeName/key" → VellumDocument. */
const activeDocuments = new Map<string, VellumDocument<object>>();

/** Custom adapter override (set via Vellum.setAdapter). */
let adapterOverride: AdapterInterface | undefined;

/** Whether BindToClose has been wired up. */
let bindToCloseRegistered = false;

// ─── Configuration ─────────────────────────────────────────

/**
 * Override the DataStore adapter (e.g., use MockAdapter for testing).
 */
export function setAdapter(adapter: AdapterInterface): void {
	adapterOverride = adapter;
}

/**
 * Enable or disable debug logging.
 */
export function setDebug(enabled: boolean): void {
	Logger.setEnabled(enabled);
}

/**
 * Get the active adapter.
 */
function getAdapter(): AdapterInterface {
	return adapterOverride ?? defaultAdapter;
}

// ─── define() ──────────────────────────────────────────────

/**
 * Define a Vellum document configuration.
 * This is an identity function — it exists purely for type inference.
 */
export function define<T extends object>(config: VellumConfig<T>): VellumConfig<T> {
	return config;
}

// ─── Load ──────────────────────────────────────────────────

/**
 * Load a document for a player.
 *
 * Steps:
 * 1. Generate store name and key
 * 2. Acquire session lock
 * 3. Run migrations
 * 4. Reconcile against template
 * 5. Validate data
 * 6. Fire beforeLoad hooks
 * 7. Create VellumDocument (+ Wispr node)
 * 8. Register with Scheduler
 * 9. Fire afterLoad hooks
 * 10. Register BindToClose (once)
 */
export function load<T extends object>(config: VellumConfig<T>, player: Player): VellumDocument<T> | undefined {
	ensureBindToClose();

	const adapter = getAdapter();
	const storeName = resolveStoreName(config);
	const key = config.key(player);
	const docId = `${storeName}/${key}`;
	const version = resolveVersion(config);
	const sessionId = SessionLock.generateSessionId();

	Logger.info("ENGINE", `Loading document: ${docId}`);

	// Check if already loaded
	if (activeDocuments.has(docId)) {
		Logger.warnMsg("ENGINE", `Document already loaded: ${docId}`);
		return activeDocuments.get(docId) as unknown as VellumDocument<T>;
	}

	// Step 1: Acquire session lock
	const envelope = SessionLock.acquire<T>(
		adapter,
		storeName,
		key,
		sessionId,
		config.default,
		version,
		config.lockTimeout,
	);

	if (envelope === undefined) {
		Logger.errorMsg("ENGINE", `Failed to load: lock contention for ${docId}`);
		return undefined;
	}

	// Step 2: Run migrations
	let data = envelope.data;
	const currentVersion = envelope.meta.version;
	data = runMigrations(data, currentVersion, version, config.migrations);

	// Step 3: Reconcile against template
	data = reconcile<T>(data as Partial<T>, config.default);

	// Step 4: Validate
	if (config.validate !== undefined) {
		if (!config.validate(data)) {
			Logger.errorMsg("VALIDATE", `Load validation failed for ${docId}`);
			// Release the lock since we can't use this data
			SessionLock.release(adapter, storeName, key, sessionId, config.default);
			return undefined;
		}
	}

	// Step 5: Fire beforeLoad hooks
	fireConfigHook(config, "beforeLoad", data, envelope.meta);

	// Step 6: Create document
	const doc = new VellumDocument<T>(
		data,
		{ ...envelope.meta, version },
		storeName,
		key,
		sessionId,
		adapter,
		config,
		player,
	);

	// Step 7: Register with scheduler
	scheduler.register(doc as unknown as import("../core/Scheduler").SchedulableDocument);
	activeDocuments.set(docId, doc as unknown as VellumDocument<object>);

	// Step 8: Fire afterLoad hooks
	fireConfigHook(config, "afterLoad", data, envelope.meta);

	Logger.info("ENGINE", `Document loaded successfully: ${docId}`);
	return doc;
}

// ─── Unload ────────────────────────────────────────────────

/**
 * Unload a document for a player.
 * Saves final data, releases lock, destroys Wispr node.
 */
export function unload<T extends object>(config: VellumConfig<T>, player: Player): void {
	const storeName = resolveStoreName(config);
	const key = config.key(player);
	const docId = `${storeName}/${key}`;

	const doc = activeDocuments.get(docId);
	if (doc === undefined) {
		Logger.warnMsg("ENGINE", `Cannot unload: document not found: ${docId}`);
		return;
	}

	// Unregister from scheduler first
	scheduler.unregister(doc as unknown as import("../core/Scheduler").SchedulableDocument);
	activeDocuments.delete(docId);

	// Release the document (saves + releases lock + destroys Wispr node)
	doc.release();

	Logger.info("ENGINE", `Document unloaded: ${docId}`);
}

/**
 * Unload ALL active documents.
 * Called during BindToClose for crash-safe shutdown.
 */
export function unloadAll(): void {
	Logger.info("ENGINE", `Unloading all documents (${activeDocuments.size()} active)`);

	// Flush scheduler first (saves all dirty docs)
	scheduler.flush();

	// Then release all documents
	activeDocuments.forEach((doc, docId) => {
		const [success, err] = pcall(() => {
			scheduler.unregister(doc as unknown as import("../core/Scheduler").SchedulableDocument);
			doc.release();
		});

		if (!success) {
			Logger.errorMsg("ENGINE", `Failed to unload ${docId}: ${tostring(err)}`);
		}
	});

	activeDocuments.clear();
	scheduler.stop();

	Logger.info("ENGINE", `All documents unloaded`);
}

// ─── Utilities ─────────────────────────────────────────────

/**
 * Get a loaded document by config + player (if it exists).
 */
export function getDocument<T extends object>(config: VellumConfig<T>, player: Player): VellumDocument<T> | undefined {
	const storeName = resolveStoreName(config);
	const key = config.key(player);
	const docId = `${storeName}/${key}`;
	return activeDocuments.get(docId) as unknown as VellumDocument<T> | undefined;
}

/**
 * Get the scheduler instance (for advanced configuration).
 */
export function getScheduler(): Scheduler {
	return scheduler;
}

// ─── Internal ──────────────────────────────────────────────

function resolveStoreName<T extends object>(config: VellumConfig<T>): string {
	if (config.namespace !== undefined) {
		const v = config.version ?? 1;
		return `Vellum_${config.namespace}_v${v}`;
	}
	if (config.name !== undefined) {
		return config.name;
	}
	error("Vellum: config must have either 'name' or 'namespace'");
}

function resolveVersion<T extends object>(config: VellumConfig<T>): number {
	if (config.migrations !== undefined) {
		let maxVersion = config.version ?? 1;
		for (const [versionKey] of pairs(config.migrations)) {
			const v = tonumber(versionKey);
			if (v !== undefined && v > maxVersion) {
				maxVersion = v;
			}
		}
		return maxVersion;
	}
	return config.version ?? 1;
}

function runMigrations<T extends object>(
	data: T,
	fromVersion: number,
	toVersion: number,
	migrations: Record<number, MigrationFn> | undefined,
): T {
	if (migrations === undefined) return data;
	if (fromVersion >= toVersion) return data;

	Logger.info("MIGRATE", `Running migrations: v${fromVersion} → v${toVersion}`);

	let current = data as object;
	for (let v = fromVersion + 1; v <= toVersion; v++) {
		const migration = migrations[v];
		if (migration !== undefined) {
			Logger.info("MIGRATE", `Running migration v${v}`);
			const [success, result] = pcall(() => migration(current));
			if (success) {
				current = result;
			} else {
				Logger.errorMsg("MIGRATE", `Migration v${v} failed: ${tostring(result)}`);
				error(`Vellum: migration to v${v} failed — ${tostring(result)}`);
			}
		}
	}

	return current as T;
}

function fireConfigHook<T extends object>(
	config: VellumConfig<T>,
	hookName: import("../types").HookName,
	data: T,
	meta: import("../types").EnvelopeMeta,
): void {
	const hooks = config.hooks?.[hookName];
	if (hooks === undefined) return;

	for (const hook of hooks) {
		const [success, err] = pcall(() => hook(data, meta));
		if (!success) {
			Logger.errorMsg("ENGINE", `Config hook "${hookName}" failed: ${tostring(err)}`);
		}
	}
}

function ensureBindToClose(): void {
	if (bindToCloseRegistered) return;
	bindToCloseRegistered = true;

	const gameInstance = game as DataModel;
	gameInstance.BindToClose(() => {
		Logger.info("ENGINE", `BindToClose triggered — saving all documents`);
		unloadAll();
	});

	Logger.info("ENGINE", `BindToClose registered`);
}
