import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { getBoolFlag, getStringFlag, type ParsedArgs } from "./args.ts";
import {
  applyDeployTargetOnCreate,
  DEPLOY_CHOICES,
  DEPLOY_TARGETS,
  isDeployChoice,
  type DeployChoice,
} from "./deploy.ts";
import {
  DEFAULT_REF,
  DEFAULT_SOURCE,
  hashFile,
  isManagedFile,
  MANTOU_MANIFEST_FILE,
  normalizeRelPath,
  writeManifest,
} from "./manifest.ts";
import {
  askConfirm,
  askSelect,
  askText,
  createSpinner,
  isInteractive,
  isRichOutput,
  promptCancel,
  promptIntro,
  promptNote,
  promptOutro,
} from "./prompt.ts";
import {
  getCliVersion,
  resolveTemplateSource,
  runProcess,
  type ResolvedTemplateSource,
} from "./source.ts";
import {
  applyStyleToPackageJson,
  isStyleChoice,
  STYLE_CHOICES,
  STYLE_PROFILES,
  type StyleChoice,
} from "./styles.ts";
import {
  applyTemplateAndStyle,
  isTemplateChoice,
  TEMPLATE_CHOICES,
  TEMPLATE_PRESETS,
  type TemplateChoice,
} from "./templates.ts";
import { logError, logInfo, logSuccess, logWarn, ui } from "./ui.ts";

export type ThemeChoice = "system" | "light" | "dark";
export type ConflictPolicy = "abort" | "merge" | "overwrite" | "empty";

export interface TargetDirInspection {
  exists: boolean;
  isFile: boolean;
  isEmpty: boolean;
  hasGit: boolean;
  entries: string[];
  isFreshRepo: boolean;
}

export interface CreateProjectOptions {
  targetDir: string;
  packageName: string;
  title: string;
  description: string;
  url: string;
  defaultTheme: ThemeChoice;
  template?: TemplateChoice;
  style?: StyleChoice;
  deploy?: DeployChoice;
  conflictPolicy?: ConflictPolicy;
  source?: string;
  ref?: string;
  bundled?: boolean;
  initGit: boolean;
  installDeps: boolean;
}

const IGNORED_TEMPLATE_ENTRIES = new Set([
  ".git",
  "node_modules",
  "dist",
  "dist-ssr",
  "bun.lock",
  ".vercel",
  ".env",
  ".env.local",
]);

const IGNORED_EXISTING_ENTRIES = new Set([".git", ".DS_Store", "Thumbs.db"]);

const FRESH_REPO_FILES = new Set([
  "readme.md",
  "readme",
  "license",
  "license.md",
  "license.txt",
  ".gitignore",
  ".gitattributes",
  ".editorconfig",
  ".github",
]);

const RENAME_ON_COPY: Record<string, string> = {
  _gitignore: ".gitignore",
};

export function slugifyPackageName(input: string): string {
  const cleaned = input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[._-]+|[._-]+$/g, "");
  return cleaned || "mantou-app";
}

export function titleFromSlug(slug: string): string {
  return slug
    .split(/[-_.\s]+/)
    .filter(Boolean)
    .map((word) => (word[0]?.toUpperCase() ?? "") + word.slice(1))
    .join(" ");
}

export function inspectTargetDir(targetDir: string): TargetDirInspection {
  const abs = resolve(targetDir);
  if (!existsSync(abs)) {
    return {
      exists: false,
      isFile: false,
      isEmpty: true,
      hasGit: false,
      entries: [],
      isFreshRepo: false,
    };
  }

  if (!statSync(abs).isDirectory()) {
    return {
      exists: true,
      isFile: true,
      isEmpty: false,
      hasGit: false,
      entries: [],
      isFreshRepo: false,
    };
  }

  const rawEntries = readdirSync(abs);
  const hasGit = rawEntries.includes(".git");
  const entries = rawEntries
    .filter((name) => !IGNORED_EXISTING_ENTRIES.has(name))
    .sort((a, b) => a.localeCompare(b));
  const isEmpty = entries.length === 0;
  const isFreshRepo =
    !isEmpty &&
    entries.every((name) => FRESH_REPO_FILES.has(name.toLowerCase()));

  return { exists: true, isFile: false, isEmpty, hasGit, entries, isFreshRepo };
}

