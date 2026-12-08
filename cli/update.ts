import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { getBoolFlag, getStringFlag, type ParsedArgs } from "./args.ts";
import {
  DEPLOY_TARGETS,
  detectProjectDeploy,
  type DeployChoice,
} from "./deploy.ts";
import {
  DEFAULT_REF,
  DEFAULT_SOURCE,
  hashContent,
  hashFile,
  MANTOU_MANIFEST_FILE,
  readManifest,
  walkManagedFiles,
  writeManifest,
  type DefaultThemeChoice,
  type MantouManifest,
} from "./manifest.ts";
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
  getCliVersion,
  getGitDirtyFiles,
  resolveTemplateSource,
  runProcess,
  type ResolvedTemplateSource,
} from "./source.ts";
import {
  detectProjectStyle,
  renderViteConfigForStyle,
  STYLE_MANAGED_DEV_DEPS,
  STYLE_PROFILES,
  type StyleChoice,
} from "./styles.ts";
import { logError, logWarn, ui } from "./ui.ts";

export type FileActionKind =
  | "create"
  | "update"
  | "remove"
  | "conflict-modified"
  | "conflict-remove"
  | "conflict-deleted"
  | "kept-local"
  | "untracked-local"
  | "ignored"
  | "unchanged";

export interface PlannedFileAction {
  path: string;
  action: FileActionKind;
  baseHash?: string;
  localHash: string | null;
  upstreamHash: string | null;
}

export interface PlannedPackageChange {
  section: "dependencies" | "devDependencies" | "scripts";
  name: string;
  kind: "add" | "update" | "conflict";
  prev?: string;
  next: string;
}

export interface UpdatePlan {
  style: StyleChoice;
  deploy: DeployChoice;
  defaultTheme: DefaultThemeChoice;
  files: PlannedFileAction[];
  packageChanges: PlannedPackageChange[];
  hasMutations: boolean;
  conflicts: PlannedFileAction[];
  scriptConflicts: PlannedPackageChange[];
}

interface PackageJsonShape {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  scripts?: Record<string, string>;
  [key: string]: unknown;
}

function readPackageJson(dir: string): PackageJsonShape {
  return JSON.parse(
    readFileSync(join(dir, "package.json"), "utf8"),
  ) as PackageJsonShape;
}

function resolveProjectStyle(
  projectDir: string,
  manifest: MantouManifest | null,
): StyleChoice {
  if (manifest?.style) return manifest.style;
  if (existsSync(join(projectDir, "package.json"))) {
    return detectProjectStyle(readPackageJson(projectDir));
  }
  return "scss";
}

function resolveProjectDeploy(
  projectDir: string,
  manifest: MantouManifest | null,
): DeployChoice {
  if (manifest?.deploy) return manifest.deploy;
  return detectProjectDeploy(projectDir);
}

function getManagedOverrideContent(
  relPath: string,
  style: StyleChoice,
  defaultTheme: DefaultThemeChoice,
): string | null {
  if (
    relPath === "vite.config.ts" &&
    (style === "tailwind" || defaultTheme !== "system")
  ) {
    return renderViteConfigForStyle(style, defaultTheme);
  }
  return null;
}

