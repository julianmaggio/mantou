import { createElement, type ComponentType, type ReactNode } from "react";
import {
  Outlet,
  type ActionFunction,
  type LoaderFunction,
  type RouteObject,
} from "react-router";
import type { Metadata, MetadataContext, MetadataInput } from "./meta";

export type { Metadata, MetadataContext, MetadataInput };
export type RouteMeta = Metadata;
export type RouteMetaContext = MetadataContext;
export type RouteMetaInput = MetadataInput;

export interface RouteHandle {
  metadata?: MetadataInput;
  /** Backwards-compatible alias for `metadata`. */
  meta?: MetadataInput;
  prerender?: boolean;
}

export interface LayoutProps {
  children: ReactNode;
}

export interface LayoutModule {
  default: ComponentType<LayoutProps>;
  metadata?: MetadataInput;
  generateMetadata?: (ctx: MetadataContext) => Metadata;
  meta?: MetadataInput;
}

export interface ComponentModule {
  default: ComponentType;
}

export interface PageModule {
  default: ComponentType;
  loader?: LoaderFunction;
  action?: ActionFunction;
  metadata?: MetadataInput;
  generateMetadata?: (ctx: MetadataContext) => Metadata;
  meta?: MetadataInput;
  prerender?: boolean;
}

export type PageLoader = () => Promise<PageModule>;
export type PageEntry = PageModule | PageLoader;

export interface GlobMaps {
  pages: Record<string, PageEntry>;
  layouts?: Record<string, LayoutModule>;
  errors?: Record<string, ComponentModule>;
  loadings?: Record<string, ComponentModule>;
  notFounds?: Record<string, ComponentModule>;
}

export interface BuildRoutesOptions {
  rootWrapper?: ComponentType<LayoutProps>;
}

type SegmentKind = "static" | "group" | "dynamic" | "catchall";

interface DirNode {
  segment: string;
  page?: PageEntry;
  layout?: LayoutModule;
  error?: ComponentModule;
  loading?: ComponentModule;
  notFound?: ComponentModule;
  children: Map<string, DirNode>;
}

const APP_PREFIX_RE = /^(?:\.\.?\/)*(?:src\/)?app\/?/;
const FILE_SUFFIX_RE = /\/?(layout|page|error|loading|not-found)\.[jt]sx?$/;

export function resolveRouteMeta(
  input: RouteMetaInput | undefined,
  ctx: RouteMetaContext,
): RouteMeta | undefined {
  if (!input) return undefined;
  return typeof input === "function" ? input(ctx) : input;
}

function classifySegment(segment: string): SegmentKind {
  if (/^\([^/]+\)$/.test(segment)) return "group";
  if (
    /^\[\[\.\.\.[^\]]+\]\]$/.test(segment) ||
    /^\[\.\.\.[^\]]+\]$/.test(segment)
  ) {
    return "catchall";
  }
  if (/^\[[^\]]+\]$/.test(segment)) return "dynamic";
  return "static";
}

const SEGMENT_PRIORITY: Record<SegmentKind, number> = {
  static: 0,
  group: 1,
  dynamic: 2,
  catchall: 3,
};

export function segmentToRoutePath(segment: string): string | undefined {
  const kind = classifySegment(segment);
  if (kind === "group") return undefined;
  if (kind === "catchall") return "*";
  if (kind === "dynamic") return `:${segment.slice(1, -1)}`;
  return segment;
}

function parseDirSegments(filePath: string): string[] | null {
  const normalized = filePath.replaceAll("\\", "/");
  const withoutPrefix = normalized.replace(APP_PREFIX_RE, "");
  const dirPart = withoutPrefix
    .replace(FILE_SUFFIX_RE, "")
    .replace(/^\/|\/$/g, "");
  if (dirPart === "") return [];

  const segments = dirPart.split("/").filter(Boolean);
  if (segments.some((seg) => seg.startsWith("_"))) {
    return null;
  }
  return segments;
}

function createDirNode(segment: string): DirNode {
  return {
    segment,
    children: new Map<string, DirNode>(),
  };
}

function ensureDir(root: DirNode, segments: string[]): DirNode {
  let current = root;
  for (const segment of segments) {
    let next = current.children.get(segment);
    if (!next) {
      next = createDirNode(segment);
      current.children.set(segment, next);
    }
    current = next;
  }
  return current;
}

function compareDirNodes(a: DirNode, b: DirNode): number {
  const priorityDiff =
    SEGMENT_PRIORITY[classifySegment(a.segment)] -
    SEGMENT_PRIORITY[classifySegment(b.segment)];
  if (priorityDiff !== 0) return priorityDiff;
  return a.segment.localeCompare(b.segment);
}

function wrapLayout(
  Layout?: ComponentType<LayoutProps>,
  OuterWrapper?: ComponentType<LayoutProps>,
): ComponentType | undefined {
  if (!Layout && !OuterWrapper) return undefined;

  const LayoutBridge: ComponentType = () => {
    const outlet = createElement(Outlet);
    const content = Layout ? createElement(Layout, null, outlet) : outlet;
    return OuterWrapper ? createElement(OuterWrapper, null, content) : content;
  };

  const label = Layout?.displayName || Layout?.name || "Default";
  LayoutBridge.displayName = `Layout(${label})`;
  return LayoutBridge;
}

