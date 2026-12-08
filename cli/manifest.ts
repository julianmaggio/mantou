import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import {
  isDeployChoice,
  VERCEL_DEPLOY_FILES,
  type DeployChoice,
} from "./deploy.ts";
import { isStyleChoice, type StyleChoice } from "./styles.ts";
import { isTemplateChoice, type TemplateChoice } from "./templates.ts";

export const MANTOU_MANIFEST_FILE = "mantou.json";
export const DEFAULT_SOURCE = "github:julianmaggio/mantou";
export const DEFAULT_REF = "main";

export type DefaultThemeChoice = "system" | "light" | "dark";

export interface MantouManifest {
  schemaVersion: 1;
  source: string;
  ref: string;
  version: string;
  commit: string | null;
  updatedAt: string;
  template?: TemplateChoice;
  style?: StyleChoice;
  deploy?: DeployChoice;
  defaultTheme?: DefaultThemeChoice;
  ignore?: string[];
  managedFiles: Record<string, string>;
  managedScripts?: Record<string, string>;
}

const MANAGED_ROOT_FILES = new Set([
  "api/index.ts",
  "vercel.json",
  "vite.config.ts",
  "tsconfig.json",
  ".oxfmtrc.json",
  ".oxlintrc.json",
]);

const GENERATED_EXCLUDES = new Set(["core/client/routes.gen.d.ts"]);

const SKIPPED_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "dist-ssr",
  ".vercel",
]);

const TEXT_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".json",
  ".scss",
  ".css",
  ".html",
  ".svg",
  ".md",
  ".txt",
  ".yml",
  ".yaml",
  ".env",
  ".example",
  ".gitignore",
]);

export function normalizeRelPath(relPath: string): string {
  return relPath.replaceAll("\\", "/").replace(/^\.\//, "");
}

export function isManagedFile(
  relPath: string,
  deploy: DeployChoice = "vercel",
): boolean {
  const normalized = normalizeRelPath(relPath);
  if (GENERATED_EXCLUDES.has(normalized)) return false;
  if (deploy === "standalone" && VERCEL_DEPLOY_FILES.has(normalized)) {
    return false;
  }
  if (normalized.startsWith("core/")) return true;
  return MANAGED_ROOT_FILES.has(normalized);
}

function isLikelyTextFile(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".d.ts")) return true;
  const dot = lower.lastIndexOf(".");
  if (dot === -1) return false;
  return TEXT_EXTENSIONS.has(lower.slice(dot));
}

/**
 * Computes a deterministic cross-platform SHA-256 hash.
 * Text files normalize CRLF -> LF before hashing so Windows/Unix line-ending
 * differences never trigger false-positive update conflicts.
 */
export function hashContent(raw: Uint8Array, filePath: string): string {
  if (isLikelyTextFile(filePath)) {
    const normalized = Buffer.from(raw)
      .toString("utf8")
      .replaceAll("\r\n", "\n");
    return createHash("sha256").update(normalized, "utf8").digest("hex");
  }
  return createHash("sha256").update(raw).digest("hex");
}

export function hashFile(filePath: string): string {
  const raw = readFileSync(filePath);
  return hashContent(raw, filePath);
}

export function walkManagedFiles(
  rootDir: string,
  deploy: DeployChoice = "vercel",
): string[] {
  const results: string[] = [];

  function walk(dir: string) {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (SKIPPED_DIRS.has(entry.name)) continue;
        walk(join(dir, entry.name));
      } else if (entry.isFile()) {
        const rel = normalizeRelPath(relative(rootDir, join(dir, entry.name)));
        if (isManagedFile(rel, deploy)) {
          results.push(rel);
        }
      }
    }
  }

  walk(rootDir);
  return results.sort((a, b) => a.localeCompare(b));
}

export function computeManagedHashes(
  rootDir: string,
  deploy: DeployChoice = "vercel",
): Record<string, string> {
  const hashes: Record<string, string> = {};
  for (const rel of walkManagedFiles(rootDir, deploy)) {
    hashes[rel] = hashFile(join(rootDir, rel));
  }
  return hashes;
}

function isThemeChoice(value: unknown): value is DefaultThemeChoice {
  return value === "system" || value === "light" || value === "dark";
}

export function readManifest(projectDir: string): MantouManifest | null {
  const manifestPath = join(projectDir, MANTOU_MANIFEST_FILE);
  if (!existsSync(manifestPath)) return null;
  const raw = readFileSync(manifestPath, "utf8");
  const parsed = JSON.parse(raw) as Partial<MantouManifest>;
  if (
    parsed.schemaVersion !== 1 ||
    typeof parsed.source !== "string" ||
    typeof parsed.ref !== "string" ||
    typeof parsed.version !== "string" ||
    typeof parsed.managedFiles !== "object" ||
    parsed.managedFiles === null
  ) {
    throw new Error(
      `Invalid ${MANTOU_MANIFEST_FILE} in ${projectDir}. Expected schemaVersion 1.`,
    );
  }
  return {
    schemaVersion: 1,
    source: parsed.source,
    ref: parsed.ref,
    version: parsed.version,
    commit: typeof parsed.commit === "string" ? parsed.commit : null,
    updatedAt:
      typeof parsed.updatedAt === "string"
        ? parsed.updatedAt
        : new Date().toISOString(),
    ...(isTemplateChoice(parsed.template) ? { template: parsed.template } : {}),
    ...(isStyleChoice(parsed.style) ? { style: parsed.style } : {}),
    ...(isDeployChoice(parsed.deploy) ? { deploy: parsed.deploy } : {}),
    ...(isThemeChoice(parsed.defaultTheme)
      ? { defaultTheme: parsed.defaultTheme }
      : {}),
    ...(Array.isArray(parsed.ignore)
      ? {
          ignore: parsed.ignore.filter(
            (v): v is string => typeof v === "string",
          ),
        }
      : {}),
    managedFiles: parsed.managedFiles,
    ...(parsed.managedScripts && typeof parsed.managedScripts === "object"
      ? { managedScripts: parsed.managedScripts }
      : {}),
  };
}

export function writeManifest(
  projectDir: string,
  manifest: MantouManifest,
): void {
  const sortedFiles: Record<string, string> = {};
  for (const key of Object.keys(manifest.managedFiles).sort((a, b) =>
    a.localeCompare(b),
  )) {
    const val = manifest.managedFiles[key];
    if (val !== undefined) sortedFiles[key] = val;
  }

  const normalized: MantouManifest = {
    schemaVersion: 1,
    source: manifest.source,
    ref: manifest.ref,
    version: manifest.version,
    commit: manifest.commit,
    updatedAt: manifest.updatedAt,
    ...(manifest.template ? { template: manifest.template } : {}),
    ...(manifest.style ? { style: manifest.style } : {}),
    ...(manifest.deploy ? { deploy: manifest.deploy } : {}),
    ...(manifest.defaultTheme && manifest.defaultTheme !== "system"
      ? { defaultTheme: manifest.defaultTheme }
      : {}),
    ...(manifest.ignore && manifest.ignore.length > 0
      ? { ignore: [...new Set(manifest.ignore)].sort() }
      : {}),
    managedFiles: sortedFiles,
    ...(manifest.managedScripts &&
    Object.keys(manifest.managedScripts).length > 0
      ? { managedScripts: manifest.managedScripts }
      : {}),
  };

  writeFileSync(
    join(projectDir, MANTOU_MANIFEST_FILE),
    `${JSON.stringify(normalized, null, 2)}\n`,
    "utf8",
  );
}
