import 'server-only';
import { Redis } from '@upstash/redis';

/**
 * Key-value store for the resolution cache, pools, and round state (§2).
 *
 * Backed by Upstash Redis when UPSTASH_REDIS_REST_URL is set, otherwise an
 * in-process Map. The fallback exists so `npm run dev` works with zero setup.
 *
 * The in-memory mode is DEV ONLY: each serverless instance gets its own Map, so
 * a round created on one instance is invisible to the next request. Rounds
 * appear to vanish at random. Set the Upstash vars in production.
 */

export interface Kv {
  get<T>(key: string): Promise<T | null>;
  set<T>(key: string, value: T, ttlSeconds: number): Promise<void>;
  /** Extend a key's TTL without rewriting it (pool refresh-on-read, §4). */
  touch(key: string, ttlSeconds: number): Promise<void>;
  /**
   * Write only if absent, and return whatever ends up stored. This is how the
   * daily snapshot stays immutable under concurrent first-players (§4) — two
   * simultaneous requests must converge on one snapshot, not race.
   */
  setIfAbsent<T>(key: string, value: T, ttlSeconds: number): Promise<T>;
  del(key: string): Promise<void>;
}

class MemoryKv implements Kv {
  private store = new Map<string, { value: unknown; expiresAt: number }>();

  private live(key: string) {
    const hit = this.store.get(key);
    if (!hit) return null;
    if (Date.now() > hit.expiresAt) {
      this.store.delete(key);
      return null;
    }
    return hit;
  }

  async get<T>(key: string): Promise<T | null> {
    const hit = this.live(key);
    // Clone so callers can't mutate cached state through the returned handle —
    // a hazard unique to the in-memory backend, which would otherwise behave
    // subtly differently from Redis.
    return hit ? (structuredClone(hit.value) as T) : null;
  }

  async set<T>(key: string, value: T, ttlSeconds: number) {
    this.store.set(key, { value: structuredClone(value), expiresAt: Date.now() + ttlSeconds * 1000 });
  }

  async touch(key: string, ttlSeconds: number) {
    const hit = this.live(key);
    if (hit) hit.expiresAt = Date.now() + ttlSeconds * 1000;
  }

  async setIfAbsent<T>(key: string, value: T, ttlSeconds: number): Promise<T> {
    const hit = this.live(key);
    if (hit) return structuredClone(hit.value) as T;
    await this.set(key, value, ttlSeconds);
    return value;
  }

  async del(key: string) {
    this.store.delete(key);
  }
}

class RedisKv implements Kv {
  constructor(private readonly redis: Redis) {}

  async get<T>(key: string): Promise<T | null> {
    return (await this.redis.get<T>(key)) ?? null;
  }

  async set<T>(key: string, value: T, ttlSeconds: number) {
    await this.redis.set(key, value, { ex: ttlSeconds });
  }

  async touch(key: string, ttlSeconds: number) {
    await this.redis.expire(key, ttlSeconds);
  }

  async setIfAbsent<T>(key: string, value: T, ttlSeconds: number): Promise<T> {
    const won = await this.redis.set(key, value, { ex: ttlSeconds, nx: true });
    if (won) return value;
    // Lost the race: adopt whatever the winner stored so both agree.
    return ((await this.redis.get<T>(key)) ?? value) as T;
  }

  async del(key: string) {
    await this.redis.del(key);
  }
}

let instance: Kv | null = null;

export function kv(): Kv {
  if (instance) return instance;
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (url && token) {
    instance = new RedisKv(new Redis({ url, token }));
  } else {
    if (process.env.NODE_ENV === 'production') {
      console.warn(
        '[kv] No UPSTASH_REDIS_REST_URL set — falling back to an in-process cache. ' +
          'Rounds will break across serverless instances. This is dev-only.',
      );
    }
    instance = new MemoryKv();
  }
  return instance;
}

/** True when running without Redis, so the UI/README can say so honestly. */
export const usingMemoryKv = () => !process.env.UPSTASH_REDIS_REST_URL;
