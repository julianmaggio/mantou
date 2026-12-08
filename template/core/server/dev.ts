import { app } from "./app.js";
import { env } from "./env.js";

app.listen(env.PORT);

console.log(`Elysia API listening on http://localhost:${env.PORT}/api`);
if (env.ENABLE_API_DOCS) {
  console.log(
    `OpenAPI docs available at http://localhost:${env.PORT}/api/docs`,
  );
}

function shutdown() {
  app.stop();
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
