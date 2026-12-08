import { Elysia } from "elysia";
import { apiMeta, apiRoutes } from "../../src/api/index.js";
import { env as defaultEnv, type ServerEnv } from "./env.js";
import { createCorsPlugin } from "./plugins/cors.js";
import { createErrorHandler } from "./plugins/error-handler.js";
import { createLoggerPlugin } from "./plugins/logger.js";
import {
  createOpenApiPlugin,
  type OpenApiMetadata,
} from "./plugins/openapi.js";
import {
  createRateLimitPlugin,
  type RateLimitStore,
} from "./plugins/rate-limit.js";
import { securityHeadersPlugin } from "./plugins/security-headers.js";

export interface CreateAppOptions {
  env?: ServerEnv;
  apiMeta?: OpenApiMetadata;
  rateLimitStore?: RateLimitStore;
  enableLogging?: boolean;
  logSink?: (line: string) => void;
}

export function createApp(options: CreateAppOptions = {}) {
  const runtimeEnv = options.env ?? defaultEnv;
  const isProduction = runtimeEnv.NODE_ENV === "production";

  return new Elysia()
    .use(securityHeadersPlugin)
    .use(
      createLoggerPlugin({
        nodeEnv: runtimeEnv.NODE_ENV,
        enabled: options.enableLogging,
        sink: options.logSink,
      }),
    )
    .use(createCorsPlugin(runtimeEnv.CORS_ORIGINS))
    .use(createErrorHandler(isProduction))
    .group("/api", (group) =>
      group
        .use(
          createRateLimitPlugin({
            max: runtimeEnv.RATE_LIMIT_MAX,
            windowMs: runtimeEnv.RATE_LIMIT_WINDOW_MS,
            store: options.rateLimitStore,
          }),
        )
        .use(
          createOpenApiPlugin(
            runtimeEnv.ENABLE_API_DOCS,
            options.apiMeta ?? apiMeta,
          ),
        )
        .use(apiRoutes),
    );
}

export const app = createApp();

export default app;
export type App = typeof app;
