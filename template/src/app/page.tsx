import { useGet } from "@core/client/snag";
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

        <h1>Mantou</h1>
        <p className="lead">
          Full-stack Bun, ElysiaJS, Vite, and React starter with file-based
          routing and SSG prerendering.
        </p>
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
            <code>src/styles/</code> — design tokens and SCSS partials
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
