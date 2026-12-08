import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  renderViteConfigForStyle,
  STYLE_PROFILES,
  writeStyleFiles,
  type StyleChoice,
} from "./styles.ts";

export type TemplateChoice = "default" | "minimal";

export interface TemplatePreset {
  id: TemplateChoice;
  label: string;
  hint: string;
}

export const TEMPLATE_PRESETS: Readonly<
  Record<TemplateChoice, TemplatePreset>
> = {
  default: {
    id: "default",
    label: "Full-stack starter",
    hint: "Home page with theme toggle, live /api/health check & quick-start card",
  },
  minimal: {
    id: "minimal",
    label: "Minimal canvas",
    hint: "Bare home page & /api/health — zero starter UI chrome",
  },
};

export const TEMPLATE_CHOICES: readonly TemplateChoice[] = [
  "default",
  "minimal",
];

export function isTemplateChoice(
  value: string | undefined,
): value is TemplateChoice {
  return value === "default" || value === "minimal";
}

export interface TemplateRenderContext {
  title: string;
  description: string;
  url: string;
  defaultTheme: "system" | "light" | "dark";
}

function formatProp(indent: string, key: string, value: string): string {
  const literal = JSON.stringify(value);
  const inline = `${indent}${key}: ${literal},`;
  if (inline.length <= 80) return inline;
  return `${indent}${key}:\n${indent}  ${literal},`;
}

function formatJsxText(
  indent: string,
  openTag: string,
  value: string,
  closeTag: string,
): string {
  const expr = `{${JSON.stringify(value)}}`;
  const inline = `${indent}${openTag}${expr}${closeTag}`;
  if (inline.length <= 80) return inline;
  return `${indent}${openTag}\n${indent}  ${expr}\n${indent}${closeTag}`;
}

function renderLayoutFile(
  style: StyleChoice,
  ctx: TemplateRenderContext,
): string {
  return `import type { ReactNode } from "react";
import type { Metadata } from "@core/client/meta";
import { RouteProgress } from "@core/client/RouteProgress";
import { useThemeShortcut } from "@core/client/theme";
import "${STYLE_PROFILES[style].entryImport}";

export const metadata: Metadata = {
${formatProp("  ", "metadataBase", ctx.url)}
  title: {
${formatProp("    ", "default", ctx.title)}
${formatProp("    ", "template", `%s — ${ctx.title}`)}
  },
${formatProp("  ", "description", ctx.description)}
  openGraph: {
    type: "website",
${formatProp("    ", "siteName", ctx.title)}
    locale: "en_US",
  },
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#fafaf9" },
    { media: "(prefers-color-scheme: dark)", color: "#141413" },
  ],
};

export default function RootLayout({ children }: { children: ReactNode }) {
  useThemeShortcut("d");

  return (
    <>
      <RouteProgress />
      {children}
    </>
  );
}
`;
}

function renderCssDefaultPage(
  style: "scss" | "css",
  ctx: TemplateRenderContext,
): string {
  const stylesHint =
    style === "css"
      ? "design tokens and plain CSS partials"
      : "design tokens and SCSS partials";

  return `import { useGet } from "@core/client/snag";
import { useTheme, type ThemePreference } from "@core/client/theme";

const THEME_OPTIONS: readonly ThemePreference[] = ["light", "dark", "system"];

export default function HomePage() {
  const { theme, setTheme } = useTheme();
  const { data: health, error } = useGet("/api/health", {
    errorRetryCount: 1,
  });

  const apiStatus = health
    ? "API online"
    : error
      ? "API offline"
      : "Checking API…";

  return (
    <main className="page-shell">
      <header className="hero">
        <div className="status-row">
          <span
            className={
              health
                ? "status-pill is-ok"
                : error
                  ? "status-pill is-error"
                  : "status-pill"
            }
          >
            <span className="status-dot" aria-hidden="true" />
            {apiStatus}
          </span>

          <div
            className="theme-toggle"
            role="group"
            aria-label="Theme preference"
          >
            {THEME_OPTIONS.map((option) => (
              <button
                key={option}
                type="button"
                className="theme-btn"
                aria-pressed={theme === option}
                onClick={() => setTheme(option)}
              >
                {option}
              </button>
            ))}
          </div>
        </div>

${formatJsxText("        ", "<h1>", ctx.title, "</h1>")}
${formatJsxText("        ", '<p className="lead">', ctx.description, "</p>")}
      </header>

      <section className="starter-card" aria-label="Getting started">
        <p>Start editing to make this project yours:</p>
        <ul className="starter-list">
          <li>
            <code>src/app/page.tsx</code> — home route (add folders with{" "}
            <code>page.tsx</code> for new routes)
          </li>
          <li>
            <code>src/app/layout.tsx</code> — root layout and document metadata
          </li>
          <li>
            <code>src/api/routes/</code> — ElysiaJS backend endpoints
          </li>
          <li>
            <code>src/styles/</code> — ${stylesHint}
          </li>
        </ul>
      </section>

      <footer className="starter-footer">
        <a href="/api">API Root</a>
        <a href="/api/docs">OpenAPI Docs</a>
        <a href="/api/health">Health Check</a>
      </footer>
    </main>
  );
}
`;
}

