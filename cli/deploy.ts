import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { getStringFlag, type ParsedArgs } from "./args.ts";
import {
  hashFile,
  MANTOU_MANIFEST_FILE,
  readManifest,
  writeManifest,
} from "./manifest.ts";
import {
  askSelect,
  createSpinner,
  isInteractive,
  isRichOutput,
  promptCancel,
  promptIntro,
  promptNote,
  promptOutro,
} from "./prompt.ts";
import { getCliVersion, resolveTemplateSource } from "./source.ts";
import { logError, logWarn, ui } from "./ui.ts";

export type DeployChoice = "vercel" | "standalone";

export interface DeployTargetProfile {
  id: DeployChoice;
  label: string;
  hint: string;
  files: readonly string[];
}

export const DEPLOY_TARGETS: Readonly<
  Record<DeployChoice, DeployTargetProfile>
> = {
  standalone: {
    id: "standalone",
    label: "Standalone Bun",
    hint: "Self-hosted Bun server (bun run build && bun run start) — no Vercel files",
    files: [],
  },
  vercel: {
    id: "vercel",
    label: "Vercel",
    hint: "Serverless adapter (api/index.ts + vercel.json) + local bun run start",
    files: ["api/index.ts", "vercel.json"],
  },
};

export const DEPLOY_CHOICES: readonly DeployChoice[] = ["standalone", "vercel"];

export const VERCEL_DEPLOY_FILES = new Set(["api/index.ts", "vercel.json"]);

export function isDeployChoice(
  value: string | undefined,
): value is DeployChoice {
  return value === "vercel" || value === "standalone";
}

export function detectProjectDeploy(projectDir: string): DeployChoice {
  if (
    existsSync(join(projectDir, "vercel.json")) ||
    existsSync(join(projectDir, "api", "index.ts"))
  ) {
    return "vercel";
  }
  return "standalone";
}

export function applyDeployTargetOnCreate(
  targetDir: string,
  deploy: DeployChoice,
): void {
  if (deploy === "vercel") {
    return;
  }

  for (const rel of VERCEL_DEPLOY_FILES) {
    const abs = join(targetDir, rel);
    if (existsSync(abs)) {
      rmSync(abs, { force: true });
    }
  }

  const apiDir = join(targetDir, "api");
  if (existsSync(apiDir) && readdirSync(apiDir).length === 0) {
    rmSync(apiDir, { recursive: true, force: true });
  }
}

export async function switchDeployTarget(options: {
  projectDir: string;
  target: DeployChoice;
  source?: string;
  ref?: string;
  bundled?: boolean;
  force?: boolean;
}): Promise<{
  previous: DeployChoice;
  next: DeployChoice;
  added: string[];
  removed: string[];
  skipped: string[];
}> {
  const projectDir = resolve(options.projectDir);
  const manifest = readManifest(projectDir);
  if (!manifest) {
    throw new Error(
      `No ${MANTOU_MANIFEST_FILE} found in ${projectDir}. Run \`mantou adopt\` first.`,
    );
  }

  const previous = manifest.deploy ?? detectProjectDeploy(projectDir);
  const next = options.target;
  const added: string[] = [];
  const removed: string[] = [];
  const skipped: string[] = [];
  const nextManagedFiles = { ...manifest.managedFiles };

  if (next === "vercel") {
    const resolved = await resolveTemplateSource({
      source: options.source ?? manifest.source,
      ref: options.ref ?? manifest.ref,
      bundled: options.bundled ?? !options.source,
    });
    try {
      for (const rel of DEPLOY_TARGETS.vercel.files) {
        const dest = join(projectDir, rel);
        const src = join(resolved.templateDir, rel);
        if (!existsSync(src)) continue;

        if (existsSync(dest) && !options.force) {
          const currentHash = hashFile(dest);
          const upstreamHash = hashFile(src);
          if (currentHash !== upstreamHash) {
            skipped.push(rel);
            continue;
          }
          nextManagedFiles[rel] = upstreamHash;
          continue;
        }

        mkdirSync(dirname(dest), { recursive: true });
        copyFileSync(src, dest);
        nextManagedFiles[rel] = hashFile(dest);
        added.push(rel);
      }
    } finally {
      resolved.cleanup();
    }
  } else {
    for (const rel of DEPLOY_TARGETS.vercel.files) {
      const dest = join(projectDir, rel);
      if (!existsSync(dest)) {
        delete nextManagedFiles[rel];
        continue;
      }

      const baseHash = manifest.managedFiles[rel];
      const currentHash = hashFile(dest);
      if (
        !options.force &&
        baseHash !== undefined &&
        currentHash !== baseHash
      ) {
        skipped.push(rel);
        continue;
      }

      rmSync(dest, { force: true });
      delete nextManagedFiles[rel];
      removed.push(rel);
    }

    const apiDir = join(projectDir, "api");
    if (existsSync(apiDir) && readdirSync(apiDir).length === 0) {
      rmSync(apiDir, { recursive: true, force: true });
    }
  }

  writeManifest(projectDir, {
    ...manifest,
    deploy: next,
    updatedAt: new Date().toISOString(),
    managedFiles: nextManagedFiles,
  });

  return { previous, next, added, removed, skipped };
}