function formatEntryPreview(entries: readonly string[], limit = 6): string {
  if (entries.length <= limit) return entries.join(", ");
  const shown = entries.slice(0, limit).join(", ");
  return `${shown}, and ${entries.length - limit} more`;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function normalizeUrl(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return "https://example.com";
  const withScheme = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : `https://${trimmed}`;
  try {
    return new URL(withScheme).toString().replace(/\/$/, "");
  } catch {
    return "https://example.com";
  }
}

function copyTemplateDirectory(srcDir: string, destDir: string): void {
  mkdirSync(destDir, { recursive: true });

  for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
    if (IGNORED_TEMPLATE_ENTRIES.has(entry.name)) continue;

    const destName = RENAME_ON_COPY[entry.name] ?? entry.name;
    const srcPath = join(srcDir, entry.name);
    const destPath = join(destDir, destName);

    if (entry.isDirectory()) {
      copyTemplateDirectory(srcPath, destPath);
    } else if (entry.isFile()) {
      copyFileSync(srcPath, destPath);
    }
  }
}

function walkFilesRelative(rootDir: string): string[] {
  const results: string[] = [];

  function walk(dir: string) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        results.push(normalizeRelPath(relative(rootDir, full)));
      }
    }
  }

  walk(rootDir);
  return results.sort((a, b) => a.localeCompare(b));
}

function emptyDirectoryPreservingGit(dir: string): void {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir)) {
    if (entry === ".git") continue;
    rmSync(join(dir, entry), { recursive: true, force: true });
  }
}

function renderProjectReadme(options: {
  title: string;
  description: string;
  packageName: string;
  style: StyleChoice;
  deploy: DeployChoice;
}): string {
  const styleLabel = STYLE_PROFILES[options.style].label;
  const deployLabel = DEPLOY_TARGETS[options.deploy].label;

  return `# ${options.title}

${options.description}

Built on [Mantou](https://github.com/julianmaggio/mantou) (Bun + ElysiaJS + Vite + React + ${styleLabel}, deploy target: ${deployLabel}).

## Local Development

\`\`\`bash
cp .env.example .env
bun install
bun dev
\`\`\`

- **Frontend:** \`http://localhost:5173\`
- **API:** \`http://localhost:3000/api\`
- **Health:** \`http://localhost:3000/api/health\`
- **OpenAPI Docs:** \`http://localhost:3000/api/docs\`

## Scripts

- \`bun dev\` — Start Elysia API and Vite frontend together with synced port proxy
- \`bun run start\` — Start full-stack production server (serves \`dist/\` + \`/api/*\`)
- \`bun run build\` — Type-check (\`tsc -b\`) and build production bundle with SSG prerendering
- \`bun run check\` — Run \`typecheck\`, \`lint\`, \`format:check\`, and \`test\`
- \`bun run mantou:status\` — Check framework files against upstream Mantou
- \`bun run mantou:update\` — Pull \`core/\` framework updates from upstream Mantou

## Architecture

Daily work for \`${options.packageName}\` lives in \`src/\`; framework plumbing lives in \`core/\` and stays synced via \`mantou update\`. Switch deployment targets anytime with \`mantou deploy <standalone|vercel>\`.
`;
}

