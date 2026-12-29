import { createHmac, timingSafeEqual } from "node:crypto";

const OBJECT_ID_RE = /^[a-f0-9]{24}$/i;
const MAX_AUTH_BODY_BYTES = 4096;

export class PreviewAuthError extends Error {
    constructor(statusCode, message) {
        super(message);
        this.name = "PreviewAuthError";
        this.statusCode = statusCode;
    }
}

function decodeBase64UrlJson(segment) {
    try {
        const text = Buffer.from(segment, "base64url").toString("utf8");
        const parsed = JSON.parse(text);
        return parsed && typeof parsed === "object" ? parsed : null;
    } catch {
        return null;
    }
}

function hasValidHs256Signature(headerB64, payloadB64, sigB64, secret) {
    if (!secret || typeof secret !== "string") {
        return false;
    }

    const expected = createHmac("sha256", secret)
        .update(`${headerB64}.${payloadB64}`)
        .digest();
    const provided = Buffer.from(sigB64, "base64url");

    return expected.length === provided.length && timingSafeEqual(expected, provided);
}

/**
 * Verifies a short-lived HS256 preview JWT issued by the backend.
 */
export function verifyPreviewToken(token, secret) {
    if (!secret || typeof secret !== "string") {
        throw new PreviewAuthError(500, "Preview authentication is not configured");
    }
    if (typeof token !== "string" || !token.trim()) {
        throw new PreviewAuthError(401, "Missing preview token");
    }

    const parts = token.trim().split(".");
    if (parts.length !== 3 || parts.some((part) => !part)) {
        throw new PreviewAuthError(401, "Invalid preview token");
    }

    const [ headerB64, payloadB64, sigB64 ] = parts;
    const header = decodeBase64UrlJson(headerB64);
    if (!header || header.alg !== "HS256" || (header.typ && header.typ !== "JWT")) {
        throw new PreviewAuthError(401, "Invalid preview token");
    }

    if (!hasValidHs256Signature(headerB64, payloadB64, sigB64, secret)) {
        throw new PreviewAuthError(401, "Invalid preview token");
    }

    const payload = decodeBase64UrlJson(payloadB64);
    if (!payload) {
        throw new PreviewAuthError(401, "Invalid preview token");
    }

    const hasValidAud = payload.aud === "kodr-preview" ||
        (Array.isArray(payload.aud) && payload.aud.includes("kodr-preview"));
    if (payload.iss !== "kodr" || !hasValidAud) {
        throw new PreviewAuthError(401, "Invalid preview token");
    }

    const nowSeconds = Math.floor(Date.now() / 1000);
    if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp) || nowSeconds >= payload.exp) {
        throw new PreviewAuthError(401, "Expired preview token");
    }
    if (payload.nbf !== undefined && (typeof payload.nbf !== "number" || nowSeconds < payload.nbf)) {
        throw new PreviewAuthError(401, "Preview token not active");
    }

    if (typeof payload.sub !== "string" || !OBJECT_ID_RE.test(payload.sub) ||
        typeof payload.projectId !== "string" || !OBJECT_ID_RE.test(payload.projectId)) {
        throw new PreviewAuthError(401, "Invalid preview token claims");
    }

    return {
        sub: payload.sub.toLowerCase(),
        projectId: payload.projectId.toLowerCase(),
        exp: payload.exp
    };
}

/**
 * Validates and restricts post-auth redirects to safe local relative paths.
 */
export function sanitizeRedirectPath(rawNext) {
    if (rawNext === undefined || rawNext === null || rawNext === "") {
        return "/";
    }
    if (typeof rawNext !== "string") {
        throw new PreviewAuthError(400, "Invalid redirect path");
    }

    const trimmed = rawNext.trim();
    if (!trimmed) {
        return "/";
    }
    if (!trimmed.startsWith("/") || trimmed.startsWith("//") || /[\r\n\t\\]/.test(trimmed)) {
        throw new PreviewAuthError(400, "Invalid redirect path");
    }

    try {
        const parsed = new URL(trimmed, "http://localhost");
        if (parsed.origin !== "http://localhost") {
            throw new PreviewAuthError(400, "Invalid redirect path");
        }
    } catch (error) {
        if (error instanceof PreviewAuthError) throw error;
        throw new PreviewAuthError(400, "Invalid redirect path");
    }

    return trimmed;
}

