import { describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { matchRoutes } from "react-router";
import {
  applyTitleTemplate,
  computeDocumentMeta,
  type Metadata,
} from "../core/client/meta.js";
import {
  buildRoutesFromGlobs,
  resolveRouteMeta,
  segmentToRoutePath,
  type ComponentModule,
  type LayoutModule,
  type LayoutProps,
  type PageLoader,
  type PageModule,
} from "../core/client/router-core.js";
import { inlineCssLinks } from "../core/vite/inline-css.ts";
import { applyPrerenderedHtml } from "../core/vite/prerender.ts";
import {
  discoverAppRoutes,
  readRootMetadataBase,
  renderRoutesTypeFile,
  routeFromRelativeDir,
} from "../core/vite/routes-codegen.ts";
import { buildSitemapXml } from "../core/vite/sitemap.ts";

function makeLayout(label: string): LayoutModule {
  const Layout = ({ children }: LayoutProps) => children;
  Object.defineProperty(Layout, "name", { value: label });
  return { default: Layout };
}

function makeComponent(label: string): ComponentModule {
  const Component = () => null;
  Object.defineProperty(Component, "name", { value: label });
  return { default: Component };
}

function makePage(label: string, title?: string): PageLoader {
  const Page = () => null;
  Object.defineProperty(Page, "name", { value: label });
  return async () => ({
    default: Page,
    meta: title ? { title } : undefined,
  });
}

describe("core/client/router-core", () => {
  it("transforms Next.js App Router segments into React Router path syntax", () => {
    expect(segmentToRoutePath("about")).toBe("about");
    expect(segmentToRoutePath("[slug]")).toBe(":slug");
    expect(segmentToRoutePath("[...path]")).toBe("*");
    expect(segmentToRoutePath("[[...path]]")).toBe("*");
    expect(segmentToRoutePath("(marketing)")).toBeUndefined();
  });

  it("resolves both static and functional dynamic route metadata", () => {
    const staticMeta = resolveRouteMeta(
      { title: "About", noIndex: true },
      { params: {}, data: undefined },
    );
    expect(staticMeta).toEqual({ title: "About", noIndex: true });

    const dynamicMeta = resolveRouteMeta(
      ({ params, data }) => ({
        title: `Post: ${params.slug}`,
        description: String((data as { summary?: string })?.summary ?? ""),
      }),
      { params: { slug: "hello-world" }, data: { summary: "A test post" } },
    );
    expect(dynamicMeta).toEqual({
      title: "Post: hello-world",
      description: "A test post",
    });
  });

  it("builds nested layouts, standalone pages, route groups, dynamic routes, catch-alls, and 404s", async () => {
    const rootLayout = makeLayout("RootLayout");
    const rootError = makeComponent("RootError");
    const rootNotFound = makeComponent("RootNotFound");
    const marketingLayout = makeLayout("MarketingLayout");
    const blogLayout = makeLayout("BlogLayout");
    const blogLoading = makeComponent("BlogLoading");

    const routes = buildRoutesFromGlobs({
      layouts: {
        "../../src/app/layout.tsx": rootLayout,
        "../../src/app/(marketing)/layout.tsx": marketingLayout,
        "../../src/app/blog/layout.tsx": blogLayout,
      },
      errors: {
        "../../src/app/error.tsx": rootError,
      },
      loadings: {
        "../../src/app/blog/loading.tsx": blogLoading,
      },
      notFounds: {
        "../../src/app/not-found.tsx": rootNotFound,
      },
      pages: {
        "../../src/app/page.tsx": makePage("HomePage", "Home"),
        "../../src/app/about/page.tsx": makePage("AboutPage", "About"),
        "../../src/app/(marketing)/pricing/page.tsx": makePage(
          "PricingPage",
          "Pricing",
        ),
        "../../src/app/blog/page.tsx": makePage("BlogPage", "Blog"),
        "../../src/app/blog/featured/page.tsx": makePage("FeaturedPostPage"),
        "../../src/app/blog/[slug]/page.tsx": makePage("PostDetailPage"),
        "../../src/app/docs/[...slug]/page.tsx": makePage("DocsPage"),
        "../../src/app/_private/ignored/page.tsx": makePage("IgnoredPage"),
      },
    });

    expect(routes).toHaveLength(1);
    const root = routes[0];
    expect(root?.path).toBe("/");
    expect(root?.Component?.displayName).toBe("Layout(RootLayout)");
    expect(root?.children?.[0]?.ErrorBoundary).toBe(rootError.default);

    const homeMatches = matchRoutes(routes, "/");
    expect(homeMatches).toHaveLength(3);
    expect(homeMatches?.at(-1)?.route.index).toBe(true);

    const aboutMatches = matchRoutes(routes, "/about");
    expect(aboutMatches).toHaveLength(3);
    expect(aboutMatches?.[0]?.route.Component?.displayName).toBe(
      "Layout(RootLayout)",
    );
    expect(aboutMatches?.at(-1)?.route.path).toBe("about");
    const aboutLazy = aboutMatches?.at(-1)?.route.lazy;
    expect(typeof aboutLazy).toBe("function");
    if (typeof aboutLazy === "function") {
      const resolved = await aboutLazy();
      expect(resolved.Component?.name).toBe("AboutPage");
      expect(resolved.handle).toEqual({ metadata: { title: "About" } });
    }

    const blogMatches = matchRoutes(routes, "/blog");
    expect(blogMatches).toHaveLength(4);
    expect(blogMatches?.[2]?.route.Component?.displayName).toBe(
      "Layout(BlogLayout)",
    );
    expect(blogMatches?.[2]?.route.HydrateFallback).toBe(blogLoading.default);
    expect(blogMatches?.[3]?.route.index).toBe(true);

    const pricingMatches = matchRoutes(routes, "/pricing");
    expect(
      pricingMatches
        ?.map((m) => m.route.Component?.displayName)
        .filter(Boolean),
    ).toEqual(["Layout(RootLayout)", "Layout(MarketingLayout)"]);

    const featuredMatches = matchRoutes(routes, "/blog/featured");
    expect(featuredMatches?.at(-1)?.route.path).toBe("featured");

    const postMatches = matchRoutes(routes, "/blog/hello-world");
    expect(postMatches?.at(-1)?.route.path).toBe(":slug");
    expect(postMatches?.at(-1)?.params.slug).toBe("hello-world");

    const docsMatches = matchRoutes(routes, "/docs/guides/getting-started");
    expect(docsMatches?.at(-1)?.route.path).toBe("*");
    expect(docsMatches?.at(-1)?.params["*"]).toBe("guides/getting-started");

    const privateMatches = matchRoutes(routes, "/_private/ignored");
    expect(privateMatches?.at(-1)?.route.Component).toBe(rootNotFound.default);

    const missingMatches = matchRoutes(routes, "/does/not/exist");
    expect(missingMatches?.at(-1)?.route.Component).toBe(rootNotFound.default);
  });

  it("nests sibling error.tsx and not-found.tsx inside a directory's layout.tsx", () => {
    const blogLayout = makeLayout("BlogLayout");
    const blogError = makeComponent("BlogError");
    const blogNotFound = makeComponent("BlogNotFound");

    const routes = buildRoutesFromGlobs({
      layouts: {
        "../../src/app/blog/layout.tsx": blogLayout,
      },
      errors: {
        "../../src/app/blog/error.tsx": blogError,
      },
      notFounds: {
        "../../src/app/blog/not-found.tsx": blogNotFound,
      },
      pages: {
        "../../src/app/blog/page.tsx": makePage("BlogPage"),
      },
    });

    const missingInBlog = matchRoutes(routes, "/blog/a/b/c");
    expect(missingInBlog?.map((m) => m.route.Component?.displayName)).toContain(
      "Layout(BlogLayout)",
    );
    expect(
      missingInBlog?.some((m) => m.route.ErrorBoundary === blogError.default),
    ).toBe(true);
    expect(missingInBlog?.at(-1)?.route.Component).toBe(blogNotFound.default);
  });

  it("supports eager PageModule entries alongside lazy PageLoaders and propagates prerender flag", () => {
    const Home = () => null;
    const eagerHome: PageModule = {
      default: Home,
      meta: { title: "Home" },
      prerender: false,
    };

    const routes = buildRoutesFromGlobs({
      pages: {
        "../../src/app/page.tsx": eagerHome,
        "../../src/app/about/page.tsx": makePage("AboutPage", "About"),
      },
    });

    const homeMatches = matchRoutes(routes, "/");
    const homeRoute = homeMatches?.at(-1)?.route;
    expect(homeRoute?.Component).toBe(Home);
    expect(homeRoute?.lazy).toBeUndefined();
    expect(homeRoute?.handle).toEqual({
      metadata: { title: "Home" },
      prerender: false,
    });

    const aboutMatches = matchRoutes(routes, "/about");
    expect(typeof aboutMatches?.at(-1)?.route.lazy).toBe("function");
  });
});

describe("core/vite/inline-css & core/vite/prerender", () => {
  it("inlines small local CSS assets and keeps oversized or remote stylesheets external", () => {
    const html = [
      "<html><head>",
      '<link rel="stylesheet" crossorigin href="/assets/small.css">',
      '<link rel="stylesheet" crossorigin href="/assets/large.css">',
      '<link rel="stylesheet" href="https://cdn.example.com/ext.css">',
      "</head></html>",
    ].join("\n");

    const assets: Record<string, string> = {
      "assets/small.css": "body{margin:0}",
      "assets/large.css": "a{color:red}".repeat(2000),
    };

    const result = inlineCssLinks(html, (key) => assets[key], 1024);
    expect(result.inlinedKeys).toEqual(["assets/small.css"]);
    expect(result.html).toContain("<style>body{margin:0}</style>");
    expect(result.html).toContain('href="/assets/large.css"');
    expect(result.html).toContain('href="https://cdn.example.com/ext.css"');
  });

  it("injects prerendered markup and updates route-specific head metadata", () => {
    const shell = [
      "<!doctype html>",
      '<html lang="en">',
      "  <head>",
      '    <meta charset="UTF-8" />',
      "    <title>Default</title>",
      '    <meta name="description" content="Stale desc" data-meta="managed">',
      "  </head>",
      "  <body>",
      '    <div id="root"></div>',
      "  </body>",
      "</html>",
    ].join("\n");

    const computed = computeDocumentMeta(
      [
        {
          handle: {
            metadata: {
              metadataBase: "https://example.com",
              title: { default: "Site", template: "% | Mantou" },
              openGraph: { type: "website", siteName: "Mantou" },
              twitter: { card: "summary" },
            } satisfies Metadata,
          },
          params: {},
          data: undefined,
        },
        {
          handle: {
            metadata: {
              title: "About",
              description: "About this app.",
              openGraph: { images: "/og.png" },
              robots: { index: false, follow: false },
            } satisfies Metadata,
          },
          params: {},
          data: undefined,
        },
      ],
      "/about",
    );

    const rendered = applyPrerenderedHtml(
      shell,
      "/about",
      "<main><h1>About</h1></main>",
      computed,
    );

    expect(rendered).toContain(
      '<div id="root" data-ssg-route="/about"><main><h1>About</h1></main></div>',
    );
    expect(rendered).toContain("<title>About | Mantou</title>");
    expect(rendered).not.toContain("Stale desc");
    expect(rendered).toContain(
      '<meta name="description" content="About this app." data-meta="managed">',
    );
    expect(rendered).toContain(
      '<meta property="og:url" content="https://example.com/about" data-meta="managed">',
    );
    expect(rendered).toContain(
      '<meta property="og:image" content="https://example.com/og.png" data-meta="managed">',
    );
    expect(rendered).toContain(
      '<meta name="robots" content="noindex, nofollow" data-meta="managed">',
    );
    expect(rendered).toContain(
      '<link rel="canonical" href="https://example.com/about" data-meta="managed">',
    );
  });

  it("supports %s and % title templates, absolute titles, nested layout merging, and custom meta tags", () => {
    expect(applyTitleTemplate("% | Mantou", "Docs")).toBe("Docs | Mantou");
    expect(applyTitleTemplate("%s — Docs", "Intro")).toBe("Intro — Docs");

    const rootMeta: Metadata = {
      metadataBase: "https://example.com",
      title: { default: "Mantou", template: "% | Mantou" },
      description: "Root desc",
      openGraph: { type: "website", siteName: "Mantou" },
      themeColor: [
        { media: "(prefers-color-scheme: light)", color: "#fafaf9" },
        { media: "(prefers-color-scheme: dark)", color: "#141413" },
      ],
    };

    const homeDoc = computeDocumentMeta(
      [{ handle: { metadata: rootMeta }, params: {}, data: undefined }],
      "/",
    );
    expect(homeDoc.title).toBe("Mantou");
    expect(homeDoc.canonicalUrl).toBe("https://example.com/");

    const absoluteDoc = computeDocumentMeta(
      [
        { handle: { metadata: rootMeta }, params: {}, data: undefined },
        {
          handle: {
            metadata: {
              title: { default: "Blog", template: "%s — Blog" },
              other: { "custom:tag": "value" },
            } satisfies Metadata,
          },
          params: {},
          data: undefined,
        },
        {
          handle: {
            metadata: ({
              params,
            }: {
              params: Record<string, string | undefined>;
            }) => ({
              title: { absolute: `Exact ${params.slug}` },
              alternates: { canonical: `/custom/${params.slug}` },
              keywords: ["web", "bun"],
            }),
          },
          params: { slug: "post" },
          data: undefined,
        },
      ],
      "/blog/post",
    );

    expect(absoluteDoc.title).toBe("Exact post");
    expect(absoluteDoc.canonicalUrl).toBe("https://example.com/custom/post");
    expect(
      absoluteDoc.metaTags.find((t) => t.key === "keywords")?.content,
    ).toBe("web, bun");
    expect(
      absoluteDoc.metaTags.find((t) => t.key === "custom:tag")?.content,
    ).toBe("value");
    expect(
      absoluteDoc.metaTags.filter((t) => t.key === "theme-color"),
    ).toHaveLength(2);
  });
});

describe("core/vite/routes-codegen & sitemap", () => {
  it("converts relative directories into route paths and TypeScript route literals", () => {
    expect(routeFromRelativeDir("")).toEqual({
      routePath: "/",
      typeLiteral: '"/"',
      isDynamic: false,
    });
    expect(routeFromRelativeDir("(marketing)/pricing")).toEqual({
      routePath: "/pricing",
      typeLiteral: '"/pricing"',
      isDynamic: false,
    });
    expect(routeFromRelativeDir("blog/[slug]")).toEqual({
      routePath: "/blog/:slug",
      typeLiteral: "`/blog/${string}`",
      isDynamic: true,
    });
    expect(routeFromRelativeDir("docs/[...slug]")).toEqual({
      routePath: "/docs/*",
      typeLiteral: "`/docs/${string}`",
      isDynamic: true,
    });
  });

  it("discovers real src/app routes, noIndex flags, and generates sitemap XML", () => {
    const appDir = resolve(import.meta.dir, "..", "src/app");
    const routes = discoverAppRoutes(appDir);

    const home = routes.find((r) => r.routePath === "/");
    expect(home).toBeDefined();
    expect(home?.noIndex).toBe(false);

    const generated = renderRoutesTypeFile(routes);
    expect(generated).toContain("export type AppRoute = ");
    expect(generated).toContain('"/"');

    const baseUrl = (
      readRootMetadataBase(appDir) ?? "https://example.com"
    ).replace(/\/$/, "");
    const indexablePaths = routes
      .filter((r) => !r.isDynamic && !r.noIndex)
      .map((r) => r.routePath);
    const xml = buildSitemapXml(baseUrl, indexablePaths);
    expect(xml).toContain(`<loc>${baseUrl}/</loc>`);

    // Verify noIndex route detection in an isolated temp app directory
    const tempRoot = mkdtempSync(join(tmpdir(), "mantou-routes-"));
    try {
      const tempApp = join(tempRoot, "app");
      mkdirSync(join(tempApp, "private"), { recursive: true });
      writeFileSync(
        join(tempApp, "private", "page.tsx"),
        `export const metadata = { robots: { index: false } }; export default function P() { return null; }`,
      );

      expect(discoverAppRoutes(tempApp)[0]?.noIndex).toBe(true);
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});
