import { fileURLToPath, URL } from "node:url";
import type { Plugin, PluginOption, UserConfig } from "vite";
import react from "@vitejs/plugin-react";
import { THEME_INIT_SCRIPT } from "../shared/csp.ts";
import { inlineSmallCssPlugin } from "./inline-css.ts";
import { prerenderPlugin } from "./prerender.ts";
import { readRootMetadataBase, routesCodegenPlugin } from "./routes-codegen.ts";
import { sitemapPlugin } from "./sitemap.ts";

export type DefaultTheme = "light" | "dark" | "system";

export interface MantouViteOptions {
  /** Default color theme when no user preference is stored (default: "system"). */
  defaultTheme?: DefaultTheme;
  /** Additional static paths (e.g. from a CMS or content folder) to include in sitemap & SSG prerendering. */
  extraStaticPaths?: () => readonly string[];
  /** Extra Vite plugins to include during the SSR prerender pass. */
  ssrPlugins?: PluginOption[];
  /** Maximum CSS asset size in bytes to inline into HTML during production builds (default: 16 KiB). */
  inlineCssMaxBytes?: number;
}

export type CreateViteConfigOptions = UserConfig & {
  mantou?: MantouViteOptions;
};

function themeBootstrapPlugin(defaultTheme: DefaultTheme): Plugin {
  return {
    name: "core-theme-bootstrap",
    transformIndexHtml(html) {
      const themeScriptTag = `<script data-default="${defaultTheme}">${THEME_INIT_SCRIPT}</script>`;
      return /<meta\s+charset="[^"]*"\s*\/?>/i.test(html)
        ? html.replace(
            /<meta\s+charset="[^"]*"\s*\/?>/i,
            (match) => `${match}\n    ${themeScriptTag}`,
          )
        : html.replace("<head>", `<head>\n    ${themeScriptTag}`);
    },
  };
}

export function createViteConfig(
  overrides: CreateViteConfigOptions = {},
): UserConfig {
  const apiTarget = process.env.API_URL ?? "http://localhost:3000";
  const appDir = fileURLToPath(new URL("../../src/app", import.meta.url));
  const routesOutFile = fileURLToPath(
    new URL("../client/routes.gen.d.ts", import.meta.url),
  );
  const sitemapBaseUrl =
    process.env.SITE_URL ??
    readRootMetadataBase(appDir) ??
    "https://example.com";

  const { mantou, plugins, resolve, server, preview, build, define, ...rest } =
    overrides;
  const defaultTheme: DefaultTheme = mantou?.defaultTheme ?? "system";
  const extraStaticPaths = mantou?.extraStaticPaths;

  const mergedDefine = {
    "import.meta.env.VITE_DEFAULT_THEME": JSON.stringify(defaultTheme),
    ...define,
  };

  const existingOutput = build?.rolldownOptions?.output;
  const mergedOutput = Array.isArray(existingOutput)
    ? existingOutput
    : {
        codeSplitting: {
          groups: [
            {
              name: "react-vendor",
              test: /[\\/]node_modules[\\/](?:react|react-dom|scheduler)[\\/]/,
              priority: 20,
            },
            {
              name: "router-vendor",
              test: /[\\/]node_modules[\\/]react-router[\\/]/,
              priority: 15,
            },
          ],
        },
        ...existingOutput,
      };

  return {
    ...rest,
    define: mergedDefine,
    plugins: [
      react(),
      themeBootstrapPlugin(defaultTheme),
      inlineSmallCssPlugin(mantou?.inlineCssMaxBytes),
      routesCodegenPlugin(appDir, routesOutFile),
      sitemapPlugin(appDir, sitemapBaseUrl, extraStaticPaths),
      prerenderPlugin(
        appDir,
        extraStaticPaths,
        mantou?.ssrPlugins,
        mergedDefine,
      ),
      ...(plugins ?? []),
    ],
    resolve: {
      ...resolve,
      alias: {
        "@": fileURLToPath(new URL("../../src", import.meta.url)),
        "@core": fileURLToPath(new URL("../../core", import.meta.url)),
        ...(typeof resolve?.alias === "object" && !Array.isArray(resolve.alias)
          ? resolve.alias
          : {}),
      },
    },
    build: {
      ...build,
      rolldownOptions: {
        ...build?.rolldownOptions,
        output: mergedOutput,
      },
    },
    server: {
      ...server,
      proxy: {
        "/api": apiTarget,
        ...server?.proxy,
      },
    },
    preview: {
      ...preview,
      proxy: {
        "/api": apiTarget,
        ...preview?.proxy,
      },
    },
  };
}
