/**
 * Where the daily Google Routes budget and the circuit breaker live.
 *
 * Every Google Routes call is billed and the project runs on a fixed daily
 * ceiling, so the count of calls made today must be one global number shared
 * by every serverless instance, not kept per process. It lives in one small
 * Postgres database (Neon, over its HTTP driver).
 *
 * This store holds counts and flags only: how many calls each pool spent
 * today, whether a Google refusal has tripped the breaker, and a lease so one
 * instance at a time may probe for recovery. It never holds Google Maps
 * Content. Route durations and distances are not cached anywhere: the Google
 * Maps Platform Terms of Service (3.2.3(b) "No Caching") permit caching only
 * what the Service Specific Terms allow, and for the Routes API (20.3) that is
 * latitude and longitude values, not drive times.
 *
 * Without a database (local `node server/index.mjs`, tests) the same
 * interface is kept in memory: one process, one budget. The handler refuses to
 * spend on a serverless deployment without the shared store, because a
 * per-instance budget there would not be a ceiling.
 *
 * The tables are made by `npm run db:migrate` (server/schema.mjs), never at
 * runtime: a request only reads and writes rows. Missing tables or an
 * unreachable database make every budget check fail, and a failed check
 * spends nothing.
 */
import { neon } from '@neondatabase/serverless';

const BREAKER_KEY = '__breaker';

/** One process's store: for local runs and tests. */
export function createMemoryStore() {
  const flags = new Map();
  const budget = new Map();
  const live = (entry) => entry && entry.expiresAt > Date.now();
  return {
    shared: false,
    async reserve(day, pool, n, limits) {
      const key = `${day}:${pool}`;
      const now = budget.get(key) ?? { used: 0, attempts: 0 };
      if (now.used + n > limits.spent || now.attempts + n > limits.attempts) return { ok: false, ...now };
      const next = { used: now.used + n, attempts: now.attempts + n };
      budget.set(key, next);
      return { ok: true, ...next };
    },
    async settle(day, pool, { unsent = 0, refund = 0 }) {
      const key = `${day}:${pool}`;
      const now = budget.get(key) ?? { used: 0, attempts: 0 };
      budget.set(key, { used: Math.max(0, now.used - unsent - refund), attempts: Math.max(0, now.attempts - unsent) });
    },
    async used(day, pool) {
      return budget.get(`${day}:${pool}`) ?? { used: 0, attempts: 0 };
    },
    async getBreaker() {
      const entry = flags.get(BREAKER_KEY);
      return live(entry) ? { ...entry.value, until: entry.expiresAt } : null;
    },
    async setBreaker(untilMs, failure, keyId = null) {
      flags.set(BREAKER_KEY, { value: { failure, keyId }, expiresAt: untilMs });
    },
    async getFlag(name) {
      const entry = flags.get(name);
      return live(entry) ? entry.value : null;
    },
    async setFlag(name, value, untilMs) {
      flags.set(name, { value, expiresAt: untilMs });
    },
    async clearFlag(name) {
      flags.delete(name);
    },
    async acquireLease(name, ttlMs) {
      if (live(flags.get(name))) return false;
      flags.set(name, { value: { lease: true }, expiresAt: Date.now() + ttlMs });
      return true;
    },
    async pruneExpired(prefix) {
      for (const [name, entry] of flags) if (name.startsWith(prefix) && !live(entry)) flags.delete(name);
    },
  };
}

/**
 * The shared store. Two tables (server/schema.mjs):
 *   routes_budget  (day, pool) -> two counts for that day and pool. The day is
 *                  Pacific, when Google resets quotas; the pools are "today"
 *                  and "plan", each with its own ceilings.
 *                    attempts  every call sent to Google. Never given back once
 *                              sent: the hard stop on retries.
 *                    used      calls that may be billed. Given back only for a call
 *                              never sent, or for a response category confirmed
 *                              not to be billed.
 *   routes_cache   named flags with an expiry: the circuit breaker, the
 *                  recovery probation and the probe lease. (The table's name is
 *                  historical; it holds no route data.)
 * A reservation takes both counts at once in one atomic statement, so
 * instances racing for the last few calls cannot overrun either ceiling.
 *
 * Every row belongs to one environment (`scope`: production, preview or
 * development): pools are stored as `<scope>:<pool>` and flags as
 * `<scope>|<name>`, so one environment never reads, spends, refunds or
 * expires another's.
 */
