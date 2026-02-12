import type { AdapterInterface, VellumEnvelope } from "../types";
import * as Logger from "../core/Logger";

/**
 * MockAdapter — in-memory DataStore adapter for Studio testing.
 *
 * Simulates DataStore operations without any network calls.
 * Optionally simulates latency for realistic testing.
 */
export class MockAdapter implements AdapterInterface {
	private readonly stores = new Map<string, Map<string, unknown>>();

	/** Simulated latency per call, in seconds. Set to 0 for instant. */
	public latency = 0;

	private getStoreMap(storeName: string): Map<string, unknown> {
		let storeMap = this.stores.get(storeName);
		if (!storeMap) {
			storeMap = new Map<string, unknown>();
			this.stores.set(storeName, storeMap);
		}
		return storeMap;
	}

	private simulateLatency(): void {
		if (this.latency > 0) {
			task.wait(this.latency);
		}
	}

	getAsync<T extends object>(storeName: string, key: string): VellumEnvelope<T> | undefined {
		this.simulateLatency();
		Logger.info("ADAPTER", `[Mock] GetAsync: ${storeName}/${key}`);
		const storeMap = this.getStoreMap(storeName);
		return storeMap.get(key) as VellumEnvelope<T> | undefined;
	}

	updateAsync<T extends object>(
		storeName: string,
		key: string,
		transform: (old: VellumEnvelope<T> | undefined) => VellumEnvelope<T> | undefined,
	): VellumEnvelope<T> | undefined {
		this.simulateLatency();
		Logger.info("ADAPTER", `[Mock] UpdateAsync: ${storeName}/${key}`);

		const storeMap = this.getStoreMap(storeName);
		const old = storeMap.get(key) as VellumEnvelope<T> | undefined;
		const result = transform(old);

		if (result !== undefined) {
			storeMap.set(key, result);
		} else {
			storeMap.delete(key);
		}

		return result;
	}

	removeAsync(storeName: string, key: string): void {
		this.simulateLatency();
		Logger.info("ADAPTER", `[Mock] RemoveAsync: ${storeName}/${key}`);
		const storeMap = this.getStoreMap(storeName);
		storeMap.delete(key);
	}

	/** Clear all in-memory data. Useful between tests. */
	clear(): void {
		this.stores.clear();
	}
}
