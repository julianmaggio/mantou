export type TitleObject =
  | { default: string; template?: string; absolute?: never }
  | { absolute: string; default?: never; template?: never };

export type MetadataTitle = string | TitleObject;

export interface RobotsDescriptor {
  index?: boolean;
  follow?: boolean;
  noarchive?: boolean;
  nosnippet?: boolean;
  noimageindex?: boolean;
  nocache?: boolean;
}

export interface OpenGraphImage {
  url: string | URL;
  alt?: string;
  width?: number;
  height?: number;
  type?: string;
}

export interface OpenGraphMetadata {
  title?: string;
  description?: string;
  url?: string | URL;
  siteName?: string;
  type?: string;
  locale?: string;
  images?:
    | string
    | URL
    | OpenGraphImage
    | ReadonlyArray<string | URL | OpenGraphImage>;
}

export interface TwitterMetadata {
  card?: "summary" | "summary_large_image" | "app" | "player";
  title?: string;
  description?: string;
  site?: string;
  creator?: string;
  images?: string | URL | ReadonlyArray<string | URL>;
}

export interface ThemeColorDescriptor {
  color: string;
  media?: string;
}

export interface Metadata {
  /** Base URL used to resolve relative canonical, OpenGraph, and Twitter URLs. */
  metadataBase?: string | URL;
  /** Title string, `{ default, template }` (supports `%s` or `%`), or `{ absolute }`. */
  title?: MetadataTitle;
  description?: string;
  keywords?: string | readonly string[];
  authors?: ReadonlyArray<{ name?: string; url?: string }>;
  creator?: string;
  alternates?: {
    canonical?: string | URL;
  };
  /** Shorthand for `alternates.canonical`. */
  canonical?: string | URL;
  /** Robots directive string or structured `{ index, follow, ... }` descriptor. */
  robots?: string | RobotsDescriptor;
  /** Shorthand for `robots: { index: false, follow: false }`. */
  noIndex?: boolean;
  openGraph?: OpenGraphMetadata;
  twitter?: TwitterMetadata;
  /** Shorthand for `openGraph.images`. */
  ogImage?: string;
  themeColor?: string | ReadonlyArray<ThemeColorDescriptor>;
  /** Arbitrary custom `<meta name="..." content="...">` entries. */
  other?: Readonly<Record<string, string | number | readonly string[]>>;
}

export interface MetadataContext {
  params: Readonly<Record<string, string | undefined>>;
  data: unknown;
}

export type MetadataInput = Metadata | ((ctx: MetadataContext) => Metadata);

export interface MetaMatchInput {
  handle?: unknown;
  params: Readonly<Record<string, string | undefined>>;
  data: unknown;
}

export interface HeadMetaTag {
  attr: "name" | "property";
  key: string;
  content: string;
  media?: string;
}

export interface HeadLinkTag {
  rel: string;
  href: string;
}

export interface ResolvedDocumentMeta {
  title: string;
  description?: string;
  canonicalUrl?: string;
  noIndex: boolean;
  metaTags: HeadMetaTag[];
  linkTags: HeadLinkTag[];
}

export function applyTitleTemplate(template: string, title: string): string {
  if (template.includes("%s")) {
    return template.replaceAll("%s", title);
  }
  if (template.includes("%")) {
    return template.replaceAll("%", title);
  }
  return title;
}

function toUrlString(
  value: string | URL | undefined,
  metadataBase: URL | undefined,
): string | undefined {
  if (value === undefined) return undefined;
  if (value instanceof URL) return value.toString();
  const trimmed = value.trim();
  if (!trimmed) return undefined;

  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  if (metadataBase) {
    try {
      return new URL(trimmed, metadataBase).toString();
    } catch {
      return trimmed;
    }
  }
  return trimmed;
}

function parseMetadataBase(value: string | URL | undefined): URL | undefined {
  if (!value) return undefined;
  if (value instanceof URL) return value;
  try {
    return new URL(value);
  } catch {
    return undefined;
  }
}

function formatRobots(
  robots: string | RobotsDescriptor | undefined,
  noIndex: boolean | undefined,
): { content?: string; isNoIndex: boolean } {
  if (noIndex) {
    return { content: "noindex, nofollow", isNoIndex: true };
  }
  if (!robots) {
    return { isNoIndex: false };
  }
  if (typeof robots === "string") {
    const trimmed = robots.trim();
    return {
      content: trimmed || undefined,
      isNoIndex: /\bnoindex\b/i.test(trimmed),
    };
  }

  const directives: string[] = [];
  if (robots.index === true) directives.push("index");
  if (robots.index === false) directives.push("noindex");
  if (robots.follow === true) directives.push("follow");
  if (robots.follow === false) directives.push("nofollow");
  if (robots.noarchive) directives.push("noarchive");
  if (robots.nosnippet) directives.push("nosnippet");
  if (robots.noimageindex) directives.push("noimageindex");
  if (robots.nocache) directives.push("nocache");

  return {
    content: directives.length > 0 ? directives.join(", ") : undefined,
    isNoIndex: robots.index === false,
  };
}

