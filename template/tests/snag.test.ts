import { beforeEach, describe, expect, it } from "bun:test";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import {
  ApiError,
  clearSnagCache,
  http,
  mutate,
  preload,
  useGet,
  type FetchLike,
} from "../core/client/snag.js";

describe("core/client/snag", () => {
  beforeEach(() => {
    clearSnagCache();
  });

  it("handles JSON requests, 204 responses, baseUrl joining, and Elysia ApiError envelopes", async () => {
    const calls: Array<{ url: string; method?: string; body?: unknown }> = [];
    const mockFetch: FetchLike = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      calls.push({ url, method: init?.method, body: init?.body });

      if (url.endsWith("/ok")) {
        return Response.json({ ok: true });
      }
      if (url.endsWith("/empty")) {
        return new Response(null, { status: 204 });
      }
      return Response.json(
        { error: { code: "TOO_MANY_REQUESTS", message: "Slow down" } },
        { status: 429, statusText: "Too Many Requests" },
      );
    };

    const ok = await http<{ ok: boolean }>("/ok", "POST", {
      baseUrl: "https://api.example.com/",
      body: { hello: "world" },
      fetchImpl: mockFetch,
    });
    expect(ok).toEqual({ ok: true });
    expect(calls[0]?.url).toBe("https://api.example.com/ok");
    expect(calls[0]?.method).toBe("POST");
    expect(calls[0]?.body).toBe('{"hello":"world"}');

    const empty = await http<null>("/empty", "DELETE", {
      fetchImpl: mockFetch,
    });
    expect(empty).toBeNull();

    let caught: unknown;
    try {
      await http("/rate-limited", "GET", { fetchImpl: mockFetch });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ApiError);
    if (caught instanceof ApiError) {
      expect(caught.status).toBe(429);
      expect(caught.code).toBe("TOO_MANY_REQUESTS");
      expect(caught.message).toBe("Slow down");
    }
  });

  it("deduplicates concurrent requests and throttles repeated fetches within dedupingInterval", async () => {
    let fetchCount = 0;
    const mockFetch: FetchLike = async () => {
      fetchCount += 1;
      await Bun.sleep(10);
      return Response.json({ count: fetchCount });
    };

    const [a, b] = await Promise.all([
      preload<{ count: number }>("/api/items", {
        fetchImpl: mockFetch,
        dedupingInterval: 5_000,
      }),
      preload<{ count: number }>("/api/items", {
        fetchImpl: mockFetch,
        dedupingInterval: 5_000,
      }),
    ]);

    expect(fetchCount).toBe(1);
    expect(a).toEqual({ count: 1 });
    expect(b).toEqual({ count: 1 });

    // Immediate follow-up within dedupingInterval reuses cached value
    const cached = await preload<{ count: number }>("/api/items", {
      fetchImpl: mockFetch,
      dedupingInterval: 5_000,
    });
    expect(fetchCount).toBe(1);
    expect(cached).toEqual({ count: 1 });
  });

  it("supports local optimistic mutate and forced server revalidation", async () => {
    let serverCount = 10;
    const mockFetch: FetchLike = async () =>
      Response.json({ count: ++serverCount });

    const local = await mutate<{ count: number }>(
      "/api/counter",
      { count: 1 },
      { revalidate: false },
    );
    expect(local).toEqual({ count: 1 });

    const incremented = await mutate<{ count: number }>(
      "/api/counter",
      (prev) => ({ count: (prev?.count ?? 0) + 1 }),
      { revalidate: false },
    );
    expect(incremented).toEqual({ count: 2 });

    const refreshed = await mutate<{ count: number }>(
      "/api/counter",
      undefined,
      {
        revalidate: true,
        fetchImpl: mockFetch,
      },
    );
    expect(refreshed).toEqual({ count: 11 });
  });

  it("renders useGet safely during SSR without triggering network fetches", () => {
    let fetched = false;
    const mockFetch: FetchLike = async () => {
      fetched = true;
      return Response.json({ status: "ok", timestamp: "2026-01-01T00:00:00Z" });
    };

    function Sample() {
      const { data, isLoading } = useGet("/api/health", {
        fallbackData: { status: "ok", timestamp: "initial" },
        fetchImpl: mockFetch,
      });
      return createElement(
        "p",
        null,
        `${data?.status ?? "none"}:${data?.timestamp ?? "none"}:${String(isLoading)}`,
      );
    }

    const html = renderToString(createElement(Sample));
    expect(html).toBe("<p>ok:initial:false</p>");
    expect(fetched).toBe(false);
  });
});