/**
 * Builds a host-only HttpOnly cookie string (never sets Domain).
 */
export function buildPreviewCookie({ cookieName, token, maxAge, sameSite = "Lax", secure = false }) {
    const attributes = [
        `${cookieName}=${token}`,
        "Path=/",
        `Max-Age=${maxAge}`,
        "HttpOnly",
        `SameSite=${sameSite}`
    ];

    if (secure || sameSite === "None") {
        attributes.push("Secure");
    }

    // Cross-site iframe cookies must be partitioned (CHIPS) to survive third-party cookie blocking
    if (sameSite === "None") {
        attributes.push("Partitioned");
    }

    return attributes.join("; ");
}

function isPreviewJwt(token, secret) {
    const parts = token.trim().split(".");
    if (parts.length !== 3 || parts.some((part) => !part)) {
        return false;
    }

    const [ headerB64, payloadB64, sigB64 ] = parts;
    if (secret && hasValidHs256Signature(headerB64, payloadB64, sigB64, secret)) {
        return true;
    }

    const payload = decodeBase64UrlJson(payloadB64);
    if (!payload) {
        return false;
    }

    return payload.iss === "kodr" && (
        payload.aud === "kodr-preview" ||
        (Array.isArray(payload.aud) && payload.aud.includes("kodr-preview"))
    );
}

/**
 * Strips router preview cookies and preview Bearer tokens before forwarding to project containers,
 * while preserving unrelated application cookies and headers.
 */
export function stripProxyCredentials(proxyReq, req, { cookieName = "previewToken", previewTokenSecret } = {}) {
    const rawCookie = req.headers.cookie;
    if (typeof rawCookie === "string" && rawCookie.length > 0) {
        const preserved = rawCookie
            .split(";")
            .map((part) => part.trim())
            .filter(Boolean)
            .filter((part) => {
                const eqIndex = part.indexOf("=");
                const name = eqIndex === -1 ? part : part.slice(0, eqIndex).trim();
                return name !== cookieName;
            });

        if (preserved.length > 0) {
            proxyReq.setHeader("cookie", preserved.join("; "));
        } else {
            proxyReq.removeHeader("cookie");
        }
    }

    proxyReq.removeHeader("x-preview-token");

    const authHeader = req.headers.authorization;
    if (typeof authHeader === "string") {
        const match = /^Bearer\s+([^\s]+)$/i.exec(authHeader.trim());
        if (match && isPreviewJwt(match[ 1 ], previewTokenSecret)) {
            proxyReq.removeHeader("authorization");
        }
    }
}

function readAuthBody(req, maxBytes = MAX_AUTH_BODY_BYTES) {
    return new Promise((resolve, reject) => {
        const declaredLength = Number(req.headers[ "content-length" ]);
        if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
            req.pause();
            return reject(new PreviewAuthError(413, "Request body too large"));
        }

        const chunks = [];
        let totalBytes = 0;
        let settled = false;

        req.on("data", (chunk) => {
            if (settled) return;
            totalBytes += chunk.length;
            if (totalBytes > maxBytes) {
                settled = true;
                req.pause();
                return reject(new PreviewAuthError(413, "Request body too large"));
            }
            chunks.push(chunk);
        });

        req.on("end", () => {
            if (settled) return;
            settled = true;
            resolve(Buffer.concat(chunks).toString("utf8"));
        });

        req.on("error", (error) => {
            if (settled) return;
            settled = true;
            reject(error);
        });
    });
}

function parseAuthPayload(rawBody, contentType = "") {
    const normalizedType = contentType.split(";")[ 0 ].trim().toLowerCase();

    if (normalizedType === "application/json") {
        let parsed;
        try {
            parsed = rawBody ? JSON.parse(rawBody) : {};
        } catch {
            throw new PreviewAuthError(400, "Invalid JSON body");
        }
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            throw new PreviewAuthError(400, "Invalid request body");
        }
        return { token: parsed.token, next: parsed.next };
    }

    const params = new URLSearchParams(rawBody);
    return {
        token: params.get("token"),
        next: params.get("next")
    };
}

