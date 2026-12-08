import { Elysia, t } from "elysia";

export const healthRoute = new Elysia({ name: "health-route" }).get(
  "/health",
  () => ({
    status: "ok" as const,
    timestamp: new Date().toISOString(),
  }),
  {
    response: {
      200: t.Object({
        status: t.Literal("ok"),
        timestamp: t.String(),
      }),
    },
    detail: {
      summary: "Health Check",
      description: "Returns service liveness status and current UTC timestamp.",
      tags: ["System"],
    },
  },
);
