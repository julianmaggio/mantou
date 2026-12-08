import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

/**
 * Known GET endpoints for automatic path autocomplete and return type inference
 * with zero runtime overhead. Extend this interface via module augmentation in
 * your app code (e.g. `src/app/_lib/endpoints.d.ts`) without editing `core/`:
 *
 * ```ts
 * declare module "@core/client/snag" {
 *   interface GetEndpoints {
 *     "/api/items": Item[];
 *   }
 * }
 * ```
 *
 * Any other URL can also be passed directly with an explicit `<Data>` generic.
 */
export interface GetEndpoints {
  "/api/health": { status: "ok"; timestamp: string };
}

export class ApiError extends Error {
  readonly status: number;
  readonly statusText: string;
  readonly code?: string;
  readonly data?: unknown;

  constructor(
    status: number,
    statusText: string,
    message: string,
    options?: { code?: string; data?: unknown },
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.statusText = statusText;
    this.code = options?.code;
    this.data = options?.data;
  }
}

export type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export interface HttpOptions {
  baseUrl?: string;
  headers?: HeadersInit;
  body?: unknown;
  signal?: AbortSignal;
  credentials?: RequestCredentials;
  fetchImpl?: FetchLike;
}

export interface SnagGetConfig<Data = unknown> {
  /** Base URL prepended to relative paths. Defaults to same-origin `""`. */
  baseUrl?: string;
  /** Initial fallback data used before the first fetch resolves (SSR-safe). */
  fallbackData?: Data;
  /** Disable fetching without changing the URL. Defaults to `true`. */
  enabled?: boolean;
  /** Revalidate when the component mounts. Defaults to `true`. */
  revalidateOnMount?: boolean;
  /** Revalidate when the browser window/tab regains focus. Defaults to `true`. */
  revalidateOnFocus?: boolean;
  /** Revalidate when the browser comes back online. Defaults to `true`. */
  revalidateOnReconnect?: boolean;
  /** Poll interval in milliseconds (`0` disables polling). Defaults to `0`. */
  refreshInterval?: number;
  /** Keep polling while the document is hidden. Defaults to `false`. */
  refreshWhenHidden?: boolean;
  /** Keep polling while `navigator.onLine === false`. Defaults to `false`. */
  refreshWhenOffline?: boolean;
  /** Minimum interval (ms) between duplicate requests for the same key. Defaults to `2000`. */
  dedupingInterval?: number;
  /** Minimum interval (ms) between focus-triggered revalidations. Defaults to `5000`. */
  focusThrottleInterval?: number;
  /** Keep previous key's data visible while fetching a new URL. Defaults to `false`. */
  keepPreviousData?: boolean;
  /** Number of retries for transient network / 5xx errors (`0` disables). Defaults to `3`. */
  errorRetryCount?: number;
  /** Base retry delay in milliseconds (exponential backoff). Defaults to `5000`. */
  errorRetryInterval?: number;
  /** Extra headers merged into the GET request. */
  headers?: HeadersInit;
  /** Fetch credentials policy. */
  credentials?: RequestCredentials;
  /** Custom fetch implementation (useful for tests). */
  fetchImpl?: FetchLike;
  onSuccess?: (data: Data, key: string) => void;
  onError?: (error: ApiError | Error, key: string) => void;
}

export interface SnagGetResult<Data> {
  data: Data | undefined;
  error: ApiError | Error | undefined;
  /** True only during the initial load when no data is cached yet. */
  isLoading: boolean;
  /** True whenever a request (initial or background refresh) is in flight. */
  isValidating: boolean;
  /** Update the cached value locally and/or trigger a revalidation. */
  mutate: (
    updater?: Data | ((current: Data | undefined) => Data | undefined),
    options?: MutateOptions,
  ) => Promise<Data | undefined>;
}

export interface MutateOptions {
  /** Whether to revalidate from the server after updating cache. Defaults to `true`. */
  revalidate?: boolean;
}

export interface SnagMutationConfig<Data = unknown, Arg = void> {
  baseUrl?: string;
  headers?: HeadersInit;
  credentials?: RequestCredentials;
  fetchImpl?: FetchLike;
  /** Cache keys to automatically revalidate after a successful mutation. */
  revalidateKeys?: readonly string[];
  onSuccess?: (data: Data, arg: Arg) => void;
  onError?: (error: ApiError | Error, arg: Arg) => void;
}

