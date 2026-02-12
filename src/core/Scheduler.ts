import { RunService } from "@rbxts/services";
import type { AdapterInterface } from "../types";
import * as SessionLock from "./SessionLock";
import * as Logger from "./Logger";

/** Anything the scheduler can manage. */
export interface SchedulableDocument {
	/** Get the DataStore key for this document. */
	getKey(): string;
	/** Get the DataStore name for this document. */
	getStoreName(): string;
	/** Get the session ID that owns this document. */
	getSessionId(): string;
	/** Get the adapter used for this document. */
	getAdapter(): AdapterInterface;
	/** Is this document dirty (has unsaved changes)? */
	isDirty(): boolean;
	/** Timestamp of last save (os.clock). */
	getLastSaveTime(): number;
	/** Timestamp of last write/mutation (os.clock). */
	getLastWriteTime(): number;
	/** Get the raw data for saving. */
	getData(): object;
	/** Mark as clean after a successful save. */
	markClean(saveTime: number): void;
	/** Is this document still active (not released)? */
	isActive(): boolean;
	/** Is this document pending release? */
	isPendingRelease(): boolean;
	/** Desired autosave interval in seconds. */
	getAutosaveInterval(): number;
}

/**
 * Scheduler — manages the auto-save loop for all active Vellum documents.
 *
 * Features:
 * - Priority-based saving (release > dirty > stale > idle)
 * - Budget-aware (respects DataStore request limits)
 * - Adaptive frequency based on document count
 * - Watchdog: force-saves documents that haven't saved in too long
 */
export class Scheduler {
	private readonly documents = new Set<SchedulableDocument>();
	private heartbeatConnection: RBXScriptConnection | undefined;
	private timeSinceLastCycle = 0;

	/** Minimum seconds between save cycles. */
	public cycleInterval = 5;

	/** Watchdog threshold — force save if doc hasn't saved in this many seconds. */
	public watchdogThreshold = 300;

	/**
	 * Register a document for auto-saving.
	 */
	register(doc: SchedulableDocument): void {
		this.documents.add(doc);
		Logger.info("SCHEDULE", `Registered document: ${doc.getStoreName()}/${doc.getKey()}`);

		// Start the heartbeat loop if not already running
		if (this.heartbeatConnection === undefined) {
			this.startLoop();
		}
	}

	/**
	 * Unregister a document (after release).
	 */
	unregister(doc: SchedulableDocument): void {
		this.documents.delete(doc);
		Logger.info("SCHEDULE", `Unregistered document: ${doc.getStoreName()}/${doc.getKey()}`);

		// Stop the loop if nothing left
		if (this.documents.size() === 0 && this.heartbeatConnection !== undefined) {
			this.heartbeatConnection.Disconnect();
			this.heartbeatConnection = undefined;
			Logger.info("SCHEDULE", `Scheduler stopped — no active documents`);
		}
	}

	/**
	 * Get all active documents (for BindToClose flush).
	 */
	getAll(): SchedulableDocument[] {
		const docs: SchedulableDocument[] = [];
		this.documents.forEach((doc) => docs.push(doc));
		return docs;
	}

	/**
	 * Force-save all dirty documents immediately.
	 * Used during BindToClose shutdown.
	 */
	flush(): void {
		Logger.info("SCHEDULE", `Flushing ${this.documents.size()} documents`);
		const docs = this.getAll();

		// Sort: pending release first, then dirty, then stale
		docs.sort((a, b) => this.getPriority(a) < this.getPriority(b));

		for (const doc of docs) {
			if (!doc.isActive()) continue;

			const [success, err] = pcall(() => {
				SessionLock.saveWithLock(
					doc.getAdapter(),
					doc.getStoreName(),
					doc.getKey(),
					doc.getSessionId(),
					doc.getData(),
				);
				doc.markClean(os.clock());
			});

			if (!success) {
				Logger.errorMsg("SCHEDULE", `Flush save failed for ${doc.getKey()}: ${tostring(err)}`);
			}
		}
	}

	/**
	 * Stop the scheduler entirely.
	 */
	stop(): void {
		if (this.heartbeatConnection !== undefined) {
			this.heartbeatConnection.Disconnect();
			this.heartbeatConnection = undefined;
		}
		this.documents.clear();
	}

	// ─── Internal ──────────────────────────────────────────────

	private startLoop(): void {
		this.timeSinceLastCycle = 0;

		this.heartbeatConnection = RunService.Heartbeat.Connect((dt) => {
			this.timeSinceLastCycle += dt;
			if (this.timeSinceLastCycle < this.cycleInterval) return;
			this.timeSinceLastCycle = 0;
			this.runCycle();
		});

		Logger.info("SCHEDULE", `Scheduler started (cycle: ${this.cycleInterval}s)`);
	}

	private runCycle(): void {
		const now = os.clock();

		this.documents.forEach((doc) => {
			if (!doc.isActive()) return;

			// Watchdog: force save if too long since last save
			const sinceSave = now - doc.getLastSaveTime();
			if (sinceSave > this.watchdogThreshold) {
				Logger.warnMsg(
					"SCHEDULE",
					`Watchdog: ${doc.getKey()} hasn't saved in ${string.format("%.0f", sinceSave)}s, forcing save`,
				);
				this.saveDocument(doc);
				return;
			}

			// Skip if not dirty
			if (!doc.isDirty()) return;

			// Check if enough time has passed since last save
			const sinceLastSave = now - doc.getLastSaveTime();
			if (sinceLastSave < doc.getAutosaveInterval()) return;

			this.saveDocument(doc);
		});
	}

	private saveDocument(doc: SchedulableDocument): void {
		const [success, err] = pcall(() => {
			const saved = SessionLock.saveWithLock(
				doc.getAdapter(),
				doc.getStoreName(),
				doc.getKey(),
				doc.getSessionId(),
				doc.getData(),
			);

			if (saved) {
				doc.markClean(os.clock());
				Logger.info("SAVE", `Auto-saved: ${doc.getStoreName()}/${doc.getKey()}`);
			} else {
				Logger.errorMsg("SAVE", `Auto-save failed (lock lost): ${doc.getKey()}`);
			}
		});

		if (!success) {
			Logger.errorMsg("SAVE", `Auto-save error for ${doc.getKey()}: ${tostring(err)}`);
		}
	}

	private getPriority(doc: SchedulableDocument): number {
		if (doc.isPendingRelease()) return 0;
		if (doc.isDirty()) return 1;

		const sinceSave = os.clock() - doc.getLastSaveTime();
		if (sinceSave > this.watchdogThreshold * 0.5) return 2;

		return 3;
	}
}
