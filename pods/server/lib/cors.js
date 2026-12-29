// CORS for port 8357: which websites may call this server from a browser.
// Browsers only let a page on another origin (e.g. the main app) call us if we answer with
// Access-Control-Allow-Origin for that exact origin. Never "*".
//
// In the cluster the router answers CORS for <id>.fs.… with its own list (FS_ALLOWED_ORIGINS),
// so keep ALLOWED_ORIGINS here in step with it. This middleware matters when the pod is
// called directly (local dev, port-forward) or if the router passes CORS through.

// Headers a browser may always send to us
const BASE_HEADERS = ["Authorization", "Content-Type"];
const ALLOWED_METHODS = "GET, PUT, POST, DELETE, OPTIONS";
// A header name is an HTTP "token": letters, digits and a few symbols, no spaces or commas
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

// "HTTPS://App.Example.com/ " → "https://app.example.com" (how browsers send Origin)
export function normalizeOrigin(value) {
  return String(value ?? "").trim().replace(/\/+$/, "").toLowerCase();
}

// Comma-separated list → unique normalized origins. Empty entries are ignored.
// A wildcard or anything that is not a plain http(s) origin is a config error: better to
// refuse to start than to silently allow the wrong sites.
export function parseOrigins(raw) {
  const origins = new Set();
  for (const entry of String(raw ?? "").split(",")) {
    const origin = normalizeOrigin(entry);
    if (!origin) continue;
    if (origin.includes("*")) throw new Error("ALLOWED_ORIGINS must not contain wildcards");
    let url;
    try {
      url = new URL(origin);
    } catch {
      throw new Error(`ALLOWED_ORIGINS: not a valid origin: ${entry.trim()}`);
    }
    if (!["http:", "https:"].includes(url.protocol) || url.origin !== origin) {
      throw new Error(`ALLOWED_ORIGINS: must be scheme://host[:port] without a path: ${entry.trim()}`);
    }
    origins.add(origin);
  }
  return [...origins];
}

// Extra request headers to allow on top of Authorization and Content-Type
// (e.g. a future "X-Request-Id"). Empty → just the two base headers.
export function parseHeaders(raw) {
  const headers = new Map(BASE_HEADERS.map((h) => [h.toLowerCase(), h]));
  for (const entry of String(raw ?? "").split(",")) {
    const name = entry.trim();
    if (!name) continue;
    if (!HEADER_NAME.test(name)) throw new Error(`ALLOWED_HEADERS: not a valid header name: ${name}`);
    if (!headers.has(name.toLowerCase())) headers.set(name.toLowerCase(), name);
  }
  return [...headers.values()];
}

// Only the exact word "true" turns credentials (cookies) on; anything else keeps them off
export function parseBool(raw) {
  return String(raw ?? "").trim().toLowerCase() === "true";
}

// Responses differ per Origin, so caches must keep them apart. Add Origin to Vary
// without dropping a Vary value set earlier.
function varyOrigin(res) {
  const existing = res.getHeader("Vary");
  if (!existing) return res.setHeader("Vary", "Origin");
  const values = String(existing).split(",").map((v) => v.trim().toLowerCase());
  if (!values.includes("origin") && !values.includes("*")) res.setHeader("Vary", `${existing}, Origin`);
}

// Build the middleware from parsed settings (a factory, so tests can pass their own)
export function makeCors({ origins = [], headers = BASE_HEADERS, credentials = false } = {}) {
  const allowedHeaders = headers.join(", ");

  return function cors(req, res, next) {
    const origin = typeof req.headers.origin === "string" ? req.headers.origin.trim() : "";
    const allowed = Boolean(origin) && origins.includes(normalizeOrigin(origin));

    varyOrigin(res);
    if (allowed) {
      res.setHeader("Access-Control-Allow-Origin", origin); // echo exactly what the browser sent
      res.setHeader("Access-Control-Allow-Methods", ALLOWED_METHODS);
      res.setHeader("Access-Control-Allow-Headers", allowedHeaders);
      res.setHeader("Access-Control-Max-Age", "600");
      // Cookies from the browser are only accepted when switched on
      if (credentials) res.setHeader("Access-Control-Allow-Credentials", "true");
    }

    // Preflight: the browser asks "may I send this request?" before the real one
    if (req.method === "OPTIONS") {
      return res.status(allowed ? 204 : 403).end();
    }
    next();
  };
}
