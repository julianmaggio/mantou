import type { Plugin } from "vite";

const STYLESHEET_LINK_RE = /<link\b[^>]*\brel="stylesheet"[^>]*>/gi;
const HREF_ATTR_RE = /\bhref="([^"]+\.css)"/i;

export interface InlineCssResult {
  html: string;
  inlinedKeys: string[];
}

export function inlineCssLinks(
  html: string,
  lookupCss: (bundleKey: string) => string | undefined,
  maxBytes = 16 * 1024,
): InlineCssResult {
  const inlinedKeys: string[] = [];

  const nextHtml = html.replace(STYLESHEET_LINK_RE, (tag) => {
    const hrefMatch = HREF_ATTR_RE.exec(tag);
    const href = hrefMatch?.[1];
    if (!href || /^(?:https?:)?\/\//i.test(href)) {
      return tag;
    }

    const bundleKey = href.replace(/^\/+/, "");
    const css = lookupCss(bundleKey);
    if (css === undefined) {
      return tag;
    }

    if (Buffer.byteLength(css, "utf8") > maxBytes) {
      return tag;
    }

    inlinedKeys.push(bundleKey);
    const safeCss = css.replace(/<\/style/gi, "<\\/style");
    return `<style>${safeCss}</style>`;
  });

  return { html: nextHtml, inlinedKeys };
}

export function inlineSmallCssPlugin(maxBytes = 16 * 1024): Plugin {
  return {
    name: "core-inline-small-css",
    apply: "build",
    transformIndexHtml: {
      order: "post",
      handler(html, ctx) {
        const bundle = ctx.bundle;
        if (!bundle) {
          return html;
        }

        const { html: nextHtml, inlinedKeys } = inlineCssLinks(
          html,
          (bundleKey) => {
            const entry = bundle[bundleKey];
            if (!entry || entry.type !== "asset") {
              return undefined;
            }
            return typeof entry.source === "string"
              ? entry.source
              : Buffer.from(entry.source).toString("utf8");
          },
          maxBytes,
        );

        for (const key of inlinedKeys) {
          delete bundle[key];
        }

        return nextHtml;
      },
    },
  };
}
