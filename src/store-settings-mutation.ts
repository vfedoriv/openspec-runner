import { resolve } from "node:path";
import { locked, repository } from "./system.js";

/** Lock order: Store settings guard, Store operation lock, execution-state lock. */
export function withStoreSettingsMutation<T>(storeRoot: string, work: () => T): T {
  return locked(resolve(repository(storeRoot).common, "openspec-runner", "store-settings-mutation"), work);
}

export function withOptionalStoreSettingsMutation<T>(storeRoot: string | undefined, work: () => T): T {
  return storeRoot ? withStoreSettingsMutation(storeRoot, work) : work();
}
