import { Elysia } from "elysia";
import {
  BASE_SECURITY_HEADERS,
  buildApiCsp,
  buildDocsCsp,
  HSTS_HEADER,
} from "../../shared/csp.js";

const API_CSP = buildApiCsp();
const DOCS_CSP = buildDocsCsp();

export const securityHeadersPlugin = new Elysia({
  name: "security-headers",
}).onRequest(({ request, set }) => {
  for (const [key, value] of Object.entries(BASE_SECURITY_HEADERS)) {
    set.headers[key] = value;
  }

  const url = new URL(request.url);
  const isDocsRoute =
    url.pathname === "/api/docs" || url.pathname.startsWith("/api/docs/");
  set.headers["content-security-policy"] = isDocsRoute ? DOCS_CSP : API_CSP;

  const forwardedProto = request.headers
    .get("x-forwarded-proto")
    ?.split(",")[0]
    ?.trim()
    .toLowerCase();
  if (url.protocol === "https:" || forwardedProto === "https") {
    set.headers["strict-transport-security"] = HSTS_HEADER;
  }
});
