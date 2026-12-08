import { openapi } from "@elysia/openapi";

export interface OpenApiMetadata {
  title: string;
  description: string;
  version: string;
  scalarVersion?: string;
}

export const DEFAULT_SCALAR_VERSION = "1.84.0";

export function createOpenApiPlugin(enabled: boolean, meta: OpenApiMetadata) {
  return openapi({
    enabled,
    path: "/docs",
    documentation: {
      info: {
        title: meta.title,
        description: meta.description,
        version: meta.version,
      },
      servers: [
        {
          url: "/api",
          description: "Default API Server",
        },
      ],
    },
    scalar: {
      url: "/api/docs/json",
      version: meta.scalarVersion ?? DEFAULT_SCALAR_VERSION,
    },
  });
}
