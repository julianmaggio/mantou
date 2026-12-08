#!/usr/bin/env bun
import { formatHelp, parseCliArgs } from "./args.ts";
import { runCreateCommand } from "./create.ts";
import { runDeployCommand } from "./deploy.ts";
import {
  isRichOutput,
  promptIntro,
  promptNote,
  promptOutro,
  UserCancelledError,
} from "./prompt.ts";
import {
  checkForAvailableUpdates,
  formatUpdateNotice,
  runSelfUpdateCommand,
  shouldCheckForUpdates,
} from "./self-update.ts";
import { getCliVersion, getTemplateVersion } from "./source.ts";
import { runStatusCommand } from "./status.ts";
import { ui } from "./ui.ts";
import { runAdoptCommand, runUpdateCommand } from "./update.ts";

function printHelp(cliVersion: string, templateVersion: string): void {
  if (!isRichOutput()) {
    console.log(formatHelp(cliVersion, templateVersion));
    return;
  }

  promptIntro("mantou", `cli v${cliVersion} · boilerplate v${templateVersion}`);
  promptNote(
    [
      `${ui.cyan("mantou [dir]")}                     Create a new project (shorthand)`,
      `${ui.cyan("mantou create [dir]")}              Create a new project interactively`,
      `${ui.cyan("mantou update")}                    Sync core/ updates from upstream`,
      `${ui.cyan("mantou status")}                    Check local & upstream drift`,
      `${ui.cyan("mantou deploy [target]")}           Switch between standalone & vercel`,
      `${ui.cyan("mantou adopt")}                     Track an existing repo with mantou.json`,
      `${ui.cyan("mantou self-update")}               Check for or update the global CLI`,
      `${ui.cyan("mantou version")}                   Print CLI & boilerplate versions`,
    ].join("\n"),
    "Commands",
  );
  promptNote(
    [
      `${ui.bold("Create:")}      -t/--template <default|minimal>, -s/--style <scss|css|tailwind>,`,
      `             -d/--deploy <standalone|vercel>, --theme <system|light|dark>,`,
      `             --latest, --merge | --overwrite | --empty, --no-git, --no-install, -y`,
      `${ui.bold("Update:")}      -n/--dry-run, -f/--force, --source, --ref, --bundled,`,
      `             --no-deps, --no-install, --allow-dirty, --adopt, -y/--yes`,
      `${ui.bold("Self-update:")} --check/-n, -f/--force, --source, --ref, -y/--yes`,
      `${ui.bold("Status:")}      --offline, --bundled, --source, --ref, --json`,
    ].join("\n"),
    "Options",
  );
  promptNote(
    [
      ui.cyan("bunx github:julianmaggio/mantou my-app"),
      ui.cyan("mantou create . --style tailwind --deploy vercel"),
      ui.cyan("mantou update --dry-run"),
      ui.cyan("mantou self-update --check"),
    ].join("\n"),
    "Examples",
  );
  promptOutro("Bun + ElysiaJS + Vite + React boilerplate CLI");
}

function printVersion(asJson: boolean): void {
  const cliVersion = getCliVersion();
  const templateVersion = getTemplateVersion();

  if (asJson) {
    console.log(
      JSON.stringify(
        { cli: cliVersion, boilerplate: templateVersion },
        null,
        2,
      ),
    );
    return;
  }

  if (isRichOutput()) {
    console.log(
      `${ui.badge("mantou")} cli ${ui.cyan(`v${cliVersion}`)} ${ui.dim(`(boilerplate v${templateVersion})`)}`,
    );
    return;
  }

  console.log(`${cliVersion} (boilerplate ${templateVersion})`);
}

async function main(): Promise<number> {
  const invokedAs = process.argv[1] ?? "mantou";
  const parsed = parseCliArgs(process.argv.slice(2), invokedAs);

  const updateCheckPromise = shouldCheckForUpdates(parsed.command, parsed.flags)
    ? checkForAvailableUpdates()
    : null;

  let exitCode: number;
  try {
    switch (parsed.command) {
      case "version":
        printVersion(Boolean(parsed.flags.json));
        return 0;
      case "help":
        printHelp(getCliVersion(), getTemplateVersion());
        exitCode = 0;
        break;
      case "create":
        exitCode = await runCreateCommand(parsed);
        break;
      case "update":
        exitCode = await runUpdateCommand(parsed);
        break;
      case "status":
        exitCode = await runStatusCommand(parsed);
        break;
      case "deploy":
        exitCode = await runDeployCommand(parsed);
        break;
      case "adopt":
        exitCode = await runAdoptCommand(parsed);
        break;
      case "self-update":
        exitCode = await runSelfUpdateCommand(parsed);
        break;
    }
  } catch (err) {
    if (err instanceof UserCancelledError) {
      return 130;
    }
    throw err;
  }

  if (exitCode === 0 && updateCheckPromise) {
    const updates = await Promise.race([
      updateCheckPromise,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 250)),
    ]);
    if (updates) {
      console.log("");
      console.log(ui.yellow("! Update available"));
      for (const line of formatUpdateNotice(updates).split("\n")) {
        console.log(`  ${line}`);
      }
    }
  }

  return exitCode;
}

const exitCode = await main();
process.exit(exitCode);
