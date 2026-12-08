import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { getStringFlag, type CliCommand, type ParsedArgs } from "./args.ts";
import { DEFAULT_REF, DEFAULT_SOURCE } from "./manifest.ts";
import {
  askConfirm,
  createSpinner,
  isInteractive,
  isRichOutput,
  promptCancel,
  promptIntro,
  promptNote,
  promptOutro,
} from "./prompt.ts";
import {
  getCliRootDir,
  getCliVersion,
  getTemplateVersion,
  parseGitHubSpec,
  readPackageVersion,
  readTemplateVersion,
  runProcess,
} from "./source.ts";
import { logError, logWarn, ui } from "./ui.ts";

export type InstallMode = "local-dev" | "bunx" | "global";

export interface RemoteVersionInfo {
  cliVersion: string;
  templateVersion: string;
  source: string;
  ref: string;
}

export interface UpdateCacheEntry extends RemoteVersionInfo {
  checkedAt: number;
}

export interface AvailableUpdates {
  currentCli: string;
  currentTemplate: string;
  latestCli: string;
  latestTemplate: string;
  cliOutdated: boolean;
  templateOutdated: boolean;
  source: string;
  ref: string;
}

const UPDATE_CHECK_TTL_MS = 24 * 60 * 60 * 1000;

interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string | null;
}

function parseSemver(raw: string): ParsedSemver | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/.exec(
    raw.trim(),
  );
  if (!match?.[1] || !match[2] || !match[3]) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ?? null,
  };
}

/**
 * Compares two semver strings. Returns >0 if a > b, <0 if a < b, 0 if equal.
 */
export function compareVersions(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return 0;

  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  if (pa.patch !== pb.patch) return pa.patch - pb.patch;

  if (pa.prerelease === pb.prerelease) return 0;
  if (pa.prerelease === null) return 1;
  if (pb.prerelease === null) return -1;
  return pa.prerelease.localeCompare(pb.prerelease);
}

export function isNewerVersion(candidate: string, current: string): boolean {
  return compareVersions(candidate, current) > 0;
}

export function detectInstallMode(
  cliRootDir: string = getCliRootDir(),
): InstallMode {
  const normalized = resolve(cliRootDir).replaceAll("\\", "/");
  if (existsSync(join(cliRootDir, ".git"))) {
    return "local-dev";
  }
  if (
    normalized.includes("/bunx-") ||
    normalized.includes("/.bun/install/cache/")
  ) {
    return "bunx";
  }
  return "global";
}

export function getUpdateCachePath(): string {
  const override = process.env.MANTOU_CACHE_DIR?.trim();
  if (override) {
    return join(resolve(override), "update-check.json");
  }
  if (process.platform === "win32" && process.env.LOCALAPPDATA) {
    return join(process.env.LOCALAPPDATA, "mantou", "update-check.json");
  }
  const base = process.env.XDG_CACHE_HOME?.trim() || join(homedir(), ".cache");
  return join(base, "mantou", "update-check.json");
}

export function readUpdateCache(
  cachePath: string = getUpdateCachePath(),
): UpdateCacheEntry | null {
  if (!existsSync(cachePath)) return null;
  try {
    const parsed = JSON.parse(
      readFileSync(cachePath, "utf8"),
    ) as Partial<UpdateCacheEntry>;
    if (
      typeof parsed.checkedAt !== "number" ||
      typeof parsed.cliVersion !== "string" ||
      typeof parsed.templateVersion !== "string" ||
      typeof parsed.source !== "string" ||
      typeof parsed.ref !== "string"
    ) {
      return null;
    }
    return parsed as UpdateCacheEntry;
  } catch {
    return null;
  }
}

export function writeUpdateCache(
  entry: UpdateCacheEntry,
  cachePath: string = getUpdateCachePath(),
): void {
  try {
    mkdirSync(dirname(cachePath), { recursive: true });
    writeFileSync(cachePath, `${JSON.stringify(entry, null, 2)}\n`, "utf8");
  } catch {
    // Cache writes are best-effort and must never break CLI execution.
  }
}