function renderTailwindDefaultPage(ctx: TemplateRenderContext): string {
  return `import { useGet } from "@core/client/snag";
import { useTheme, type ThemePreference } from "@core/client/theme";

const THEME_OPTIONS: readonly ThemePreference[] = ["light", "dark", "system"];

export default function HomePage() {
  const { theme, setTheme } = useTheme();
  const { data: health, error } = useGet("/api/health", {
    errorRetryCount: 1,
  });

  const apiStatus = health
    ? "API online"
    : error
      ? "API offline"
      : "Checking API…";

  const dotClass = health
    ? "bg-green-700 dark:bg-green-400"
    : error
      ? "bg-red-700 dark:bg-red-400"
      : "bg-stone-500 dark:bg-stone-400";

  return (
    <main className="mx-auto flex max-w-2xl flex-col gap-8 px-6 pt-20 pb-16">
      <header className="flex flex-col gap-3">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-3">
          <span className="inline-flex items-center gap-2 rounded-full border border-stone-200 bg-white px-3 py-1 text-xs text-stone-600 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-400">
            <span
              className={\`h-2 w-2 rounded-full \${dotClass}\`}
              aria-hidden="true"
            />
            {apiStatus}
          </span>

          <div
            className="inline-flex gap-0.5 rounded-lg border border-stone-200 bg-white p-0.5 dark:border-stone-800 dark:bg-stone-900"
            role="group"
            aria-label="Theme preference"
          >
            {THEME_OPTIONS.map((option) => (
              <button
                key={option}
                type="button"
                aria-pressed={theme === option}
                onClick={() => setTheme(option)}
                className={
                  theme === option
                    ? "cursor-pointer rounded-md bg-stone-100 px-2.5 py-1 text-xs font-medium capitalize text-stone-900 dark:bg-stone-800 dark:text-stone-100"
                    : "cursor-pointer rounded-md px-2.5 py-1 text-xs capitalize text-stone-500 hover:text-stone-900 dark:text-stone-400 dark:hover:text-stone-100"
                }
              >
                {option}
              </button>
            ))}
          </div>
        </div>

${formatJsxText("        ", '<h1 className="text-3xl font-semibold tracking-tight">', ctx.title, "</h1>")}
${formatJsxText("        ", '<p className="text-base text-stone-600 dark:text-stone-400">', ctx.description, "</p>")}
      </header>

      <section
        className="flex flex-col gap-3 rounded-lg border border-stone-200 bg-white p-5 dark:border-stone-800 dark:bg-stone-900"
        aria-label="Getting started"
      >
        <p className="text-sm font-medium">
          Start editing to make this project yours:
        </p>
        <ul className="flex list-disc flex-col gap-2 pl-5 text-sm text-stone-600 dark:text-stone-400">
          <li>
            <code className="rounded bg-stone-100 px-1.5 py-0.5 font-mono text-xs text-stone-900 dark:bg-stone-800 dark:text-stone-100">
              src/app/page.tsx
            </code>{" "}
            — home route (add folders with{" "}
            <code className="rounded bg-stone-100 px-1.5 py-0.5 font-mono text-xs text-stone-900 dark:bg-stone-800 dark:text-stone-100">
              page.tsx
            </code>{" "}
            for new routes)
          </li>
          <li>
            <code className="rounded bg-stone-100 px-1.5 py-0.5 font-mono text-xs text-stone-900 dark:bg-stone-800 dark:text-stone-100">
              src/app/layout.tsx
            </code>{" "}
            — root layout and document metadata
          </li>
          <li>
            <code className="rounded bg-stone-100 px-1.5 py-0.5 font-mono text-xs text-stone-900 dark:bg-stone-800 dark:text-stone-100">
              src/api/routes/
            </code>{" "}
            — ElysiaJS backend endpoints
          </li>
          <li>
            <code className="rounded bg-stone-100 px-1.5 py-0.5 font-mono text-xs text-stone-900 dark:bg-stone-800 dark:text-stone-100">
              src/styles/main.css
            </code>{" "}
            — Tailwind CSS v4 entry and theme variants
          </li>
        </ul>
      </section>

      <footer className="flex flex-wrap gap-5 border-t border-stone-200 pt-5 text-sm dark:border-stone-800">
        <a
          href="/api"
          className="text-blue-600 hover:underline dark:text-blue-400"
        >
          API Root
        </a>
        <a
          href="/api/docs"
          className="text-blue-600 hover:underline dark:text-blue-400"
        >
          OpenAPI Docs
        </a>
        <a
          href="/api/health"
          className="text-blue-600 hover:underline dark:text-blue-400"
        >
          Health Check
        </a>
      </footer>
    </main>
  );
}
`;
}

