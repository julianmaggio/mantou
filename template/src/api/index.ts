import { Elysia } from "elysia";
import type { OpenApiMetadata } from "@core/server/plugins/openapi.js";
import { healthRoute } from "./routes/health.js";
import { welcomeRoute } from "./routes/welcome.js";

export const apiMeta: OpenApiMetadata = {
  title: "Mantou API",
  description: "Backend API powered by ElysiaJS and Bun.",
  version: "1.0.0",
};

export const apiRoutes = new Elysia().use(healthRoute).use(welcomeRoute);
