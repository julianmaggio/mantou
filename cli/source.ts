import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_REF, DEFAULT_SOURCE } from "./manifest.ts";

export interface ResolvedTemplateSource {
  templateDir: string;
  source: string;
  ref: string;
  version: string;
  commit: string | null;
  cleanup: () => void;
}

export interface GitHubSpec {
  owner: string;
  repo: string;
  cloneUrl: string;
  normalizedSource: string;
}

export interface ProcessResult {
  ok: boolean;
  exitCode: number;
  stdout: string;
  stderr: string;
}

export function getCliRootDir(): string {
  return resolve(fileURLToPath(new URL("..", import.meta.url)));
}

export function readPackageVersion(dir: string): string {
  const pkgPath = join(dir, "package.json");
  if (!existsSync(pkgPath)) return "0.0.0";
  try {
    const parsed = JSON.parse(readFileSync(pkgPath, "utf8")) as {
      version?: unknown;
    };
    return typeof parsed.version === "string" ? parsed.version : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

export function readTemplateVersion(dir: string): string {
  const pkgPath = join(dir, "package.json");
  if (!existsSync(pkgPath)) return "0.0.0";
  try {
    const parsed = JSON.parse(readFileSync(pkgPath, "utf8")) as {
      version?: unknown;
      mantou?: { templateVersion?: unknown };
    };
    if (typeof parsed.mantou?.templateVersion === "string") {
      return parsed.mantou.templateVersion;
    }
    return typeof parsed.version === "string" ? parsed.version : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

export function getCliVersion(): string {
  return readPackageVersion(getCliRootDir());
}

export function getTemplateVersion(): string {
  return readTemplateVersion(getCliRootDir());
}

/**
 * Runs a subprocess asynchronously without blocking the event loop so interactive
 * Clack spinners continue animating smoothly during `bun install` and `git clone`.
 */
export async function runProcess(
  cmd: string[],
  options: { cwd?: string; inheritOutput?: boolean } = {},
): Promise<ProcessResult> {
  if (options.inheritOutput) {
    const proc = Bun.spawn(cmd, {
      cwd: options.cwd,
      stdout: "inherit",
      stderr: "inherit",
    });
    const exitCode = await proc.exited;
    return { ok: exitCode === 0, exitCode, stdout: "", stderr: "" };
  }

  const proc = Bun.spawn(cmd, {
    cwd: options.cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdoutBuf, stderrBuf, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);

  return {
    ok: exitCode === 0,
    exitCode,
    stdout: stdoutBuf.trim(),
    stderr: stderrBuf.trim(),
  };
}

export async function readGitHeadCommit(dir: string): Promise<string | null> {
  if (!existsSync(join(dir, ".git"))) return null;
  const res = await runProcess(["git", "rev-parse", "HEAD"], { cwd: dir });
  return res.ok && res.stdout.length > 0 ? res.stdout : null;
}

export async function isGitRepo(dir: string): Promise<boolean> {
  const res = await runProcess(["git", "rev-parse", "--is-inside-work-tree"], {
    cwd: dir,
  });
  return res.ok && res.stdout === "true";
}

export async function getGitDirtyFiles(dir: string): Promise<string[]> {
  if (!(await isGitRepo(dir))) return [];
  const res = await runProcess(["git", "status", "--porcelain"], { cwd: dir });
  if (!res.ok || !res.stdout) return [];
  return res.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

export function parseGitHubSpec(source: string): GitHubSpec | null {
  const trimmed = source.trim();

  const ghPrefix =
    /^github:([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/i.exec(trimmed);
  if (ghPrefix?.[1] && ghPrefix[2]) {
    const owner = ghPrefix[1];
    const repo = ghPrefix[2];
    return {
      owner,
      repo,
      cloneUrl: `https://github.com/${owner}/${repo}.git`,
      normalizedSource: `github:${owner}/${repo}`,
    };
  }

  const httpsMatch =
    /^https?:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/i.exec(
      trimmed,
    );
  if (httpsMatch?.[1] && httpsMatch[2]) {
    const owner = httpsMatch[1];
    const repo = httpsMatch[2];
    return {
      owner,
      repo,
      cloneUrl: `https://github.com/${owner}/${repo}.git`,
      normalizedSource: `github:${owner}/${repo}`,
    };
  }

  return null;
}

function resolveLocalPath(source: string): string | null {
  if (source.startsWith("file://")) {
    return fileURLToPath(source);
  }
  const candidate = resolve(source);
  if (existsSync(candidate)) {
    return candidate;
  }
  return null;
}

async function downloadGitHubTarball(
  spec: GitHubSpec,
  ref: string,
  destDir: string,
): Promise<void> {
  const url = `https://codeload.github.com/${spec.owner}/${spec.repo}/tar.gz/${encodeURIComponent(ref)}`;
  const res = await fetch(url, {
    headers: { "User-Agent": "mantou-cli" },
  });
  if (!res.ok) {
    throw new Error(
      `Failed to download ${spec.normalizedSource}@${ref} (HTTP ${res.status}).`,
    );
  }

  const archivePath = join(destDir, "mantou.tar.gz");
  await Bun.write(archivePath, await res.arrayBuffer());

  const extract = await runProcess([
    "tar",
    "-xzf",
    archivePath,
    "-C",
    destDir,
    "--strip-components=1",
  ]);
  rmSync(archivePath, { force: true });

  if (!extract.ok) {
    throw new Error(
      `Failed to extract archive for ${spec.normalizedSource}@${ref}: ${extract.stderr}`,
    );
  }
}

export async function resolveTemplateSource(options: {
  source?: string;
  ref?: string;
  bundled?: boolean;
}): Promise<ResolvedTemplateSource> {
  const ref = options.ref?.trim() || DEFAULT_REF;

  if (options.bundled) {
    const cliRoot = getCliRootDir();
    const templateDir = join(cliRoot, "template");
    if (!existsSync(join(templateDir, "package.json"))) {
      throw new Error(`Bundled template directory not found at ${templateDir}`);
    }
    return {
      templateDir,
      source: options.source?.trim() || DEFAULT_SOURCE,
      ref,
      version: readTemplateVersion(cliRoot),
      commit: await readGitHeadCommit(cliRoot),
      cleanup: () => {},
    };
  }

  const rawSource = options.source?.trim() || DEFAULT_SOURCE;
  const localDir = resolveLocalPath(rawSource);
  if (localDir) {
    const nestedTemplate = join(localDir, "template");
    const isRepoRoot = existsSync(join(nestedTemplate, "package.json"));
    const templateDir = isRepoRoot ? nestedTemplate : localDir;
    if (!existsSync(join(templateDir, "package.json"))) {
      throw new Error(
        `Local source "${localDir}" does not contain a Mantou template (missing package.json).`,
      );
    }
    return {
      templateDir,
      source: rawSource,
      ref,
      version: isRepoRoot
        ? readTemplateVersion(localDir)
        : readPackageVersion(templateDir),
      commit: await readGitHeadCommit(localDir),
      cleanup: () => {},
    };
  }

  const ghSpec = parseGitHubSpec(rawSource);
  const cloneUrl = ghSpec ? ghSpec.cloneUrl : rawSource;
  const normalizedSource = ghSpec ? ghSpec.normalizedSource : rawSource;

  const tmpDir = mkdtempSync(join(tmpdir(), "mantou-upstream-"));
  const cleanup = () => rmSync(tmpDir, { recursive: true, force: true });

  try {
    let cloned = false;
    const directClone = await runProcess([
      "git",
      "clone",
      "--depth",
      "1",
      "--branch",
      ref,
      "--single-branch",
      cloneUrl,
      tmpDir,
    ]);

    if (directClone.ok) {
      cloned = true;
    } else {
      const initRes = await runProcess(["git", "init"], { cwd: tmpDir });
      if (initRes.ok) {
        const remoteRes = await runProcess(
          ["git", "remote", "add", "origin", cloneUrl],
          { cwd: tmpDir },
        );
        const fetchRes = remoteRes.ok
          ? await runProcess(["git", "fetch", "--depth", "1", "origin", ref], {
              cwd: tmpDir,
            })
          : remoteRes;
        const checkoutRes = fetchRes.ok
          ? await runProcess(["git", "checkout", "FETCH_HEAD"], { cwd: tmpDir })
          : fetchRes;
        if (checkoutRes.ok) {
          cloned = true;
        }
      }
    }

    if (!cloned) {
      if (ghSpec) {
        await downloadGitHubTarball(ghSpec, ref, tmpDir);
      } else {
        throw new Error(
          `Failed to clone ${cloneUrl} at ref "${ref}": ${directClone.stderr}`,
        );
      }
    }

    const templateDir = join(tmpDir, "template");
    if (!existsSync(join(templateDir, "package.json"))) {
      throw new Error(
        `Upstream source ${normalizedSource}@${ref} does not contain a template/ directory.`,
      );
    }

    return {
      templateDir,
      source: normalizedSource,
      ref,
      version: readTemplateVersion(tmpDir),
      commit: await readGitHeadCommit(tmpDir),
      cleanup,
    };
  } catch (err) {
    cleanup();
    throw err;
  }
}