export function planPackageSync(
  projectDir: string,
  upstreamTemplateDir: string,
  manifest: MantouManifest | null,
  force: boolean,
  style: StyleChoice,
): PlannedPackageChange[] {
  if (
    !existsSync(join(projectDir, "package.json")) ||
    !existsSync(join(upstreamTemplateDir, "package.json"))
  ) {
    return [];
  }

  const localPkg = readPackageJson(projectDir);
  const upstreamPkg = readPackageJson(upstreamTemplateDir);
  const changes: PlannedPackageChange[] = [];

  // Runtime dependencies
  const upstreamDeps = upstreamPkg.dependencies ?? {};
  const localDeps = localPkg.dependencies ?? {};
  for (const [name, next] of Object.entries(upstreamDeps)) {
    const prev = localDeps[name];
    if (prev === undefined) {
      changes.push({ section: "dependencies", name, kind: "add", next });
    } else if (prev !== next) {
      changes.push({
        section: "dependencies",
        name,
        kind: "update",
        prev,
        next,
      });
    }
  }

  // Dev dependencies (swap style-specific packages according to the project's style)
  const expectedDevDeps: Record<string, string> = {};
  for (const [name, version] of Object.entries(
    upstreamPkg.devDependencies ?? {},
  )) {
    if (!STYLE_MANAGED_DEV_DEPS.has(name)) {
      expectedDevDeps[name] = version;
    }
  }
  for (const [name, version] of Object.entries(
    STYLE_PROFILES[style].devDependencies,
  )) {
    expectedDevDeps[name] = version;
  }

  const localDevDeps = localPkg.devDependencies ?? {};
  for (const [name, next] of Object.entries(expectedDevDeps)) {
    const prev = localDevDeps[name];
    if (prev === undefined) {
      changes.push({ section: "devDependencies", name, kind: "add", next });
    } else if (prev !== next) {
      changes.push({
        section: "devDependencies",
        name,
        kind: "update",
        prev,
        next,
      });
    }
  }

  // Scripts
  const upstreamScripts = upstreamPkg.scripts ?? {};
  const localScripts = localPkg.scripts ?? {};
  const baselineScripts = manifest?.managedScripts ?? {};

  for (const [name, next] of Object.entries(upstreamScripts)) {
    const prev = localScripts[name];
    if (prev === undefined) {
      changes.push({ section: "scripts", name, kind: "add", next });
    } else if (prev !== next) {
      if (name.startsWith("mantou:")) continue;
      const baseline = baselineScripts[name];
      if (force || (baseline !== undefined && baseline === prev)) {
        changes.push({ section: "scripts", name, kind: "update", prev, next });
      } else {
        changes.push({
          section: "scripts",
          name,
          kind: "conflict",
          prev,
          next,
        });
      }
    }
  }

  return changes;
}

