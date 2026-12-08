import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type StyleChoice = "scss" | "css" | "tailwind";

export interface StyleProfile {
  id: StyleChoice;
  label: string;
  hint: string;
  entryImport: string;
  devDependencies: Readonly<Record<string, string>>;
}

export const STYLE_PROFILES: Readonly<Record<StyleChoice, StyleProfile>> = {
  scss: {
    id: "scss",
    label: "SCSS",
    hint: "CSS custom property tokens & modular .scss partials",
    entryImport: "@/styles/main.scss",
    devDependencies: {
      sass: "^1.102.0",
    },
  },
  css: {
    id: "css",
    label: "Plain CSS",
    hint: "Standard CSS custom properties & native nesting (no Sass)",
    entryImport: "@/styles/main.css",
    devDependencies: {},
  },
  tailwind: {
    id: "tailwind",
    label: "Tailwind CSS v4",
    hint: "@tailwindcss/vite with data-theme dark mode support",
    entryImport: "@/styles/main.css",
    devDependencies: {
      "@tailwindcss/vite": "^4.3.5",
      tailwindcss: "^4.3.5",
    },
  },
};

export const STYLE_CHOICES: readonly StyleChoice[] = [
  "scss",
  "css",
  "tailwind",
];

/** Dev dependencies managed exclusively by style selection (swapped per style). */
export const STYLE_MANAGED_DEV_DEPS = new Set([
  "sass",
  "tailwindcss",
  "@tailwindcss/vite",
]);

export function isStyleChoice(value: string | undefined): value is StyleChoice {
  return value === "scss" || value === "css" || value === "tailwind";
}

export function detectProjectStyle(pkg: {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}): StyleChoice {
  const allDeps = { ...pkg.dependencies, ...pkg.devDependencies };
  if ("tailwindcss" in allDeps || "@tailwindcss/vite" in allDeps) {
    return "tailwind";
  }
  if ("sass" in allDeps) {
    return "scss";
  }
  return "css";
}

export function renderViteConfigForStyle(
  style: StyleChoice,
  defaultTheme: "system" | "light" | "dark" = "system",
): string {
  const hasCustomTheme = defaultTheme !== "system";

  if (style === "tailwind") {
    const themeLine = hasCustomTheme
      ? `\n      defaultTheme: ${JSON.stringify(defaultTheme)},`
      : "";
    return `import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";
import { createViteConfig } from "./core/vite/config.ts";

export default defineConfig(
  createViteConfig({
    plugins: [tailwindcss()],
    mantou: {${themeLine}
      ssrPlugins: [tailwindcss()],
    },
  }),
);
`;
  }

  if (hasCustomTheme) {
    return `import { defineConfig } from "vite";
import { createViteConfig } from "./core/vite/config.ts";

export default defineConfig(
  createViteConfig({
    mantou: {
      defaultTheme: ${JSON.stringify(defaultTheme)},
    },
  }),
);
`;
  }

  return `import { defineConfig } from "vite";
import { createViteConfig } from "./core/vite/config.ts";

export default defineConfig(createViteConfig());
`;
}

const TOKENS_CSS = `:root {
  /* Colors */
  --color-bg: #fafaf9;
  --color-surface: #ffffff;
  --color-fg: #1c1917;
  --color-muted: #57534e;
  --color-border: #e7e5e4;
  --color-accent: #2563eb;
  --color-accent-hover: #1d4ed8;
  --color-code-bg: #f5f5f4;
  --color-selection-bg: #e7e5e4;
  --color-ok: #15803d;
  --color-error: #b91c1c;

  /* Typography */
  --font-sans:
    system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto,
    "Helvetica Neue", Arial, sans-serif;
  --font-mono:
    ui-monospace, "SFMono-Regular", Menlo, Monaco, Consolas, "Liberation Mono",
    "Courier New", monospace;
  --font-size-base: 1rem;
  --line-height-base: 1.6;

  /* Layout & Radii */
  --container-max-width: 40rem;
  --radius-sm: 4px;
  --radius-md: 8px;
  --radius-pill: 999px;
}

:root[data-theme="dark"] {
  --color-bg: #141413;
  --color-surface: #1c1b19;
  --color-fg: #f5f5f4;
  --color-muted: #a8a29e;
  --color-border: #2c2a27;
  --color-accent: #60a5fa;
  --color-accent-hover: #93c5fd;
  --color-code-bg: #23211e;
  --color-selection-bg: #312e2a;
  --color-ok: #4ade80;
  --color-error: #f87171;
}
`;