export async function fetchLatestRemoteVersions(
  options: {
    source?: string;
    ref?: string;
    timeoutMs?: number;
  } = {},
): Promise<RemoteVersionInfo | null> {
  const source = options.source?.trim() || DEFAULT_SOURCE;
  const ref = options.ref?.trim() || DEFAULT_REF;

  // Support local filesystem paths directly (useful for local testing and offline checks)
  const localCandidate = resolve(source);
  if (existsSync(join(localCandidate, "package.json"))) {
    return {
      cliVersion: readPackageVersion(localCandidate),
      templateVersion: readTemplateVersion(localCandidate),
      source,
      ref,
    };
  }

  const ghSpec = parseGitHubSpec(source);
  if (!ghSpec) return null;

  const url = `https://raw.githubusercontent.com/${ghSpec.owner}/${ghSpec.repo}/${encodeURIComponent(ref)}/package.json`;

  try {
    const res = await fetch(url, {
      headers: { "User-Agent": "mantou-cli" },
      signal: AbortSignal.timeout(options.timeoutMs ?? 1500),
    });
    if (!res.ok) return null;

    const parsed = (await res.json()) as {
      version?: unknown;
      mantou?: { templateVersion?: unknown };
    };
    const cliVersion =
      typeof parsed.version === "string" ? parsed.version : null;
    if (!cliVersion) return null;

    const templateVersion =
      typeof parsed.mantou?.templateVersion === "string"
        ? parsed.mantou.templateVersion
        : cliVersion;

    return {
      cliVersion,
      templateVersion,
      source: ghSpec.normalizedSource,
      ref,
    };
  } catch {
    return null;
  }
}

export function shouldCheckForUpdates(
  command: CliCommand,
  flags: Record<string, string | boolean>,
): boolean {
  const disabled = process.env.MANTOU_NO_UPDATE_CHECK?.trim().toLowerCase();
  if (disabled === "1" || disabled === "true") return false;
  if (process.env.CI) return false;
  if (!isRichOutput()) return false;
  if (flags.json || flags.offline) return false;
  if (command === "version" || command === "self-update") return false;
  return true;
}

export async function checkForAvailableUpdates(
  options: {
    source?: string;
    ref?: string;
    cachePath?: string;
    now?: number;
    forceRefresh?: boolean;
    timeoutMs?: number;
    currentCli?: string;
    currentTemplate?: string;
  } = {},
): Promise<AvailableUpdates | null> {
  const source = options.source?.trim() || DEFAULT_SOURCE;
  const ref = options.ref?.trim() || DEFAULT_REF;
  const cachePath = options.cachePath ?? getUpdateCachePath();
  const now = options.now ?? Date.now();
  const currentCli = options.currentCli ?? getCliVersion();
  const currentTemplate = options.currentTemplate ?? getTemplateVersion();

  let remote: RemoteVersionInfo | null = null;
  const cached = options.forceRefresh ? null : readUpdateCache(cachePath);
  if (
    cached &&
    cached.source === source &&
    cached.ref === ref &&
    now - cached.checkedAt < UPDATE_CHECK_TTL_MS
  ) {
    remote = cached;
  } else {
    remote = await fetchLatestRemoteVersions({
      source,
      ref,
      timeoutMs: options.timeoutMs ?? 1500,
    });
    if (remote) {
      writeUpdateCache({ ...remote, checkedAt: now }, cachePath);
    }
  }

  if (!remote) return null;

  const cliOutdated = isNewerVersion(remote.cliVersion, currentCli);
  const templateOutdated = isNewerVersion(
    remote.templateVersion,
    currentTemplate,
  );

  if (!cliOutdated && !templateOutdated) return null;

  return {
    currentCli,
    currentTemplate,
    latestCli: remote.cliVersion,
    latestTemplate: remote.templateVersion,
    cliOutdated,
    templateOutdated,
    source: remote.source,
    ref: remote.ref,
  };
}

export function formatUpdateNotice(
  updates: AvailableUpdates,
  installMode: InstallMode = detectInstallMode(),
): string {
  const lines: string[] = [];
  if (updates.cliOutdated) {
    const cmd =
      installMode === "local-dev"
        ? "git pull"
        : installMode === "bunx"
          ? `bunx ${updates.source} <command>`
          : "mantou self-update";
    lines.push(
      `CLI:         ${ui.dim(`v${updates.currentCli}`)} -> ${ui.green(`v${updates.latestCli}`)}  ${ui.dim(`(run ${ui.cyan(cmd)})`)}`,
    );
  }
  if (updates.templateOutdated) {
    lines.push(
      `Boilerplate: ${ui.dim(`v${updates.currentTemplate}`)} -> ${ui.green(`v${updates.latestTemplate}`)}  ${ui.dim(`(use ${ui.cyan("mantou create --latest")} or ${ui.cyan("mantou update")})`)}`,
    );
  }
  return lines.join("\n");
}

function buildBunInstallSpec(source: string, ref: string): string {
  const ghSpec = parseGitHubSpec(source);
  if (ghSpec) {
    return ref === DEFAULT_REF
      ? ghSpec.normalizedSource
      : `${ghSpec.normalizedSource}#${ref}`;
  }
  return source;
}

