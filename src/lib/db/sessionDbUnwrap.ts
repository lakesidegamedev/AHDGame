import type { Db } from "mongodb";

type UnwrapFn = (db: Db) => Db;
let registeredUnwrapper: UnwrapFn | null = null;

/** Registered by `sessionDb.ts` so cache helpers can unwrap proxies without importing `sessionDb` (avoids Vitest partial-mock failures). */
export function registerSessionDbUnwrapper(fn: UnwrapFn): void {
  registeredUnwrapper = fn;
}

export function unwrapBoundDb(db: Db): Db {
  return registeredUnwrapper ? registeredUnwrapper(db) : db;
}