export interface SnagMutationResult<Data, Arg> {
  trigger: Arg extends void
    ? (arg?: Arg) => Promise<Data>
    : (arg: Arg) => Promise<Data>;
  data: Data | undefined;
  error: ApiError | Error | undefined;
  isMutating: boolean;
  reset: () => void;
}

interface CacheSnapshot<Data = unknown> {
  data: Data | undefined;
  error: ApiError | Error | undefined;
  isValidating: boolean;
}

interface CacheEntry {
  snapshot: CacheSnapshot;
  updatedAt: number;
  lastFetchedAt: number;
  inFlight: Promise<unknown> | null;
  listeners: Set<() => void>;
}

const EMPTY_SNAPSHOT: CacheSnapshot<never> = Object.freeze({
  data: undefined,
  error: undefined,
  isValidating: false,
});

const cache = new Map<string, CacheEntry>();

function isBodyRaw(body: unknown): body is BodyInit {
  return (
    typeof body === "string" ||
    body instanceof FormData ||
    body instanceof Blob ||
    body instanceof URLSearchParams ||
    body instanceof ArrayBuffer ||
    ArrayBuffer.isView(body)
  );
}

function resolveRequestUrl(url: string, baseUrl = ""): string {
  if (!baseUrl || /^https?:\/\//i.test(url)) {
    return url;
  }
  return `${baseUrl.replace(/\/+$/, "")}/${url.replace(/^\/+/, "")}`;
}

export async function http<Data>(
  url: string,
  method: string,
  options: HttpOptions = {},
): Promise<Data> {
  const fetchFn = options.fetchImpl ?? fetch;
  const headers = new Headers(options.headers);
  if (!headers.has("Accept")) {
    headers.set("Accept", "application/json");
  }

  let encodedBody: BodyInit | undefined;
  if (options.body !== undefined) {
    if (isBodyRaw(options.body)) {
      encodedBody = options.body;
    } else {
      if (!headers.has("Content-Type")) {
        headers.set("Content-Type", "application/json");
      }
      encodedBody = JSON.stringify(options.body);
    }
  }

  const res = await fetchFn(resolveRequestUrl(url, options.baseUrl), {
    method,
    headers,
    body: encodedBody,
    signal: options.signal,
    credentials: options.credentials,
  });

  if (!res.ok) {
    let errorData: unknown;
    let code: string | undefined;
    let message = `HTTP ${res.status}: ${res.statusText || "Request failed"}`;

    const contentType = res.headers.get("content-type") ?? "";
    if (contentType.includes("application/json")) {
      try {
        errorData = await res.json();
        if (errorData && typeof errorData === "object") {
          const nested = (errorData as { error?: unknown }).error;
          if (nested && typeof nested === "object") {
            const nestedCode = (nested as { code?: unknown }).code;
            const nestedMsg = (nested as { message?: unknown }).message;
            if (typeof nestedCode === "string") code = nestedCode;
            if (typeof nestedMsg === "string" && nestedMsg.length > 0) {
              message = nestedMsg;
            }
          } else if (
            typeof (errorData as { message?: unknown }).message === "string"
          ) {
            message = (errorData as { message: string }).message;
          }
        }
      } catch {
        // Fall back to default status message if error body is malformed JSON.
      }
    }

    throw new ApiError(res.status, res.statusText, message, {
      code,
      data: errorData,
    });
  }

  if (res.status === 204 || res.status === 205) {
    return null as Data;
  }

  const contentType = res.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    return (await res.json()) as Data;
  }

  const text = await res.text();
  if (text.length === 0) {
    return null as Data;
  }
  try {
    return JSON.parse(text) as Data;
  } catch {
    return text as Data;
  }
}

function getOrCreateEntry(key: string): CacheEntry {
  let entry = cache.get(key);
  if (!entry) {
    entry = {
      snapshot: EMPTY_SNAPSHOT,
      updatedAt: 0,
      lastFetchedAt: 0,
      inFlight: null,
      listeners: new Set(),
    };
    cache.set(key, entry);
  }
  return entry;
}

function emit(entry: CacheEntry, next: CacheSnapshot) {
  const prev = entry.snapshot;
  if (
    prev.data === next.data &&
    prev.error === next.error &&
    prev.isValidating === next.isValidating
  ) {
    return;
  }
  entry.snapshot = next;
  for (const listener of entry.listeners) {
    listener();
  }
}

