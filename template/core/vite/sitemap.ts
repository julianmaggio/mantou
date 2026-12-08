import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Plugin } from "vite";
import { discoverAppRoutes } from "./routes-codegen.ts";

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

export function buildSitemapXml(
  siteUrl: string,
  paths: readonly string[],
): string {
  const base = siteUrl.replace(/\/$/, "");
  const uniquePaths = [...new Set(paths)].sort((a, b) => {
    if (a === "/") return -1;
    if (b === "/") return 1;
    return a.localeCompare(b);
  });

  const urls = uniquePaths.map((path) => {
    const loc = path === "/" ? `${base}/` : `${base}${path}`;
    return `  <url>\n    <loc>${escapeXml(loc)}</loc>\n  </url>`;
  });

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...urls,
    "</urlset>",
    "",
  ].join("\n");
}

export function sitemapPlugin(
  appDir: string,
  siteUrl: string,
  getExtraPaths?: () => readonly string[],
): Plugin {
  let outDir = "dist";
  const base = siteUrl.replace(/\/$/, "");

  return {
    name: "core-sitemap",
    apply: "build",
    configResolved(config) {
      outDir = config.build.outDir;
    },
    generateBundle() {
      const staticPaths = discoverAppRoutes(appDir)
        .filter((route) => !route.isDynamic && !route.noIndex)
        .map((route) => route.routePath);
      const extraPaths = getExtraPaths ? getExtraPaths() : [];

      this.emitFile({
        type: "asset",
        fileName: "sitemap.xml",
        source: buildSitemapXml(base, [...staticPaths, ...extraPaths]),
      });
    },
    closeBundle() {
      const robotsPath = join(outDir, "robots.txt");
      const sitemapLine = `Sitemap: ${base}/sitemap.xml`;
      if (!existsSync(robotsPath)) {
        writeFileSync(
          robotsPath,
          `User-agent: *\nAllow: /\n\n${sitemapLine}\n`,
          "utf8",
        );
        return;
      }

      const current = readFileSync(robotsPath, "utf8");
      if (!/^Sitemap:/m.test(current)) {
        const trimmed = current.trimEnd();
        writeFileSync(robotsPath, `${trimmed}\n\n${sitemapLine}\n`, "utf8");
      }
    },
  };
}
