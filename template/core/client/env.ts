export interface ClientEnv {
  DEV: boolean;
  MODE: string;
}

export type RawClientEnv = Record<string, string | boolean | undefined>;

export function parseBooleanFlag(
  name: string,
  value: string | boolean | undefined,
  fallback: boolean,
): boolean {
  if (value === undefined || value === "") return fallback;
  if (typeof value === "boolean") return value;
  const normalized = value.trim().toLowerCase();
  if (normalized === "true" || normalized === "1") return true;
  if (normalized === "false" || normalized === "0") return false;
  throw new Error(
    `Invalid ${name} "${value}". Expected "true", "false", "1", or "0".`,
  );
}

export function parseStringFlag(
  value: string | boolean | undefined,
): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function parseClientEnv(
  raw: RawClientEnv = (import.meta.env ?? {}) as RawClientEnv,
): ClientEnv {
  const mode =
    typeof raw.MODE === "string" && raw.MODE ? raw.MODE : "development";
  const dev = typeof raw.DEV === "boolean" ? raw.DEV : mode === "development";

  return {
    DEV: dev,
    MODE: mode,
  };
}

export const clientEnv: ClientEnv = parseClientEnv();