export async function scaffoldProject(options: CreateProjectOptions): Promise<{
  targetDir: string;
  version: string;
  commit: string | null;
  template: TemplateChoice;
  style: StyleChoice;
  deploy: DeployChoice;
  preservedFiles: string[];
  overwrittenFiles: string[];
}> {
  const targetDir = resolve(options.targetDir);
  const template: TemplateChoice = options.template ?? "default";
  const style: StyleChoice = options.style ?? "scss";
  const deploy: DeployChoice = options.deploy ?? "standalone";
  const conflictPolicy: ConflictPolicy = options.conflictPolicy ?? "abort";

  const inspection = inspectTargetDir(targetDir);
  if (inspection.isFile) {
    throw new Error(
      `Target path "${targetDir}" already exists and is a file, not a directory.`,
    );
  }
  if (!inspection.isEmpty && conflictPolicy === "abort") {
    throw new Error(
      `Target directory "${targetDir}" is not empty (${formatEntryPreview(inspection.entries)}). Pass --merge to keep existing files, --overwrite to replace conflicting files, or --empty to clear it (preserving .git).`,
    );
  }

  let resolved: ResolvedTemplateSource;
  if (options.bundled ?? !options.source) {
    resolved = await resolveTemplateSource({
      bundled: true,
      source: options.source ?? DEFAULT_SOURCE,
      ref: options.ref ?? DEFAULT_REF,
    });
  } else {
    resolved = await resolveTemplateSource({
      source: options.source,
      ref: options.ref ?? DEFAULT_REF,
    });
  }

  // Stage into a temp directory first so failed runs never leave partial files
  // and `merge` mode is strictly non-destructive by construction.
  const stagingDir = mkdtempSync(join(tmpdir(), "mantou-stage-"));

  try {
    copyTemplateDirectory(resolved.templateDir, stagingDir);

    // 1. Personalize package.json & apply style dependencies
    const pkgPath = join(stagingDir, "package.json");
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
      name: string;
      scripts?: Record<string, string>;
      devDependencies?: Record<string, string>;
      [key: string]: unknown;
    };
    pkg.name = options.packageName;
    applyStyleToPackageJson(pkg, style);
    const managedScripts: Record<string, string> = {};
    if (pkg.scripts) {
      for (const [k, v] of Object.entries(pkg.scripts)) {
        if (!k.startsWith("mantou:")) {
          managedScripts[k] = v;
        }
      }
    }
    writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, "utf8");

    // 2. Apply template preset + styling stack + deploy target
    applyTemplateAndStyle(stagingDir, template, style, {
      title: options.title,
      description: options.description,
      url: options.url,
      defaultTheme: options.defaultTheme,
    });
    applyDeployTargetOnCreate(stagingDir, deploy);

    // 3. Personalize index.html
    const indexHtmlPath = join(stagingDir, "index.html");
    const indexHtml = readFileSync(indexHtmlPath, "utf8").replace(
      /<title>[\s\S]*?<\/title>/,
      `<title>${escapeHtml(options.title)}</title>`,
    );
    writeFileSync(indexHtmlPath, indexHtml, "utf8");

    // 4. Personalize public/robots.txt
    const robotsPath = join(stagingDir, "public", "robots.txt");
    if (existsSync(robotsPath)) {
      const robots = readFileSync(robotsPath, "utf8").replace(
        /^Sitemap:.*$/m,
        `Sitemap: ${options.url}/sitemap.xml`,
      );
      writeFileSync(robotsPath, robots, "utf8");
    }

    // 5. Personalize .env.example
    const envExamplePath = join(stagingDir, ".env.example");
    if (existsSync(envExamplePath)) {
      const envExample = readFileSync(envExamplePath, "utf8").replace(
        /^# SITE_URL=.*$/m,
        `# SITE_URL=${options.url}`,
      );
      writeFileSync(envExamplePath, envExample, "utf8");
    }

    // 6. Personalize README.md
    writeFileSync(
      join(stagingDir, "README.md"),
      renderProjectReadme({
        title: options.title,
        description: options.description,
        packageName: options.packageName,
        style,
        deploy,
      }),
      "utf8",
    );

    // 7. Transfer staged files into targetDir according to conflictPolicy
    if (!inspection.isEmpty && conflictPolicy === "empty") {
      emptyDirectoryPreservingGit(targetDir);
    }
    mkdirSync(targetDir, { recursive: true });

    const stagedFiles = walkFilesRelative(stagingDir);
    const preservedFiles: string[] = [];
    const overwrittenFiles: string[] = [];
    const managedFiles: Record<string, string> = {};

    for (const rel of stagedFiles) {
      const srcPath = join(stagingDir, rel);
      const destPath = join(targetDir, rel);
      const alreadyExists = existsSync(destPath);

      if (alreadyExists && conflictPolicy === "merge") {
        preservedFiles.push(rel);
        continue;
      }

      if (alreadyExists) {
        overwrittenFiles.push(rel);
      }

      mkdirSync(dirname(destPath), { recursive: true });
      copyFileSync(srcPath, destPath);

      if (isManagedFile(rel, deploy)) {
        managedFiles[rel] = hashFile(destPath);
      }
    }

    // 8. Write mantou.json tracking manifest (respecting merge if one already existed)
    const manifestDest = join(targetDir, MANTOU_MANIFEST_FILE);
    if (!(existsSync(manifestDest) && conflictPolicy === "merge")) {
      writeManifest(targetDir, {
        schemaVersion: 1,
        source: options.source ?? DEFAULT_SOURCE,
        ref: options.ref ?? DEFAULT_REF,
        version: resolved.version,
        commit: resolved.commit,
        updatedAt: new Date().toISOString(),
        template,
        style,
        deploy,
        ...(options.defaultTheme !== "system"
          ? { defaultTheme: options.defaultTheme }
          : {}),
        managedFiles,
        managedScripts,
      });
    } else {
      preservedFiles.push(MANTOU_MANIFEST_FILE);
    }

    if (options.initGit && !existsSync(join(targetDir, ".git"))) {
      const gitRes = await runProcess(["git", "init"], { cwd: targetDir });
      if (!gitRes.ok) {
        logWarn(`Could not initialize git repository: ${gitRes.stderr}`);
      }
    }

    if (options.installDeps) {
      const installRes = await runProcess(["bun", "install"], {
        cwd: targetDir,
        inheritOutput: !isInteractive(),
      });
      if (!installRes.ok) {
        logWarn(
          `bun install failed (${installRes.stderr || `exit ${installRes.exitCode}`}). Run \`bun install\` manually inside the project.`,
        );
      }
    }

    return {
      targetDir,
      version: resolved.version,
      commit: resolved.commit,
      template,
      style,
      deploy,
      preservedFiles,
      overwrittenFiles,
    };
  } finally {
    rmSync(stagingDir, { recursive: true, force: true });
    resolved.cleanup();
  }
}

