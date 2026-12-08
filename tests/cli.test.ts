import { describe, expect, it } from "bun:test";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { getBoolFlag, getStringFlag, parseCliArgs } from "../cli/args.ts";
import {
  inspectTargetDir,
  scaffoldProject,
  slugifyPackageName,
  titleFromSlug,
} from "../cli/create.ts";
import { switchDeployTarget } from "../cli/deploy.ts";
import {
  hashContent,
  isManagedFile,
  MANTOU_MANIFEST_FILE,
  readManifest,
  writeManifest,
} from "../cli/manifest.ts";
import {
  checkForAvailableUpdates,
  compareVersions,
  detectInstallMode,
  formatUpdateNotice,
  isNewerVersion,
  readUpdateCache,
} from "../cli/self-update.ts";
import {
  parseGitHubSpec,
  readPackageVersion,
  readTemplateVersion,
  resolveTemplateSource,
} from "../cli/source.ts";
import { applyUpdatePlan, planUpdate } from "../cli/update.ts";

const REPO_ROOT = resolve(import.meta.dir, "..");
const CLI_ENTRY = join(REPO_ROOT, "cli", "index.ts");

function runCli(args: string[], cwd: string) {
  const proc = Bun.spawnSync(["bun", CLI_ENTRY, ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    env: {
      ...process.env,
      NO_COLOR: "1",
      MANTOU_NO_UPDATE_CHECK: "1",
      MANTOU_CACHE_DIR: join(cwd, ".mantou-test-cache"),
    },
  });
  return {
    exitCode: proc.exitCode,
    stdout: new TextDecoder().decode(proc.stdout),
    stderr: new TextDecoder().decode(proc.stderr),
  };
}

describe("cli/args", () => {
  it("parses subcommands, shorthands, and flags", () => {
    expect(parseCliArgs(["my-app"]).command).toBe("create");
    expect(parseCliArgs(["my-app"]).positionals).toEqual(["my-app"]);
    expect(parseCliArgs([], "mantou").command).toBe("help");
    expect(parseCliArgs([], "create-mantou").command).toBe("create");

    const upd = parseCliArgs([
      "update",
      "--dry-run",
      "--no-deps",
      "--ref",
      "v1.2.3",
      "-f",
    ]);
    expect(upd.command).toBe("update");
    expect(getBoolFlag(upd.flags, "dry-run")).toBe(true);
    expect(getBoolFlag(upd.flags, "deps")).toBe(false);
    expect(getBoolFlag(upd.flags, "force")).toBe(true);
    expect(getStringFlag(upd.flags, "ref")).toBe("v1.2.3");

    expect(parseCliArgs(["upgrade"]).command).toBe("update");
    expect(parseCliArgs(["sync"]).command).toBe("update");
    expect(parseCliArgs(["self-update", "--check"]).command).toBe(
      "self-update",
    );
    expect(
      getBoolFlag(parseCliArgs(["self-update", "--check"]).flags, "check"),
    ).toBe(true);
    expect(parseCliArgs(["upgrade-cli"]).command).toBe("self-update");
    expect(parseCliArgs(["update-cli"]).command).toBe("self-update");
    expect(parseCliArgs(["deploy", "vercel"]).command).toBe("deploy");
    expect(parseCliArgs(["check", "--offline", "--json"]).command).toBe(
      "status",
    );
    expect(parseCliArgs(["--version"]).command).toBe("version");
    expect(parseCliArgs(["create", "--help"]).command).toBe("help");

    const styled = parseCliArgs([
      "create",
      "tw-app",
      "-t",
      "minimal",
      "-s",
      "tailwind",
      "-d",
      "vercel",
      "--latest",
      "-y",
    ]);
    expect(styled.command).toBe("create");
    expect(styled.positionals).toEqual(["tw-app"]);
    expect(getStringFlag(styled.flags, "template")).toBe("minimal");
    expect(getStringFlag(styled.flags, "style")).toBe("tailwind");
    expect(getStringFlag(styled.flags, "deploy")).toBe("vercel");
    expect(getBoolFlag(styled.flags, "latest")).toBe(true);
    expect(getBoolFlag(styled.flags, "yes")).toBe(true);
  });

  it("slugifies package names and formats display titles", () => {
    expect(slugifyPackageName("My Cool App!")).toBe("my-cool-app");
    expect(slugifyPackageName("  ---  ")).toBe("mantou-app");
    expect(titleFromSlug("my-cool-app")).toBe("My Cool App");
  });
});