function isRetryableError(error: unknown): boolean {
  if (error instanceof ApiError) {
    return error.status >= 500 || error.status === 408;
  }
  return true;
}

async function revalidateKey<Data>(
  key: string,
  options: {
    baseUrl?: string;
    headers?: HeadersInit;
    credentials?: RequestCredentials;
    fetchImpl?: FetchLike;
    dedupingInterval?: number;
    force?: boolean;
  } = {},
): Promise<Data | undefined> {
  const entry = getOrCreateEntry(key);
  const now = Date.now();
  const dedupingInterval = options.dedupingInterval ?? 2_000;

  if (entry.inFlight) {
    return entry.inFlight as Promise<Data | undefined>;
  }

  if (
    !options.force &&
    entry.lastFetchedAt > 0 &&
    now - entry.lastFetchedAt < dedupingInterval
  ) {
    return entry.snapshot.data as Data | undefined;
  }

  entry.lastFetchedAt = now;
  emit(entry, {
    data: entry.snapshot.data,
    error: entry.snapshot.error,
    isValidating: true,
  });

  const promise = http<Data>(key, "GET", {
    baseUrl: options.baseUrl,
    headers: options.headers,
    credentials: options.credentials,
    fetchImpl: options.fetchImpl,
  })
    .then((data) => {
      entry.updatedAt = Date.now();
      emit(entry, {
        data,
        error: undefined,
        isValidating: false,
      });
      return data;
    })
    .catch((err: unknown) => {
      const normalized = err instanceof Error ? err : new Error(String(err));
      emit(entry, {
        data: entry.snapshot.data,
        error: normalized,
        isValidating: false,
      });
      throw normalized;
    })
    .finally(() => {
      entry.inFlight = null;
    });

  entry.inFlight = promise;
  return promise;
}

export async function mutate<Data = unknown>(
  key: string,
  updater?: Data | ((current: Data | undefined) => Data | undefined),
  options: MutateOptions & Pick<HttpOptions, "baseUrl" | "fetchImpl"> = {},
): Promise<Data | undefined> {
  const entry = getOrCreateEntry(key);
  const shouldRevalidate = options.revalidate ?? true;

  if (updater !== undefined) {
    const current = entry.snapshot.data as Data | undefined;
    const nextData =
      typeof updater === "function"
        ? (updater as (prev: Data | undefined) => Data | undefined)(current)
        : updater;
    entry.updatedAt = Date.now();
    emit(entry, {
      data: nextData,
      error: undefined,
      isValidating: entry.snapshot.isValidating,
    });
  }

  if (shouldRevalidate) {
    try {
      return await revalidateKey<Data>(key, {
        baseUrl: options.baseUrl,
        fetchImpl: options.fetchImpl,
        force: true,
      });
    } catch {
      return entry.snapshot.data as Data | undefined;
    }
  }

  return entry.snapshot.data as Data | undefined;
}

/** Clear all cached entries and in-flight state (useful in tests or logout). */
export function clearSnagCache(): void {
  cache.clear();
}

/**
 * Warm the Snag cache for a key (respects `dedupingInterval` and in-flight
 * deduplication, useful for hover prefetching or eager warming).
 */
export async function preload<Data = unknown>(
  key: string,
  options: Pick<
    HttpOptions,
    "baseUrl" | "headers" | "credentials" | "fetchImpl"
  > & { dedupingInterval?: number } = {},
): Promise<Data | undefined> {
  return revalidateKey<Data>(key, options);
}

