import { DataStoreService } from "@rbxts/services";
import * as Logger from "../core/Logger";

/**
 * Budget — thin wrapper around DataStore request budget tracking.
 *
 * Prevents Vellum from making DataStore calls when no budget is available,
 * avoiding throttle errors proactively.
 */
/**
 * Check if there is budget available for the given request type.
 */
export function hasBudget(requestType: Enum.DataStoreRequestType): boolean {
	return DataStoreService.GetRequestBudgetForRequestType(requestType) > 0;
}

/**
 * Yield until budget is available for the given request type.
 * Polls every 0.5 seconds.
 */
export function waitForBudget(requestType: Enum.DataStoreRequestType): void {
	while (!hasBudget(requestType)) {
		Logger.info("ADAPTER", `Waiting for budget: ${tostring(requestType)}`);
		task.wait(0.5);
	}
}

/**
 * Get the current budget count for a request type.
 */
export function getBudget(requestType: Enum.DataStoreRequestType): number {
	return DataStoreService.GetRequestBudgetForRequestType(requestType);
}
