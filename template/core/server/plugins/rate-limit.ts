import { Elysia, status } from "elysia";

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAt: number;
}

export interface RateLimitStore {
  hit(
    key: string,
    limit: number,
    windowMs: number,
  ): RateLimitResult | Promise<RateLimitResult>;
}

interface Bucket {
  count: number;
  resetAt: number;
}

export class MemoryRateLimitStore implements RateLimitStore {
  private readonly buckets = new Map<string, Bucket>();
  private readonly maxEntries: number;

  constructor(maxEntries = 10_000) {
    this.maxEntries = maxEntries;
  }

  hit(key: string, limit: number, windowMs: number): RateLimitResult {
    const now = Date.now();
    this.pruneIfNeeded(now);

    const existing = this.buckets.get(key);
    if (!existing || existing.resetAt <= now) {
      const resetAt = now + windowMs;
      this.buckets.set(key, { count: 1, resetAt });
      return {
        allowed: true,
        limit,
        remaining: Math.max(0, limit - 1),
        resetAt,
      };
    }

    existing.count += 1;
    const allowed = existing.count <= limit;
    return {
      allowed,
      limit,
      remaining: Math.max(0, limit - existing.count),
      resetAt: existing.resetAt,
    };
  }

  private pruneIfNeeded(now: number) {
    if (this.buckets.size < this.maxEntries) return;
    for (const [key, bucket] of this.buckets) {
      if (bucket.resetAt <= now) {
        this.buckets.delete(key);
      }
    }
  }
}

export interface RateLimitPluginOptions {
  max: number;
  windowMs: number;
  store?: RateLimitStore;
  exemptPaths?: readonly string[];
}

function getClientKey(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const firstIp = forwarded.split(",")[0]?.trim();
    if (firstIp) return firstIp;
  }
  const realIp = request.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;
  return "anonymous";
}

export function createRateLimitPlugin(options: RateLimitPluginOptions) {
  if (options.max <= 0) {
    return new Elysia({ name: "rate-limit-disabled" });
  }

  const store = options.store ?? new MemoryRateLimitStore();
  const exempt = new Set(options.exemptPaths ?? ["/api/health"]);

  return new Elysia({ name: "rate-limit" }).onBeforeHandle(
    { as: "global" },
    async ({ request, set }) => {
      const pathname = new URL(request.url).pathname;
      if (exempt.has(pathname)) return;

      const result = await store.hit(
        getClientKey(request),
        options.max,
        options.windowMs,
      );

      const resetSeconds = Math.ceil(result.resetAt / 1000);
      set.headers["x-ratelimit-limit"] = String(result.limit);
      set.headers["x-ratelimit-remaining"] = String(result.remaining);
      set.headers["x-ratelimit-reset"] = String(resetSeconds);

      if (!result.allowed) {
        const retryAfter = Math.max(
          1,
          Math.ceil((result.resetAt - Date.now()) / 1000),
        );
        set.headers["retry-after"] = String(retryAfter);
        return status(429, {
          error: {
            code: "TOO_MANY_REQUESTS",
            message: "Too many requests. Please try again later.",
          },
        });
      }
    },
  );
}
