// Security for port 8357: token auth (who may use the API at all).
// CORS (which websites may call us from a browser) is in lib/cors.js.
import jwt from "jsonwebtoken";
import {
  PROJECT_ID,
  TOKEN_SECRET,
  TOKEN_AUDIENCE,
  TOKEN_ISSUER,
  AUTH_DISABLED,
} from "../config.js";

// Refuse to start in an unsafe state. Auth is ON unless explicitly disabled for local dev.
export function checkAuthConfig() {
  if (AUTH_DISABLED) {
    console.warn("[mini] WARNING: AUTH_DISABLED=1 — every request is accepted (local development only)");
    return;
  }
  if (!PROJECT_ID) throw new Error("PROJECT_ID is not set (or set AUTH_DISABLED=1 for local development)");
  if (TOKEN_SECRET.length < 32) {
    throw new Error("PREVIEW_TOKEN_SECRET must be at least 32 characters (or set AUTH_DISABLED=1 for local development)");
  }
}

// Token check for every route mounted after it.
export function requireAuth(req, res, next) {
  if (AUTH_DISABLED) return next();

  const header = req.headers.authorization || "";
  const [scheme, token] = header.split(" ");
  if (scheme !== "Bearer" || !token) {
    return res.status(401).json({ ok: false, error: "missing token (Authorization: Bearer <token>)" });
  }

  let claims;
  try {
    claims = jwt.verify(token, TOKEN_SECRET, {
      algorithms: ["HS256"], // never "none" or an algorithm picked by the token itself
      audience: TOKEN_AUDIENCE,
      issuer: TOKEN_ISSUER,
    });
  } catch (err) {
    return res.status(401).json({ ok: false, error: `invalid token: ${err.message}` });
  }

  // jwt.verify accepts tokens without exp; such a token would work forever if it leaked
  if (typeof claims.exp !== "number") {
    return res.status(401).json({ ok: false, error: "token has no expiry" });
  }

  // A valid token for ANOTHER project must not open this one
  if (claims.projectId !== PROJECT_ID) {
    return res.status(403).json({ ok: false, error: "token is for a different project" });
  }
  req.auth = claims;
  next();
}