export function useGet<K extends keyof GetEndpoints>(
  url: K | null,
  config?: SnagGetConfig<GetEndpoints[K]>,
): SnagGetResult<GetEndpoints[K]>;
export function useGet<Data = unknown>(
  url: string | null,
  config?: SnagGetConfig<Data>,
): SnagGetResult<Data>;
export function useGet<Data = unknown>(
  url: string | null,
  config: SnagGetConfig<Data> = {},
): SnagGetResult<Data> {
  const enabled = config.enabled ?? true;
  const activeKey = enabled ? url : null;

  const revalidateOnMount = config.revalidateOnMount ?? true;
  const revalidateOnFocus = config.revalidateOnFocus ?? true;
  const revalidateOnReconnect = config.revalidateOnReconnect ?? true;
  const refreshInterval = config.refreshInterval ?? 0;
  const refreshWhenHidden = config.refreshWhenHidden ?? false;
  const refreshWhenOffline = config.refreshWhenOffline ?? false;
  const dedupingInterval = config.dedupingInterval ?? 2_000;
  const focusThrottleInterval = config.focusThrottleInterval ?? 5_000;
  const keepPreviousData = config.keepPreviousData ?? false;
  const errorRetryCount = config.errorRetryCount ?? 3;
  const errorRetryInterval = config.errorRetryInterval ?? 5_000;

  // Keep volatile options in a ref synced via effect (React Compiler safe).
  const latestRef = useRef({
    baseUrl: config.baseUrl,
    headers: config.headers,
    credentials: config.credentials,
    fetchImpl: config.fetchImpl,
    onSuccess: config.onSuccess,
    onError: config.onError,
  });
  useEffect(() => {
    latestRef.current = {
      baseUrl: config.baseUrl,
      headers: config.headers,
      credentials: config.credentials,
      fetchImpl: config.fetchImpl,
      onSuccess: config.onSuccess,
      onError: config.onError,
    };
  });

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!activeKey) return () => {};
      const entry = getOrCreateEntry(activeKey);
      entry.listeners.add(onStoreChange);
      return () => {
        entry.listeners.delete(onStoreChange);
      };
    },
    [activeKey],
  );

  const getSnapshot = useCallback((): CacheSnapshot<Data> => {
    if (!activeKey) return EMPTY_SNAPSHOT;
    const entry = cache.get(activeKey);
    return (
      (entry?.snapshot as CacheSnapshot<Data> | undefined) ?? EMPTY_SNAPSHOT
    );
  }, [activeKey]);

  const getServerSnapshot = useCallback(
    (): CacheSnapshot<Data> => EMPTY_SNAPSHOT,
    [],
  );

  const snapshot = useSyncExternalStore(
    subscribe,
    getSnapshot,
    getServerSnapshot,
  );

  // Track last resolved data in state for optional keepPreviousData across key changes.
  const [previousData, setPreviousData] = useState<Data | undefined>(undefined);
  if (
    keepPreviousData &&
    snapshot.data !== undefined &&
    snapshot.data !== previousData
  ) {
    setPreviousData(snapshot.data);
  }

  const data =
    snapshot.data !== undefined
      ? snapshot.data
      : keepPreviousData && previousData !== undefined
        ? previousData
        : config.fallbackData;

  useEffect(() => {
    if (!activeKey || typeof window === "undefined") {
      return;
    }

    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let retryAttempt = 0;
    let lastFocusRevalidateAt = 0;

    const runRevalidate = (force = false) => {
      if (cancelled) return;
      const opts = latestRef.current;

      void revalidateKey<Data>(activeKey, {
        baseUrl: opts.baseUrl,
        headers: opts.headers,
        credentials: opts.credentials,
        fetchImpl: opts.fetchImpl,
        dedupingInterval,
        force,
      })
        .then((fresh) => {
          if (cancelled) return;
          retryAttempt = 0;
          if (fresh !== undefined) {
            latestRef.current.onSuccess?.(fresh, activeKey);
          }
        })
        .catch((err: unknown) => {
          if (cancelled) return;
          const normalized =
            err instanceof Error ? err : new Error(String(err));
          latestRef.current.onError?.(normalized, activeKey);

          if (isRetryableError(normalized) && retryAttempt < errorRetryCount) {
            const delay = errorRetryInterval * 2 ** retryAttempt;
            retryAttempt += 1;
            clearTimeout(retryTimer);
            retryTimer = setTimeout(() => {
              runRevalidate(true);
            }, delay);
          }
        });
    };

    const existing = cache.get(activeKey);
    if (revalidateOnMount || !existing || existing.updatedAt === 0) {
      runRevalidate(false);
    }

    const handleFocus = () => {
      if (document.visibilityState === "hidden") return;
      const now = Date.now();
      if (now - lastFocusRevalidateAt < focusThrottleInterval) return;
      lastFocusRevalidateAt = now;
      runRevalidate(false);
    };

    const handleVisibility = () => {
      if (document.visibilityState === "visible") {
        handleFocus();
      }
    };

    const handleOnline = () => {
      runRevalidate(true);
    };

    if (revalidateOnFocus) {
      window.addEventListener("focus", handleFocus);
      document.addEventListener("visibilitychange", handleVisibility);
    }

    if (revalidateOnReconnect) {
      window.addEventListener("online", handleOnline);
    }

    let intervalId: ReturnType<typeof setInterval> | undefined;
    if (refreshInterval > 0) {
      intervalId = setInterval(() => {
        if (!refreshWhenHidden && document.visibilityState === "hidden") {
          return;
        }
        if (
          !refreshWhenOffline &&
          typeof navigator !== "undefined" &&
          navigator.onLine === false
        ) {
          return;
        }
        runRevalidate(true);
      }, refreshInterval);
    }

    return () => {
      cancelled = true;
      clearTimeout(retryTimer);
      if (intervalId !== undefined) clearInterval(intervalId);
      if (revalidateOnFocus) {
        window.removeEventListener("focus", handleFocus);
        document.removeEventListener("visibilitychange", handleVisibility);
      }
      if (revalidateOnReconnect) {
        window.removeEventListener("online", handleOnline);
      }
    };
  }, [
    activeKey,
    dedupingInterval,
    errorRetryCount,
    errorRetryInterval,
    focusThrottleInterval,
    refreshInterval,
    refreshWhenHidden,
    refreshWhenOffline,
    revalidateOnFocus,
    revalidateOnMount,
    revalidateOnReconnect,
  ]);

  const boundMutate = useCallback(
    async (
      updater?: Data | ((current: Data | undefined) => Data | undefined),
      options?: MutateOptions,
    ): Promise<Data | undefined> => {
      if (!activeKey) return undefined;
      return mutate<Data>(activeKey, updater, {
        ...options,
        baseUrl: latestRef.current.baseUrl,
        fetchImpl: latestRef.current.fetchImpl,
      });
    },
    [activeKey],
  );

  return {
    data,
    error: snapshot.error,
    isLoading: snapshot.isValidating && data === undefined,
    isValidating: snapshot.isValidating,
    mutate: boundMutate,
  };
}