describe("cli/manifest & cli/source", () => {
  it("separates managed framework files by deploy target from user-owned files", () => {
    expect(isManagedFile("core/server/app.ts", "standalone")).toBe(true);
    expect(isManagedFile("core/client/snag.ts", "standalone")).toBe(true);
    expect(isManagedFile("vite.config.ts", "standalone")).toBe(true);
    expect(isManagedFile("tsconfig.json", "standalone")).toBe(true);
    expect(isManagedFile(".oxlintrc.json", "standalone")).toBe(true);
    expect(isManagedFile(".oxfmtrc.json", "standalone")).toBe(true);

    // Vercel files are managed only on vercel deploy target
    expect(isManagedFile("api/index.ts", "vercel")).toBe(true);
    expect(isManagedFile("vercel.json", "vercel")).toBe(true);
    expect(isManagedFile("api/index.ts", "standalone")).toBe(false);
    expect(isManagedFile("vercel.json", "standalone")).toBe(false);

    // Generated or user-owned files must never be managed
    expect(isManagedFile("core/client/routes.gen.d.ts", "vercel")).toBe(false);
    expect(isManagedFile("src/app/page.tsx", "vercel")).toBe(false);
    expect(isManagedFile("src/api/routes/health.ts", "vercel")).toBe(false);
    expect(isManagedFile("index.html", "vercel")).toBe(false);
    expect(isManagedFile("public/favicon.svg", "vercel")).toBe(false);
    expect(isManagedFile("package.json", "vercel")).toBe(false);
    expect(isManagedFile("tests/api.test.ts", "vercel")).toBe(false);
  });

  it("normalizes CRLF and LF identically when hashing text files", () => {
    const lf = new TextEncoder().encode("line1\nline2\n");
    const crlf = new TextEncoder().encode("line1\r\nline2\r\n");
    expect(hashContent(lf, "core/server/app.ts")).toBe(
      hashContent(crlf, "core/server/app.ts"),
    );
  });

  it("parses GitHub source shorthands and HTTPS URLs", () => {
    expect(parseGitHubSpec("github:julianmaggio/mantou")).toEqual({
      owner: "julianmaggio",
      repo: "mantou",
      cloneUrl: "https://github.com/julianmaggio/mantou.git",
      normalizedSource: "github:julianmaggio/mantou",
    });
    expect(
      parseGitHubSpec("https://github.com/julianmaggio/mantou.git"),
    ).toEqual({
      owner: "julianmaggio",
      repo: "mantou",
      cloneUrl: "https://github.com/julianmaggio/mantou.git",
      normalizedSource: "github:julianmaggio/mantou",
    });
    expect(parseGitHubSpec("./local/path")).toBeNull();
  });

  it("tracks CLI and boilerplate versions independently and caches update checks", async () => {
    expect(compareVersions("0.2.0", "0.1.9")).toBeGreaterThan(0);
    expect(compareVersions("1.0.0", "1.0.0-beta.1")).toBeGreaterThan(0);
    expect(isNewerVersion("0.1.1", "0.1.0")).toBe(true);
    expect(isNewerVersion("0.1.0", "0.1.0")).toBe(false);
    expect(isNewerVersion("0.0.9", "0.1.0")).toBe(false);

    const tempRoot = mkdtempSync(join(tmpdir(), "mantou-versions-"));
    try {
      const mockRepo = join(tempRoot, "mock-mantou");
      mkdirSync(join(mockRepo, "template"), { recursive: true });
      writeFileSync(
        join(mockRepo, "package.json"),
        JSON.stringify(
          {
            name: "mantou",
            version: "0.4.0",
            mantou: { templateVersion: "0.2.0" },
          },
          null,
          2,
        ),
      );
      writeFileSync(
        join(mockRepo, "template", "package.json"),
        JSON.stringify({ name: "mantou-app", version: "0.0.1" }, null, 2),
      );

      expect(readPackageVersion(mockRepo)).toBe("0.4.0");
      expect(readTemplateVersion(mockRepo)).toBe("0.2.0");

      const resolved = await resolveTemplateSource({ source: mockRepo });
      try {
        expect(resolved.version).toBe("0.2.0");
      } finally {
        resolved.cleanup();
      }

      // Update check detects independent CLI and boilerplate updates and caches them
      const cachePath = join(tempRoot, "cache", "update-check.json");
      const now = 1_700_000_000_000;
      const updates = await checkForAvailableUpdates({
        source: mockRepo,
        ref: "main",
        cachePath,
        now,
        currentCli: "0.1.0",
        currentTemplate: "0.2.0",
      });
      expect(updates).not.toBeNull();
      expect(updates?.cliOutdated).toBe(true);
      expect(updates?.templateOutdated).toBe(false);
      expect(updates?.latestCli).toBe("0.4.0");
      expect(updates?.latestTemplate).toBe("0.2.0");
      expect(readUpdateCache(cachePath)?.cliVersion).toBe("0.4.0");

      // Notice formatting adapts to install mode
      expect(updates && formatUpdateNotice(updates, "global")).toContain(
        "mantou self-update",
      );
      expect(updates && formatUpdateNotice(updates, "local-dev")).toContain(
        "git pull",
      );

      // Re-reading within TTL uses cache even if source is removed
      rmSync(mockRepo, { recursive: true, force: true });
      const cachedHit = await checkForAvailableUpdates({
        source: mockRepo,
        ref: "main",
        cachePath,
        now: now + 60_000,
        currentCli: "0.4.0",
        currentTemplate: "0.1.0",
      });
      expect(cachedHit?.cliOutdated).toBe(false);
      expect(cachedHit?.templateOutdated).toBe(true);

      // Up to date returns null
      const upToDate = await checkForAvailableUpdates({
        source: mockRepo,
        ref: "main",
        cachePath,
        now: now + 60_000,
        currentCli: "0.4.0",
        currentTemplate: "0.2.0",
      });
      expect(upToDate).toBeNull();

      // Install mode detection
      expect(detectInstallMode(REPO_ROOT)).toBe("local-dev");
      expect(detectInstallMode("/tmp/bunx-1000-mantou@latest")).toBe("bunx");
      expect(detectInstallMode(join(tempRoot, "global-install"))).toBe(
        "global",
      );
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});

describe("cli/create, cli/deploy & cli/update (3-way framework sync)", () => {
  it("scaffolds a customized Mantou project without site.config.ts and respects standalone vs vercel", async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "mantou-create-"));
    try {
      const targetDir = join(tempRoot, "demo-site");
      await scaffoldProject({
        targetDir,
        packageName: "demo-site",
        title: "Demo Site",
        description: "A test Mantou project.",
        url: "https://demo.example.com",
        defaultTheme: "dark",
        deploy: "standalone",
        bundled: true,
        initGit: false,
        installDeps: false,
      });

      // No site.config.ts and no Vercel files on standalone
      expect(existsSync(join(targetDir, "site.config.ts"))).toBe(false);
      expect(existsSync(join(targetDir, "vercel.json"))).toBe(false);
      expect(existsSync(join(targetDir, "api"))).toBe(false);

      // Dotfiles renamed and build artifacts excluded
      expect(existsSync(join(targetDir, ".gitignore"))).toBe(true);
      expect(existsSync(join(targetDir, "_gitignore"))).toBe(false);
      expect(existsSync(join(targetDir, "node_modules"))).toBe(false);
      expect(existsSync(join(targetDir, "dist"))).toBe(false);
      expect(existsSync(join(targetDir, "bun.lock"))).toBe(false);

      // Personalizations applied directly to layout.tsx, api/index.ts, vite.config.ts, index.html
      const pkg = JSON.parse(
        readFileSync(join(targetDir, "package.json"), "utf8"),
      ) as { name: string };
      expect(pkg.name).toBe("demo-site");

      const layout = readFileSync(
        join(targetDir, "src", "app", "layout.tsx"),
        "utf8",
      );
      expect(layout).toContain('metadataBase: "https://demo.example.com"');
      expect(layout).toContain('default: "Demo Site"');

      const viteConfig = readFileSync(
        join(targetDir, "vite.config.ts"),
        "utf8",
      );
      expect(viteConfig).toContain('defaultTheme: "dark"');

      const apiIndex = readFileSync(
        join(targetDir, "src", "api", "index.ts"),
        "utf8",
      );
      expect(apiIndex).toContain('title: "Demo Site API"');

      const html = readFileSync(join(targetDir, "index.html"), "utf8");
      expect(html).toContain("<title>Demo Site</title>");

      const robots = readFileSync(
        join(targetDir, "public", "robots.txt"),
        "utf8",
      );
      expect(robots).toContain("Sitemap: https://demo.example.com/sitemap.xml");

      // Manifest recorded managed files (excluding Vercel files on standalone)
      const manifest = readManifest(targetDir);
      expect(manifest).not.toBeNull();
      expect(manifest?.deploy).toBe("standalone");
      expect(manifest?.defaultTheme).toBe("dark");
      expect(manifest?.managedFiles["core/server/app.ts"]).toBeTruthy();
      expect(manifest?.managedFiles["api/index.ts"]).toBeUndefined();
      expect(manifest?.managedFiles["vercel.json"]).toBeUndefined();
      expect(manifest?.managedFiles["src/app/page.tsx"]).toBeUndefined();

      // Update check on standalone project with custom defaultTheme reports cleanly up to date
      const cleanPlan = planUpdate({
        projectDir: targetDir,
        upstreamTemplateDir: join(REPO_ROOT, "template"),
        manifest,
        force: false,
        syncDeps: true,
      });
      expect(cleanPlan.hasMutations).toBe(false);
      expect(cleanPlan.conflicts).toHaveLength(0);

      // Refuses to overwrite non-empty target directory
      await expect(
        scaffoldProject({
          targetDir,
          packageName: "demo-site",
          title: "Demo Site",
          description: "Duplicate",
          url: "https://demo.example.com",
          defaultTheme: "system",
          bundled: true,
          initGit: false,
          installDeps: false,
        }),
      ).rejects.toThrow(/not empty/i);
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it("switches deployment targets cleanly between standalone and vercel", async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "mantou-deploy-"));
    try {
      const projectDir = join(tempRoot, "switch-app");
      await scaffoldProject({
        targetDir: projectDir,
        packageName: "switch-app",
        title: "Switch App",
        description: "Deploy target test",
        url: "https://switch.example.com",
        defaultTheme: "system",
        deploy: "standalone",
        bundled: true,
        initGit: false,
        installDeps: false,
      });

      expect(existsSync(join(projectDir, "vercel.json"))).toBe(false);
      expect(existsSync(join(projectDir, "api", "index.ts"))).toBe(false);

      // Switch standalone -> vercel
      const toVercel = await switchDeployTarget({
        projectDir,
        target: "vercel",
        bundled: true,
      });
      expect(toVercel.previous).toBe("standalone");
      expect(toVercel.next).toBe("vercel");
      expect(toVercel.added).toEqual(["api/index.ts", "vercel.json"]);
      expect(existsSync(join(projectDir, "vercel.json"))).toBe(true);
      expect(existsSync(join(projectDir, "api", "index.ts"))).toBe(true);
      expect(readManifest(projectDir)?.deploy).toBe("vercel");
      expect(
        readManifest(projectDir)?.managedFiles["vercel.json"],
      ).toBeTruthy();

      // Switch vercel -> standalone removes unmodified Vercel files
      const toStandalone = await switchDeployTarget({
        projectDir,
        target: "standalone",
        bundled: true,
      });
      expect(toStandalone.previous).toBe("vercel");
      expect(toStandalone.next).toBe("standalone");
      expect(toStandalone.removed).toEqual(["api/index.ts", "vercel.json"]);
      expect(existsSync(join(projectDir, "vercel.json"))).toBe(false);
      expect(existsSync(join(projectDir, "api"))).toBe(false);
      expect(readManifest(projectDir)?.deploy).toBe("standalone");
      expect(
        readManifest(projectDir)?.managedFiles["vercel.json"],
      ).toBeUndefined();
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it("performs 3-way updates, preserves user customizations, detects conflicts, and merges package.json", async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "mantou-update-"));
    try {
      const projectDir = join(tempRoot, "my-app");
      const upstreamDir = join(tempRoot, "upstream");

      await scaffoldProject({
        targetDir: projectDir,
        packageName: "my-app",
        title: "My App",
        description: "Test app",
        url: "https://myapp.example.com",
        defaultTheme: "system",
        deploy: "vercel",
        bundled: true,
        initGit: false,
        installDeps: false,
      });

      mkdirSync(join(upstreamDir, "template"), { recursive: true });
      cpSync(join(REPO_ROOT, "template"), join(upstreamDir, "template"), {
        recursive: true,
        filter: (src) =>
          !src.includes("node_modules") &&
          !src.includes(`${join("template", "dist")}`) &&
          !src.endsWith("bun.lock"),
      });
      writeFileSync(
        join(upstreamDir, "package.json"),
        JSON.stringify({ name: "mantou", version: "0.2.0" }, null, 2),
      );

      // Local edits inside projectDir
      writeFileSync(
        join(projectDir, "src", "app", "page.tsx"),
        "export default function CustomHome() { return <h1>Mine</h1>; }\n",
      );
      writeFileSync(
        join(projectDir, "core", "client", "RouteProgress.tsx"),
        "// custom progress\nexport function RouteProgress() { return null; }\n",
      );
      const localVercel = JSON.parse(
        readFileSync(join(projectDir, "vercel.json"), "utf8"),
      ) as Record<string, unknown>;
      localVercel.cleanUrls = true;
      writeFileSync(
        join(projectDir, "vercel.json"),
        `${JSON.stringify(localVercel, null, 2)}\n`,
      );
      writeFileSync(
        join(projectDir, "core", "client", "custom.ts"),
        "export const custom = true;\n",
      );
      const localPkg = JSON.parse(
        readFileSync(join(projectDir, "package.json"), "utf8"),
      ) as {
        dependencies: Record<string, string>;
        scripts: Record<string, string>;
      };
      localPkg.dependencies["zod"] = "^4.0.0";
      localPkg.scripts["my:custom"] = "echo hi";
      localPkg.scripts["lint"] = "oxlint --deny-warnings";
      writeFileSync(
        join(projectDir, "package.json"),
        `${JSON.stringify(localPkg, null, 2)}\n`,
      );

      // Upstream v0.2.0 changes
      const upstreamTemplate = join(upstreamDir, "template");
      writeFileSync(
        join(upstreamTemplate, "core", "client", "api.ts"),
        "// updated v0.2.0\nexport const api = {};\n",
      );
      writeFileSync(
        join(upstreamTemplate, "core", "client", "new-helper.ts"),
        "export const helper = 42;\n",
      );
      rmSync(join(upstreamTemplate, "core", "server", "plugins", "cors.ts"));
      const upVercel = JSON.parse(
        readFileSync(join(upstreamTemplate, "vercel.json"), "utf8"),
      ) as Record<string, unknown>;
      upVercel.trailingSlash = false;
      writeFileSync(
        join(upstreamTemplate, "vercel.json"),
        `${JSON.stringify(upVercel, null, 2)}\n`,
      );
      writeFileSync(
        join(upstreamTemplate, "src", "app", "page.tsx"),
        "export default function UpstreamHome() { return null; }\n",
      );
      const upPkg = JSON.parse(
        readFileSync(join(upstreamTemplate, "package.json"), "utf8"),
      ) as {
        dependencies: Record<string, string>;
        devDependencies: Record<string, string>;
        scripts: Record<string, string>;
      };
      upPkg.dependencies["elysia"] = "^1.5.0";
      upPkg.scripts["lint"] = "oxlint --type-aware";
      upPkg.scripts["typecheck"] = "tsc -b --pretty";
      writeFileSync(
        join(upstreamTemplate, "package.json"),
        `${JSON.stringify(upPkg, null, 2)}\n`,
      );

      const manifest = readManifest(projectDir);
      const plan = planUpdate({
        projectDir,
        upstreamTemplateDir: upstreamTemplate,
        manifest,
        force: false,
        syncDeps: true,
      });

      const byPath = new Map(plan.files.map((f) => [f.path, f.action]));
      expect(byPath.get("core/client/api.ts")).toBe("update");
      expect(byPath.get("core/client/new-helper.ts")).toBe("create");
      expect(byPath.get("core/server/plugins/cors.ts")).toBe("remove");
      expect(byPath.get("core/client/RouteProgress.tsx")).toBe("kept-local");
      expect(byPath.get("core/client/custom.ts")).toBe("untracked-local");
      expect(byPath.get("vercel.json")).toBe("conflict-modified");

      expect(
        plan.packageChanges.find(
          (c) => c.section === "dependencies" && c.name === "elysia",
        ),
      ).toMatchObject({ kind: "update", next: "^1.5.0" });
      expect(
        plan.packageChanges.find(
          (c) => c.section === "scripts" && c.name === "typecheck",
        ),
      ).toMatchObject({ kind: "update", next: "tsc -b --pretty" });
      expect(
        plan.packageChanges.find(
          (c) => c.section === "scripts" && c.name === "lint",
        ),
      ).toMatchObject({ kind: "conflict" });

      const applied = applyUpdatePlan({
        projectDir,
        upstreamTemplateDir: upstreamTemplate,
        plan,
        previousManifest: manifest,
        meta: {
          source: upstreamDir,
          ref: "main",
          version: "0.2.0",
          commit: "abcdef1234567890",
        },
      });

      expect(applied.packageJsonChanged).toBe(true);
      expect(
        readFileSync(join(projectDir, "core", "client", "api.ts"), "utf8"),
      ).toContain("updated v0.2.0");
      expect(
        existsSync(join(projectDir, "core", "client", "new-helper.ts")),
      ).toBe(true);
      expect(
        existsSync(join(projectDir, "core", "server", "plugins", "cors.ts")),
      ).toBe(false);
      expect(
        readFileSync(join(projectDir, "src", "app", "page.tsx"), "utf8"),
      ).toContain("CustomHome");
      expect(
        readFileSync(
          join(projectDir, "core", "client", "RouteProgress.tsx"),
          "utf8",
        ),
      ).toContain("custom progress");
      expect(existsSync(join(projectDir, "core", "client", "custom.ts"))).toBe(
        true,
      );
      expect(readFileSync(join(projectDir, "vercel.json"), "utf8")).toContain(
        '"cleanUrls": true',
      );

      const updatedPkg = JSON.parse(
        readFileSync(join(projectDir, "package.json"), "utf8"),
      ) as {
        dependencies: Record<string, string>;
        scripts: Record<string, string>;
      };
      expect(updatedPkg.dependencies["zod"]).toBe("^4.0.0");
      expect(updatedPkg.dependencies["elysia"]).toBe("^1.5.0");
      expect(updatedPkg.scripts["my:custom"]).toBe("echo hi");
      expect(updatedPkg.scripts["typecheck"]).toBe("tsc -b --pretty");
      expect(updatedPkg.scripts["lint"]).toBe("oxlint --deny-warnings");

      const updatedManifest = readManifest(projectDir);
      expect(updatedManifest?.version).toBe("0.2.0");
      expect(updatedManifest).not.toBeNull();
      if (updatedManifest) {
        writeManifest(projectDir, {
          ...updatedManifest,
          ignore: ["vercel.json"],
        });
      }
      const afterIgnore = planUpdate({
        projectDir,
        upstreamTemplateDir: upstreamTemplate,
        manifest: readManifest(projectDir),
        force: false,
        syncDeps: false,
      });
      expect(afterIgnore.conflicts).toHaveLength(0);
      expect(
        afterIgnore.files.find((f) => f.path === "vercel.json")?.action,
      ).toBe("ignored");

      if (updatedManifest) {
        writeManifest(projectDir, { ...updatedManifest, ignore: [] });
      }
      const forcedPlan = planUpdate({
        projectDir,
        upstreamTemplateDir: upstreamTemplate,
        manifest: readManifest(projectDir),
        force: true,
        syncDeps: true,
      });
      expect(
        forcedPlan.files.find((f) => f.path === "vercel.json")?.action,
      ).toBe("update");
      expect(
        forcedPlan.packageChanges.find((c) => c.name === "lint")?.kind,
      ).toBe("update");
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it("scaffolds plain CSS, Tailwind CSS v4, and minimal presets and keeps mantou update style-aware", async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "mantou-styles-"));
    try {
      const cssDir = join(tempRoot, "plain-css");
      await scaffoldProject({
        targetDir: cssDir,
        packageName: "plain-css",
        title: "Plain CSS",
        description: "No preprocessor",
        url: "https://plain.example.com",
        defaultTheme: "system",
        template: "minimal",
        style: "css",
        deploy: "standalone",
        bundled: true,
        initGit: false,
        installDeps: false,
      });

      const cssPkg = JSON.parse(
        readFileSync(join(cssDir, "package.json"), "utf8"),
      ) as { devDependencies: Record<string, string> };
      expect(cssPkg.devDependencies["sass"]).toBeUndefined();
      expect(cssPkg.devDependencies["tailwindcss"]).toBeUndefined();
      expect(existsSync(join(cssDir, "src", "styles", "main.css"))).toBe(true);
      expect(existsSync(join(cssDir, "src", "styles", "main.scss"))).toBe(
        false,
      );
      expect(
        readFileSync(join(cssDir, "src", "app", "layout.tsx"), "utf8"),
      ).toContain("@/styles/main.css");
      expect(
        readFileSync(join(cssDir, "src", "app", "page.tsx"), "utf8"),
      ).not.toContain("starter-card");

      const cssManifest = readManifest(cssDir);
      expect(cssManifest?.style).toBe("css");
      expect(cssManifest?.template).toBe("minimal");
      expect(cssManifest?.deploy).toBe("standalone");
      const cssPlan = planUpdate({
        projectDir: cssDir,
        upstreamTemplateDir: join(REPO_ROOT, "template"),
        manifest: cssManifest,
        force: false,
        syncDeps: true,
      });
      expect(cssPlan.hasMutations).toBe(false);
      expect(cssPlan.conflicts).toHaveLength(0);
      expect(cssPlan.packageChanges).toHaveLength(0);

      const twDir = join(tempRoot, "tw-app");
      await scaffoldProject({
        targetDir: twDir,
        packageName: "tw-app",
        title: "Tailwind App",
        description: "Utility first",
        url: "https://tw.example.com",
        defaultTheme: "dark",
        template: "default",
        style: "tailwind",
        deploy: "vercel",
        bundled: true,
        initGit: false,
        installDeps: false,
      });

      const twPkg = JSON.parse(
        readFileSync(join(twDir, "package.json"), "utf8"),
      ) as { devDependencies: Record<string, string> };
      expect(twPkg.devDependencies["sass"]).toBeUndefined();
      expect(twPkg.devDependencies["tailwindcss"]).toBeTruthy();
      expect(twPkg.devDependencies["@tailwindcss/vite"]).toBeTruthy();
      expect(readFileSync(join(twDir, "vite.config.ts"), "utf8")).toContain(
        "@tailwindcss/vite",
      );
      expect(readFileSync(join(twDir, "vite.config.ts"), "utf8")).toContain(
        'defaultTheme: "dark"',
      );
      expect(
        readFileSync(join(twDir, "src", "styles", "main.css"), "utf8"),
      ).toContain('@import "tailwindcss";');
      expect(
        readFileSync(join(twDir, "src", "app", "page.tsx"), "utf8"),
      ).toContain("dark:bg-stone-900");

      const twManifest = readManifest(twDir);
      expect(twManifest?.style).toBe("tailwind");
      expect(twManifest?.deploy).toBe("vercel");
      const twPlan = planUpdate({
        projectDir: twDir,
        upstreamTemplateDir: join(REPO_ROOT, "template"),
        manifest: twManifest,
        force: false,
        syncDeps: true,
      });
      expect(twPlan.hasMutations).toBe(false);
      expect(twPlan.conflicts).toHaveLength(0);
      expect(twPlan.packageChanges).toHaveLength(0);
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it("handles non-empty directories safely with merge, overwrite, and empty (preserving .git)", async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "mantou-nonempty-"));
    try {
      // 1. Freshly cloned repository detection (README.md, LICENSE, .gitignore, .git)
      const freshRepo = join(tempRoot, "fresh-repo");
      mkdirSync(join(freshRepo, ".git"), { recursive: true });
      writeFileSync(join(freshRepo, ".git", "HEAD"), "ref: refs/heads/main\n");
      writeFileSync(join(freshRepo, "README.md"), "# My Existing Repo\n");
      writeFileSync(join(freshRepo, "LICENSE"), "MIT License\n");
      writeFileSync(join(freshRepo, ".gitignore"), "custom-ignored/\n");

      const freshInfo = inspectTargetDir(freshRepo);
      expect(freshInfo.exists).toBe(true);
      expect(freshInfo.isFile).toBe(false);
      expect(freshInfo.isEmpty).toBe(false);
      expect(freshInfo.hasGit).toBe(true);
      expect(freshInfo.isFreshRepo).toBe(true);
      expect(freshInfo.entries).toEqual([".gitignore", "LICENSE", "README.md"]);

      // Non-existent path and file path inspection
      expect(inspectTargetDir(join(tempRoot, "missing")).isEmpty).toBe(true);
      const blockingFile = join(tempRoot, "already-a-file");
      writeFileSync(blockingFile, "hello");
      expect(inspectTargetDir(blockingFile).isFile).toBe(true);
      await expect(
        scaffoldProject({
          targetDir: blockingFile,
          packageName: "blocked",
          title: "Blocked",
          description: "Test",
          url: "https://example.com",
          defaultTheme: "system",
          conflictPolicy: "merge",
          bundled: true,
          initGit: false,
          installDeps: false,
        }),
      ).rejects.toThrow(/is a file/i);

      // 2. Merge mode keeps README.md, LICENSE, .gitignore untouched and writes missing Mantou files
      const merged = await scaffoldProject({
        targetDir: freshRepo,
        packageName: "fresh-repo",
        title: "Fresh Repo",
        description: "Merged cleanly",
        url: "https://fresh.example.com",
        defaultTheme: "system",
        deploy: "standalone",
        conflictPolicy: "merge",
        bundled: true,
        initGit: false,
        installDeps: false,
      });

      expect(merged.preservedFiles).toContain("README.md");
      expect(merged.preservedFiles).toContain(".gitignore");
      expect(merged.overwrittenFiles).toEqual([]);
      expect(readFileSync(join(freshRepo, "README.md"), "utf8")).toBe(
        "# My Existing Repo\n",
      );
      expect(readFileSync(join(freshRepo, "LICENSE"), "utf8")).toBe(
        "MIT License\n",
      );
      expect(readFileSync(join(freshRepo, ".gitignore"), "utf8")).toBe(
        "custom-ignored/\n",
      );
      expect(existsSync(join(freshRepo, "package.json"))).toBe(true);
      expect(existsSync(join(freshRepo, "core", "server", "app.ts"))).toBe(
        true,
      );
      expect(readFileSync(join(freshRepo, ".git", "HEAD"), "utf8")).toBe(
        "ref: refs/heads/main\n",
      );

      // 3. Overwrite mode replaces colliding files but keeps unrelated files
      const overwriteDir = join(tempRoot, "overwrite-dir");
      mkdirSync(overwriteDir, { recursive: true });
      writeFileSync(join(overwriteDir, "README.md"), "Old readme\n");
      writeFileSync(join(overwriteDir, "notes.txt"), "Keep me\n");

      const nonFreshInfo = inspectTargetDir(overwriteDir);
      expect(nonFreshInfo.isFreshRepo).toBe(false);

      const overwritten = await scaffoldProject({
        targetDir: overwriteDir,
        packageName: "overwrite-dir",
        title: "Overwrite Dir",
        description: "Replaced colliding files",
        url: "https://overwrite.example.com",
        defaultTheme: "system",
        deploy: "standalone",
        conflictPolicy: "overwrite",
        bundled: true,
        initGit: false,
        installDeps: false,
      });
      expect(overwritten.overwrittenFiles).toContain("README.md");
      expect(readFileSync(join(overwriteDir, "README.md"), "utf8")).toContain(
        "# Overwrite Dir",
      );
      expect(readFileSync(join(overwriteDir, "notes.txt"), "utf8")).toBe(
        "Keep me\n",
      );

      // 4. Empty mode removes existing files while preserving .git/
      const emptyDir = join(tempRoot, "empty-dir");
      mkdirSync(join(emptyDir, ".git"), { recursive: true });
      writeFileSync(join(emptyDir, ".git", "HEAD"), "ref: refs/heads/main\n");
      writeFileSync(join(emptyDir, "old.txt"), "Delete me\n");
      writeFileSync(join(emptyDir, "README.md"), "Old readme\n");

      await scaffoldProject({
        targetDir: emptyDir,
        packageName: "empty-dir",
        title: "Empty Dir",
        description: "Cleared safely",
        url: "https://empty.example.com",
        defaultTheme: "system",
        deploy: "standalone",
        conflictPolicy: "empty",
        bundled: true,
        initGit: false,
        installDeps: false,
      });
      expect(existsSync(join(emptyDir, "old.txt"))).toBe(false);
      expect(readFileSync(join(emptyDir, "README.md"), "utf8")).toContain(
        "# Empty Dir",
      );
      expect(readFileSync(join(emptyDir, ".git", "HEAD"), "utf8")).toBe(
        "ref: refs/heads/main\n",
      );
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});

describe("CLI subprocess end-to-end", () => {
  it("runs version, create, status, deploy, adopt, and update --dry-run via bun cli/index.ts", () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "mantou-e2e-"));
    try {
      const ver = runCli(["version"], tempRoot);
      expect(ver.exitCode).toBe(0);
      expect(ver.stdout.trim()).toMatch(/^\d+\.\d+\.\d+/);
      expect(ver.stdout).toContain("boilerplate");

      const verJson = runCli(["version", "--json"], tempRoot);
      expect(verJson.exitCode).toBe(0);
      const parsedVer = JSON.parse(verJson.stdout) as {
        cli: string;
        boilerplate: string;
      };
      expect(parsedVer.cli).toMatch(/^\d+\.\d+\.\d+/);
      expect(parsedVer.boilerplate).toMatch(/^\d+\.\d+\.\d+/);

      // Self-update --check against a local repo with newer CLI & boilerplate versions
      const mockRelease = join(tempRoot, "mock-release");
      mkdirSync(mockRelease, { recursive: true });
      writeFileSync(
        join(mockRelease, "package.json"),
        JSON.stringify(
          {
            name: "mantou",
            version: "9.0.0",
            mantou: { templateVersion: "2.0.0" },
          },
          null,
          2,
        ),
      );
      const selfCheck = runCli(
        ["self-update", "--check", "--source", mockRelease],
        tempRoot,
      );
      expect(selfCheck.exitCode).toBe(0);
      expect(selfCheck.stdout).toContain("v9.0.0");
      expect(selfCheck.stdout).toContain("v2.0.0");

      // Self-update inside local-dev clone safely refuses to overwrite global install without --force
      const selfLocal = runCli(
        ["self-update", "--source", mockRelease],
        tempRoot,
      );
      expect(selfLocal.exitCode).toBe(0);
      expect(selfLocal.stdout).toContain("No global install modified");

      const create = runCli(
        [
          "create",
          "hello-bun",
          "-y",
          "--no-install",
          "--no-git",
          "--deploy",
          "standalone",
          "--title",
          "Hello Bun",
          "--url",
          "https://hellobun.dev",
        ],
        tempRoot,
      );
      expect(create.exitCode).toBe(0);
      expect(create.stdout).toContain("Created hello-bun");

      const projectDir = join(tempRoot, "hello-bun");
      expect(existsSync(join(projectDir, MANTOU_MANIFEST_FILE))).toBe(true);
      expect(existsSync(join(projectDir, "vercel.json"))).toBe(false);

      const status = runCli(["status", "--offline", "--json"], projectDir);
      expect(status.exitCode).toBe(0);
      const parsedStatus = JSON.parse(status.stdout) as {
        manifest: { version: string; trackedCount: number; deploy: string };
        local: { modified: string[]; deleted: string[] };
      };
      expect(parsedStatus.manifest.trackedCount).toBeGreaterThan(15);
      expect(parsedStatus.manifest.deploy).toBe("standalone");
      expect(parsedStatus.local.modified).toEqual([]);
      expect(parsedStatus.local.deleted).toEqual([]);

      // Switch deploy target to vercel via CLI
      const toVercel = runCli(
        ["deploy", "vercel", "--bundled", "-y"],
        projectDir,
      );
      expect(toVercel.exitCode).toBe(0);
      expect(existsSync(join(projectDir, "vercel.json"))).toBe(true);
      expect(existsSync(join(projectDir, "api", "index.ts"))).toBe(true);

      // Dry-run update against bundled CLI template (already up to date)
      const dryRun = runCli(["update", "--bundled", "--dry-run"], projectDir);
      expect(dryRun.exitCode).toBe(0);
      expect(dryRun.stdout).toContain("Already up to date");

      // Adopt auto-detects both style and deploy, and baselines against upstream
      // so extra local core/ files and customized managed files are preserved safely
      rmSync(join(projectDir, MANTOU_MANIFEST_FILE));
      writeFileSync(
        join(projectDir, "core", "vite", "custom-mdx.ts"),
        "export const customMdx = true;\n",
      );
      writeFileSync(
        join(projectDir, "core", "client", "RouteProgress.tsx"),
        "// local custom progress\nexport function RouteProgress() { return null; }\n",
      );

      const adopt = runCli(["adopt", "--bundled"], projectDir);
      expect(adopt.exitCode).toBe(0);
      const adoptedManifest = readManifest(projectDir);
      expect(adoptedManifest?.style).toBe("scss");
      expect(adoptedManifest?.deploy).toBe("vercel");
      expect(
        adoptedManifest?.managedFiles["core/vite/custom-mdx.ts"],
      ).toBeUndefined();

      const postAdoptPlan = planUpdate({
        projectDir,
        upstreamTemplateDir: join(REPO_ROOT, "template"),
        manifest: adoptedManifest,
        force: false,
        syncDeps: true,
      });
      const postAdoptByPath = new Map(
        postAdoptPlan.files.map((f) => [f.path, f.action]),
      );
      expect(postAdoptByPath.get("core/vite/custom-mdx.ts")).toBe(
        "untracked-local",
      );
      expect(postAdoptByPath.get("core/client/RouteProgress.tsx")).toBe(
        "kept-local",
      );
      expect(postAdoptPlan.hasMutations).toBe(false);

      // Non-empty directory guard in CLI: aborts by default, succeeds with --merge / --empty, rejects conflicting flags
      const existingRepo = join(tempRoot, "existing-repo");
      mkdirSync(join(existingRepo, ".git"), { recursive: true });
      writeFileSync(
        join(existingRepo, ".git", "HEAD"),
        "ref: refs/heads/main\n",
      );
      writeFileSync(join(existingRepo, "README.md"), "# Keep My Readme\n");

      const blocked = runCli(
        ["create", "existing-repo", "-y", "--no-install", "--no-git"],
        tempRoot,
      );
      expect(blocked.exitCode).toBe(1);
      expect(blocked.stderr).toContain("not empty");
      expect(readFileSync(join(existingRepo, "README.md"), "utf8")).toBe(
        "# Keep My Readme\n",
      );

      const conflictingFlags = runCli(
        [
          "create",
          "existing-repo",
          "-y",
          "--merge",
          "--empty",
          "--no-install",
          "--no-git",
        ],
        tempRoot,
      );
      expect(conflictingFlags.exitCode).toBe(1);

      const mergedCli = runCli(
        [
          "create",
          "existing-repo",
          "-y",
          "--merge",
          "--no-install",
          "--no-git",
        ],
        tempRoot,
      );
      expect(mergedCli.exitCode).toBe(0);
      expect(readFileSync(join(existingRepo, "README.md"), "utf8")).toBe(
        "# Keep My Readme\n",
      );
      expect(existsSync(join(existingRepo, "package.json"))).toBe(true);

      const emptyTarget = join(tempRoot, "wipe-repo");
      mkdirSync(join(emptyTarget, ".git"), { recursive: true });
      writeFileSync(
        join(emptyTarget, ".git", "HEAD"),
        "ref: refs/heads/main\n",
      );
      writeFileSync(join(emptyTarget, "stale.txt"), "bye\n");

      const emptiedCli = runCli(
        ["create", "wipe-repo", "-y", "--empty", "--no-install", "--no-git"],
        tempRoot,
      );
      expect(emptiedCli.exitCode).toBe(0);
      expect(existsSync(join(emptyTarget, "stale.txt"))).toBe(false);
      expect(existsSync(join(emptyTarget, ".git", "HEAD"))).toBe(true);

      // Reject invalid flags clearly
      expect(
        runCli(["create", "bad-style", "-y", "--style", "less"], tempRoot)
          .exitCode,
      ).toBe(1);
      expect(
        runCli(
          ["create", "bad-template", "-y", "--template", "unknown"],
          tempRoot,
        ).exitCode,
      ).toBe(1);
      expect(
        runCli(["create", "bad-deploy", "-y", "--deploy", "ftp"], tempRoot)
          .exitCode,
      ).toBe(1);
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});