function renderMinimalCssPage(ctx: TemplateRenderContext): string {
  return `export default function HomePage() {
  return (
    <main className="page-shell">
${formatJsxText("      ", "<h1>", ctx.title, "</h1>")}
${formatJsxText("      ", '<p className="lead">', ctx.description, "</p>")}
    </main>
  );
}
`;
}

function renderMinimalTailwindPage(ctx: TemplateRenderContext): string {
  return `export default function HomePage() {
  return (
    <main className="mx-auto flex max-w-2xl flex-col gap-3 px-6 pt-20 pb-16">
${formatJsxText("      ", '<h1 className="text-3xl font-semibold tracking-tight">', ctx.title, "</h1>")}
${formatJsxText("      ", '<p className="text-base text-stone-600 dark:text-stone-400">', ctx.description, "</p>")}
    </main>
  );
}
`;
}

const TAILWIND_ERROR_PAGE = `import { isRouteErrorResponse, useRouteError } from "react-router";
import { AppLink } from "@core/client/link";

export default function RouteErrorPage() {
  const error = useRouteError();

  let title = "Something went wrong";
  let detail = "An unexpected error occurred while loading this page.";

  if (isRouteErrorResponse(error)) {
    title = \`\${error.status} \${error.statusText}\`.trim();
    if (typeof error.data === "string" && error.data.length > 0) {
      detail = error.data;
    }
  } else if (import.meta.env.DEV && error instanceof Error) {
    detail = error.message;
  }

  return (
    <main className="mx-auto flex max-w-2xl flex-col gap-4 px-6 pt-20 pb-16">
      <h1 className="text-3xl font-semibold tracking-tight">{title}</h1>
      <p className="text-base text-stone-600 dark:text-stone-400">{detail}</p>
      <p>
        <AppLink
          to="/"
          className="text-blue-600 hover:underline dark:text-blue-400"
        >
          Back to home
        </AppLink>
      </p>
    </main>
  );
}
`;