export async function runSelfUpdateCommand(
  parsed: ParsedArgs,
): Promise<number> {
  const checkOnly = Boolean(parsed.flags.check || parsed.flags["dry-run"]);
  const force = Boolean(parsed.flags.force);
  const nonInteractive = Boolean(parsed.flags.yes) || !isInteractive();
  const source = getStringFlag(parsed.flags, "source") ?? DEFAULT_SOURCE;
  const ref = getStringFlag(parsed.flags, "ref") ?? DEFAULT_REF;

  const currentCli = getCliVersion();
  const currentTemplate = getTemplateVersion();
  const cliRoot = getCliRootDir();
  const installMode = detectInstallMode(cliRoot);

  promptIntro(
    "mantou self-update",
    `cli v${currentCli} · boilerplate v${currentTemplate}`,
  );

  const spin = createSpinner();
  spin.start(
    `Checking latest Mantou release at ${ui.cyan(`${source}@${ref}`)}…`,
  );

  const remote = await fetchLatestRemoteVersions({
    source,
    ref,
    timeoutMs: 8000,
  });

  if (!remote) {
    spin.error("Could not fetch latest Mantou version");
    logError(
      `Unable to read package.json from ${source}@${ref}. Check your network connection or verify the repository is published.`,
    );
    if (isRichOutput()) promptCancel("Aborted.");
    return 1;
  }

  writeUpdateCache({ ...remote, checkedAt: Date.now() });
  spin.stop(
    `Latest release: cli v${remote.cliVersion}, boilerplate v${remote.templateVersion}`,
  );

  const cliOutdated = isNewerVersion(remote.cliVersion, currentCli);
  const templateOutdated = isNewerVersion(
    remote.templateVersion,
    currentTemplate,
  );

  const formatRow = (
    label: string,
    cur: string,
    latest: string,
    outdated: boolean,
  ) =>
    `${label} ${ui.dim(`v${cur}`)} -> ${outdated ? ui.green(`v${latest}`) : ui.dim(`v${latest} (up to date)`)}`;

  promptNote(
    [
      formatRow("CLI:        ", currentCli, remote.cliVersion, cliOutdated),
      formatRow(
        "Boilerplate:",
        currentTemplate,
        remote.templateVersion,
        templateOutdated,
      ),
      `Install:     ${installMode} ${ui.dim(`(${cliRoot})`)}`,
    ].join("\n"),
    "Versions",
  );

  if (checkOnly) {
    if (cliOutdated || templateOutdated) {
      promptOutro(
        `Update available. Run ${ui.cyan("mantou self-update")} to upgrade.`,
      );
    } else {
      promptOutro("Already on the latest Mantou CLI and boilerplate.");
    }
    return 0;
  }

  if (!cliOutdated && !templateOutdated && !force) {
    promptOutro(
      "Already on the latest Mantou CLI and boilerplate. Pass --force to reinstall anyway.",
    );
    return 0;
  }

  const installSpec = buildBunInstallSpec(remote.source, remote.ref);

  if (installMode === "local-dev" && !force) {
    logWarn(
      `Running from a local git clone (${cliRoot}). Pull updates directly with \`git pull\` inside that repo, or pass --force to install globally.`,
    );
    promptOutro("No global install modified.");
    return 0;
  }

  if (installMode === "bunx" && !force) {
    logWarn(
      `Running ephemerally via bunx. Re-run with \`bunx ${installSpec}\`, or install globally with \`bun add -g ${installSpec}\`.`,
    );
    promptOutro("No global install modified.");
    return 0;
  }

  if (!nonInteractive) {
    const proceed = await askConfirm(
      `Run \`bun add -g ${installSpec}\` to update the global Mantou CLI?`,
      true,
    );
    if (!proceed) {
      promptCancel("Self-update cancelled.");
      return 0;
    }
  }

  const installSpin = createSpinner();
  installSpin.start(`Installing ${ui.cyan(installSpec)} globally with bun…`);
  const res = await runProcess(["bun", "add", "-g", installSpec]);
  if (!res.ok) {
    installSpin.error("Global install failed");
    if (res.stderr) logError(res.stderr);
    logWarn(`Try running \`bun add -g ${installSpec}\` manually.`);
    if (isRichOutput()) promptCancel("Aborted.");
    return 1;
  }

  installSpin.stop(
    `Updated global Mantou CLI to v${remote.cliVersion} (boilerplate v${remote.templateVersion})`,
  );
  promptOutro(
    `Mantou CLI updated! Inside existing projects, run ${ui.cyan("mantou update")} to sync boilerplate changes.`,
  );
  return 0;
}
