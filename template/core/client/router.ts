import { createBrowserRouter } from "react-router";
import { RootRuntimeShell } from "./RootRuntimeShell";
import {
  buildRoutesFromGlobs,
  type ComponentModule,
  type LayoutModule,
  type PageEntry,
  type PageModule,
} from "./router-core";

const rootPages = import.meta.glob<PageModule>("../../src/app/page.tsx", {
  eager: true,
});
const lazyPages = import.meta.glob<PageModule>([
  "../../src/app/**/page.tsx",
  "!../../src/app/page.tsx",
]);
const pages: Record<string, PageEntry> = { ...lazyPages, ...rootPages };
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

export const routes = buildRoutesFromGlobs(
  { pages, layouts, errors, loadings, notFounds },
  { rootWrapper: RootRuntimeShell },
);

export function createAppRouter() {
  return createBrowserRouter(routes);
}