export function planUpdate(options: {
  projectDir: string;
  upstreamTemplateDir: string;
  manifest: MantouManifest | null;
  force: boolean;
  syncDeps: boolean;
}): UpdatePlan {
  const { projectDir, upstreamTemplateDir, manifest, force, syncDeps } =
    options;
  const style = resolveProjectStyle(projectDir, manifest);
  const deploy = resolveProjectDeploy(projectDir, manifest);
  const defaultTheme: DefaultThemeChoice = manifest?.defaultTheme ?? "system";
  const ignored = new Set(manifest?.ignore ?? []);

  const upstreamFiles = walkManagedFiles(upstreamTemplateDir, deploy);
  const localFiles = walkManagedFiles(projectDir, deploy);
  const trackedFiles = Object.keys(manifest?.managedFiles ?? {});

  const allPaths = [
    ...new Set([...upstreamFiles, ...localFiles, ...trackedFiles]),
  ].sort((a, b) => a.localeCompare(b));

  const files: PlannedFileAction[] = [];

  for (const rel of allPaths) {
    const baseHash = manifest?.managedFiles[rel];
    const localPath = join(projectDir, rel);
    const upstreamPath = join(upstreamTemplateDir, rel);
    const localHash = existsSync(localPath) ? hashFile(localPath) : null;

    const managedOverride = getManagedOverrideContent(rel, style, defaultTheme);
    const upstreamHash =
      managedOverride !== null
        ? hashContent(new TextEncoder().encode(managedOverride), rel)
        : upstreamFiles.includes(rel) && existsSync(upstreamPath)
          ? hashFile(upstreamPath)
          : null;

    if (ignored.has(rel)) {
      files.push({
        path: rel,
        action: "ignored",
        baseHash,
        localHash,
        upstreamHash,
      });
      continue;
    }

    if (localHash === upstreamHash) {
      files.push({
        path: rel,
        action: "unchanged",
        baseHash,
        localHash,
        upstreamHash,
      });
      continue;
    }

    if (upstreamHash !== null && localHash === null) {
      if (baseHash !== undefined && baseHash === upstreamHash && !force) {
        files.push({
          path: rel,
          action: "conflict-deleted",
          baseHash,
          localHash,
          upstreamHash,
        });
      } else {
        files.push({
          path: rel,
          action: "create",
          baseHash,
          localHash,
          upstreamHash,
        });
      }
      continue;
    }

    if (upstreamHash === null && localHash !== null) {
      if (baseHash === undefined) {
        files.push({
          path: rel,
          action: "untracked-local",
          baseHash,
          localHash,
          upstreamHash,
        });
      } else if (baseHash === localHash || force) {
        files.push({
          path: rel,
          action: "remove",
          baseHash,
          localHash,
          upstreamHash,
        });
      } else {
        files.push({
          path: rel,
          action: "conflict-remove",
          baseHash,
          localHash,
          upstreamHash,
        });
      }
      continue;
    }

    if (baseHash !== undefined && baseHash === localHash) {
      files.push({
        path: rel,
        action: "update",
        baseHash,
        localHash,
        upstreamHash,
      });
    } else if (baseHash !== undefined && baseHash === upstreamHash) {
      files.push({
        path: rel,
        action: "kept-local",
        baseHash,
        localHash,
        upstreamHash,
      });
    } else {
      files.push({
        path: rel,
        action: force ? "update" : "conflict-modified",
        baseHash,
        localHash,
        upstreamHash,
      });
    }
  }

  const packageChanges = syncDeps
    ? planPackageSync(projectDir, upstreamTemplateDir, manifest, force, style)
    : [];

  const conflicts = files.filter(
    (f) =>
      f.action === "conflict-modified" ||
      f.action === "conflict-remove" ||
      f.action === "conflict-deleted",
  );
  const scriptConflicts = packageChanges.filter((c) => c.kind === "conflict");

  const hasFileMutations = files.some(
    (f) =>
      f.action === "create" || f.action === "update" || f.action === "remove",
  );
  const hasPkgMutations = packageChanges.some(
    (c) => c.kind === "add" || c.kind === "update",
  );

  return {
    style,
    deploy,
    defaultTheme,
    files,
    packageChanges,
    hasMutations: hasFileMutations || hasPkgMutations,
    conflicts,
    scriptConflicts,
  };
}

function pruneEmptyParentDirs(startDir: string, stopDir: string): void {
  let current = resolve(startDir);
  const boundary = resolve(stopDir);
  while (current !== boundary && current.startsWith(boundary)) {
    if (!existsSync(current)) break;
    if (readdirSync(current).length > 0) break;
    rmSync(current, { recursive: true, force: true });
    current = dirname(current);
  }
}

