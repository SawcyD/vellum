import { WisprToken } from "@rbxts/wispr";

// ─────────────────────────────────────────────────────────────
// Envelope Metadata — stored alongside user data in DataStore
// ─────────────────────────────────────────────────────────────

/** Metadata written into every DataStore entry alongside user data. */
export interface EnvelopeMeta {
	/** Unique ID of the server session that owns this data. */
	sessionId: string | undefined;
	/** OS clock timestamp of last lock acquisition/renewal. */
	lockTimestamp: number;
	/** How many times this key has been loaded across all sessions. */
	loadCount: number;
	/** Schema version — drives the migration engine. */
	version: number;
	/** OS clock timestamp when this key was first created. */
	createdAt: number;
	/** OS clock timestamp of last successful save. */
	updatedAt: number;
}

/** The DataStore-stored wrapper around user data. */
export interface VellumEnvelope<T extends object> {
	data: T;
	meta: EnvelopeMeta;
}

// ─────────────────────────────────────────────────────────────
// Migration
// ─────────────────────────────────────────────────────────────

/** A migration transforms data from one schema version to the next. */
export type MigrationFn = (oldData: object) => object;

// ─────────────────────────────────────────────────────────────
// Hooks
// ─────────────────────────────────────────────────────────────

/** Lifecycle event names. */
export type HookName = "beforeLoad" | "afterLoad" | "beforeSave" | "afterSave" | "beforeRelease";

/** A lifecycle hook callback.  May return a promise for async work. */
export type Hook<T extends object> = (data: T, meta: EnvelopeMeta) => void;

/** Map of hook name → array of callbacks. */
export type HookMap<T extends object> = Partial<Record<HookName, Hook<T>[]>>;

// ─────────────────────────────────────────────────────────────
// Validation
// ─────────────────────────────────────────────────────────────

/**
 * A validation function.  Returns `true` if valid.
 * Can be a `t` check or any predicate.
 */
export type ValidateFn<T extends object> = (value: unknown) => value is T;

// ─────────────────────────────────────────────────────────────
// Retry Policy
// ─────────────────────────────────────────────────────────────

export interface RetryPolicy {
	/** Maximum attempts before giving up (default 5). */
	maxRetries: number;
	/** Base delay in seconds between retries (default 1). */
	baseDelay: number;
	/** Maximum delay in seconds (default 30). */
	maxDelay: number;
	/** Random jitter fraction 0–1 added to delay (default 0.2). */
	jitter: number;
}

// ─────────────────────────────────────────────────────────────
// Adapter Interface
// ─────────────────────────────────────────────────────────────

/**
 * Abstract DataStore adapter so we can swap real DataStore for a mock.
 * All methods return Promises because DataStore calls yield.
 */
export interface AdapterInterface {
	getAsync<T extends object>(storeName: string, key: string): VellumEnvelope<T> | undefined;
	updateAsync<T extends object>(
		storeName: string,
		key: string,
		transform: (old: VellumEnvelope<T> | undefined) => VellumEnvelope<T> | undefined,
	): VellumEnvelope<T> | undefined;
	removeAsync(storeName: string, key: string): void;
}

// ─────────────────────────────────────────────────────────────
// Vellum Config — the user-facing "define" shape
// ─────────────────────────────────────────────────────────────

export interface VellumConfig<T extends object> {
	/**
	 * Raw DataStore name.  Ignored if `namespace` is provided.
	 * @example "PlayerData_v1"
	 */
	name?: string;

	/**
	 * Namespace-based store naming (preferred).
	 * Generates store name as `Vellum_{namespace}_v{version}`.
	 */
	namespace?: string;

	/**
	 * Schema version for namespace naming (default 1).
	 */
	version?: number;

	/**
	 * Wispr token for automatic replication.  Optional.
	 * If omitted, Vellum works as a pure DataStore wrapper with no replication.
	 */
	token?: WisprToken<T>;

	/**
	 * Generates the DataStore key for a given player.
	 * @example (player) => `Player_${player.UserId}`
	 */
	key: (player: Player) => string;

	/**
	 * Runtime type check run on load.
	 * If it fails the load is rejected.
	 */
	validate?: ValidateFn<T>;

	/**
	 * Default / template data.  Used for reconciliation.
	 */
	default: T;

	/**
	 * Ordered migrations. Key = target version number.
	 * Run sequentially from current version to latest.
	 */
	migrations?: Record<number, MigrationFn>;

	/**
	 * Lifecycle hooks.
	 */
	hooks?: HookMap<T>;

	/**
	 * Autosave interval in seconds (default 30).
	 */
	autosaveInterval?: number;

	/**
	 * Session lock timeout in seconds.
	 * A lock older than this is considered dead and can be stolen.
	 * Default: 600 (10 minutes).
	 */
	lockTimeout?: number;
}

// ─────────────────────────────────────────────────────────────
// Internal Document State (used by Scheduler)
// ─────────────────────────────────────────────────────────────

export const enum DocumentPriority {
	/** Document flagged for release — save immediately. */
	Release = 0,
	/** Document has unsaved mutations. */
	Dirty = 1,
	/** Document hasn't been saved in a long time. */
	Stale = 2,
	/** Nothing to do. */
	Idle = 3,
}
