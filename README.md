# Mantou

A clean, full-stack **Bun + ElysiaJS + Vite + React** boilerplate with an interactive [`@clack/prompts`](https://github.com/bombshell-dev/clack) CLI for scaffolding new projects from anywhere and safely syncing framework updates back into existing repos.

> **Why "Mantou"?** A plain steamed bun — soft, minimal, and ready to pair with whatever you're building next.

---

## Quick Start

### Run directly from GitHub (no global install needed)

```bash
bunx github:julianmaggio/mantou my-app
```

### Or install the CLI globally

```bash
bun add -g github:julianmaggio/mantou

# Create a project interactively (choose template, styling, deploy target, theme)
mantou my-app

# Or scaffold into a freshly cloned GitHub repo (detects README.md / LICENSE / .git safely)
mantou .

# Or pass flags directly (non-interactive with -y)
mantou create my-app --style tailwind --deploy vercel
mantou create my-app -s css -t minimal -d standalone -y
```

### Safe Non-Empty Directory Checks

Creating in an existing folder (such as a freshly cloned repository with `README.md`, `LICENSE`, or `.gitignore`) is **never destructive by default**:

- **Interactive mode**: Mantou inspects the folder, lists existing items (and notes if it looks like a fresh repo), and asks how you want to proceed:
  - **Keep existing files (merge safely)** — only writes missing Mantou files, leaving your existing `README.md`, `LICENSE`, `.gitignore`, etc. untouched.
  - **Overwrite conflicting files** — replaces matching Mantou files while keeping unrelated files.
  - **Clear existing files and start fresh** — empties the directory while always preserving `.git/` (with an extra confirmation if non-repo files are present).
  - **Cancel** — exits without touching anything.
- **Non-interactive / CI (`-y`)**: refuses to modify a non-empty directory unless you explicitly pass `--merge`, `--overwrite` (or `--force`), or `--empty`.

### Templates, Styling & Deployment Targets

When running `mantou create`, you pick your setup interactively (or via flags):

- **Templates (`--template` / `-t`)**:
  - `default` — Full-stack starter with theme switcher, live `/api/health` Snag status pill, and quick-start card.
  - `minimal` — Bare home page (`<h1>` + description) and `/api/health` with zero starter chrome.
- **Styling (`--style` / `-s`)**:
  - `scss` — Modular `.scss` partials (`_tokens`, `_reset`, `_app`) with CSS custom properties.
  - `css` — Plain CSS (`tokens.css`, `reset.css`, `app.css`) with native nesting and zero preprocessor.
  - `tailwind` — Tailwind CSS v4 (`@tailwindcss/vite`) wired to Mantou's `data-theme="dark"` no-flash theme switcher.
- **Deployment Targets (`--deploy` / `-d`)**:
  - `standalone` — Self-hosted Bun server (`bun run build && bun run start`) with Brotli/Gzip compression and zero Vercel files in the repo.
  - `vercel` — Adds the 1-line Vercel serverless adapter (`api/index.ts`) and CSP-synced `vercel.json` (and still supports `bun run start` locally).

Switch deployment targets anytime later:

```bash
mantou deploy vercel
mantou deploy standalone
```

### Start developing

```bash
cd my-app
cp .env.example .env
bun dev
```

- **Frontend:** `http://localhost:5173`
- **API Base:** `http://localhost:3000/api`
- **Health Check:** `http://localhost:3000/api/health`
- **OpenAPI Docs:** `http://localhost:3000/api/docs`

---

## Updating Existing Projects

Every Mantou project separates **your app code** (`src/`, `index.html`, `public/`, `tests/`) from **managed framework plumbing** (`core/`, root build/lint configs, plus `api/index.ts` and `vercel.json` when targeting Vercel) tracked in `mantou.json`.

When Mantou improves upstream, pull updates into any existing project:

```bash
# Preview changes without modifying disk
mantou update --dry-run

# Apply safe updates + sync core dependencies
mantou update

# Or without a global install (pre-wired in every project's package.json)
bun run mantou:update
```

### How `mantou update` stays safe

- **3-way hash detection**: Compares upstream files against both your disk and the recorded baseline SHA-256 hashes in `mantou.json` (with CRLF/LF normalization across Windows, macOS, and Linux).
- **Style & deploy aware**: Respects your `style` (`scss` / `css` / `tailwind`), `deploy` (`standalone` / `vercel`), and `defaultTheme` — never re-adding `sass` to a CSS/Tailwind project or `vercel.json` to a standalone project.
- **Never touches app code**: `src/`, `index.html`, `public/`, `.env*`, `tests/`, and `README.md` are strictly user-owned.
- **Preserves local customizations**: If you edited a managed file, `mantou update` detects the conflict and skips overwriting it (pass `--force` to overwrite, or add paths to `"ignore"` in `mantou.json`).
- **Clean git guard**: Refuses to overwrite into a dirty working tree unless you pass `--allow-dirty` (or `--dry-run`).

### Check status, adopt a repo, or update the CLI

```bash
mantou status
mantou status --offline
mantou adopt
mantou self-update --check
mantou self-update
```

#### Separate CLI & Boilerplate Versions

Mantou versions the **CLI** (`package.json` `"version"`) and the **boilerplate** (`package.json` `"mantou.templateVersion"`) independently:

- `mantou.json`, `mantou status`, and `mantou update` track the **boilerplate version**, so CLI-only releases never show up as fake project drift.
- `mantou create` uses the bundled boilerplate by default (fast & offline); pass `--latest` to pull the newest boilerplate directly from GitHub without updating your global CLI first.
- In interactive terminals, Mantou runs a non-blocking cached check once every 24 hours and prints an update notice when a newer CLI or boilerplate version is available (disable with `MANTOU_NO_UPDATE_CHECK=1`).
- Run `mantou self-update` (alias `mantou upgrade-cli`) to upgrade a global `bun add -g` installation. Local `bun link` clones are detected automatically so they aren't clobbered.

---

## What's Inside the Boilerplate

| Layer             | Technology                          | Highlights                                                                                                                                                                                                                 |
| :---------------- | :---------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Runtime**       | Bun                                 | Package management, unified dev launcher, test runner, production server                                                                                                                                                   |
| **Frontend**      | Vite 8, React 19, TypeScript 6      | Pick SCSS, Plain CSS, or Tailwind CSS v4; no-flash `light`/`dark`/`system` theming                                                                                                                                         |
| **Routing & SEO** | React Router 8 + `import.meta.glob` | Next.js App Router conventions (`layout.tsx`, `page.tsx`, `[slug]`, `(group)`, `error.tsx`, `loading.tsx`, `not-found.tsx`), auto-typed `<AppLink>`, `metadata` / `generateMetadata` directly in `layout.tsx` & `page.tsx` |
| **Static & Perf** | `core/vite/`                        | Build-time SSG prerendering (`_shell.html` + `dist/**/index.html`), automatic `sitemap.xml` & `robots.txt`, small CSS inlining                                                                                             |
| **Backend API**   | ElysiaJS (`src/api/`)               | Security headers + CSP, structured `x-request-id` logger, opt-in CORS, pluggable rate limiter, env-gated Scalar OpenAPI docs (`/api/docs`)                                                                                 |
| **Data Fetching** | Eden Treaty + Snag                  | End-to-end typed RPC (`@core/client/api`) plus zero-dep SWR-style hooks (`@core/client/snag` — `useGet`, `usePost`, cache, deduping, SSR-safe)                                                                             |
| **Tooling**       | `oxlint` & `oxfmt`                  | Fast Oxc linting and formatting (`bun run check`)                                                                                                                                                                          |
| **Deployment**    | Standalone Bun or Vercel            | Pick at create time and switch anytime with `mantou deploy`                                                                                                                                                                |

---

## Generated Project Layout

```text
my-app/
├── src/                      # Your app (never touched by mantou update)
│   ├── app/                  # File-based frontend routes
│   │   ├── layout.tsx        # Root layout + document metadata
│   │   ├── page.tsx          # /
│   │   ├── error.tsx         # Route error boundary
│   │   └── not-found.tsx     # 404 fallback
│   ├── api/                  # Backend API routes + OpenAPI metadata
│   │   ├── index.ts          # Explicit route mounting & apiMeta
│   │   └── routes/           # health.ts, welcome.ts
│   └── styles/               # Chosen styling setup (SCSS, Plain CSS, or Tailwind v4)
├── public/                   # favicon.svg, robots.txt
├── tests/                    # Bun API, static server, router & Snag tests
├── api/index.ts              # (Vercel target only) 1-line serverless adapter
├── vercel.json               # (Vercel target only) CSP headers & SPA rewrites
├── mantou.json               # Upstream tracking manifest & managed file hashes
└── core/                     # Managed framework internals (synced by `mantou update`)
    ├── client/               # entry, router, RootRuntimeShell, AppLink, theme, meta, snag, api
    ├── scripts/              # Unified Bun dev launcher
    ├── server/               # Elysia app, standalone static server, env, plugins
    ├── shared/               # Security headers & CSP hash
    ├── tsconfig/             # app, server, node, test tsconfigs
    └── vite/                 # Vite config, theme bootstrap, inline CSS, routes codegen, sitemap, SSG prerender
```

---

## CLI Reference

```text
mantou [dir] [options]            Create a new project (shorthand)
mantou create [dir] [options]     Create a new project
mantou update [options]           Sync managed files & core deps from upstream
mantou status [options]           Show local & upstream drift
mantou deploy [vercel|standalone] Switch or add a deployment target
mantou adopt [options]            Generate mantou.json for an existing repo
mantou self-update [options]      Check for or upgrade the global Mantou CLI
mantou version [--json]           Print CLI and boilerplate versions
mantou help                       Show full help & flags
```

Useful flags:

- `create`: `-t/--template <default|minimal>`, `-s/--style <scss|css|tailwind>`, `-d/--deploy <standalone|vercel>`, `--name`, `--title`, `--description`, `--url`, `--theme <system|light|dark>`, `--latest`, `--merge`, `--overwrite`/`--force`, `--empty`, `--source`, `--ref`, `--no-git`, `--no-install`, `-y/--yes`
- `update`: `-n/--dry-run`, `-f/--force`, `--source <github:owner/repo|local-path>`, `--ref <branch|tag|sha>`, `--bundled`, `--no-deps`, `--no-install`, `--allow-dirty`, `--adopt`, `-y/--yes`
- `self-update`: `--check`/`-n`, `-f/--force`, `--source`, `--ref`, `-y/--yes`
- `deploy`: `-f/--force`, `--bundled`, `--source`, `--ref`, `-y/--yes`
- `status`: `--offline`, `--bundled`, `--source`, `--ref`, `--json`

---

## Developing Mantou Locally

```bash
bun install
bun run template:install

# Link the CLI globally on your machine for local testing
bun link

# Run all CLI + template checks and production SSG build
bun run check:all
```

To test `mantou update` locally against uncommitted boilerplate edits:

```bash
cd /path/to/some-project
mantou update --source /path/to/mantou --dry-run
```

## License

[MIT](LICENSE)