function normalizeOgImages(
  images: OpenGraphMetadata["images"] | undefined,
  ogImageFallback: string | undefined,
): OpenGraphImage[] {
  const source = images ?? ogImageFallback;
  if (!source) return [];

  const list = Array.isArray(source) ? source : [source];
  const normalized: OpenGraphImage[] = [];
  for (const item of list) {
    if (typeof item === "string" || item instanceof URL) {
      normalized.push({ url: item });
    } else if (item && typeof item === "object" && "url" in item) {
      normalized.push(item as OpenGraphImage);
    }
  }
  return normalized;
}

function normalizeTwitterImages(
  images: TwitterMetadata["images"] | undefined,
): Array<string | URL> {
  if (!images) return [];
  if (typeof images === "string" || images instanceof URL) {
    return [images];
  }
  return [...images];
}

interface HandleWithMetadata {
  metadata?: MetadataInput;
  meta?: MetadataInput;
}

function resolveSegmentMetadata(
  input: MetadataInput | undefined,
  ctx: MetadataContext,
): Metadata | undefined {
  if (!input) return undefined;
  return typeof input === "function" ? input(ctx) : input;
}

export function computeDocumentMeta(
  matches: readonly MetaMatchInput[],
  pathname: string,
): ResolvedDocumentMeta {
  let metadataBase: URL | undefined;
  let activeTemplate: string | undefined;
  let resolvedTitle = "";
  let description: string | undefined;
  let keywords: string | readonly string[] | undefined;
  let authors: Metadata["authors"];
  let creator: string | undefined;
  let canonicalInput: string | URL | undefined;
  let robotsInput: string | RobotsDescriptor | undefined;
  let noIndexInput: boolean | undefined;
  let openGraph: OpenGraphMetadata | undefined;
  let ogImageFallback: string | undefined;
  let twitter: TwitterMetadata | undefined;
  let themeColor: Metadata["themeColor"];
  let other: Record<string, string | number | readonly string[]> | undefined;

  for (const match of matches) {
    const handle = match.handle as HandleWithMetadata | undefined;
    const input = handle?.metadata ?? handle?.meta;
    const segment = resolveSegmentMetadata(input, {
      params: match.params,
      data: match.data,
    });
    if (!segment) continue;

    if (segment.metadataBase !== undefined) {
      metadataBase = parseMetadataBase(segment.metadataBase);
    }

    if (segment.title !== undefined) {
      if (typeof segment.title === "string") {
        resolvedTitle = activeTemplate
          ? applyTitleTemplate(activeTemplate, segment.title)
          : segment.title;
      } else if ("absolute" in segment.title && segment.title.absolute) {
        resolvedTitle = segment.title.absolute;
      } else if (
        "default" in segment.title &&
        segment.title.default !== undefined
      ) {
        if (segment.title.template !== undefined) {
          activeTemplate = segment.title.template;
        }
        resolvedTitle = segment.title.default;
      }
    }

    if (segment.description !== undefined) description = segment.description;
    if (segment.keywords !== undefined) keywords = segment.keywords;
    if (segment.authors !== undefined) authors = segment.authors;
    if (segment.creator !== undefined) creator = segment.creator;

    const segCanonical = segment.alternates?.canonical ?? segment.canonical;
    if (segCanonical !== undefined) canonicalInput = segCanonical;

    if (segment.robots !== undefined) {
      robotsInput = segment.robots;
      noIndexInput = undefined;
    }
    if (segment.noIndex !== undefined) {
      noIndexInput = segment.noIndex;
    }

    if (segment.openGraph !== undefined) {
      openGraph = { ...openGraph, ...segment.openGraph };
    }
    if (segment.ogImage !== undefined) {
      ogImageFallback = segment.ogImage;
    }
    if (segment.twitter !== undefined) {
      twitter = { ...twitter, ...segment.twitter };
    }
    if (segment.themeColor !== undefined) {
      themeColor = segment.themeColor;
    }
    if (segment.other !== undefined) {
      other = { ...other, ...segment.other };
    }
  }

  const canonicalUrl =
    toUrlString(canonicalInput, metadataBase) ??
    (metadataBase ? new URL(pathname, metadataBase).toString() : undefined);

  const robots = formatRobots(robotsInput, noIndexInput);
  const metaTags: HeadMetaTag[] = [];
  const linkTags: HeadLinkTag[] = [];

  if (description) {
    metaTags.push({ attr: "name", key: "description", content: description });
  }

  if (keywords) {
    const keywordStr =
      typeof keywords === "string" ? keywords : keywords.join(", ");
    if (keywordStr) {
      metaTags.push({ attr: "name", key: "keywords", content: keywordStr });
    }
  }

  if (authors && authors.length > 0) {
    for (const author of authors) {
      if (author.name) {
        metaTags.push({ attr: "name", key: "author", content: author.name });
      }
      if (author.url) {
        linkTags.push({ rel: "author", href: author.url });
      }
    }
  }

  if (creator) {
    metaTags.push({ attr: "name", key: "creator", content: creator });
  }

  if (robots.content) {
    metaTags.push({ attr: "name", key: "robots", content: robots.content });
  }

  if (themeColor) {
    if (typeof themeColor === "string") {
      metaTags.push({ attr: "name", key: "theme-color", content: themeColor });
    } else {
      for (const entry of themeColor) {
        metaTags.push({
          attr: "name",
          key: "theme-color",
          content: entry.color,
          ...(entry.media ? { media: entry.media } : {}),
        });
      }
    }
  }

  // OpenGraph tags
  const ogImages = normalizeOgImages(openGraph?.images, ogImageFallback);
  const hasOpenGraph = Boolean(openGraph || ogImages.length > 0);
  if (hasOpenGraph) {
    const ogTitle = openGraph?.title ?? resolvedTitle;
    const ogDescription = openGraph?.description ?? description;
    const ogUrl = toUrlString(openGraph?.url, metadataBase) ?? canonicalUrl;

    if (openGraph?.type) {
      metaTags.push({
        attr: "property",
        key: "og:type",
        content: openGraph.type,
      });
    }
    if (openGraph?.siteName) {
      metaTags.push({
        attr: "property",
        key: "og:site_name",
        content: openGraph.siteName,
      });
    }
    if (openGraph?.locale) {
      metaTags.push({
        attr: "property",
        key: "og:locale",
        content: openGraph.locale,
      });
    }
    if (ogTitle) {
      metaTags.push({ attr: "property", key: "og:title", content: ogTitle });
    }
    if (ogDescription) {
      metaTags.push({
        attr: "property",
        key: "og:description",
        content: ogDescription,
      });
    }
    if (ogUrl) {
      metaTags.push({ attr: "property", key: "og:url", content: ogUrl });
    }

    for (const img of ogImages) {
      const resolvedUrl = toUrlString(img.url, metadataBase);
      if (!resolvedUrl) continue;
      metaTags.push({
        attr: "property",
        key: "og:image",
        content: resolvedUrl,
      });
      if (img.alt) {
        metaTags.push({
          attr: "property",
          key: "og:image:alt",
          content: img.alt,
        });
      }
      if (img.width !== undefined) {
        metaTags.push({
          attr: "property",
          key: "og:image:width",
          content: String(img.width),
        });
      }
      if (img.height !== undefined) {
        metaTags.push({
          attr: "property",
          key: "og:image:height",
          content: String(img.height),
        });
      }
      if (img.type) {
        metaTags.push({
          attr: "property",
          key: "og:image:type",
          content: img.type,
        });
      }
    }
  }

  // Twitter card tags
  if (twitter) {
    if (twitter.card) {
      metaTags.push({
        attr: "name",
        key: "twitter:card",
        content: twitter.card,
      });
    }
    const twitterTitle = twitter.title ?? resolvedTitle;
    const twitterDescription = twitter.description ?? description;
    if (twitterTitle) {
      metaTags.push({
        attr: "name",
        key: "twitter:title",
        content: twitterTitle,
      });
    }
    if (twitterDescription) {
      metaTags.push({
        attr: "name",
        key: "twitter:description",
        content: twitterDescription,
      });
    }
    if (twitter.site) {
      metaTags.push({
        attr: "name",
        key: "twitter:site",
        content: twitter.site,
      });
    }
    if (twitter.creator) {
      metaTags.push({
        attr: "name",
        key: "twitter:creator",
        content: twitter.creator,
      });
    }
    for (const img of normalizeTwitterImages(twitter.images)) {
      const resolvedUrl = toUrlString(img, metadataBase);
      if (resolvedUrl) {
        metaTags.push({
          attr: "name",
          key: "twitter:image",
          content: resolvedUrl,
        });
      }
    }
  }

  if (other) {
    for (const [key, val] of Object.entries(other)) {
      const values = Array.isArray(val) ? val : [val];
      for (const item of values) {
        metaTags.push({ attr: "name", key, content: String(item) });
      }
    }
  }

  if (canonicalUrl) {
    linkTags.push({ rel: "canonical", href: canonicalUrl });
  }

  return {
    title: resolvedTitle,
    description,
    canonicalUrl,
    noIndex: robots.isNoIndex,
    metaTags,
    linkTags,
  };
}
