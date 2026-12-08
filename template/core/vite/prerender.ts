import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import react from "@vitejs/plugin-react";
import { build as viteBuild, type Plugin, type PluginOption } from "vite";
import { discoverAppRoutes } from "./routes-codegen.ts";

export interface PrerenderMetaTag {
  attr: "name" | "property";
  key: string;
  content: string;
  media?: string;
}

export interface PrerenderLinkTag {
  rel: string;
  href: string;
}

export interface PrerenderHeadMeta {
  title: string;
  description?: string;
  canonicalUrl?: string;
  noIndex: boolean;
  metaTags: readonly PrerenderMetaTag[];
  linkTags: readonly PrerenderLinkTag[];
}

type PrerenderResult =
  | { skipped: true }
  | { skipped: false; appHtml: string; headMeta: PrerenderHeadMeta };

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function renderHeadTags(headMeta: PrerenderHeadMeta): string {
  const lines: string[] = [];

  for (const tag of headMeta.metaTags) {
    const mediaAttr = tag.media ? ` media="${escapeHtml(tag.media)}"` : "";
    lines.push(
      `    <meta ${tag.attr}="${escapeHtml(tag.key)}" content="${escapeHtml(tag.content)}"${mediaAttr} data-meta="managed">`,
    );
  }

  for (const tag of headMeta.linkTags) {
    lines.push(
      `    <link rel="${escapeHtml(tag.rel)}" href="${escapeHtml(tag.href)}" data-meta="managed">`,
    );
  }

  return lines.join("\n");
}

export function applyPrerenderedHtml(
  shellHtml: string,
  routePath: string,
  appHtml: string,
  headMeta: PrerenderHeadMeta,
): string {
  let html = shellHtml.replace(
    /<div id="root"><\/div>/,
    () =>
      `<div id="root" data-ssg-route="${escapeHtml(routePath)}">${appHtml}</div>`,
  );

  if (headMeta.title) {
    html = html.replace(
      /<title>[\s\S]*?<\/title>/,
      () => `<title>${escapeHtml(headMeta.title)}</title>`,
    );
  }

  // Strip any previously managed metadata tags before injecting route tags.
  html = html.replace(
    /\s*<(?:meta|link)\b[^>]*\bdata-meta="managed"[^>]*>/g,
    "",
  );

  const renderedTags = renderHeadTags(headMeta);
  if (renderedTags) {
    html = html.replace("</head>", () => `${renderedTags}\n  </head>`);
  }

  return html;
}

interface SsrEntryModule {
  renderRoute(pathname: string): Promise<PrerenderResult>;
}

export function prerenderPlugin(
  appDir: string,
  getExtraPaths?: () => readonly string[],
  ssrPlugins?: PluginOption[],
  ssrDefine?: Record<string, unknown>,
): Plugin {
  let rootDir = process.cwd();
  let outDir = "dist";
  let isSsrBuild = false;

  return {
    name: "core-ssg-prerender",
    apply: "build",
    configResolved(config) {
      rootDir = config.root;
      outDir = resolve(config.root, config.build.outDir);
      isSsrBuild = Boolean(config.build.ssr);
    },
    async closeBundle() {
      if (isSsrBuild || process.env.SKIP_PRERENDER === "true") {
        return;
      }

      const indexPath = join(outDir, "index.html");
      if (!existsSync(indexPath)) {
        return;
      }

      const shellHtml = readFileSync(indexPath, "utf8");
      // Preserve an empty-root SPA shell for dynamic routes and 404 fallbacks.
      writeFileSync(join(outDir, "_shell.html"), shellHtml, "utf8");

      const staticPaths = [
        ...new Set([
          ...discoverAppRoutes(appDir)
            .filter((route) => !route.isDynamic)
            .map((route) => route.routePath),
          ...(getExtraPaths ? getExtraPaths() : []),
        ]),
      ];
      if (staticPaths.length === 0) {
        return;
      }

      const ssrOutDir = join(rootDir, "node_modules", ".tmp", "ssr-prerender");
      const entryServerPath = fileURLToPath(
        new URL("../client/entry-server.ts", import.meta.url),
      );

      try {
        await viteBuild({
          configFile: false,
          root: rootDir,
          logLevel: "silent",
          ...(ssrDefine ? { define: ssrDefine } : {}),
          plugins: [...(ssrPlugins ?? []), react()],
          resolve: {
            alias: {
              "@": fileURLToPath(new URL("../../src", import.meta.url)),
              "@core": fileURLToPath(new URL("../../core", import.meta.url)),
            },
          },
          build: {
            ssr: entryServerPath,
            outDir: ssrOutDir,
            emptyOutDir: true,
            minify: false,
            rolldownOptions: {
              output: {
                entryFileNames: "entry-server.mjs",
              },
            },
          },
        });

        const builtEntry = join(ssrOutDir, "entry-server.mjs");
        const entryUrl = `${pathToFileURL(builtEntry).href}?t=${Date.now()}`;
        const ssrModule = (await import(entryUrl)) as SsrEntryModule;

        for (const routePath of staticPaths) {
          const rendered = await ssrModule.renderRoute(routePath);
          if (rendered.skipped) {
            continue;
          }

          const finalHtml = applyPrerenderedHtml(
            shellHtml,
            routePath,
            rendered.appHtml,
            rendered.headMeta,
          );

          const targetPath =
            routePath === "/"
              ? indexPath
              : join(outDir, routePath.replace(/^\/+/, ""), "index.html");
          mkdirSync(dirname(targetPath), { recursive: true });
          writeFileSync(targetPath, finalHtml, "utf8");
        }
      } finally {
        rmSync(ssrOutDir, { recursive: true, force: true });
      }
    },
  };
}
