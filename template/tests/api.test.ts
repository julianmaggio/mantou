import { describe, expect, it } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { treaty } from "@elysiajs/eden";
import { parseBooleanFlag, parseClientEnv } from "../core/client/env.js";
import { app as defaultApp, createApp, type App } from "../core/server/app.js";
import { parseEnv } from "../core/server/env.js";
import { DEFAULT_SCALAR_VERSION } from "../core/server/plugins/openapi.js";
import {
  createFullStackHandler,
  negotiateEncoding,
  safeResolvePath,
} from "../core/server/static.js";
import {
  buildApiCsp,
  buildAppCsp,
  buildDocsCsp,
  COOP_HEADER,
  HSTS_HEADER,
} from "../core/shared/csp.js";
import { apiMeta } from "../src/api/index.js";

const projectRoot = resolve(import.meta.dir, "..");
const vercelJsonPath = resolve(projectRoot, "vercel.json");
const vercelAdapterPath = resolve(projectRoot, "api", "index.ts");

describe("core/server/env & core/client/env", () => {
  it("defaults ENABLE_API_DOCS to true in development and false in production", () => {
    expect(parseEnv({ NODE_ENV: "development" }).ENABLE_API_DOCS).toBe(true);
    expect(parseEnv({ NODE_ENV: "production" }).ENABLE_API_DOCS).toBe(false);
    expect(
      parseEnv({ NODE_ENV: "production", ENABLE_API_DOCS: "true" })
        .ENABLE_API_DOCS,
    ).toBe(true);
  });

  it("parses CORS_ORIGINS, SITE_URL, and rate-limit settings", () => {
    const parsed = parseEnv({
      PORT: "4000",
      CORS_ORIGINS: " https://a.example.com , https://b.example.com ",
      RATE_LIMIT_MAX: "25",
      RATE_LIMIT_WINDOW_MS: "15000",
    });
    expect(parsed.CORS_ORIGINS).toEqual([
      "https://a.example.com",
      "https://b.example.com",
    ]);
    expect(parsed.RATE_LIMIT_MAX).toBe(25);
    expect(parsed.RATE_LIMIT_WINDOW_MS).toBe(15_000);
    expect(parsed.SITE_URL).toBe("http://localhost:4000");
  });

  it("rejects invalid server and client env values", () => {
    expect(() => parseEnv({ PORT: "not-a-port" })).toThrow();
    expect(() => parseEnv({ PORT: "70000" })).toThrow();
    expect(() => parseEnv({ RATE_LIMIT_MAX: "-5" })).toThrow();
    expect(() => parseEnv({ RATE_LIMIT_WINDOW_MS: "500" })).toThrow();
    expect(() => parseEnv({ SITE_URL: "ftp://invalid.example.com" })).toThrow();
    expect(() => parseEnv({ ENABLE_API_DOCS: "maybe" })).toThrow();

    expect(parseClientEnv({})).toEqual({ DEV: true, MODE: "development" });
    expect(parseClientEnv({ MODE: "production", DEV: false })).toEqual({
      DEV: false,
      MODE: "production",
    });
    expect(parseBooleanFlag("VITE_FEATURE", "true", false)).toBe(true);
    expect(parseBooleanFlag("VITE_FEATURE", "0", true)).toBe(false);
    expect(() => parseBooleanFlag("VITE_FEATURE", "invalid", false)).toThrow();
  });
});