function shouldSetSecureCookie(req, config) {
    if (config.previewCookieSecure === "true") return true;
    if (config.previewCookieSecure === "false") return false;
    const forwardedProto = String(req.headers[ "x-forwarded-proto" ] || "")
        .split(",")[ 0 ]
        .trim()
        .toLowerCase();
    return Boolean(req.socket?.encrypted) || forwardedProto === "https" || config.nodeEnv === "production";
}

function extractCookieToken(cookieHeader, cookieName) {
    if (typeof cookieHeader !== "string" || !cookieHeader) {
        return null;
    }

    for (const part of cookieHeader.split(";")) {
        const trimmed = part.trim();
        if (!trimmed) continue;
        const eqIndex = trimmed.indexOf("=");
        if (eqIndex === -1) continue;
        if (trimmed.slice(0, eqIndex).trim() === cookieName) {
            return trimmed.slice(eqIndex + 1).trim();
        }
    }

    return null;
}

function extractBearerToken(authorizationHeader) {
    if (typeof authorizationHeader !== "string") {
        return null;
    }
    const match = /^Bearer\s+([^\s]+)$/i.exec(authorizationHeader.trim());
    return match ? match[ 1 ] : null;
}

function verifyProjectClaims(token, projectId, secret) {
    const claims = verifyPreviewToken(token, secret);
    if (claims.projectId !== projectId.toLowerCase()) {
        throw new PreviewAuthError(403, "Preview token does not match project");
    }
    return claims;
}

/**
 * Authorizes an incoming HTTP or WebSocket request using the preview HttpOnly cookie or Bearer token.
 */
export function authorizeProjectRequest(req, resolved, config) {

    console.log(req.headers)

    const cookieName = config.previewCookieName || "previewToken";
    const cookieToken = extractCookieToken(req.headers.cookie, cookieName);
    const token = cookieToken ?? extractBearerToken(req.headers.authorization);

    if (!token) {
        throw new PreviewAuthError(401, "Authentication required");
    }

    return verifyProjectClaims(token, resolved.projectId, config.previewTokenSecret);
}

/**
 * Handles POST /__auth by verifying the preview token and setting a host-only HttpOnly cookie.
 */
export async function handlePreviewAuth(req, res, resolved, config, parsedUrl) {
    res.setHeader("Cache-Control", "no-store");

    if (req.method !== "POST") {
        res.setHeader("Allow", "POST");
        return res.writeHead(405, { "Content-Type": "text/plain" }).end("Method Not Allowed");
    }

    try {
        const rawBody = await readAuthBody(req, MAX_AUTH_BODY_BYTES);
        const { token, next: bodyNext } = parseAuthPayload(rawBody, req.headers[ "content-type" ]);

        const claims = verifyProjectClaims(token, resolved.projectId, config.previewTokenSecret);

        const redirectTarget = sanitizeRedirectPath(bodyNext ?? parsedUrl.searchParams.get("next"));
        const maxAge = Math.max(1, claims.exp - Math.floor(Date.now() / 1000));
        const cookie = buildPreviewCookie({
            cookieName: config.previewCookieName || "previewToken",
            token: token.trim(),
            maxAge,
            sameSite: config.previewCookieSameSite || "Lax",
            secure: shouldSetSecureCookie(req, config)
        });

        res.writeHead(303, {
            Location: redirectTarget,
            "Set-Cookie": cookie,
            "Cache-Control": "no-store"
        });
        return res.end();
    } catch (error) {
        const statusCode = error instanceof PreviewAuthError ? error.statusCode : 401;
        const message = error instanceof PreviewAuthError ? error.message : "Authentication failed";
        const headers = {
            "Content-Type": "text/plain",
            "Cache-Control": "no-store"
        };
        if (statusCode === 413) {
            headers.Connection = "close";
        }
        return res.writeHead(statusCode, headers).end(message);
    }
}
