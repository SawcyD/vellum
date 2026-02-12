import type { RetryPolicy } from "../types";
import * as Logger from "./Logger";

/** Default retry policy used throughout Vellum. */
export const DEFAULT_RETRY_POLICY: RetryPolicy = {
	maxRetries: 5,
	baseDelay: 1,
	maxDelay: 30,
	jitter: 0.2,
};

/**
 * Classify a DataStore error as retryable or fatal.
 *
 * Retryable: throttle, timeout, internal server error
 * Fatal:    invalid key, invalid value, permission denied
 */
function isRetryable(err: string): boolean {
	const lower = string.lower(err);
	if (string.find(lower, "throttle")[0] !== undefined) return true;
	if (string.find(lower, "timeout")[0] !== undefined) return true;
	if (string.find(lower, "internal")[0] !== undefined) return true;
	if (string.find(lower, "rate")[0] !== undefined) return true;
	if (string.find(lower, "502")[0] !== undefined) return true;
	if (string.find(lower, "503")[0] !== undefined) return true;
	return false;
}

/**
 * Execute `fn` with retry logic.
 *
 * Uses exponential backoff with jitter.  Only retries errors classified
 * as retryable — fatal errors throw immediately.
 */
export function retry<T>(fn: () => T, policy: RetryPolicy = DEFAULT_RETRY_POLICY): T {
	let lastError = "unknown error";

	for (let attempt = 0; attempt <= policy.maxRetries; attempt++) {
		const [success, result] = pcall(fn);
		if (success) return result;

		lastError = tostring(result);
		if (!isRetryable(lastError)) {
			Logger.errorMsg("RETRY", `Fatal error (not retrying): ${lastError}`);
			error(lastError);
		}

		if (attempt < policy.maxRetries) {
			const baseWait = math.min(policy.baseDelay * math.pow(2, attempt), policy.maxDelay);
			const jitter = baseWait * policy.jitter * math.random();
			const waitTime = baseWait + jitter;

			Logger.warnMsg(
				"RETRY",
				`Attempt ${attempt + 1}/${policy.maxRetries} failed, retrying in ${string.format("%.2f", waitTime)}s: ${lastError}`,
			);
			task.wait(waitTime);
		}
	}

	Logger.errorMsg("RETRY", `All ${policy.maxRetries} retries exhausted: ${lastError}`);
	error(`Vellum: retries exhausted after ${policy.maxRetries} attempts — ${lastError}`);
}