export function applyUpdatePlan(options: {
  projectDir: string;
  upstreamTemplateDir: string;
  plan: UpdatePlan;
  previousManifest: MantouManifest | null;
  meta: {
    source: string;
    ref: string;
    version: string;
    commit: string | null;
  };
}): { packageJsonChanged: boolean; manifest: MantouManifest } {
  const { projectDir, upstreamTemplateDir, plan, previousManifest, meta } =
    options;

  const nextManagedFiles: Record<string, string> = {};

  for (const item of plan.files) {
    const localPath = join(projectDir, item.path);
    const upstreamPath = join(upstreamTemplateDir, item.path);

    switch (item.action) {
      case "create":
      case "update": {
        mkdirSync(dirname(localPath), { recursive: true });
        const managedOverride = getManagedOverrideContent(
          item.path,
          plan.style,
          plan.defaultTheme,
        );
        if (managedOverride !== null) {
          writeFileSync(localPath, managedOverride, "utf8");
        } else {
          copyFileSync(upstreamPath, localPath);
        }
        if (item.upstreamHash) {
          nextManagedFiles[item.path] = item.upstreamHash;
        }
        break;
      }
      case "remove": {
        if (existsSync(localPath)) {
          rmSync(localPath, { force: true });
          pruneEmptyParentDirs(dirname(localPath), projectDir);
        }
        break;
      }
      case "unchanged": {
        if (item.upstreamHash) {
          nextManagedFiles[item.path] = item.upstreamHash;
        }
        break;
      }
      case "kept-local":
      case "ignored": {
        if (item.upstreamHash) {
          nextManagedFiles[item.path] = item.upstreamHash;
        } else if (item.baseHash) {
          nextManagedFiles[item.path] = item.baseHash;
        }
        break;
      }
      case "conflict-modified":
      case "conflict-remove":
      case "conflict-deleted": {
        if (item.baseHash) {
          nextManagedFiles[item.path] = item.baseHash;
        }
        break;
      }
      case "untracked-local": {
        break;
      }
    }
  }

  let packageJsonChanged = false;
  const upstreamPkg = readPackageJson(upstreamTemplateDir);
  const nextManagedScripts: Record<string, string> = {
    ...(previousManifest?.managedScripts ?? {}),
  };

  const applicablePkgChanges = plan.packageChanges.filter(
    (c) => c.kind === "add" || c.kind === "update",
  );
  if (applicablePkgChanges.length > 0) {
    const localPkg = readPackageJson(projectDir);
    for (const change of applicablePkgChanges) {
      const target = (localPkg[change.section] ??= {});
      target[change.name] = change.next;
      if (change.section === "scripts" && !change.name.startsWith("mantou:")) {
        nextManagedScripts[change.name] = change.next;
      }
    }
    writeFileSync(
      join(projectDir, "package.json"),
      `${JSON.stringify(localPkg, null, 2)}\n`,
      "utf8",
    );
    packageJsonChanged = true;
  }

  for (const [k, v] of Object.entries(upstreamPkg.scripts ?? {})) {
    if (!k.startsWith("mantou:") && !(k in nextManagedScripts)) {
      nextManagedScripts[k] = v;
    }
  }

  const nextManifest: MantouManifest = {
    schemaVersion: 1,
    source: meta.source,
    ref: meta.ref,
    version: meta.version,
    commit: meta.commit,
    updatedAt: new Date().toISOString(),
    ...(previousManifest?.template
      ? { template: previousManifest.template }
      : {}),
    style: plan.style,
    deploy: plan.deploy,
    ...(plan.defaultTheme !== "system"
      ? { defaultTheme: plan.defaultTheme }
      : {}),
    ...(previousManifest?.ignore && previousManifest.ignore.length > 0
      ? { ignore: previousManifest.ignore }
      : {}),
    managedFiles: nextManagedFiles,
    managedScripts: nextManagedScripts,
  };

  writeManifest(projectDir, nextManifest);

  return { packageJsonChanged, manifest: nextManifest };
}

