/** Type surface for `server/routesStore.mjs`, for tests. */
export interface RoutesStore {
  shared: boolean;
  scope?: string;
  reserve(day: string, pool: string, n: number, limits: { spent: number; attempts: number }): Promise<{ ok: boolean; used: number; attempts: number }>;
  settle(day: string, pool: string, counts: { unsent?: number; refund?: number }): Promise<void>;
  used(day: string, pool: string): Promise<{ used: number; attempts: number }>;
  getBreaker(): Promise<{ failure: unknown; until: number } | null>;
  setBreaker(untilMs: number, failure: unknown, keyId?: string | null): Promise<void>;
  getFlag(name: string): Promise<any>;
  setFlag(name: string, value: unknown, untilMs: number): Promise<void>;
  clearFlag(name: string): Promise<void>;
  acquireLease(name: string, ttlMs: number): Promise<boolean>;
  pruneExpired?(prefix: string): Promise<void>;
}
export function createMemoryStore(): RoutesStore;
export function createNeonStore(
  databaseUrl: string,
  options: { sql?: { query(text: string, params?: unknown[]): Promise<Record<string, any>[]> }; scope: string },
): RoutesStore;
