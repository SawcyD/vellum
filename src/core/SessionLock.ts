import { HttpService } from "@rbxts/services";
import type { AdapterInterface, VellumEnvelope } from "../types";
import * as Serializer from "./Serializer";
import * as Logger from "./Logger";

/** Default lock timeout: 10 minutes. */
const DEFAULT_LOCK_TIMEOUT = 600;

/**
 * SessionLock — manages session-based locking on DataStore keys.
 *
 * Invariants:
 * - Only one server may own a key at a time.
 * - A lock is considered dead if its timestamp is older than `lockTimeout` seconds.
 * - Acquiring a dead lock is called "stealing".
 * - A session must renew its lock periodically (heartbeat) to keep it alive.
 * - Saving is only allowed if the session still owns the lock.
 */

/**
 * Generate a unique session ID for this server.
 */
export function generateSessionId(): string {
	return HttpService.GenerateGUID(false);
}

/**
 * Attempt to acquire the session lock for a key.
 *
 * - If the key has no data → create fresh envelope with lock.
 * - If the key is unlocked → acquire.
 * - If locked by this session → resume (re-acquire).
 * - If lock is expired (dead session) → steal.
 * - Otherwise → contention, return undefined.
 */
export function acquire<T extends object>(
	adapter: AdapterInterface,
	storeName: string,
	key: string,
	sessionId: string,
	defaultData: T,
	version: number,
	lockTimeout: number = DEFAULT_LOCK_TIMEOUT,
): VellumEnvelope<T> | undefined {
	Logger.info("LOCK", `Acquiring lock: ${storeName}/${key} (session: ${sessionId})`);

	const result = adapter.updateAsync<T>(storeName, key, (old) => {
		const now = os.clock();

		// No existing data — create fresh
		if (old === undefined) {
			Logger.info("LOCK", `Key is new, creating fresh envelope`);
			return Serializer.create(defaultData, version);
		}

		const envelope = Serializer.deserialize<T>(old);
		if (envelope === undefined) {
			// Corrupt data — overwrite with fresh
			Logger.warnMsg("LOCK", `Corrupt data detected, overwriting`);
			return Serializer.create(defaultData, version);
		}

		const meta = envelope.meta;

		// Unlocked — acquire
		if (meta.sessionId === undefined) {
			Logger.info("LOCK", `Key is unlocked, acquiring`);
			return Serializer.withMeta(envelope, {
				sessionId,
				lockTimestamp: now,
				loadCount: meta.loadCount + 1,
			});
		}

		// Same session — resume
		if (meta.sessionId === sessionId) {
			Logger.info("LOCK", `Resuming own session`);
			return Serializer.withMeta(envelope, {
				lockTimestamp: now,
			});
		}

		// Expired lock — steal
		const lockAge = now - meta.lockTimestamp;
		if (lockAge > lockTimeout) {
			Logger.warnMsg(
				"LOCK",
				`Stealing dead lock (age: ${string.format("%.0f", lockAge)}s, timeout: ${lockTimeout}s)`,
			);
			return Serializer.withMeta(envelope, {
				sessionId,
				lockTimestamp: now,
				loadCount: meta.loadCount + 1,
			});
		}

		// Contested — another live session owns it
		Logger.warnMsg("LOCK", `Lock contention: owned by ${meta.sessionId} (age: ${string.format("%.0f", lockAge)}s)`);
		return undefined;
	});

	if (result !== undefined) {
		Logger.info("LOCK", `Lock acquired successfully`);
	} else {
		Logger.warnMsg("LOCK", `Failed to acquire lock`);
	}

	return result;
}

/**
 * Renew the lock timestamp (heartbeat).
 * Returns true if the lock was still owned and successfully renewed.
 */
export function renewLock<T extends object>(
	adapter: AdapterInterface,
	storeName: string,
	key: string,
	sessionId: string,
): boolean {
	Logger.info("LOCK", `Renewing lock: ${storeName}/${key}`);

	let renewed = false;

	adapter.updateAsync<T>(storeName, key, (old) => {
		if (old === undefined) return undefined;

		const envelope = Serializer.deserialize<T>(old);
		if (envelope === undefined) return undefined;

		if (envelope.meta.sessionId !== sessionId) {
			Logger.warnMsg("LOCK", `Lock renewal failed: session mismatch`);
			renewed = false;
			return envelope;
		}

		renewed = true;
		return Serializer.withMeta(envelope, {
			lockTimestamp: os.clock(),
		});
	});

	return renewed;
}

/**
 * Save data and renew lock in one atomic operation.
 * Returns true if the save succeeded (session still owned).
 */
export function saveWithLock<T extends object>(
	adapter: AdapterInterface,
	storeName: string,
	key: string,
	sessionId: string,
	data: T,
): boolean {
	Logger.info("SAVE", `Saving with lock: ${storeName}/${key}`);

	let saved = false;

	adapter.updateAsync<T>(storeName, key, (old) => {
		if (old === undefined) return undefined;

		const envelope = Serializer.deserialize<T>(old);
		if (envelope === undefined) return undefined;

		// INVARIANT: never save if session lock is lost
		if (envelope.meta.sessionId !== sessionId) {
			Logger.errorMsg("SAVE", `Save rejected: session lock lost`);
			saved = false;
			return envelope;
		}

		saved = true;
		return {
			data,
			meta: {
				...envelope.meta,
				lockTimestamp: os.clock(),
				updatedAt: os.clock(),
			},
		};
	});

	return saved;
}

/**
 * Save final data and release the session lock.
 */
export function release<T extends object>(
	adapter: AdapterInterface,
	storeName: string,
	key: string,
	sessionId: string,
	finalData: T,
): boolean {
	Logger.info("LOCK", `Releasing lock: ${storeName}/${key}`);

	let released = false;

	adapter.updateAsync<T>(storeName, key, (old) => {
		if (old === undefined) return undefined;

		const envelope = Serializer.deserialize<T>(old);
		if (envelope === undefined) return undefined;

		// Only release if we still own it
		if (envelope.meta.sessionId !== sessionId) {
			Logger.warnMsg("LOCK", `Release failed: session mismatch`);
			released = false;
			return envelope;
		}

		released = true;
		return {
			data: finalData,
			meta: {
				...envelope.meta,
				sessionId: undefined,
				updatedAt: os.clock(),
			},
		};
	});

	if (released) {
		Logger.info("LOCK", `Lock released successfully`);
	}

	return released;
}
