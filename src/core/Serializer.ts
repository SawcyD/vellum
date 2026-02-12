import { HttpService } from "@rbxts/services";
import type { EnvelopeMeta, VellumEnvelope } from "../types";

/**
 * Serializer — wraps / unwraps user data in a versioned envelope.
 *
 * Every DataStore entry is stored as a `VellumEnvelope<T>`:
 * ```
 * { data: T, meta: EnvelopeMeta }
 * ```
 */
/**
 * Create a fresh envelope around user data.
 */
export function create<T extends object>(data: T, version: number): VellumEnvelope<T> {
	const now = os.clock();
	return {
		data,
		meta: {
			sessionId: HttpService.GenerateGUID(false),
			lockTimestamp: now,
			loadCount: 1,
			version,
			createdAt: now,
			updatedAt: now,
		},
	};
}

/**
 * Attempt to interpret a raw DataStore value as a VellumEnvelope.
 * Returns `undefined` if the shape is invalid.
 */
export function deserialize<T extends object>(raw: unknown): VellumEnvelope<T> | undefined {
	if (!typeIs(raw, "table")) return undefined;

	const obj = raw as Record<string, unknown>;
	if (!typeIs(obj["data"], "table")) return undefined;
	if (!typeIs(obj["meta"], "table")) return undefined;

	const meta = obj["meta"] as Record<string, unknown>;
	if (!typeIs(meta["lockTimestamp"], "number")) return undefined;
	if (!typeIs(meta["loadCount"], "number")) return undefined;
	if (!typeIs(meta["version"], "number")) return undefined;

	return raw as unknown as VellumEnvelope<T>;
}

/**
 * Update metadata fields on an existing envelope (immutable — returns new envelope).
 */
export function withMeta<T extends object>(
	envelope: VellumEnvelope<T>,
	patch: Partial<EnvelopeMeta>,
): VellumEnvelope<T> {
	const newMeta: EnvelopeMeta = {
		sessionId: patch.sessionId !== undefined ? patch.sessionId : envelope.meta.sessionId,
		lockTimestamp: patch.lockTimestamp !== undefined ? patch.lockTimestamp : envelope.meta.lockTimestamp,
		loadCount: patch.loadCount !== undefined ? patch.loadCount : envelope.meta.loadCount,
		version: patch.version !== undefined ? patch.version : envelope.meta.version,
		createdAt: patch.createdAt !== undefined ? patch.createdAt : envelope.meta.createdAt,
		updatedAt: patch.updatedAt !== undefined ? patch.updatedAt : envelope.meta.updatedAt,
	};

	return {
		data: envelope.data,
		meta: newMeta,
	};
}
