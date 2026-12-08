import { env } from "../server/env.js";

const CYAN = "\x1b[36m";
const MAGENTA = "\x1b[35m";
const DIM = "\x1b[2m";
const RESET = "\x1b[0m";

const apiUrl = `http://localhost:${env.PORT}`;

function pipeWithPrefix(
  stream: ReadableStream<Uint8Array> | null,
  prefix: string,
  target: NodeJS.WriteStream,
) {
  if (!stream) return;
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  void (async () => {
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          if (line.length > 0) {
            target.write(`${prefix} ${line}\n`);
          }
        }
      }
      if (buffer.length > 0) {
        target.write(`${prefix} ${buffer}\n`);
      }
    } catch {
      // Stream closed during shutdown.
    }
  })();
}

console.log(
  `${DIM}Starting dev environment (API_URL synced to ${apiUrl})${RESET}`,
);

const apiProc = Bun.spawn(["bun", "--watch", "core/server/dev.ts"], {
  env: { ...process.env, PORT: String(env.PORT) },
  stdout: "pipe",
  stderr: "pipe",
});

const webProc = Bun.spawn(["bunx", "vite"], {
  env: { ...process.env, API_URL: apiUrl },
  stdout: "pipe",
  stderr: "pipe",
});

pipeWithPrefix(apiProc.stdout, `${CYAN}[api]${RESET}`, process.stdout);
pipeWithPrefix(apiProc.stderr, `${CYAN}[api]${RESET}`, process.stderr);
pipeWithPrefix(webProc.stdout, `${MAGENTA}[web]${RESET}`, process.stdout);
pipeWithPrefix(webProc.stderr, `${MAGENTA}[web]${RESET}`, process.stderr);

let shuttingDown = false;

function shutdown(exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  apiProc.kill();
  webProc.kill();
  process.exit(exitCode);
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

void Promise.race([apiProc.exited, webProc.exited]).then((code) => {
  shutdown(code === 0 ? 0 : 1);
});
