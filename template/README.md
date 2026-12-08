# Mantou

Full-stack Bun, ElysiaJS, Vite, and React project scaffolded with [Mantou](https://github.com/julianmaggio/mantou).

## Local Development

```bash
cp .env.example .env
bun install
bun dev
```

- **Frontend:** `http://localhost:5173`
- **API:** `http://localhost:3000/api`
- **Health:** `http://localhost:3000/api/health`
- **OpenAPI Docs:** `http://localhost:3000/api/docs`

## Scripts

- `bun dev` — Start Elysia API and Vite frontend together with synced port proxy
- `bun run start` — Start full-stack production server (serves `dist/` + `/api/*`)
- `bun run build` — Type-check (`tsc -b`) and build production bundle with SSG prerendering
- `bun run typecheck` — Type-check app, server, node, and test projects
- `bun run lint` — Lint with `oxlint`
- `bun run format` / `bun run format:check` — Format or check formatting with `oxfmt`
- `bun test` — Run Bun test suites
- `bun run check` — Run `typecheck`, `lint`, `format:check`, and `test`
- `bun run mantou:status` — Check framework files against upstream Mantou
- `bun run mantou:update` — Sync `core/` framework updates from upstream Mantou

## Architecture

Daily work lives in `src/`; framework plumbing lives in `core/` (managed by `mantou update`).
