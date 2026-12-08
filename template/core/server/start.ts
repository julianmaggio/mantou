import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { app } from "./app.js";
import { env } from "./env.js";
import { createFullStackHandler } from "./static.js";

const distDir = resolve(process.cwd(), "dist");
const hasFrontendBuild = existsSync(resolve(distDir, "index.html"));

const server = Bun.serve({
  port: env.PORT,
  fetch: hasFrontendBuild
    ? createFullStackHandler(app, distDir)
    : (request) => app.fetch(request),
});

console.log(
  `Server (${env.NODE_ENV}) listening on http://localhost:${server.port}`,
);
console.log(`  API:      http://localhost:${server.port}/api`);
if (hasFrontendBuild) {
  console.log(`  Frontend: http://localhost:${server.port}/ (serving dist/)`);
} else {
  console.log(
    `  Frontend: dist/ not found — serving API only (run "bun run build" for full-stack mode)`,
  );
}
if (env.ENABLE_API_DOCS) {
  console.log(`  Docs:     http://localhost:${server.port}/api/docs`);
}

function shutdown() {
  server.stop();
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
