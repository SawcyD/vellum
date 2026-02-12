// ─────────────────────────────────────────────────
// @rbxts/vellum — Public API
// ─────────────────────────────────────────────────

// Main orchestrator
import * as Vellum from "./vellum/Vellum";
export { Vellum };

// Document class
export { VellumDocument } from "./vellum/Document";

// Types
export type {
	VellumConfig,
	VellumEnvelope,
	EnvelopeMeta,
	MigrationFn,
	Hook,
	HookName,
	HookMap,
	ValidateFn,
	RetryPolicy,
	AdapterInterface,
	DocumentPriority,
} from "./types";

// Utilities (opt-in)
export { MockAdapter } from "./datastore/MockAdapter";
import * as Logger from "./core/Logger";
export { Logger };
export { reconcile } from "./core/Reconcile";