function createMutationHook(method: "POST" | "PUT" | "PATCH" | "DELETE") {
  return function useMutation<Data = unknown, Arg = void>(
    url: string,
    config: SnagMutationConfig<Data, Arg> = {},
  ): SnagMutationResult<Data, Arg> {
    const [data, setData] = useState<Data | undefined>(undefined);
    const [error, setError] = useState<ApiError | Error | undefined>(undefined);
    const [isMutating, setIsMutating] = useState(false);

    const requestIdRef = useRef(0);
    const mountedRef = useRef(true);
    const configRef = useRef(config);
    useEffect(() => {
      configRef.current = config;
    });

    useEffect(() => {
      mountedRef.current = true;
      return () => {
        mountedRef.current = false;
      };
    }, []);

    const reset = useCallback(() => {
      requestIdRef.current += 1;
      setData(undefined);
      setError(undefined);
      setIsMutating(false);
    }, []);

    const trigger = useCallback(
      async (arg?: Arg): Promise<Data> => {
        const currentId = ++requestIdRef.current;
        const opts = configRef.current;

        setIsMutating(true);
        setError(undefined);

        try {
          const result = await http<Data>(url, method, {
            baseUrl: opts.baseUrl,
            headers: opts.headers,
            credentials: opts.credentials,
            fetchImpl: opts.fetchImpl,
            body: arg,
          });

          if (mountedRef.current && requestIdRef.current === currentId) {
            setData(result);
            setIsMutating(false);
          }

          opts.onSuccess?.(result, arg as Arg);

          if (opts.revalidateKeys && opts.revalidateKeys.length > 0) {
            void Promise.all(
              opts.revalidateKeys.map((key) =>
                mutate(key, undefined, {
                  revalidate: true,
                  baseUrl: opts.baseUrl,
                  fetchImpl: opts.fetchImpl,
                }),
              ),
            );
          }

          return result;
        } catch (err: unknown) {
          const normalized =
            err instanceof Error ? err : new Error(String(err));
          if (mountedRef.current && requestIdRef.current === currentId) {
            setError(normalized);
            setIsMutating(false);
          }
          opts.onError?.(normalized, arg as Arg);
          throw normalized;
        }
      },
      [url],
    );

    return {
      trigger: trigger as SnagMutationResult<Data, Arg>["trigger"],
      data,
      error,
      isMutating,
      reset,
    };
  };
}

export const usePost = createMutationHook("POST");
export const usePut = createMutationHook("PUT");
export const usePatch = createMutationHook("PATCH");
export const useDelete = createMutationHook("DELETE");