const TAILWIND_NOT_FOUND_PAGE = `import { AppLink } from "@core/client/link";

export default function NotFoundPage() {
  return (
    <main className="mx-auto flex max-w-2xl flex-col gap-4 px-6 pt-20 pb-16">
      <h1 className="text-3xl font-semibold tracking-tight">
        404 — Page not found
      </h1>
      <p className="text-base text-stone-600 dark:text-stone-400">
        The page you are looking for does not exist or has moved.
      </p>
      <p>
        <AppLink
          to="/"
          className="text-blue-600 hover:underline dark:text-blue-400"
        >
          Return home
        </AppLink>
      </p>
    </main>
  );
}
`;

export function renderApiIndexFile(ctx: { title: string }): string {
  const apiTitle = `${ctx.title} API`;
  const apiDescription = `Backend API powering ${ctx.title}.`;
  return `import { Elysia } from "elysia";
import type { OpenApiMetadata } from "@core/server/plugins/openapi.js";
import { healthRoute } from "./routes/health.js";
import { welcomeRoute } from "./routes/welcome.js";

export const apiMeta: OpenApiMetadata = {
${formatProp("  ", "title", apiTitle)}
${formatProp("  ", "description", apiDescription)}
  version: "1.0.0",
};

export const apiRoutes = new Elysia().use(healthRoute).use(welcomeRoute);
`;
}

export function renderWelcomeRouteFile(ctx: { title: string }): string {
  const apiTitle = `${ctx.title} API`;
  const apiDescription = `Backend API powering ${ctx.title}.`;
  return `import { Elysia, t } from "elysia";

export const welcomeRoute = new Elysia({ name: "welcome-route" }).get(
  "/",
  ({ request }) => {
    const docsUrl = new URL("/api/docs", request.url).toString();
    const healthUrl = new URL("/api/health", request.url).toString();

    return {
${formatProp("      ", "name", apiTitle)}
${formatProp("      ", "message", apiDescription)}
      version: "1.0.0",
      docs: docsUrl,
      health: healthUrl,
    };
  },
  {
    response: {
      200: t.Object({
        name: t.String(),
        message: t.String(),
        version: t.String(),
        docs: t.String(),
        health: t.String(),
      }),
    },
    detail: {
      summary: "API Root",
      description: "Service metadata and links to API endpoints.",
      tags: ["General"],
    },
  },
);
`;
}

export function applyTemplateAndStyle(
  targetDir: string,
  template: TemplateChoice,
  style: StyleChoice,
  ctx: TemplateRenderContext,
): void {
  const isMinimal = template === "minimal";

  // 1. Write style files (scss / css / tailwind)
  writeStyleFiles(targetDir, style, isMinimal);

  // 2. Write matching vite.config.ts
  writeFileSync(
    join(targetDir, "vite.config.ts"),
    renderViteConfigForStyle(style, ctx.defaultTheme),
    "utf8",
  );

  // 3. Write personalized layout, API metadata, and welcome route
  writeFileSync(
    join(targetDir, "src", "app", "layout.tsx"),
    renderLayoutFile(style, ctx),
    "utf8",
  );
  writeFileSync(
    join(targetDir, "src", "api", "index.ts"),
    renderApiIndexFile(ctx),
    "utf8",
  );
  writeFileSync(
    join(targetDir, "src", "api", "routes", "welcome.ts"),
    renderWelcomeRouteFile(ctx),
    "utf8",
  );

  // 4. Write starter page & boundary components tailored to template + style
  if (style === "tailwind") {
    writeFileSync(
      join(targetDir, "src", "app", "page.tsx"),
      isMinimal
        ? renderMinimalTailwindPage(ctx)
        : renderTailwindDefaultPage(ctx),
      "utf8",
    );
    writeFileSync(
      join(targetDir, "src", "app", "error.tsx"),
      TAILWIND_ERROR_PAGE,
      "utf8",
    );
    writeFileSync(
      join(targetDir, "src", "app", "not-found.tsx"),
      TAILWIND_NOT_FOUND_PAGE,
      "utf8",
    );
    return;
  }

  writeFileSync(
    join(targetDir, "src", "app", "page.tsx"),
    isMinimal ? renderMinimalCssPage(ctx) : renderCssDefaultPage(style, ctx),
    "utf8",
  );
}
