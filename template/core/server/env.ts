export type NodeEnv = "development" | "production" | "test";

export interface ServerEnv {
  NODE_ENV: NodeEnv;
  PORT: number;
  ENABLE_API_DOCS: boolean;
  CORS_ORIGINS: readonly string[];
  RATE_LIMIT_MAX: number;
  RATE_LIMIT_WINDOW_MS: number;
  SITE_URL: string;
}

export type RawEnv = Record<string, string | undefined>;

export function readGlobalEnv(): RawEnv {
  const proc = (globalThis as { process?: { env?: RawEnv } }).process;
  return proc?.env ?? {};
}

function parseNodeEnv(value: string | undefined): NodeEnv {
  if (!value || value === "development") return "development";
  if (value === "production" || value === "test") return value;
  throw new Error(
    `Invalid NODE_ENV "${value}". Expected "development", "production", or "test".`,
  );
}

export function parseInteger(
  name: string,
  value: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (value === undefined || value === "") return fallback;
  if (!/^\d+$/.test(value)) {
    throw new Error(
      `Invalid ${name} "${value}". Expected an integer ${min}-${max}.`,
    );
  }
  const parsed = Number.parseInt(value, 10);
  if (parsed < min || parsed > max) {
    throw new Error(
      `Invalid ${name} "${value}". Expected an integer ${min}-${max}.`,
    );
  }
  return parsed;
}

export function parseOptionalBoolean(
  name: string,
  value: string | undefined,
  fallback: boolean,
): boolean {
  if (value === undefined || value === "") return fallback;
  const normalized = value.trim().toLowerCase();
  if (normalized === "true" || normalized === "1") return true;
  if (normalized === "false" || normalized === "0") return false;
  throw new Error(
    `Invalid ${name} "${value}". Expected "true", "false", "1", or "0".`,
  );
}

export function parseOptionalString(
  value: string | undefined,
): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function parseOrigins(value: string | undefined): readonly string[] {
  if (!value) return [];
  return value
    .split(",")
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
}

function parseSiteUrl(value: string | undefined, fallbackPort: number): string {
  const candidate = value?.trim() || `http://localhost:${fallbackPort}`;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error(`Invalid SITE_URL "${candidate}". Expected a valid URL.`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(
      `Invalid SITE_URL "${candidate}". Protocol must be http: or https:.`,
    );
  }
  return parsed.toString().replace(/\/$/, "");
}

export function parseEnv(raw: RawEnv = readGlobalEnv()): ServerEnv {
  const isVercelProd = raw.VERCEL_ENV === "production";
  const nodeEnv =
    raw.NODE_ENV !== undefined
      ? parseNodeEnv(raw.NODE_ENV)
      : isVercelProd
        ? "production"
        : "development";
  const port = parseInteger("PORT", raw.PORT, 3000, 1, 65535);

  return {
    NODE_ENV: nodeEnv,
    PORT: port,
    ENABLE_API_DOCS: parseOptionalBoolean(
      "ENABLE_API_DOCS",
      raw.ENABLE_API_DOCS,
      nodeEnv !== "production",
    ),
    CORS_ORIGINS: parseOrigins(raw.CORS_ORIGINS),
    RATE_LIMIT_MAX: parseInteger(
      "RATE_LIMIT_MAX",
      raw.RATE_LIMIT_MAX,
      100,
      0,
      1_000_000,
    ),
    RATE_LIMIT_WINDOW_MS: parseInteger(
      "RATE_LIMIT_WINDOW_MS",
      raw.RATE_LIMIT_WINDOW_MS,
      60_000,
      1_000,
      86_400_000,
    ),
    SITE_URL: parseSiteUrl(raw.SITE_URL, port),
  };
}

export const env: ServerEnv = parseEnv();