export async function runCreateCommand(parsed: ParsedArgs): Promise<number> {
  const nonInteractive = Boolean(parsed.flags.yes) || !isInteractive();

  const rawTemplate = getStringFlag(parsed.flags, "template");
  if (rawTemplate !== undefined && !isTemplateChoice(rawTemplate)) {
    logError(
      `Invalid --template "${rawTemplate}". Expected one of: ${TEMPLATE_CHOICES.join(", ")}.`,
    );
    return 1;
  }

  const rawStyle = getStringFlag(parsed.flags, "style");
  if (rawStyle !== undefined && !isStyleChoice(rawStyle)) {
    logError(
      `Invalid --style "${rawStyle}". Expected one of: ${STYLE_CHOICES.join(", ")}.`,
    );
    return 1;
  }

  const rawDeploy = getStringFlag(parsed.flags, "deploy");
  if (rawDeploy !== undefined && !isDeployChoice(rawDeploy)) {
    logError(
      `Invalid --deploy "${rawDeploy}". Expected one of: ${DEPLOY_CHOICES.join(", ")}.`,
    );
    return 1;
  }

  const rawTheme = getStringFlag(parsed.flags, "theme");
  const validThemes: readonly ThemeChoice[] = ["system", "light", "dark"];
  if (
    rawTheme !== undefined &&
    !validThemes.includes(rawTheme as ThemeChoice)
  ) {
    logError(
      `Invalid --theme "${rawTheme}". Expected one of: ${validThemes.join(", ")}.`,
    );
    return 1;
  }

  const mergeFlag = Boolean(parsed.flags.merge);
  const overwriteFlag = Boolean(parsed.flags.overwrite || parsed.flags.force);
  const emptyFlag = Boolean(parsed.flags.empty);
  const policyFlagsCount =
    Number(mergeFlag) + Number(overwriteFlag) + Number(emptyFlag);
  if (policyFlagsCount > 1) {
    logError("Choose only one of --merge, --overwrite/--force, or --empty.");
    return 1;
  }

  promptIntro("mantou", `v${getCliVersion()}`);

  let rawDir = parsed.positionals[0];
  if (!rawDir) {
    rawDir = nonInteractive
      ? "my-mantou-app"
      : await askText("Project directory", "my-mantou-app", {
          placeholder: "my-mantou-app (or . for current directory)",
        });
  }

  // Inspect target directory before asking remaining questions so we never waste
  // the user's time if they decide to cancel on a non-empty folder.
  const targetAbs = resolve(rawDir);
  const inspection = inspectTargetDir(targetAbs);
  if (inspection.isFile) {
    logError(
      `Target path "${rawDir}" already exists and is a file, not a directory.`,
    );
    if (isRichOutput()) promptCancel("Aborted — no files were changed.");
    return 1;
  }
  let conflictPolicy: ConflictPolicy = mergeFlag
    ? "merge"
    : overwriteFlag
      ? "overwrite"
      : emptyFlag
        ? "empty"
        : "abort";

  if (!inspection.isEmpty && conflictPolicy === "abort") {
    const preview = formatEntryPreview(inspection.entries);
    if (nonInteractive) {
      logError(
        `Target directory "${rawDir}" is not empty (${preview}). Re-run with --merge, --overwrite, or --empty.`,
      );
      if (isRichOutput()) promptCancel("Aborted — no files were changed.");
      return 1;
    }

    const repoHint = inspection.isFreshRepo
      ? " Looks like a fresh repository."
      : "";
    logWarn(
      `Directory "${rawDir}" is not empty (${inspection.entries.length} item${inspection.entries.length === 1 ? "" : "s"}: ${preview}).${repoHint}`,
    );

    const choice = await askSelect<ConflictPolicy | "cancel">(
      "How should Mantou handle existing files?",
      [
        {
          value: "merge",
          label: "Keep existing files (merge safely)",
          hint: "Only write missing Mantou files; preserve existing files like README.md",
        },
        {
          value: "overwrite",
          label: "Overwrite conflicting files",
          hint: "Replace matching Mantou files while keeping unrelated files",
        },
        {
          value: "empty",
          label: "Clear existing files and start fresh",
          hint: inspection.hasGit
            ? "Deletes existing files in this directory (preserves .git/)"
            : "Deletes existing files in this directory before scaffolding",
        },
        {
          value: "cancel",
          label: "Cancel",
          hint: "Exit without modifying anything",
        },
      ],
      "merge",
    );

    if (choice === "cancel") {
      promptCancel("Cancelled — no files were changed.");
      return 130;
    }

    if (choice === "empty" && !inspection.isFreshRepo) {
      const confirmed = await askConfirm(
        `Delete ${inspection.entries.length} existing item(s) in "${rawDir}"${inspection.hasGit ? " (keeping .git/)" : ""}?`,
        false,
      );
      if (!confirmed) {
        promptCancel("Cancelled — no files were changed.");
        return 130;
      }
    }

    conflictPolicy = choice;
  }

  const defaultSlug = slugifyPackageName(basename(targetAbs));
  const packageName = slugifyPackageName(
    getStringFlag(parsed.flags, "name") ?? defaultSlug,
  );

  const defaultTitle = titleFromSlug(packageName);
  const title =
    getStringFlag(parsed.flags, "title") ??
    (nonInteractive
      ? defaultTitle
      : await askText("Site / app title", defaultTitle));

  const template: TemplateChoice =
    rawTemplate ??
    (nonInteractive
      ? "default"
      : await askSelect(
          "Template",
          TEMPLATE_CHOICES.map((id) => ({
            value: id,
            label: TEMPLATE_PRESETS[id].label,
            hint: TEMPLATE_PRESETS[id].hint,
          })),
          "default",
        ));

  const style: StyleChoice =
    rawStyle ??
    (nonInteractive
      ? "scss"
      : await askSelect(
          "Styling",
          STYLE_CHOICES.map((id) => ({
            value: id,
            label: STYLE_PROFILES[id].label,
            hint: STYLE_PROFILES[id].hint,
          })),
          "scss",
        ));

  const deploy: DeployChoice =
    rawDeploy ??
    (nonInteractive
      ? "standalone"
      : await askSelect(
          "Deployment target",
          DEPLOY_CHOICES.map((id) => ({
            value: id,
            label: DEPLOY_TARGETS[id].label,
            hint: DEPLOY_TARGETS[id].hint,
          })),
          "standalone",
        ));

  const defaultTheme: ThemeChoice =
    (rawTheme as ThemeChoice | undefined) ??
    (nonInteractive
      ? "system"
      : await askSelect(
          "Default theme",
          [
            { value: "system", label: "System", hint: "Follow OS preference" },
            { value: "light", label: "Light" },
            { value: "dark", label: "Dark" },
          ],
          "system",
        ));

  const defaultDesc = `${title} — built with Bun, ElysiaJS, Vite, and React.`;
  const description =
    getStringFlag(parsed.flags, "description") ??
    (nonInteractive ? defaultDesc : await askText("Description", defaultDesc));

  const rawUrl =
    getStringFlag(parsed.flags, "url") ??
    (nonInteractive
      ? "https://example.com"
      : await askText("Production URL", "https://example.com"));
  const url = normalizeUrl(rawUrl);

  const gitFlag = getBoolFlag(parsed.flags, "git");
  const initGit = inspection.hasGit
    ? false
    : (gitFlag ??
      (nonInteractive
        ? true
        : await askConfirm("Initialize git repository?", true)));

  const installFlag = getBoolFlag(parsed.flags, "install");
  const installDeps =
    installFlag ??
    (nonInteractive
      ? true
      : await askConfirm("Install dependencies with bun?", true));

  const source = getStringFlag(parsed.flags, "source");
  const ref = getStringFlag(parsed.flags, "ref");
  const latest = Boolean(parsed.flags.latest);
  const bundled = Boolean(parsed.flags.bundled || parsed.flags["from-cli"]);

  const scaffoldSpin = createSpinner();
  scaffoldSpin.start(
    `Scaffolding ${ui.bold(title)} (${TEMPLATE_PRESETS[template].label}, ${STYLE_PROFILES[style].label}, ${DEPLOY_TARGETS[deploy].label})…`,
  );

  let result: Awaited<ReturnType<typeof scaffoldProject>>;
  try {
    result = await scaffoldProject({
      targetDir: rawDir,
      packageName,
      title,
      description,
      url,
      defaultTheme,
      template,
      style,
      deploy,
      conflictPolicy,
      source,
      ref,
      bundled: latest ? false : source ? bundled : true,
      initGit,
      installDeps: false,
    });

    scaffoldSpin.stop(
      `Scaffolded ${ui.bold(packageName)} (boilerplate v${result.version}, ${STYLE_PROFILES[result.style].label}, ${DEPLOY_TARGETS[result.deploy].label})`,
    );
  } catch (err) {
    scaffoldSpin.error("Scaffolding failed");
    logError(err instanceof Error ? err.message : String(err));
    if (isRichOutput()) promptCancel("Aborted.");
    return 1;
  }

  if (result.preservedFiles.length > 0) {
    logInfo(
      `Preserved ${result.preservedFiles.length} existing file(s): ${formatEntryPreview(result.preservedFiles)}`,
    );
  }
  if (result.overwrittenFiles.length > 0) {
    logWarn(
      `Overwrote ${result.overwrittenFiles.length} existing file(s): ${formatEntryPreview(result.overwrittenFiles)}`,
    );
  }

  let installedOk = false;
  if (installDeps) {
    const installSpin = createSpinner();
    installSpin.start("Installing dependencies with bun…");
    const installRes = await runProcess(["bun", "install"], {
      cwd: result.targetDir,
    });
    if (installRes.ok) {
      installSpin.stop("Dependencies installed");
      installedOk = true;
    } else {
      installSpin.error("bun install failed");
      if (installRes.stderr) {
        logWarn(installRes.stderr);
      }
      logWarn("Run `bun install` manually inside the project directory.");
    }
  }

  const isCurrentDir = resolve(rawDir) === resolve(process.cwd());
  const nextStepsLines = [
    ...(!isCurrentDir ? [`cd ${rawDir}`] : []),
    "cp .env.example .env",
    ...(!installedOk ? ["bun install"] : []),
    "bun dev",
  ];

  if (nonInteractive) {
    logSuccess(
      `Created ${ui.bold(packageName)} (${result.template}/${result.style}/${result.deploy}) at ${ui.cyan(result.targetDir)}`,
    );
  }

  promptNote(nextStepsLines.map((l) => ui.cyan(l)).join("\n"), "Next steps");
  promptOutro(
    `Ready! Run ${ui.cyan("mantou update")} to sync core/ or ${ui.cyan("mantou deploy")} to switch targets anytime.`,
  );

  return 0;
}