interface PageRouteFields {
  Component?: ComponentType;
  loader?: LoaderFunction;
  action?: ActionFunction;
  handle?: RouteHandle;
  lazy?: () => Promise<{
    Component: ComponentType;
    loader?: LoaderFunction;
    action?: ActionFunction;
    handle?: RouteHandle;
  }>;
}

function extractMetadataInput(mod: {
  metadata?: MetadataInput;
  generateMetadata?: (ctx: MetadataContext) => Metadata;
  meta?: MetadataInput;
}): MetadataInput | undefined {
  return mod.generateMetadata ?? mod.metadata ?? mod.meta;
}

function toRouteHandle(mod: PageModule): RouteHandle | undefined {
  const metadata = extractMetadataInput(mod);
  if (metadata === undefined && mod.prerender === undefined) {
    return undefined;
  }
  return {
    ...(metadata !== undefined ? { metadata } : {}),
    ...(mod.prerender !== undefined ? { prerender: mod.prerender } : {}),
  };
}

function toLayoutHandle(
  mod: LayoutModule | undefined,
): RouteHandle | undefined {
  if (!mod) return undefined;
  const metadata = extractMetadataInput(mod);
  if (metadata === undefined) return undefined;
  return { metadata };
}

function toLazyRoute(pageLoader: PageLoader) {
  return async () => {
    const mod = await pageLoader();
    return {
      Component: mod.default,
      loader: mod.loader,
      action: mod.action,
      handle: toRouteHandle(mod),
    };
  };
}

function toPageRouteFields(entry: PageEntry): PageRouteFields {
  if (typeof entry === "function") {
    return { lazy: toLazyRoute(entry) };
  }
  return {
    Component: entry.default,
    loader: entry.loader,
    action: entry.action,
    handle: toRouteHandle(entry),
  };
}

function buildNodeRoutes(
  node: DirNode,
  isRoot: boolean,
  options: BuildRoutesOptions,
): RouteObject[] {
  const sortedChildDirs = [...node.children.values()].sort(compareDirNodes);
  const hasBoundaryOrShell = Boolean(
    node.layout || node.error || node.loading || node.notFound,
  );

  if (
    !isRoot &&
    !hasBoundaryOrShell &&
    sortedChildDirs.length === 0 &&
    node.page
  ) {
    const routePath = segmentToRoutePath(node.segment);
    const pageFields = toPageRouteFields(node.page);
    if (routePath === undefined) {
      return [{ index: true, ...pageFields }];
    }
    return [{ path: routePath, ...pageFields }];
  }

  const children: RouteObject[] = [];

  if (node.page) {
    children.push({
      index: true,
      ...toPageRouteFields(node.page),
      ...(node.loading ? { HydrateFallback: node.loading.default } : {}),
    });
  }

  for (const childDir of sortedChildDirs) {
    children.push(...buildNodeRoutes(childDir, false, options));
  }

  if (node.notFound) {
    children.push({
      path: "*",
      Component: node.notFound.default,
    });
  }

  const routePath = isRoot ? "/" : segmentToRoutePath(node.segment);
  const Component = wrapLayout(
    node.layout?.default,
    isRoot ? options.rootWrapper : undefined,
  );

  const layoutHandle = toLayoutHandle(node.layout);

  // Next.js App Router semantics: when both layout.tsx and error.tsx exist in the
  // same directory, layout.tsx wraps error.tsx so section chrome survives child errors.
  if (Component && node.error) {
    const errorBoundaryRoute: RouteObject = {
      ErrorBoundary: node.error.default,
      ...(node.loading ? { HydrateFallback: node.loading.default } : {}),
      children,
    };

    const route: RouteObject = {
      ...(routePath !== undefined ? { path: routePath } : {}),
      Component,
      ...(layoutHandle ? { handle: layoutHandle } : {}),
      ...(node.loading ? { HydrateFallback: node.loading.default } : {}),
      children: [errorBoundaryRoute],
    };

    return [route];
  }

  const route: RouteObject = {
    ...(routePath !== undefined ? { path: routePath } : {}),
    ...(Component ? { Component } : {}),
    ...(layoutHandle ? { handle: layoutHandle } : {}),
    ...(node.error ? { ErrorBoundary: node.error.default } : {}),
    ...(node.loading ? { HydrateFallback: node.loading.default } : {}),
    children,
  };

  return [route];
}

export function buildRoutesFromGlobs(
  globs: GlobMaps,
  options: BuildRoutesOptions = {},
): RouteObject[] {
  const root = createDirNode("");

  for (const [path, loader] of Object.entries(globs.pages)) {
    const segments = parseDirSegments(path);
    if (!segments) continue;
    ensureDir(root, segments).page = loader;
  }

  for (const [path, mod] of Object.entries(globs.layouts ?? {})) {
    const segments = parseDirSegments(path);
    if (!segments) continue;
    ensureDir(root, segments).layout = mod;
  }

  for (const [path, mod] of Object.entries(globs.errors ?? {})) {
    const segments = parseDirSegments(path);
    if (!segments) continue;
    ensureDir(root, segments).error = mod;
  }

  for (const [path, mod] of Object.entries(globs.loadings ?? {})) {
    const segments = parseDirSegments(path);
    if (!segments) continue;
    ensureDir(root, segments).loading = mod;
  }

  for (const [path, mod] of Object.entries(globs.notFounds ?? {})) {
    const segments = parseDirSegments(path);
    if (!segments) continue;
    ensureDir(root, segments).notFound = mod;
  }

  return buildNodeRoutes(root, true, options);
}
