import { basename } from "node:path";

export type CliCommand =
  | "create"
  | "update"
  | "status"
  | "deploy"
  | "adopt"
  | "self-update"
  | "help"
  | "version";

export interface ParsedArgs {
  command: CliCommand;
  positionals: string[];
  flags: Record<string, string | boolean>;
}

const COMMAND_ALIASES: Record<string, CliCommand> = {
  create: "create",
  new: "create",
  init: "create",
  update: "update",
  upgrade: "update",
  sync: "update",
  status: "status",
  check: "status",
  deploy: "deploy",
  adopt: "adopt",
  "self-update": "self-update",
  "upgrade-cli": "self-update",
  "update-cli": "self-update",
  help: "help",
  version: "version",
};

const BOOLEAN_FLAGS = new Set([
  "help",
  "h",
  "version",
  "v",
  "yes",
  "y",
  "git",
  "no-git",
  "install",
  "no-install",
  "dry-run",
  "n",
  "force",
  "f",
  "bundled",
  "from-cli",
  "deps",
  "no-deps",
  "allow-dirty",
  "adopt",
  "offline",
  "json",
  "merge",
  "overwrite",
  "empty",
  "latest",
  "check",
]);

const SHORT_BOOLEAN_FLAGS: Record<string, string> = {
  h: "help",
  v: "version",
  y: "yes",
  n: "dry-run",
  f: "force",
};

const SHORT_VALUE_FLAGS: Record<string, string> = {
  t: "template",
  s: "style",
  d: "deploy",
};

export function parseCliArgs(
  argv: readonly string[],
  invokedAs = "mantou",
): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === undefined) continue;

    if (token === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }

    if (token.startsWith("--")) {
      const body = token.slice(2);
      const eqIndex = body.indexOf("=");
      if (eqIndex !== -1) {
        const key = body.slice(0, eqIndex);
        const value = body.slice(eqIndex + 1);
        flags[key] = value;
        continue;
      }

      if (body.startsWith("no-")) {
        const base = body.slice(3);
        flags[base] = false;
        continue;
      }

      if (BOOLEAN_FLAGS.has(body)) {
        flags[body] = true;
        continue;
      }

      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("-")) {
        flags[body] = next;
        i += 1;
      } else {
        flags[body] = true;
      }
      continue;
    }

    if (token.startsWith("-") && token.length > 1) {
      const shortBody = token.slice(1);
      if (shortBody.length === 1 && shortBody in SHORT_VALUE_FLAGS) {
        const key = SHORT_VALUE_FLAGS[shortBody] ?? shortBody;
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith("-")) {
          flags[key] = next;
          i += 1;
        } else {
          flags[key] = true;
        }
        continue;
      }

      for (const ch of shortBody) {
        const mapped = SHORT_BOOLEAN_FLAGS[ch] ?? ch;
        flags[mapped] = true;
      }
      continue;
    }

    positionals.push(token);
  }

  if (flags.help) {
    return { command: "help", positionals, flags };
  }
  if (flags.version && positionals.length === 0) {
    return { command: "version", positionals, flags };
  }

  const first = positionals[0];
  if (first && first in COMMAND_ALIASES) {
    return {
      command: COMMAND_ALIASES[first] ?? "help",
      positionals: positionals.slice(1),
      flags,
    };
  }

  const binName = basename(invokedAs).replace(/\.(?:cmd|exe|ps1|[jt]s)$/i, "");
  if (first !== undefined || binName === "create-mantou") {
    return { command: "create", positionals, flags };
  }

  return { command: "help", positionals, flags };
}

export function getStringFlag(
  flags: Record<string, string | boolean>,
  key: string,
): string | undefined {
  const val = flags[key];
  return typeof val === "string" ? val : undefined;
}

export function getBoolFlag(
  flags: Record<string, string | boolean>,
  key: string,
): boolean | undefined {
  const val = flags[key];
  if (typeof val === "boolean") return val;
  if (val === "true" || val === "1") return true;
  if (val === "false" || val === "0") return false;
  return undefined;
}

export function formatHelp(
  cliVersion: string,
  templateVersion: string = cliVersion,
): string {
  return `mantou cli v${cliVersion} (boilerplate v${templateVersion}) — Bun + ElysiaJS + Vite + React boilerplate CLI

Usage:
  mantou [dir] [options]            Create a new Mantou project (shorthand)
  mantou create [dir] [options]     Create a new Mantou project
  mantou update [options]           Sync managed framework files from upstream Mantou
  mantou status [options]           Check local managed files & upstream updates
  mantou deploy [vercel|standalone] Switch or add a deployment target
  mantou adopt [options]            Track an existing project with mantou.json
  mantou self-update [options]      Check for or install the latest global Mantou CLI
  mantou version [--json]           Print CLI and boilerplate versions
  mantou help                       Show this help message

Create options:
  -t, --template <default|minimal>  Project template preset (default: default)
  -s, --style <scss|css|tailwind>   Styling stack (default: scss)
  -d, --deploy <standalone|vercel>  Deployment target (default: standalone)
  --name <pkg>                      Package name (default: slugified dir name)
  --title <title>                   Site/app display name
  --description <text>              Site/app description
  --url <url>                       Production site URL (default: https://example.com)
  --theme <system|light|dark>       Default theme (default: system)
  --latest                          Fetch the latest boilerplate from GitHub instead of bundled
  --source <src>                    Upstream source recorded in mantou.json
  --ref <ref>                       Upstream branch/tag/commit (default: main)
  --no-git                          Skip git init
  --no-install                      Skip bun install
  --merge                           Keep existing files when target directory is not empty
  --overwrite, -f, --force          Overwrite conflicting files in a non-empty target directory
  --empty                           Clear target directory (preserving .git) before scaffolding
  -y, --yes                         Accept all defaults non-interactively

Update options:
  -n, --dry-run                     Preview changes without writing files
  -f, --force                       Overwrite locally modified managed files
  --source <src>                    Override upstream source (github:owner/repo or local path)
  --ref <ref>                       Override upstream branch, tag, or commit SHA
  --bundled                         Update from the template bundled inside this CLI
  --no-deps                         Skip syncing core dependencies and scripts in package.json
  --no-install                      Skip bun install after package.json changes
  --allow-dirty                     Allow updating with uncommitted git changes
  --adopt                           Create mantou.json if missing and sync
  -y, --yes                         Skip confirmation prompt

Self-update options:
  --check, -n, --dry-run            Check for CLI & boilerplate updates without installing
  -f, --force                       Reinstall globally even if up to date or locally linked
  --source <src>                    Override upstream source (default: github:julianmaggio/mantou)
  --ref <ref>                       Override upstream branch or tag (default: main)
  -y, --yes                         Skip confirmation prompt

Status options:
  --offline                         Only inspect local modifications (skip upstream fetch)
  --bundled                         Compare against the template bundled inside this CLI
  --source <src>                    Override upstream source
  --ref <ref>                       Override upstream branch/tag/commit
  --json                            Output machine-readable JSON

Environment:
  MANTOU_NO_UPDATE_CHECK=1          Disable automatic background CLI update notices

Examples:
  bunx github:julianmaggio/mantou my-app
  mantou create my-app --style tailwind --deploy vercel
  mantou create my-app --latest
  mantou deploy vercel
  mantou update --dry-run
  mantou self-update --check
  mantou status
`;
}
