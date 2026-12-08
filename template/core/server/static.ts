import { extname, resolve, sep } from "node:path";
import {
  brotliCompressSync,
  constants as zlibConstants,
  gzipSync,
} from "node:zlib";
import {
  BASE_SECURITY_HEADERS,
  buildAppCsp,
  HSTS_HEADER,
} from "../shared/csp.js";

const APP_CSP = buildAppCsp();
const MIN_COMPRESS_BYTES = 1024;
const MAX_COMPRESSED_CACHE_ENTRIES = 128;

const ASSET_EXTENSIONS = new Set([
  ".js",
  ".mjs",
  ".css",
  ".map",
  ".svg",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".ico",
  ".woff",
  ".woff2",
  ".ttf",
  ".json",
  ".xml",
  ".txt",
]);

const COMPRESSIBLE_EXTENSIONS = new Set([
  ".html",
  ".js",
  ".mjs",
  ".css",
  ".map",
  ".svg",
  ".json",
  ".xml",
  ".txt",
]);

export type SupportedEncoding = "br" | "gzip";

interface CompressedCacheEntry {
  mtimeMs: number;
  body: Uint8Array<ArrayBuffer>;
}

export function negotiateEncoding(
  acceptEncoding: string | null,
): SupportedEncoding | null {
  if (!acceptEncoding) return null;

  let brQ = 0;
  let gzipQ = 0;

  for (const part of acceptEncoding.split(",")) {
    const [rawName, ...params] = part.trim().split(";");
    const name = rawName?.trim().toLowerCase();
    if (name !== "br" && name !== "gzip") continue;

    let q = 1;
    for (const param of params) {
      const [key, val] = param.trim().split("=");
      if (key?.trim().toLowerCase() === "q" && val !== undefined) {
        const parsed = Number(val.trim());
        if (!Number.isNaN(parsed)) {
          q = Math.max(0, Math.min(1, parsed));
        }
      }
    }

    if (name === "br") brQ = Math.max(brQ, q);
    if (name === "gzip") gzipQ = Math.max(gzipQ, q);
  }

  if (brQ > 0 && brQ >= gzipQ) return "br";
  if (gzipQ > 0) return "gzip";
  return null;
}

export function safeResolvePath(
  rootDir: string,
  pathname: string,
): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }

  if (decoded.includes("\0") || decoded.includes("\\")) return null;
  if (decoded.split("/").includes("..")) return null;

  const trimmed = decoded.replace(/^\/+/, "");
  const resolvedRoot = resolve(rootDir);
  const candidate = resolve(resolvedRoot, trimmed);

  if (candidate !== resolvedRoot && !candidate.startsWith(resolvedRoot + sep)) {
    return null;
  }

  return candidate;
}

function buildSecurityHeaders(
  request: Request,
  url: URL,
  extra: Record<string, string> = {},
): Record<string, string> {
  const forwardedProto = request.headers
    .get("x-forwarded-proto")
    ?.split(",")[0]
    ?.trim()
    .toLowerCase();
  const isHttps = url.protocol === "https:" || forwardedProto === "https";

  return {
    ...BASE_SECURITY_HEADERS,
    "content-security-policy": APP_CSP,
    ...(isHttps ? { "strict-transport-security": HSTS_HEADER } : {}),
    ...extra,
  };
}

export interface FetchableApp {
  fetch(request: Request): Response | Promise<Response>;
}

