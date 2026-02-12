import { DataStoreService } from "@rbxts/services";
import type { AdapterInterface, VellumEnvelope } from "../types";
import { retry, DEFAULT_RETRY_POLICY } from "../core/Retry";
import * as Budget from "./Budget";
import * as Logger from "../core/Logger";

/**
 * DataStoreAdapter — production adapter that talks to real Roblox DataStores.
 *
 * All operations go through:
 * 1. Budget check (wait if depleted)
 * 2. Retry wrapper (exponential backoff)
 * 3. Actual DataStore call
 */
export class DataStoreAdapter implements AdapterInterface {
	private readonly stores = new Map<string, DataStore>();

	private getStore(storeName: string): DataStore {
		let store = this.stores.get(storeName);
		if (!store) {
			store = DataStoreService.GetDataStore(storeName);
			this.stores.set(storeName, store);
		}
		return store;
	}

	getAsync<T extends object>(storeName: string, key: string): VellumEnvelope<T> | undefined {
		Budget.waitForBudget(Enum.DataStoreRequestType.GetAsync);
		Logger.info("ADAPTER", `GetAsync: ${storeName}/${key}`);

		return retry(() => {
			const store = this.getStore(storeName);
			const [result] = store.GetAsync(key);
			return result as VellumEnvelope<T> | undefined;
		}, DEFAULT_RETRY_POLICY);
	}

	updateAsync<T extends object>(
		storeName: string,
		key: string,
		transform: (old: VellumEnvelope<T> | undefined) => VellumEnvelope<T> | undefined,
	): VellumEnvelope<T> | undefined {
		Budget.waitForBudget(Enum.DataStoreRequestType.UpdateAsync);
		Logger.info("ADAPTER", `UpdateAsync: ${storeName}/${key}`);

		let resultEnvelope: VellumEnvelope<T> | undefined;

		retry(() => {
			const store = this.getStore(storeName);
			type LooseUpdateFn = (
				key: string,
				transformFunction: (oldValue: unknown, keyInfo: unknown) => unknown,
			) => unknown;
			const updateAsync = store.UpdateAsync as unknown as LooseUpdateFn;
			updateAsync(key, (old: unknown) => {
				const transformed = transform(old as VellumEnvelope<T> | undefined);
				resultEnvelope = transformed;
				return transformed;
			});
		}, DEFAULT_RETRY_POLICY);

		return resultEnvelope;
	}

	removeAsync(storeName: string, key: string): void {
		Budget.waitForBudget(Enum.DataStoreRequestType.SetIncrementAsync);
		Logger.info("ADAPTER", `RemoveAsync: ${storeName}/${key}`);

		retry(() => {
			const store = this.getStore(storeName);
			store.RemoveAsync(key);
		}, DEFAULT_RETRY_POLICY);
	}
}
