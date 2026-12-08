import { Elysia, t } from "elysia";

export const welcomeRoute = new Elysia({ name: "welcome-route" }).get(
  "/",
  ({ request }) => {
    const docsUrl = new URL("/api/docs", request.url).toString();
    const healthUrl = new URL("/api/health", request.url).toString();

    return {
      name: "Mantou API",
      message: "Backend API powered by ElysiaJS and Bun.",
      version: "1.0.0",
      docs: docsUrl,
      health: healthUrl,
    };
  },
  {
    response: {
      200: t.Object({
        name: t.String(),
        message: t.String(),
        version: t.String(),
        docs: t.String(),
        health: t.String(),
      }),
    },
    detail: {
      summary: "API Root",
      description: "Service metadata and links to API endpoints.",
      tags: ["General"],
    },
  },
);