export function createFullStackHandler(apiApp: FetchableApp, distDir: string) {
  const resolvedDist = resolve(distDir);
  const indexPath = resolve(resolvedDist, "index.html");
  const shellPath = resolve(resolvedDist, "_shell.html");
  const compressedCache = new Map<string, CompressedCacheEntry>();

  function getCachedCompression(
    cacheKey: string,
    mtimeMs: number,
  ): Uint8Array<ArrayBuffer> | null {
    const existing = compressedCache.get(cacheKey);
    if (!existing) return null;
    if (existing.mtimeMs !== mtimeMs) {
      compressedCache.delete(cacheKey);
      return null;
    }
    return existing.body;
  }

  function setCachedCompression(
    cacheKey: string,
    mtimeMs: number,
    body: Uint8Array<ArrayBuffer>,
  ): void {
    if (compressedCache.size >= MAX_COMPRESSED_CACHE_ENTRIES) {
      const oldestKey = compressedCache.keys().next().value;
      if (oldestKey !== undefined) {
        compressedCache.delete(oldestKey);
      }
    }
    compressedCache.set(cacheKey, { mtimeMs, body });
  }

  async function serveStaticFile(
    request: Request,
    url: URL,
    filePath: string,
    contentType: string,
    cacheControl: string,
  ): Promise<Response> {
    const file = Bun.file(filePath);
    const ext = extname(filePath).toLowerCase();
    const compressible = COMPRESSIBLE_EXTENSIONS.has(ext);
    const encoding = compressible
      ? negotiateEncoding(request.headers.get("accept-encoding"))
      : null;

    if (encoding && file.size >= MIN_COMPRESS_BYTES) {
      const mtimeMs = file.lastModified;
      const cacheKey = `${filePath}:${encoding}`;
      let compressed = getCachedCompression(cacheKey, mtimeMs);

      if (!compressed) {
        const raw = new Uint8Array(await file.arrayBuffer());
        const encoded =
          encoding === "br"
            ? brotliCompressSync(raw, {
                params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 6 },
              })
            : gzipSync(raw, { level: 6 });

        if (encoded.byteLength < raw.byteLength) {
          compressed = new Uint8Array(encoded);
          setCachedCompression(cacheKey, mtimeMs, compressed);
        }
      }

      if (compressed) {
        return new Response(request.method === "HEAD" ? null : compressed, {
          status: 200,
          headers: buildSecurityHeaders(request, url, {
            "content-type": contentType,
            "cache-control": cacheControl,
            "content-encoding": encoding,
            "content-length": String(compressed.byteLength),
            vary: "Accept-Encoding",
          }),
        });
      }
    }

    return new Response(request.method === "HEAD" ? null : file, {
      status: 200,
      headers: buildSecurityHeaders(request, url, {
        "content-type": contentType,
        "cache-control": cacheControl,
        ...(compressible ? { vary: "Accept-Encoding" } : {}),
      }),
    });
  }

  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);

    if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
      return apiApp.fetch(request);
    }

    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method Not Allowed", {
        status: 405,
        headers: buildSecurityHeaders(request, url, { allow: "GET, HEAD" }),
      });
    }

    const candidatePath = safeResolvePath(resolvedDist, url.pathname);
    if (!candidatePath) {
      return new Response("Forbidden", {
        status: 403,
        headers: buildSecurityHeaders(request, url),
      });
    }

    const requestedExt = extname(url.pathname).toLowerCase();

    if (url.pathname === "/") {
      const indexFile = Bun.file(indexPath);
      if (!(await indexFile.exists())) {
        return new Response(
          'Frontend build not found. Run "bun run build" first.',
          {
            status: 503,
            headers: buildSecurityHeaders(request, url),
          },
        );
      }

      return serveStaticFile(
        request,
        url,
        indexPath,
        "text/html; charset=utf-8",
        "no-cache",
      );
    }

    // 1. Concrete static file (assets, favicon, sitemap, robots, etc.)
    const file = Bun.file(candidatePath);
    if (await file.exists()) {
      const isHashedAsset = url.pathname.startsWith("/assets/");
      return serveStaticFile(
        request,
        url,
        candidatePath,
        file.type,
        isHashedAsset
          ? "public, max-age=31536000, immutable"
          : "public, max-age=3600",
      );
    }

    // 2. Missing static asset files should 404 instead of returning HTML
    if (ASSET_EXTENSIONS.has(requestedExt)) {
      return new Response("Not Found", {
        status: 404,
        headers: buildSecurityHeaders(request, url),
      });
    }

    // 3. Prerendered static directory route (e.g. /about -> dist/about/index.html)
    const dirIndexPath = resolve(candidatePath, "index.html");
    if (
      dirIndexPath.startsWith(resolvedDist + sep) &&
      (await Bun.file(dirIndexPath).exists())
    ) {
      return serveStaticFile(
        request,
        url,
        dirIndexPath,
        "text/html; charset=utf-8",
        "no-cache",
      );
    }

    // 4. Clean SPA shell fallback for dynamic routes and client-side 404s
    const fallbackPath = (await Bun.file(shellPath).exists())
      ? shellPath
      : indexPath;
    if (!(await Bun.file(fallbackPath).exists())) {
      return new Response(
        'Frontend build not found. Run "bun run build" first.',
        {
          status: 503,
          headers: buildSecurityHeaders(request, url),
        },
      );
    }

    return serveStaticFile(
      request,
      url,
      fallbackPath,
      "text/html; charset=utf-8",
      "no-cache",
    );
  };
}
