/**
 * Shared per-origin token-bucket rate limiters (§4, "Rate limiting").
 *
 * These are module-level singletons on purpose: the budget belongs to the
 * origin, not to a request. A per-request limiter lets two simultaneous players
 * each spend the full allowance and trip Deezer's ceiling.
 *
 * Caveat inherent to serverless: each warm instance keeps its own bucket, so the
 * effective ceiling is (instances x rate). The configured rates leave headroom
 * under the documented limits partly for that reason.
 */

interface BucketOptions {
  /** Tokens replenished per `intervalMs`. */
  capacity: number;
  intervalMs: number;
  /** Max simultaneous in-flight requests against this origin. */
  concurrency: number;
}

class TokenBucket {
  private tokens: number;
  private lastRefill = Date.now();
  private inFlight = 0;
  private queue: (() => void)[] = [];
  /** Set when the origin told us to back off (Spotify 429 Retry-After). */
  private pausedUntil = 0;
  /**
   * The single pending re-drain. Without this handle every caller of `drain()`
   * schedules its own poll loop — measured at 1375 timers and 63 concurrently
   * pending for 40 queued tasks — since `drain` is called from `run`, from each
   * completion's `finally`, and from every timer it previously scheduled.
   */
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly opts: BucketOptions) {
    this.tokens = opts.capacity;
  }

  private refill() {
    const now = Date.now();
    const elapsed = now - this.lastRefill;
    if (elapsed <= 0) return;
    const gained = (elapsed / this.opts.intervalMs) * this.opts.capacity;
    if (gained >= 1) {
      this.tokens = Math.min(this.opts.capacity, this.tokens + gained);
      this.lastRefill = now;
    }
  }

  /** Honour an origin-supplied backoff; all callers wait it out. */
  pauseFor(ms: number) {
    this.pausedUntil = Math.max(this.pausedUntil, Date.now() + ms);
  }

  private canProceed(): boolean {
    this.refill();
    return Date.now() >= this.pausedUntil && this.tokens >= 1 && this.inFlight < this.opts.concurrency;
  }

  private drain() {
    while (this.queue.length && this.canProceed()) {
      this.tokens -= 1;
      this.inFlight += 1;
      this.queue.shift()!();
    }
    if (this.queue.length && !this.timer) {
      const waits = [
        this.pausedUntil > Date.now() ? this.pausedUntil - Date.now() : 0,
        this.tokens < 1 ? this.opts.intervalMs / this.opts.capacity : 0,
      ];
      // When the queue is blocked on concurrency rather than tokens or a pause,
      // both waits are 0 and this falls to the floor — a poll, because a
      // completion is the only thing that can free a slot and it re-drains.
      const wait = Math.max(15, ...waits);
      this.timer = setTimeout(() => {
        this.timer = null;
        this.drain();
      }, wait);
    }
  }

  /** Run `fn` once a token and a concurrency slot are free. */
  async run<T>(fn: () => Promise<T>): Promise<T> {
    await new Promise<void>((resolve) => {
      this.queue.push(resolve);
      this.drain();
    });
    try {
      return await fn();
    } finally {
      this.inFlight -= 1;
      this.drain();
    }
  }
}

/** ~40 req / 5s, under Deezer's ~50 ceiling. */
export const deezerLimiter = new TokenBucket({ capacity: 40, intervalMs: 5000, concurrency: 8 });

/** iTunes is IP-limited to roughly 20/min; 15/min leaves room. */
export const itunesLimiter = new TokenBucket({ capacity: 15, intervalMs: 60_000, concurrency: 4 });

/** Spotify uses a rolling ~30s window; we mainly rely on Retry-After. */
export const spotifyLimiter = new TokenBucket({ capacity: 60, intervalMs: 30_000, concurrency: 8 });

/**
 * open.spotify.com embed pages — a separate bucket from the Web API's.
 *
 * It is a different origin with no published limit, and it must not be paused
 * by `spotifyLimiter.pauseFor` when the Web API 429s. One request builds an
 * entire pool, so the budget is deliberately small.
 */
export const spotifyEmbedLimiter = new TokenBucket({ capacity: 10, intervalMs: 10_000, concurrency: 4 });
