import { treaty } from "@elysiajs/eden";
import type { App } from "@core/server/app";

const apiOrigin =
  typeof window !== "undefined"
    ? window.location.origin
    : "http://localhost:3000";

export const api = treaty<App>(apiOrigin);