function formatPlanSummary(plan: UpdatePlan): string {
  const lines: string[] = [];
  const created = plan.files.filter((f) => f.action === "create");
  const updated = plan.files.filter((f) => f.action === "update");
  const removed = plan.files.filter((f) => f.action === "remove");
  const kept = plan.files.filter((f) => f.action === "kept-local");
  const ignored = plan.files.filter((f) => f.action === "ignored");

  for (const f of created) {
    lines.push(`${ui.green("+ create  ")} ${f.path}`);
  }
  for (const f of updated) {
    lines.push(`${ui.cyan("~ update  ")} ${f.path}`);
  }
  for (const f of removed) {
    lines.push(`${ui.red("- remove  ")} ${f.path}`);
  }
  for (const f of plan.conflicts) {
    const reason =
      f.action === "conflict-remove"
        ? "modified locally, removed upstream"
        : f.action === "conflict-deleted"
          ? "deleted locally"
          : "modified locally and upstream";
    lines.push(
      `${ui.yellow("! conflict")} ${f.path} ${ui.dim(`(${reason} — skipped; use --force)`)}`,
    );
  }
  for (const f of kept) {
    lines.push(
      `${ui.dim("  kept    ")} ${f.path} ${ui.dim("(local customization preserved)")}`,
    );
  }
  for (const f of ignored) {
    lines.push(`${ui.dim("  ignored ")} ${f.path}`);
  }

  const pkgAdds = plan.packageChanges.filter((c) => c.kind === "add");
  const pkgUpdates = plan.packageChanges.filter((c) => c.kind === "update");
  const pkgConflicts = plan.packageChanges.filter((c) => c.kind === "conflict");

  if (pkgAdds.length + pkgUpdates.length + pkgConflicts.length > 0) {
    if (lines.length > 0) lines.push("");
    lines.push(ui.bold("package.json:"));
    for (const c of pkgAdds) {
      lines.push(
        `${ui.green("+ add     ")} ${c.section}.${c.name} = ${ui.dim(c.next)}`,
      );
    }
    for (const c of pkgUpdates) {
      lines.push(
        `${ui.cyan("~ update  ")} ${c.section}.${c.name}: ${ui.dim(c.prev ?? "")} -> ${ui.bold(c.next)}`,
      );
    }
    for (const c of pkgConflicts) {
      lines.push(
        `${ui.yellow("! conflict")} ${c.section}.${c.name} ${ui.dim("(customized script — skipped; use --force)")}`,
      );
    }
  }

  return lines.join("\n");
}

export async function runAdoptCommand(parsed: ParsedArgs): Promise<number> {
  const projectDir = resolve(parsed.positionals[0] ?? process.cwd());
  if (!existsSync(join(projectDir, "package.json"))) {
    logError(`No package.json found in ${projectDir}.`);
    return 1;
  }

  const existing = readManifest(projectDir);
  if (existing && !parsed.flags.force) {
    logWarn(
      `${MANTOU_MANIFEST_FILE} already exists in ${projectDir}. Pass --force to regenerate it.`,
    );
    return 1;
  }

  const source = getStringFlag(parsed.flags, "source") ?? DEFAULT_SOURCE;
  const ref = getStringFlag(parsed.flags, "ref") ?? DEFAULT_REF;
  const bundled = Boolean(parsed.flags.bundled || parsed.flags["from-cli"]);

  promptIntro("mantou adopt", `v${getCliVersion()}`);

  const spin = createSpinner();
  spin.start(
    `Resolving upstream ${ui.cyan(bundled ? "bundled CLI template" : `${source}@${ref}`)}…`,
  );

  let resolved: ResolvedTemplateSource;
  try {
    resolved = await resolveTemplateSource({ source, ref, bundled });
    spin.stop(
      `Resolved ${bundled ? "bundled template" : `${resolved.source}@${resolved.ref}`} (v${resolved.version})`,
    );
  } catch (err) {
    spin.error("Failed to resolve template source");
    logError(err instanceof Error ? err.message : String(err));
    if (isRichOutput()) promptCancel("Aborted.");
    return 1;
  }

  try {
    const deploy = detectProjectDeploy(projectDir);
    const localPkg = readPackageJson(projectDir);
    const style = detectProjectStyle(localPkg);

    const upstreamManaged = walkManagedFiles(resolved.templateDir, deploy);
    const hashes: Record<string, string> = {};
    let matchingCount = 0;
    let customizedCount = 0;
    let missingCount = 0;

    for (const rel of upstreamManaged) {
      const override = getManagedOverrideContent(rel, style, "system");
      const upstreamHash =
        override !== null
          ? hashContent(new TextEncoder().encode(override), rel)
          : hashFile(join(resolved.templateDir, rel));
      hashes[rel] = upstreamHash;

      const localPath = join(projectDir, rel);
      if (!existsSync(localPath)) {
        missingCount += 1;
      } else if (hashFile(localPath) === upstreamHash) {
        matchingCount += 1;
      } else {
        customizedCount += 1;
      }
    }

    const localOnlyCount = walkManagedFiles(projectDir, deploy).filter(
      (rel) => !(rel in hashes),
    ).length;

    const upstreamPkg = readPackageJson(resolved.templateDir);
    const managedScripts: Record<string, string> = {};
    for (const [k, v] of Object.entries(upstreamPkg.scripts ?? {})) {
      if (!k.startsWith("mantou:")) {
        managedScripts[k] = v;
      }
    }

    writeManifest(projectDir, {
      schemaVersion: 1,
      source: resolved.source,
      ref: resolved.ref,
      version: resolved.version,
      commit: resolved.commit,
      updatedAt: new Date().toISOString(),
      style,
      deploy,
      managedFiles: hashes,
      managedScripts,
    });

    const summaryDetails = [
      `${matchingCount} matching`,
      ...(customizedCount > 0 ? [`${customizedCount} customized locally`] : []),
      ...(missingCount > 0 ? [`${missingCount} missing locally`] : []),
    ].join(", ");

    const noteLines = [
      `Source:  ${ui.cyan(`${resolved.source}@${resolved.ref}`)}`,
      `Version: v${resolved.version}${resolved.commit ? ` (${resolved.commit.slice(0, 7)})` : ""}`,
      `Style:   ${STYLE_PROFILES[style].label}`,
      `Deploy:  ${DEPLOY_TARGETS[deploy].label}`,
      `Tracked: ${upstreamManaged.length} upstream file(s) (${summaryDetails})`,
      ...(localOnlyCount > 0
        ? [`Local:   ${localOnlyCount} extra file(s) in core/ (left untouched)`]
        : []),
    ];

    promptNote(noteLines.join("\n"), MANTOU_MANIFEST_FILE);
    promptOutro(
      `Wrote ${MANTOU_MANIFEST_FILE} tracking ${upstreamManaged.length} upstream file(s). Run ${ui.cyan("mantou update --dry-run")} to check for updates.`,
    );
    return 0;
  } finally {
    resolved.cleanup();
  }
}

