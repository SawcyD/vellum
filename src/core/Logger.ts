/**
 * Vellum internal logger.
 *
 * When `Logger.enabled` is true, structured logs are emitted.
 * Categories help filter noise in the output window.
 *
 * Enable by setting `Logger.setEnabled(true)` before Vellum.load().
 */
export type LogCategory = "LOCK" | "SAVE" | "RETRY" | "VALIDATE" | "MIGRATE" | "SCHEDULE" | "ADAPTER" | "ENGINE";

export let enabled = false;

export function setEnabled(value: boolean): void {
	enabled = value;
}

function fmt(category: LogCategory, message: string): string {
	return `[Vellum] [${category}] ${message}`;
}

export function info(category: LogCategory, message: string): void {
	if (!enabled) return;
	print(fmt(category, message));
}

export function warnMsg(category: LogCategory, message: string): void {
	// Warnings always print, even with debug off
	warn(fmt(category, message));
}

export function errorMsg(category: LogCategory, message: string): void {
	// Errors always print
	warn(`🔴 ${fmt(category, message)}`);
}

/**
 * Asserts that a condition is true. If not, throws a formatted error.
 * Includes type narrowing for the condition.
 */
export function check(condition: unknown, category: LogCategory, message: string, level = 2): asserts condition {
	if (condition === false || condition === undefined) {
		error(`🔴 ${fmt(category, message)}`, level);
	}
}