export function createNeonStore(databaseUrl, { sql = neon(databaseUrl), scope } = {}) {
  if (!scope) throw new Error('createNeonStore needs a scope (production, preview or development).');
  const poolOf = (pool) => `${scope}:${pool}`;
  const keyOf = (key) => `${scope}|${key}`;
  const breakerKey = keyOf(BREAKER_KEY);

  return {
    shared: true,
    scope,
    async reserve(day, pool, n, limits) {
      // n is never above either limit (the caller checks), so a first insert cannot overrun them either.
      const rows = await sql.query(
        `INSERT INTO routes_budget (day, pool, used, attempts) VALUES ($1, $2, $3, $3)
         ON CONFLICT (day, pool) DO UPDATE
           SET used = routes_budget.used + EXCLUDED.used, attempts = routes_budget.attempts + EXCLUDED.attempts
         WHERE routes_budget.used + EXCLUDED.used <= $4 AND routes_budget.attempts + EXCLUDED.attempts <= $5
         RETURNING used, attempts`,
        [day, poolOf(pool), n, limits.spent, limits.attempts],
      );
      if (rows.length > 0) return { ok: true, used: rows[0].used, attempts: rows[0].attempts };
      return { ok: false, ...(await this.used(day, pool)) };
    },
    async settle(day, pool, { unsent = 0, refund = 0 }) {
      // A call never sent gives back both counts; a refunded call (sent, confirmed not billed) only `used`.
      await sql.query(
        'UPDATE routes_budget SET used = GREATEST(0, used - $3 - $4), attempts = GREATEST(0, attempts - $3) WHERE day = $1 AND pool = $2',
        [day, poolOf(pool), unsent, refund],
      );
    },
    async used(day, pool) {
      const rows = await sql.query('SELECT used, attempts FROM routes_budget WHERE day = $1 AND pool = $2', [day, poolOf(pool)]);
      return { used: rows[0]?.used ?? 0, attempts: rows[0]?.attempts ?? 0 };
    },
    async getBreaker() {
      const rows = await sql.query('SELECT value, expires_at FROM routes_cache WHERE key = $1 AND expires_at > now()', [breakerKey]);
      return rows[0] ? { ...rows[0].value, until: new Date(rows[0].expires_at).getTime() } : null;
    },
    async setBreaker(untilMs, failure, keyId = null) {
      await sql.query(
        `INSERT INTO routes_cache (key, value, expires_at) VALUES ($1, $2, $3)
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, expires_at = EXCLUDED.expires_at`,
        [breakerKey, JSON.stringify({ failure, keyId }), new Date(untilMs).toISOString()],
      );
    },
    /** A small named value for this scope (the recovery probation), or null once expired. */
    async getFlag(name) {
      const rows = await sql.query('SELECT value FROM routes_cache WHERE key = $1 AND expires_at > now()', [keyOf(name)]);
      return rows[0]?.value ?? null;
    },
    async setFlag(name, value, untilMs) {
      await sql.query(
        `INSERT INTO routes_cache (key, value, expires_at) VALUES ($1, $2, $3)
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, expires_at = EXCLUDED.expires_at`,
        [keyOf(name), JSON.stringify(value), new Date(untilMs).toISOString()],
      );
    },
    async clearFlag(name) {
      await sql.query('DELETE FROM routes_cache WHERE key = $1', [keyOf(name)]);
    },
    /**
     * Take a named lease for ttlMs if nobody holds a live one: one atomic statement, so of any
     * number of instances asking at once exactly one gets it.
     */
    async acquireLease(name, ttlMs) {
      const rows = await sql.query(
        `INSERT INTO routes_cache (key, value, expires_at) VALUES ($1, '{"lease":true}', now() + make_interval(secs => $2))
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, expires_at = EXCLUDED.expires_at
         WHERE routes_cache.expires_at <= now()
         RETURNING key`,
        [keyOf(name), ttlMs / 1000],
      );
      return rows.length > 0;
    },
    /** Delete this scope's expired flags whose name starts with `prefix` (riders' cooldowns). */
    async pruneExpired(prefix) {
      await sql.query("DELETE FROM routes_cache WHERE key LIKE $1 AND expires_at <= now()", [`${keyOf(prefix).replace(/[%_\\]/g, '\\$&')}%`]);
    },
  };
}
