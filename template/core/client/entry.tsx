import { StrictMode } from "react";
import { createRoot, hydrateRoot } from "react-dom/client";
import { matchRoutes, RouterProvider } from "react-router";
import { ErrorBoundary } from "./ErrorBoundary";
import { createAppRouter, routes } from "./router";

function normalizePathname(pathname: string): string {
  const trimmed = pathname.replace(/\/+$/, "");
  return trimmed === "" ? "/" : trimmed;
}

async function bootstrap() {
  const rootEl = document.getElementById("root");
  if (!rootEl) {
    throw new Error('Root mount element "#root" was not found in index.html.');
  }

  const currentPath = normalizePathname(window.location.pathname);
  const shouldHydrate =
    rootEl.dataset.ssgRoute !== undefined &&
    normalizePathname(rootEl.dataset.ssgRoute) === currentPath &&
    rootEl.hasChildNodes();

  if (shouldHydrate) {
    const lazyMatches = matchRoutes(routes, window.location)?.filter(
      (match) => typeof match.route.lazy === "function",
    );
    if (lazyMatches && lazyMatches.length > 0) {
      await Promise.all(
        lazyMatches.map(async (match) => {
          const lazyLoader = match.route.lazy;
          if (typeof lazyLoader === "function") {
            const resolved = await lazyLoader();
            Object.assign(match.route, { ...resolved, lazy: undefined });
          }
        }),
      );
    }
  }

  const router = createAppRouter();
  const app = (
    <StrictMode>
      <ErrorBoundary>
        <RouterProvider router={router} />
      </ErrorBoundary>
    </StrictMode>
  );

  if (shouldHydrate) {
    hydrateRoot(rootEl, app);
  } else {
    createRoot(rootEl).render(app);
  }
}

void bootstrap();