const RESET_CSS = `*,
*::before,
*::after {
  box-sizing: border-box;
}

body,
h1,
h2,
h3,
h4,
h5,
h6,
p,
figure,
blockquote,
ul,
ol {
  margin: 0;
}

::selection {
  background-color: var(--color-selection-bg);
  color: var(--color-fg);
}

:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 2px;
}

body {
  min-height: 100dvh;
  background-color: var(--color-bg);
  color: var(--color-fg);
  font-family: var(--font-sans);
  font-size: var(--font-size-base);
  line-height: var(--line-height-base);
  -webkit-font-smoothing: antialiased;
}

a {
  color: var(--color-accent);
  text-decoration: none;

  &:hover {
    color: var(--color-accent-hover);
    text-decoration: underline;
    text-underline-offset: 3px;
  }
}

code {
  font-family: var(--font-mono);
  font-size: 0.875em;
  background-color: var(--color-code-bg);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  padding: 0.1em 0.35em;
}

.route-progress {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  height: 2px;
  background-color: var(--color-accent);
  transform-origin: left center;
  transform: scaleX(0);
  opacity: 0;
  pointer-events: none;
  z-index: 9999;
  transition:
    transform 240ms ease-out,
    opacity 180ms ease-out;

  &[data-loading="true"] {
    opacity: 1;
    transform: scaleX(0.75);
  }
}

@media (prefers-reduced-motion: reduce) {
  *,
  *::before,
  *::after {
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important;
    scroll-behavior: auto !important;
  }
}
`;

const DEFAULT_APP_CSS = `.page-shell {
  max-width: var(--container-max-width);
  margin: 0 auto;
  padding: 5rem 1.5rem 4rem;
  display: flex;
  flex-direction: column;
  gap: 2rem;

  h1 {
    font-size: 2rem;
    font-weight: 600;
    letter-spacing: -0.025em;
    line-height: 1.2;
  }
}

.hero {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}

.lead {
  color: var(--color-muted);
  font-size: 1.05rem;
}

.status-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 0.75rem;
  margin-bottom: 0.5rem;
}

.status-pill {
  display: inline-flex;
  align-items: center;
  gap: 0.45rem;
  font-size: 0.82rem;
  color: var(--color-muted);
  background-color: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-pill);
  padding: 0.25rem 0.7rem;

  &.is-ok .status-dot {
    background-color: var(--color-ok);
  }

  &.is-error .status-dot {
    background-color: var(--color-error);
  }
}

.status-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background-color: var(--color-muted);
}

.theme-toggle {
  display: inline-flex;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background-color: var(--color-surface);
  padding: 2px;
  gap: 2px;
}

.theme-btn {
  font-family: inherit;
  font-size: 0.8rem;
  text-transform: capitalize;
  color: var(--color-muted);
  background: transparent;
  border: 0;
  border-radius: calc(var(--radius-md) - 2px);
  padding: 0.25rem 0.6rem;
  cursor: pointer;

  &:hover {
    color: var(--color-fg);
  }

  &[aria-pressed="true"] {
    background-color: var(--color-code-bg);
    color: var(--color-fg);
    font-weight: 500;
  }
}

.starter-card {
  background-color: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  padding: 1.25rem 1.4rem;
  display: flex;
  flex-direction: column;
  gap: 0.85rem;
}

.starter-list {
  padding-left: 1.2rem;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  color: var(--color-muted);

  code {
    color: var(--color-fg);
  }
}

.starter-footer {
  display: flex;
  flex-wrap: wrap;
  gap: 1.25rem;
  padding-top: 1.25rem;
  border-top: 1px solid var(--color-border);
  font-size: 0.9rem;
}
`;