describe("Elysia API", () => {
  const devApp = createApp({
    env: parseEnv({ NODE_ENV: "test", ENABLE_API_DOCS: "true" }),
  });

  const prodPrivateApp = createApp({
    env: parseEnv({ NODE_ENV: "production", ENABLE_API_DOCS: "false" }),
    enableLogging: false,
  });

  it("imports server app (and Vercel adapter when present) without binding a listening port", async () => {
    expect(defaultApp.server).toBeNull();
    if (existsSync(vercelAdapterPath)) {
      const mod = (await import(pathToFileURL(vercelAdapterPath).href)) as {
        default: { server: unknown };
      };
      expect(mod.default.server).toBeNull();
    }
  });

  it("serves GET /api/health with security headers and x-request-id", async () => {
    const res = await devApp.handle(new Request("http://localhost/api/health"));
    expect(res.status).toBe(200);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("referrer-policy")).toBe(
      "strict-origin-when-cross-origin",
    );
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("cross-origin-opener-policy")).toBe(COOP_HEADER);
    expect(res.headers.get("content-security-policy")).toBe(buildApiCsp());
    expect(res.headers.get("strict-transport-security")).toBeNull();
    expect(res.headers.get("x-request-id")).toBeTruthy();

    const httpsRes = await devApp.handle(
      new Request("https://example.com/api/health"),
    );
    expect(httpsRes.headers.get("strict-transport-security")).toBe(HSTS_HEADER);

    const body = (await res.json()) as { status: string; timestamp: string };
    expect(body.status).toBe("ok");
    expect(Number.isNaN(Date.parse(body.timestamp))).toBe(false);
  });

  it("propagates valid incoming x-request-id and emits structured JSON logs in production", async () => {
    const prodLogs: string[] = [];
    const loggedProdApp = createApp({
      env: parseEnv({ NODE_ENV: "production", ENABLE_API_DOCS: "false" }),
      enableLogging: true,
      logSink: (line) => prodLogs.push(line),
    });

    const res = await loggedProdApp.handle(
      new Request("http://localhost/api/health", {
        headers: { "x-request-id": "req-custom-123" },
      }),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("x-request-id")).toBe("req-custom-123");
    expect(prodLogs).toHaveLength(1);

    const entry = JSON.parse(prodLogs[0] ?? "{}") as {
      level: string;
      requestId: string;
      method: string;
      path: string;
      status: number;
      durationMs: number;
    };
    expect(entry.level).toBe("info");
    expect(entry.requestId).toBe("req-custom-123");
    expect(entry.method).toBe("GET");
    expect(entry.path).toBe("/api/health");
    expect(entry.status).toBe(200);
    expect(typeof entry.durationMs).toBe("number");
  });

  it("enforces configurable API rate limiting while exempting /api/health", async () => {
    const limitedApp = createApp({
      env: parseEnv({
        NODE_ENV: "test",
        RATE_LIMIT_MAX: "2",
        RATE_LIMIT_WINDOW_MS: "60000",
      }),
    });

    const headers = { "x-forwarded-for": "203.0.113.10" };
    const r1 = await limitedApp.handle(
      new Request("http://localhost/api", { headers }),
    );
    expect(r1.status).toBe(200);
    expect(r1.headers.get("x-ratelimit-limit")).toBe("2");
    expect(r1.headers.get("x-ratelimit-remaining")).toBe("1");

    const r2 = await limitedApp.handle(
      new Request("http://localhost/api", { headers }),
    );
    expect(r2.status).toBe(200);
    expect(r2.headers.get("x-ratelimit-remaining")).toBe("0");

    const r3 = await limitedApp.handle(
      new Request("http://localhost/api", { headers }),
    );
    expect(r3.status).toBe(429);
    expect(r3.headers.get("retry-after")).toBeTruthy();
    const errBody = (await r3.json()) as { error: { code: string } };
    expect(errBody.error.code).toBe("TOO_MANY_REQUESTS");

    // Health endpoint stays exempt even when the client IP is rate-limited
    const healthRes = await limitedApp.handle(
      new Request("http://localhost/api/health", { headers }),
    );
    expect(healthRes.status).toBe(200);

    // RATE_LIMIT_MAX=0 disables rate limiting cleanly
    const unlimitedApp = createApp({
      env: parseEnv({ NODE_ENV: "test", RATE_LIMIT_MAX: "0" }),
    });
    const unlimitedRes = await unlimitedApp.handle(
      new Request("http://localhost/api", { headers }),
    );
    expect(unlimitedRes.status).toBe(200);
    expect(unlimitedRes.headers.get("x-ratelimit-limit")).toBeNull();
  });

  it("serves GET /api with dynamic docs and health URLs", async () => {
    const res = await devApp.handle(
      new Request("https://preview.example.com/api"),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      name: string;
      message: string;
      version: string;
      docs: string;
      health: string;
    };
    expect(body.name).toBe(apiMeta.title);
    expect(body.message).toBe(apiMeta.description);
    expect(body.version).toBe(apiMeta.version);
    expect(body.docs).toBe("https://preview.example.com/api/docs");
    expect(body.health).toBe("https://preview.example.com/api/health");
  });

  it("serves OpenAPI docs with pinned Scalar version and absolute spec URL", async () => {
    const expectedScalarVersion =
      apiMeta.scalarVersion ?? DEFAULT_SCALAR_VERSION;
    for (const path of ["/api/docs", "/api/docs/"]) {
      const res = await devApp.handle(new Request(`http://localhost${path}`));
      expect(res.status).toBe(200);
      expect(res.headers.get("content-security-policy")).toBe(buildDocsCsp());
      const html = await res.text();
      const decodedHtml = html.replaceAll("&quot;", '"');
      expect(decodedHtml).toContain('"url":"/api/docs/json"');
      expect(html).toContain(`@scalar/api-reference@${expectedScalarVersion}`);
      expect(html).toContain(apiMeta.description);
    }

    const specRes = await devApp.handle(
      new Request("http://localhost/api/docs/json"),
    );
    expect(specRes.status).toBe(200);
    const spec = (await specRes.json()) as {
      info: { title: string; description: string };
      paths: Record<string, { get?: { responses?: Record<string, unknown> } }>;
    };
    expect(spec.info.title).toBe(apiMeta.title);
    expect(spec.info.description).toBe(apiMeta.description);
    expect(spec.paths["/"]?.get?.responses?.["200"]).toBeDefined();
    expect(spec.paths["/health"]?.get?.responses?.["200"]).toBeDefined();
  });

  it("disables OpenAPI docs when ENABLE_API_DOCS is false", async () => {
    const res = await prodPrivateApp.handle(
      new Request("http://localhost/api/docs"),
    );
    expect(res.status).toBe(404);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe("NOT_FOUND");
  });

  it("returns structured JSON 404 envelopes for unknown endpoints", async () => {
    const res = await devApp.handle(
      new Request("http://localhost/api/nonexistent"),
    );
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toContain("application/json");
    const body = (await res.json()) as {
      error: { code: string; message: string };
    };
    expect(body.error.code).toBe("NOT_FOUND");
  });

  it("enforces opt-in CORS allowlist only when configured", async () => {
    const noCorsRes = await devApp.handle(
      new Request("http://localhost/api/health", {
        headers: { origin: "https://evil.example.com" },
      }),
    );
    expect(noCorsRes.headers.get("access-control-allow-origin")).toBeNull();

    const corsApp = createApp({
      env: parseEnv({
        NODE_ENV: "production",
        CORS_ORIGINS: "https://allowed.example.com",
      }),
      enableLogging: false,
    });

    const allowedRes = await corsApp.handle(
      new Request("http://localhost/api/health", {
        headers: { origin: "https://allowed.example.com" },
      }),
    );
    expect(allowedRes.headers.get("access-control-allow-origin")).toBe(
      "https://allowed.example.com",
    );

    const blockedRes = await corsApp.handle(
      new Request("http://localhost/api/health", {
        headers: { origin: "https://evil.example.com" },
      }),
    );
    expect(blockedRes.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("maintains full Eden Treaty type safety across API endpoints", async () => {
    const client = treaty<App>(devApp);

    const health = await client.api.health.get();
    expect(health.error).toBeNull();
    expect(health.data?.status).toBe("ok");

    const ok = await client.api.get();
    expect(ok.error).toBeNull();
    expect(ok.data?.name).toBe(apiMeta.title);
    expect(ok.data?.version).toBe(apiMeta.version);
  });
});

describe("core/server/static (standalone full-stack handler)", () => {
  it("negotiates br and gzip encodings according to Accept-Encoding quality values", () => {
    expect(negotiateEncoding("gzip, deflate, br")).toBe("br");
    expect(negotiateEncoding("gzip, deflate")).toBe("gzip");
    expect(negotiateEncoding("br;q=0.5, gzip;q=0.9")).toBe("gzip");
    expect(negotiateEncoding("br;q=0, gzip;q=0")).toBeNull();
    expect(negotiateEncoding(null)).toBeNull();
  });

  it.if(existsSync(vercelJsonPath))(
    "keeps vercel.json CSP, COOP, and HSTS headers in sync with core/shared/csp.ts",
    () => {
      const vercelConfig = JSON.parse(readFileSync(vercelJsonPath, "utf8")) as {
        headers: Array<{
          source: string;
          headers: Array<{ key: string; value: string }>;
        }>;
        rewrites: Array<{ source: string; destination: string }>;
      };

      const rootRule = vercelConfig.headers.find((h) => h.source === "/(.*)");
      const docsRule = vercelConfig.headers.find(
        (h) => h.source === "/api/docs(.*)",
      );

      const headerMap = (
        rule: { headers: Array<{ key: string; value: string }> } | undefined,
      ) =>
        Object.fromEntries(
          (rule?.headers ?? []).map((h) => [h.key.toLowerCase(), h.value]),
        );

      const rootHeaders = headerMap(rootRule);
      const docsHeaders = headerMap(docsRule);

      expect(rootHeaders["content-security-policy"]).toBe(buildAppCsp());
      expect(rootHeaders["cross-origin-opener-policy"]).toBe(COOP_HEADER);
      expect(rootHeaders["strict-transport-security"]).toBe(HSTS_HEADER);
      expect(docsHeaders["content-security-policy"]).toBe(buildDocsCsp());
      expect(
        vercelConfig.rewrites.find((r) => r.source === "/(.*)")?.destination,
      ).toBe("/_shell.html");
    },
  );

  it("serves static assets with br/gzip compression, prerendered routes, _shell.html fallback, and delegates /api/*", async () => {
    const tempDist = mkdtempSync(join(tmpdir(), "mantou-dist-"));
    try {
      mkdirSync(join(tempDist, "assets"), { recursive: true });
      mkdirSync(join(tempDist, "about"), { recursive: true });
      const largeJs = "console.log('hello performance world');\n".repeat(120);
      writeFileSync(
        join(tempDist, "index.html"),
        '<!doctype html><html><body><div id="root" data-ssg-route="/">HOME</div></body></html>',
      );
      writeFileSync(
        join(tempDist, "_shell.html"),
        '<!doctype html><html><body><div id="root"></div></body></html>',
      );
      writeFileSync(
        join(tempDist, "about", "index.html"),
        '<!doctype html><html><body><div id="root" data-ssg-route="/about">ABOUT</div></body></html>',
      );
      writeFileSync(join(tempDist, "assets", "small.js"), "console.log('ok');");
      writeFileSync(join(tempDist, "assets", "bundle.js"), largeJs);

      const apiApp = createApp({
        env: parseEnv({ NODE_ENV: "test", RATE_LIMIT_MAX: "0" }),
      });
      const handler = createFullStackHandler(apiApp, tempDist);

      // Root serves prerendered index.html with CSP & COOP (and no HSTS on HTTP)
      const homeRes = await handler(new Request("http://localhost/"));
      expect(homeRes.status).toBe(200);
      expect(homeRes.headers.get("cache-control")).toBe("no-cache");
      expect(homeRes.headers.get("content-security-policy")).toBe(
        buildAppCsp(),
      );
      expect(homeRes.headers.get("cross-origin-opener-policy")).toBe(
        COOP_HEADER,
      );
      expect(homeRes.headers.get("strict-transport-security")).toBeNull();
      expect(await homeRes.text()).toContain("HOME");

      // HTTPS proxy requests receive HSTS
      const httpsHomeRes = await handler(
        new Request("http://localhost/", {
          headers: { "x-forwarded-proto": "https" },
        }),
      );
      expect(httpsHomeRes.headers.get("strict-transport-security")).toBe(
        HSTS_HEADER,
      );

      // Prerendered directory route resolves directly without redirect
      const aboutRes = await handler(new Request("http://localhost/about"));
      expect(aboutRes.status).toBe(200);
      expect(await aboutRes.text()).toContain("ABOUT");

      // Unknown dynamic/404 routes fall back to empty _shell.html
      const fallbackRes = await handler(
        new Request("http://localhost/unknown-route"),
      );
      expect(fallbackRes.status).toBe(200);
      const fallbackHtml = await fallbackRes.text();
      expect(fallbackHtml).toContain('<div id="root"></div>');
      expect(fallbackHtml).not.toContain("HOME");

      // Small asset stays uncompressed (< 1 KiB threshold) with immutable cache header
      const smallAssetRes = await handler(
        new Request("http://localhost/assets/small.js", {
          headers: { "accept-encoding": "gzip, br" },
        }),
      );
      expect(smallAssetRes.status).toBe(200);
      expect(smallAssetRes.headers.get("cache-control")).toContain("immutable");
      expect(smallAssetRes.headers.get("content-encoding")).toBeNull();

      // Large JS asset negotiates Brotli & Gzip and round-trips losslessly
      const brRes = await handler(
        new Request("http://localhost/assets/bundle.js", {
          headers: { "accept-encoding": "gzip, deflate, br" },
        }),
      );
      expect(brRes.status).toBe(200);
      expect(brRes.headers.get("content-encoding")).toBe("br");
      expect(
        brotliDecompressSync(
          new Uint8Array(await brRes.arrayBuffer()),
        ).toString("utf8"),
      ).toBe(largeJs);

      const gzipRes = await handler(
        new Request("http://localhost/assets/bundle.js", {
          headers: { "accept-encoding": "gzip" },
        }),
      );
      expect(gzipRes.status).toBe(200);
      expect(gzipRes.headers.get("content-encoding")).toBe("gzip");
      expect(
        gunzipSync(new Uint8Array(await gzipRes.arrayBuffer())).toString(
          "utf8",
        ),
      ).toBe(largeJs);

      // Missing asset returns 404 rather than HTML
      const missingAssetRes = await handler(
        new Request("http://localhost/assets/missing.js"),
      );
      expect(missingAssetRes.status).toBe(404);

      // Path traversal and encoded backslash / malformed paths are blocked
      expect(safeResolvePath(tempDist, "/../../etc/passwd")).toBeNull();
      expect(safeResolvePath(tempDist, "/%2e%2e/secret")).toBeNull();
      const traversalRes = await handler(
        new Request("http://localhost/assets/%5c..%5csecret"),
      );
      expect(traversalRes.status).toBe(403);

      // /api/* delegates directly to Elysia
      const apiRes = await handler(new Request("http://localhost/api/health"));
      expect(apiRes.status).toBe(200);
      expect((await apiRes.json()) as { status: string }).toMatchObject({
        status: "ok",
      });
    } finally {
      rmSync(tempDist, { recursive: true, force: true });
    }
  });
});
