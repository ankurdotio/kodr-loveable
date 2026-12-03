const ALLOWED_FS_METHODS = "GET, POST, PUT, PATCH, DELETE, OPTIONS";
const ALLOWED_FS_HEADERS = "Authorization, Content-Type";

/**
 * Parses a comma-separated list of explicit http/https origins (wildcards are rejected).
 */
export function parseAllowedOrigins(rawValue) {
    if (!rawValue || typeof rawValue !== "string" || !rawValue.trim()) {
        return [];
    }

    const origins = [];
    for (const entry of rawValue.split(",")) {
        const trimmed = entry.trim();
        if (!trimmed) continue;
        if (trimmed.includes("*")) {
            throw new Error("FS_ALLOWED_ORIGINS must not contain wildcard origins");
        }

        let parsed;
        try {
            parsed = new URL(trimmed);
        } catch {
            throw new Error(`Invalid origin in FS_ALLOWED_ORIGINS: ${trimmed}`);
        }

        if (!["http:", "https:"].includes(parsed.protocol) || parsed.origin !== trimmed.replace(/\/+$/, "")) {
            throw new Error(`FS_ALLOWED_ORIGINS entries must be exact origins without paths: ${trimmed}`);
        }

        origins.push(parsed.origin.toLowerCase());
    }

    return Object.freeze([...new Set(origins)]);
}

function appendVaryOrigin(res) {
    const existing = res.getHeader("Vary");
    if (!existing) {
        res.setHeader("Vary", "Origin");
        return;
    }

    const values = String(existing).split(",").map((v) => v.trim().toLowerCase());
    if (!values.includes("origin")) {
        res.setHeader("Vary", `${existing}, Origin`);
    }
}

/**
 * Handles CORS headers and OPTIONS preflight for FS domain requests before authorization.
 * Returns true if the request was fully handled (OPTIONS preflight) and should not proceed.
 */
export function handleFsCors(req, res, resolved, config) {
    if (resolved.domainType !== "fs") {
        return false;
    }

    const rawOrigin = typeof req.headers.origin === "string" ? req.headers.origin.trim() : "";
    const normalizedOrigin = rawOrigin.toLowerCase();
    const allowedOrigins = Array.isArray(config.fsAllowedOrigins) ? config.fsAllowedOrigins : [];
    const isAllowed = Boolean(normalizedOrigin) && allowedOrigins.includes(normalizedOrigin);

    appendVaryOrigin(res);

    if (req.method === "OPTIONS") {
        if (!isAllowed) {
            res.writeHead(403, {
                "Content-Type": "text/plain",
                "Cache-Control": "no-store"
            }).end("Origin not allowed");
            return true;
        }

        res.writeHead(204, {
            "Access-Control-Allow-Origin": rawOrigin,
            "Access-Control-Allow-Methods": ALLOWED_FS_METHODS,
            "Access-Control-Allow-Headers": ALLOWED_FS_HEADERS,
            "Access-Control-Max-Age": "600"
        }).end();
        return true;
    }

    if (isAllowed) {
        res.setHeader("Access-Control-Allow-Origin", rawOrigin);
    }

    return false;
}