export async function runDeployCommand(parsed: ParsedArgs): Promise<number> {
  const projectDir = resolve(process.cwd());
  const nonInteractive = Boolean(parsed.flags.yes) || !isInteractive();
  const force = Boolean(parsed.flags.force);

  const manifest = readManifest(projectDir);
  if (!manifest) {
    logError(
      `No ${MANTOU_MANIFEST_FILE} found in ${projectDir}. Run inside a Mantou project or run \`mantou adopt\` first.`,
    );
    return 1;
  }

  const currentDeploy = manifest.deploy ?? detectProjectDeploy(projectDir);
  const rawTarget = parsed.positionals[0];
  if (rawTarget !== undefined && !isDeployChoice(rawTarget)) {
    logError(
      `Invalid deployment target "${rawTarget}". Expected one of: ${DEPLOY_CHOICES.join(", ")}.`,
    );
    return 1;
  }

  promptIntro("mantou deploy", `v${getCliVersion()}`);

  const target: DeployChoice =
    rawTarget ??
    (nonInteractive
      ? currentDeploy
      : await askSelect(
          `Deployment target (currently ${currentDeploy})`,
          DEPLOY_CHOICES.map((id) => ({
            value: id,
            label: DEPLOY_TARGETS[id].label,
            hint: DEPLOY_TARGETS[id].hint,
          })),
          currentDeploy,
        ));

  const source = getStringFlag(parsed.flags, "source");
  const ref = getStringFlag(parsed.flags, "ref");
  const bundled = Boolean(parsed.flags.bundled || parsed.flags["from-cli"]);

  const spin = createSpinner();
  spin.start(`Configuring deployment target: ${DEPLOY_TARGETS[target].label}…`);

  try {
    const result = await switchDeployTarget({
      projectDir,
      target,
      source,
      ref,
      bundled: source ? bundled : true,
      force,
    });
    spin.stop(`Deployment target set to ${DEPLOY_TARGETS[target].label}`);

    const changeLines = [
      ...result.added.map((f) => `${ui.green("+ create  ")} ${f}`),
      ...result.removed.map((f) => `${ui.red("- remove  ")} ${f}`),
    ];
    if (changeLines.length > 0) {
      promptNote(changeLines.join("\n"), "Changes");
    }

    for (const f of result.skipped) {
      logWarn(`Skipped modified file ${f} (re-run with --force to apply).`);
    }

    if (
      result.added.length === 0 &&
      result.removed.length === 0 &&
      result.skipped.length === 0
    ) {
      promptOutro(`Already configured for ${DEPLOY_TARGETS[target].label}.`);
      return 0;
    }

    promptOutro(
      `Switched deployment target from ${result.previous} to ${ui.cyan(DEPLOY_TARGETS[result.next].label)}.`,
    );
    return 0;
  } catch (err) {
    spin.error("Failed to switch deployment target");
    logError(err instanceof Error ? err.message : String(err));
    if (isRichOutput()) promptCancel("Aborted.");
    return 1;
  }
}
