import { useEffect, useSyncExternalStore } from "react";

export type ThemePreference = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";

export const THEME_STORAGE_KEY = "theme";

const listeners = new Set<() => void>();
let initialized = false;

function isValidTheme(
  value: string | null | undefined,
): value is ThemePreference {
  return value === "light" || value === "dark" || value === "system";
}

export function getDefaultTheme(): ThemePreference {
  const fromEnv = (
    import.meta.env as Record<string, string | boolean | undefined> | undefined
  )?.VITE_DEFAULT_THEME;
  if (typeof fromEnv === "string" && isValidTheme(fromEnv)) {
    return fromEnv;
  }
  if (typeof document !== "undefined") {
    const attr = document
      .querySelector("script[data-default]")
      ?.getAttribute("data-default");
    if (isValidTheme(attr)) return attr;
  }
  return "system";
}

function getSystemTheme(): ResolvedTheme {
  if (
    typeof window === "undefined" ||
    typeof window.matchMedia !== "function"
  ) {
    return "light";
  }
  return window.matchMedia("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
}

export function resolveTheme(preference: ThemePreference): ResolvedTheme {
  return preference === "system" ? getSystemTheme() : preference;
}

export function readStoredTheme(): ThemePreference {
  const fallback = getDefaultTheme();
  if (typeof window === "undefined") return fallback;
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    return isValidTheme(stored) ? stored : fallback;
  } catch {
    return fallback;
  }
}

function syncThemeColorMeta(resolved: ResolvedTheme): void {
  const metas = document.head.querySelectorAll<HTMLMetaElement>(
    'meta[name="theme-color"]',
  );
  if (metas.length === 0) return;

  let lightColor: string | undefined;
  let darkColor: string | undefined;

  for (const meta of metas) {
    const initial = meta.dataset.initialColor ?? meta.content;
    if (!meta.dataset.initialColor && initial) {
      meta.dataset.initialColor = initial;
    }
    const media = meta.getAttribute("media") ?? "";
    if (media.includes("dark")) {
      darkColor = initial;
    } else if (media.includes("light")) {
      lightColor = initial;
    }
  }

  const activeColor = resolved === "dark" ? darkColor : lightColor;
  if (!activeColor) return;
  for (const meta of metas) {
    meta.setAttribute("content", activeColor);
  }
}

export function applyThemeToDom(preference: ThemePreference): ResolvedTheme {
  const resolved = resolveTheme(preference);
  if (typeof document !== "undefined") {
    if (resolved === "dark") {
      document.documentElement.dataset.theme = "dark";
    } else {
      delete document.documentElement.dataset.theme;
    }
    syncThemeColorMeta(resolved);
  }
  return resolved;
}

function notifyListeners() {
  for (const listener of listeners) {
    listener();
  }
}

function ensureGlobalListeners() {
  if (initialized || typeof window === "undefined") return;
  initialized = true;

  if (typeof window.matchMedia === "function") {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    media.addEventListener("change", () => {
      if (readStoredTheme() === "system") {
        applyThemeToDom("system");
        notifyListeners();
      }
    });
  }

  window.addEventListener("storage", (event) => {
    if (event.key === THEME_STORAGE_KEY) {
      applyThemeToDom(readStoredTheme());
      notifyListeners();
    }
  });
}

export function setTheme(preference: ThemePreference): void {
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, preference);
    } catch {
      // Ignore storage failures in private browsing contexts.
    }
  }
  applyThemeToDom(preference);
  notifyListeners();
}

export function toggleTheme(): ResolvedTheme {
  const next: ResolvedTheme =
    resolveTheme(readStoredTheme()) === "dark" ? "light" : "dark";
  setTheme(next);
  return next;
}

function subscribe(listener: () => void): () => void {
  ensureGlobalListeners();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): ThemePreference {
  return readStoredTheme();
}

function getServerSnapshot(): ThemePreference {
  return getDefaultTheme();
}

function getResolvedSnapshot(): ResolvedTheme {
  return resolveTheme(readStoredTheme());
}

function getResolvedServerSnapshot(): ResolvedTheme {
  return getDefaultTheme() === "dark" ? "dark" : "light";
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    target.isContentEditable
  );
}

/**
 * Registers a global single-key shortcut (default `"d"`) to toggle between
 * light and dark themes, ignoring modifier combos and editable inputs.
 */
export function useThemeShortcut(key = "d"): void {
  useEffect(() => {
    const normalizedKey = key.toLowerCase();

    function handleKeyDown(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.repeat ||
        isEditableTarget(event.target)
      ) {
        return;
      }

      if (event.key.toLowerCase() === normalizedKey) {
        toggleTheme();
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [key]);
}

export function useTheme() {
  const theme = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const resolvedTheme = useSyncExternalStore(
    subscribe,
    getResolvedSnapshot,
    getResolvedServerSnapshot,
  );

  function cycleTheme() {
    const order: readonly ThemePreference[] = ["light", "dark", "system"];
    const next = order[(order.indexOf(theme) + 1) % order.length] ?? "light";
    setTheme(next);
  }

  return {
    theme,
    resolvedTheme,
    setTheme,
    cycleTheme,
  };
}