export async function runUpdateCommand(parsed: ParsedArgs): Promise<number> {
  const projectDir = resolve(process.cwd());
  const dryRun = Boolean(parsed.flags["dry-run"]);
  const force = Boolean(parsed.flags.force);
  const allowDirty = Boolean(parsed.flags["allow-dirty"]);
  const adopt = Boolean(parsed.flags.adopt);
  const syncDeps = getBoolFlag(parsed.flags, "deps") ?? true;
  const runInstall = getBoolFlag(parsed.flags, "install") ?? true;
  const bundled = Boolean(parsed.flags.bundled || parsed.flags["from-cli"]);
  const nonInteractive = Boolean(parsed.flags.yes) || !isInteractive();

  let manifest: MantouManifest | null;
  try {
    manifest = readManifest(projectDir);
  } catch (err) {
    logError(err instanceof Error ? err.message : String(err));
    return 1;
  }

  if (!manifest && !adopt) {
    logError(
      `No ${MANTOU_MANIFEST_FILE} found in ${projectDir}. Run inside a Mantou project, or pass --adopt to start tracking this repo.`,
    );
    return 1;
  }

  if (!dryRun && !allowDirty) {
    const dirtyFiles = await getGitDirtyFiles(projectDir);
    if (dirtyFiles.length > 0) {
      logError(
        `Git working tree has ${dirtyFiles.length} uncommitted change(s). Commit or stash them first, or re-run with --allow-dirty (or --dry-run to preview).`,
      );
      return 1;
    }
  }

  const source =
    getStringFlag(parsed.flags, "source") ?? manifest?.source ?? DEFAULT_SOURCE;
  const ref =
    getStringFlag(parsed.flags, "ref") ?? manifest?.ref ?? DEFAULT_REF;

  promptIntro("mantou update", `v${getCliVersion()}`);

  const spin = createSpinner();
  spin.start(
    `Fetching upstream Mantou from ${ui.cyan(bundled ? "bundled CLI template" : `${source}@${ref}`)}…`,
  );

  let resolved: ResolvedTemplateSource;
  try {
    resolved = await resolveTemplateSource({ source, ref, bundled });
    spin.stop(
      `Fetched ${bundled ? "bundled template" : `${resolved.source}@${resolved.ref}`} (v${resolved.version})`,
    );
  } catch (err) {
    spin.error("Failed to fetch upstream Mantou");
    logError(err instanceof Error ? err.message : String(err));
    if (isRichOutput()) promptCancel("Aborted.");
    return 1;
  }

  try {
    const plan = planUpdate({
      projectDir,
      upstreamTemplateDir: resolved.templateDir,
      manifest,
      force,
      syncDeps,
    });

    const fromLabel = manifest
      ? `v${manifest.version}${manifest.commit ? ` (${manifest.commit.slice(0, 7)})` : ""}`
      : "untracked";
    const toLabel = `v${resolved.version}${resolved.commit ? ` (${resolved.commit.slice(0, 7)})` : ""}`;

    const anyInteresting =
      plan.hasMutations ||
      plan.conflicts.length > 0 ||
      plan.scriptConflicts.length > 0 ||
      plan.files.some((f) => f.action === "kept-local");

    if (!anyInteresting) {
      if (
        !dryRun &&
        manifest &&
        (manifest.commit !== resolved.commit ||
          manifest.version !== resolved.version)
      ) {
        writeManifest(projectDir, {
          ...manifest,
          version: resolved.version,
          commit: resolved.commit,
          updatedAt: new Date().toISOString(),
        });
      }
      promptOutro(
        "Already up to date. No managed files or dependencies changed.",
      );
      return 0;
    }

    const summary = formatPlanSummary(plan);
    if (summary) {
      promptNote(
        summary,
        `${fromLabel} -> ${toLabel} [${plan.style}, ${plan.deploy}]`,
      );
    }

    if (dryRun) {
      promptOutro("Dry run complete — no files were modified.");
      return 0;
    }

    if (!plan.hasMutations) {
      if (plan.conflicts.length > 0 || plan.scriptConflicts.length > 0) {
        logWarn(
          "No automatic updates applied because all pending changes have local conflicts. Review and re-run with --force if you want to overwrite.",
        );
        promptOutro("No files were modified.");
      } else {
        promptOutro("Already up to date.");
      }
      return 0;
    }

    if (!nonInteractive) {
      const proceed = await askConfirm("Apply these updates?", true);
      if (!proceed) {
        promptCancel("Update cancelled.");
        return 0;
      }
    }

    const applySpin = createSpinner();
    applySpin.start("Applying framework updates…");
    const applied = applyUpdatePlan({
      projectDir,
      upstreamTemplateDir: resolved.templateDir,
      plan,
      previousManifest: manifest,
      meta: {
        source: resolved.source,
        ref: resolved.ref,
        version: resolved.version,
        commit: resolved.commit,
      },
    });
    applySpin.stop(`Applied updates and updated ${MANTOU_MANIFEST_FILE}`);

    if (applied.packageJsonChanged && runInstall) {
      const installSpin = createSpinner();
      installSpin.start("Syncing dependencies with bun…");
      const installRes = await runProcess(["bun", "install"], {
        cwd: projectDir,
      });
      if (installRes.ok) {
        installSpin.stop("Dependencies installed");
      } else {
        installSpin.error("bun install failed");
        if (installRes.stderr) {
          logWarn(installRes.stderr);
        }
        logWarn("Run `bun install` manually.");
      }
    }

    if (plan.conflicts.length > 0) {
      logWarn(
        `${plan.conflicts.length} conflicted file(s) were skipped. Inspect them or re-run with --force.`,
      );
    }

    promptOutro(
      `Updated Mantou framework to ${toLabel}. Run ${ui.cyan("bun run check")} to verify.`,
    );
    return 0;
  } finally {
    resolved.cleanup();
  }
}
