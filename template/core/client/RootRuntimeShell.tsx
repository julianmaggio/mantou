import { useEffect } from "react";
import { ScrollRestoration, useLocation, useMatches } from "react-router";
import { computeDocumentMeta, type ResolvedDocumentMeta } from "./meta";
import type { LayoutProps } from "./router-core";

const MANAGED_ATTR = "data-meta";

function syncDocumentHead(docMeta: ResolvedDocumentMeta) {
  if (docMeta.title) {
    document.title = docMeta.title;
  }

  // Remove previously managed head tags before applying the active route's tags.
  const stale = document.head.querySelectorAll(`[${MANAGED_ATTR}="managed"]`);
  for (const el of stale) {
    el.remove();
  }

  for (const tag of docMeta.metaTags) {
    const el = document.createElement("meta");
    el.setAttribute(tag.attr, tag.key);
    el.setAttribute("content", tag.content);
    if (tag.media) {
      el.setAttribute("media", tag.media);
    }
    el.setAttribute(MANAGED_ATTR, "managed");
    document.head.appendChild(el);
  }

  for (const tag of docMeta.linkTags) {
    const el = document.createElement("link");
    el.setAttribute("rel", tag.rel);
    el.setAttribute("href", tag.href);
    el.setAttribute(MANAGED_ATTR, "managed");
    document.head.appendChild(el);
  }
}

export function RootRuntimeShell({ children }: LayoutProps) {
  const matches = useMatches();
  const location = useLocation();

  useEffect(() => {
    const docMeta = computeDocumentMeta(
      matches.map((match) => ({
        handle: match.handle,
        params: match.params,
        data: match.loaderData,
      })),
      location.pathname,
    );

    syncDocumentHead(docMeta);
  }, [matches, location.pathname]);

  return (
    <>
      {children}
      <ScrollRestoration />
    </>
  );
}
