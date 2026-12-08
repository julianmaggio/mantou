import { Elysia } from "elysia";
import { cors } from "@elysiajs/cors";

export function createCorsPlugin(origins: readonly string[]) {
  if (origins.length === 0) {
    return new Elysia({ name: "cors-disabled" });
  }

  return cors({
    origin: [...origins],
    credentials: true,
  });
}
