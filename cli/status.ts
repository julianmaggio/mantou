import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { getStringFlag, type ParsedArgs } from "./args.ts";
import {
  DEFAULT_REF,
  DEFAULT_SOURCE,
  hashFile,
  MANTOU_MANIFEST_FILE,
  readManifest,
} from "./manifest.ts";
import {
  createSpinner,
  isRichOutput,
  promptCancel,
  promptIntro,
  promptNote,
  promptOutro,
} from "./prompt.ts";
import { getCliVersion, resolveTemplateSource } from "./source.ts";
import { planUpdate } from "./update.ts";
import { logError, logWarn, ui } from "./ui.ts";

export async function runStatusCommand(parsed: ParsedArgs): Promise<number> {
  const projectDir = resolve(process.cwd());
  const offline = Boolean(parsed.flags.offline);
  const bundled = Boolean(parsed.flags.bundled || parsed.flags["from-cli"]);
  const asJson = Boolean(parsed.flags.json);

  let manifest;
  try {
    manifest = readManifest(projectDir);
  } catch (err) {
    logError(err instanceof Error ? err.message : String(err));
    return 1;
  }

  if (!manifest) {
    logError(
      `No ${MANTOU_MANIFEST_FILE} found in ${projectDir}. Run \`mantou adopt\` to start tracking an existing project.`,
    );
    return 1;
  }

  if (!asJson) {
    promptIntro("mantou status", `v${getCliVersion()}`);
  }

  const locallyModified: string[] = [];
  const locallyDeleted: string[] = [];

  for (const [rel, baseHash] of Object.entries(manifest.managedFiles)) {
    const abs = join(projectDir, rel);
    if (!existsSync(abs)) {
      locallyDeleted.push(rel);
      continue;
    }
    if (hashFile(abs) !== baseHash) {
      locallyModified.push(rel);
    }
  }

  let upstreamSummary: {
    version: string;
    commit: string | null;
    pendingCreates: number;
    pendingUpdates: number;
    pendingRemoves: number;
    conflicts: number;
    packageChanges: number;
  } | null = null;

  if (!offline) {
    const source =
      getStringFlag(parsed.flags, "source") ??
      manifest.source ??
      DEFAULT_SOURCE;
    const ref =
      getStringFlag(parsed.flags, "ref") ?? manifest.ref ?? DEFAULT_REF;

    const spin = asJson ? null : createSpinner();
    spin?.start(
      `Checking upstream ${ui.cyan(bundled ? "bundled template" : `${source}@${ref}`)}…`,
    );

    try {
      const resolved = await resolveTemplateSource({ source, ref, bundled });
      try {
        const plan = planUpdate({
          projectDir,
          upstreamTemplateDir: resolved.templateDir,
          manifest,
          force: false,
          syncDeps: true,
        });
        upstreamSummary = {
          version: resolved.version,
          commit: resolved.commit,
          pendingCreates: plan.files.filter((f) => f.action === "create")
            .length,
          pendingUpdates: plan.files.filter((f) => f.action === "update")
            .length,
          pendingRemoves: plan.files.filter((f) => f.action === "remove")
            .length,
          conflicts: plan.conflicts.length + plan.scriptConflicts.length,
          packageChanges: plan.packageChanges.filter(
            (c) => c.kind === "add" || c.kind === "update",
          ).length,
        };
        spin?.stop(
          `Checked upstream v${resolved.version}${resolved.commit ? ` (${resolved.commit.slice(0, 7)})` : ""}`,
        );
      } finally {
        resolved.cleanup();
      }
    } catch (err) {
      spin?.error("Could not reach upstream");
      if (!asJson) {
        logError(
          `Could not reach upstream (${err instanceof Error ? err.message : String(err)}). Re-run with --offline for local status only.`,
        );
        if (isRichOutput()) promptCancel("Aborted.");
      }
      return 1;
    }
  }

  if (asJson) {
    console.log(
      JSON.stringify(
        {
          manifest: {
            source: manifest.source,
            ref: manifest.ref,
            version: manifest.version,
            commit: manifest.commit,
            template: manifest.template ?? "default",
            style: manifest.style ?? "scss",
            deploy: manifest.deploy ?? "vercel",
            updatedAt: manifest.updatedAt,
            trackedCount: Object.keys(manifest.managedFiles).length,
          },
          local: {
            modified: locallyModified,
            deleted: locallyDeleted,
          },
          upstream: upstreamSummary,
        },
        null,
        2,
      ),
    );
    return 0;
  }

  const infoLines = [
    `Source:   ${ui.cyan(`${manifest.source}@${manifest.ref}`)}`,
    `Version:  v${manifest.version}${manifest.commit ? ` (${manifest.commit.slice(0, 7)})` : ""}`,
    `Template: ${manifest.template ?? "default"}`,
    `Style:    ${manifest.style ?? "scss"}`,
    `Deploy:   ${manifest.deploy ?? "vercel"}`,
    `Updated:  ${manifest.updatedAt}`,
    `Managed:  ${Object.keys(manifest.managedFiles).length} file(s)`,
  ];
  promptNote(infoLines.join("\n"), "Project");

  if (locallyModified.length > 0) {
    logWarn(
      `Modified locally (${locallyModified.length}):\n${locallyModified.map((f) => `  - ${f}`).join("\n")}`,
    );
  }
  if (locallyDeleted.length > 0) {
    logWarn(
      `Deleted locally (${locallyDeleted.length}):\n${locallyDeleted.map((f) => `  - ${f}`).join("\n")}`,
    );
  }

  if (upstreamSummary) {
    const totalPending =
      upstreamSummary.pendingCreates +
      upstreamSummary.pendingUpdates +
      upstreamSummary.pendingRemoves +
      upstreamSummary.packageChanges;

    if (totalPending === 0 && upstreamSummary.conflicts === 0) {
      promptOutro(ui.green("Up to date with upstream."));
    } else {
      promptOutro(
        `${totalPending} pending update(s), ${upstreamSummary.conflicts} conflict(s). Run ${ui.cyan("mantou update --dry-run")} to inspect.`,
      );
    }
  } else {
    promptOutro(
      locallyModified.length === 0 && locallyDeleted.length === 0
        ? "All tracked files match manifest."
        : "Local differences detected (offline check).",
    );
  }

  return 0;
}
