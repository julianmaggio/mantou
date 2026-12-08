import { createElement, StrictMode } from "react";
import { renderToString } from "react-dom/server";
import {
  createStaticHandler,
  createStaticRouter,
  matchRoutes,
  StaticRouterProvider,
} from "react-router";
import { ErrorBoundary } from "./ErrorBoundary";
import { computeDocumentMeta, type ResolvedDocumentMeta } from "./meta";
import { RootRuntimeShell } from "./RootRuntimeShell";
import {
  buildRoutesFromGlobs,
  type ComponentModule,
  type LayoutModule,
  type PageModule,
  type RouteHandle,
} from "./router-core";

const pages = import.meta.glob<PageModule>("../../src/app/**/page.tsx", {
  eager: true,
});
const layouts = import.meta.glob<LayoutModule>("../../src/app/**/layout.tsx", {
  eager: true,
});
const errors = import.meta.glob<ComponentModule>("../../src/app/**/error.tsx", {
  eager: true,
});
const loadings = import.meta.glob<ComponentModule>(
  "../../src/app/**/loading.tsx",
  { eager: true },
);
const notFounds = import.meta.glob<ComponentModule>(
  "../../src/app/**/not-found.tsx",
  { eager: true },
);

const routes = buildRoutesFromGlobs(
  { pages, layouts, errors, loadings, notFounds },
  { rootWrapper: RootRuntimeShell },
);

export type PrerenderResult =
  | { skipped: true }
  | { skipped: false; appHtml: string; headMeta: ResolvedDocumentMeta };

export async function renderRoute(pathname: string): Promise<PrerenderResult> {
  const matches = matchRoutes(routes, pathname);
  if (!matches || matches.length === 0) {
    return { skipped: true };
  }

  for (const match of matches) {
    if (typeof match.route.loader === "function") {
      return { skipped: true };
    }
    const handle = match.route.handle as RouteHandle | undefined;
    if (handle?.prerender === false) {
      return { skipped: true };
    }
  }

  const handler = createStaticHandler(routes);
  const context = await handler.query(
    new Request(new URL(pathname, "http://localhost")),
  );
  if (context instanceof Response) {
    return { skipped: true };
  }

  const staticRouter = createStaticRouter(handler.dataRoutes, context);
  const appHtml = renderToString(
    createElement(
      StrictMode,
      null,
      createElement(
        ErrorBoundary,
        null,
        createElement(StaticRouterProvider, {
          router: staticRouter,
          context,
          hydrate: false,
        }),
      ),
    ),
  );

  const headMeta = computeDocumentMeta(
    context.matches.map((match) => ({
      handle: match.route.handle,
      params: match.params,
      data: context.loaderData[match.route.id],
    })),
    pathname,
  );

  return { skipped: false, appHtml, headMeta };
}
