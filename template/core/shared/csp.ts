import { createHash } from "node:crypto";

/**
 * Constant pre-paint theme script.
 *
 * Reads the default theme from `document.currentScript.dataset.default` so the
 * inline script body — and therefore its SHA-256 CSP hash — stays invariant
 * regardless of `siteConfig.defaultTheme`.
 */
export const THEME_INIT_SCRIPT =
  '(()=>{try{var d=document.currentScript?.dataset.default||"light",t=localStorage.getItem("theme");if(t!=="light"&&t!=="dark"&&t!=="system")t=d;if(t==="dark"||(t==="system"&&window.matchMedia("(prefers-color-scheme: dark)").matches))document.documentElement.dataset.theme="dark";else delete document.documentElement.dataset.theme;}catch{}})();';

export const THEME_INIT_SCRIPT_HASH = `'sha256-${createHash("sha256")
  .update(THEME_INIT_SCRIPT)
  .digest("base64")}'`;

export const HSTS_HEADER = "max-age=63072000; includeSubDomains; preload";
export const COOP_HEADER = "same-origin";

export const BASE_SECURITY_HEADERS: Record<string, string> = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "x-frame-options": "DENY",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
  "cross-origin-opener-policy": COOP_HEADER,
};

export function buildAppCsp(): string {
  return [
    "default-src 'self'",
    `script-src 'self' ${THEME_INIT_SCRIPT_HASH}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: https:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

export function buildDocsCsp(): string {
  return [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net",
    "style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://fonts.googleapis.com",
    "img-src 'self' data: https:",
    "font-src 'self' data: https://fonts.gstatic.com https://cdn.jsdelivr.net",
    "connect-src 'self' https:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

export function buildApiCsp(): string {
  return "default-src 'none'; frame-ancestors 'none'";
}
