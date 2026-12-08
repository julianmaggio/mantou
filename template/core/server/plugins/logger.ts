import { Elysia } from "elysia";
import type { NodeEnv } from "../env.js";

export interface LoggerPluginOptions {
  nodeEnv: NodeEnv;
  enabled?: boolean;
  sink?: (line: string) => void;
}

interface RequestTracking {
  id: string;
  startMs: number;
  logged: boolean;
}

const REQUEST_ID_RE = /^[A-Za-z0-9._-]{1,128}$/;

function resolveRequestId(request: Request): string {
  const incoming = request.headers.get("x-request-id")?.trim();
  if (incoming && REQUEST_ID_RE.test(incoming)) {
    return incoming;
  }
  return crypto.randomUUID();
}

function resolveStatusCode(
  setStatus: number | string | undefined,
  responseValue: unknown,
): number {
  if (responseValue instanceof Response) {
    return responseValue.status;
  }
  if (
    typeof responseValue === "object" &&
    responseValue !== null &&
    "code" in responseValue &&
    typeof (responseValue as { code?: unknown }).code === "number"
  ) {
    return (responseValue as { code: number }).code;
  }
  return typeof setStatus === "number" ? setStatus : 200;
}

function resolveErrorStatus(
  code: string | number,
  setStatus: number | string | undefined,
): number {
  if (typeof setStatus === "number" && setStatus >= 400) return setStatus;
  switch (code) {
    case "NOT_FOUND":
      return 404;
    case "VALIDATION":
      return 422;
    case "PARSE":
    case "INVALID_COOKIE_SIGNATURE":
    case "INVALID_FILE_TYPE":
      return 400;
    default:
      return 500;
  }
}

export function createLoggerPlugin(options: LoggerPluginOptions) {
  const tracking = new WeakMap<Request, RequestTracking>();
  const shouldLog = options.enabled ?? options.nodeEnv !== "test";
  const sink = options.sink ?? ((line: string) => console.log(line));
  const isProduction = options.nodeEnv === "production";

  function emitLog(request: Request, status: number, headerRequestId: unknown) {
    if (!shouldLog) return;

    const meta = tracking.get(request);
    if (meta?.logged) return;
    if (meta) meta.logged = true;

    const requestId = meta?.id ?? String(headerRequestId ?? "");
    const durationMs = meta
      ? Number((performance.now() - meta.startMs).toFixed(2))
      : 0;
    const url = new URL(request.url);

    if (isProduction) {
      sink(
        JSON.stringify({
          level: status >= 500 ? "error" : status >= 400 ? "warn" : "info",
          requestId,
          method: request.method,
          path: url.pathname,
          status,
          durationMs,
          timestamp: new Date().toISOString(),
        }),
      );
      return;
    }

    sink(
      `[api] ${request.method} ${url.pathname} ${status} ${durationMs}ms (${requestId.slice(0, 8)})`,
    );
  }

  return new Elysia({ name: "request-logger" })
    .onRequest(({ request, set }) => {
      const id = resolveRequestId(request);
      set.headers["x-request-id"] = id;
      tracking.set(request, { id, startMs: performance.now(), logged: false });
    })
    .onAfterHandle({ as: "global" }, ({ request, set, responseValue }) => {
      emitLog(
        request,
        resolveStatusCode(set.status, responseValue),
        set.headers["x-request-id"],
      );
    })
    .onError({ as: "global" }, ({ request, code, set }) => {
      emitLog(
        request,
        resolveErrorStatus(code, set.status),
        set.headers["x-request-id"],
      );
    });
}