const MINIMAL_APP_CSS = `.page-shell {
  max-width: var(--container-max-width);
  margin: 0 auto;
  padding: 5rem 1.5rem 4rem;
  display: flex;
  flex-direction: column;
  gap: 1rem;

  h1 {
    font-size: 2rem;
    font-weight: 600;
    letter-spacing: -0.025em;
    line-height: 1.2;
  }
}

.lead {
  color: var(--color-muted);
  font-size: 1.05rem;
}
`;

const TAILWIND_MAIN_CSS = `@import "tailwindcss";

@custom-variant dark (&:where([data-theme="dark"], [data-theme="dark"] *));

@layer base {
  body {
    min-height: 100dvh;
    background-color: #fafaf9;
    color: #1c1917;
    -webkit-font-smoothing: antialiased;
  }

  :root[data-theme="dark"] body {
    background-color: #141413;
    color: #f5f5f4;
  }
}

.page-shell {
  max-width: 40rem;
  margin: 0 auto;
  padding: 5rem 1.5rem 4rem;
}

.route-progress {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  height: 2px;
  background-color: #2563eb;
  transform-origin: left center;
  transform: scaleX(0);
  opacity: 0;
  pointer-events: none;
  z-index: 9999;
  transition:
    transform 240ms ease-out,
    opacity 180ms ease-out;
}

:root[data-theme="dark"] .route-progress {
  background-color: #60a5fa;
}

.route-progress[data-loading="true"] {
  opacity: 1;
  transform: scaleX(0.75);
}
`;

export function writeStyleFiles(
  targetDir: string,
  style: StyleChoice,
  isMinimal: boolean,
): void {
  const stylesDir = join(targetDir, "src", "styles");

  if (style === "scss") {
    if (isMinimal) {
      writeFileSync(join(stylesDir, "_app.scss"), MINIMAL_APP_CSS, "utf8");
    }
    return;
  }

  // Replace SCSS files with plain CSS or Tailwind CSS v4
  if (existsSync(stylesDir)) {
    rmSync(stylesDir, { recursive: true, force: true });
  }
  mkdirSync(stylesDir, { recursive: true });

  if (style === "css") {
    writeFileSync(
      join(stylesDir, "main.css"),
      `@import "./tokens.css";\n@import "./reset.css";\n@import "./app.css";\n`,
      "utf8",
    );
    writeFileSync(join(stylesDir, "tokens.css"), TOKENS_CSS, "utf8");
    writeFileSync(join(stylesDir, "reset.css"), RESET_CSS, "utf8");
    writeFileSync(
      join(stylesDir, "app.css"),
      isMinimal ? MINIMAL_APP_CSS : DEFAULT_APP_CSS,
      "utf8",
    );
    return;
  }

  writeFileSync(join(stylesDir, "main.css"), TAILWIND_MAIN_CSS, "utf8");
}

export function applyStyleToPackageJson(
  pkg: {
    devDependencies?: Record<string, string>;
    [key: string]: unknown;
  },
  style: StyleChoice,
): void {
  const nextDevDeps: Record<string, string> = {};
  for (const [key, val] of Object.entries(pkg.devDependencies ?? {})) {
    if (!STYLE_MANAGED_DEV_DEPS.has(key)) {
      nextDevDeps[key] = val;
    }
  }
  for (const [key, val] of Object.entries(
    STYLE_PROFILES[style].devDependencies,
  )) {
    nextDevDeps[key] = val;
  }

  const sorted: Record<string, string> = {};
  for (const key of Object.keys(nextDevDeps).sort((a, b) =>
    a.localeCompare(b),
  )) {
    const val = nextDevDeps[key];
    if (val !== undefined) sorted[key] = val;
  }
  pkg.devDependencies = sorted;
}
