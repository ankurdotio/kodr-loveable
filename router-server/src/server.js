import http from "node:http";
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { parseProjectHost } from "./utils/hostname.js";
import { handleFsCors } from "./utils/cors.js";
import { resolveRouteTarget } from "./services/project-resolver.js";
import {
    authorizeProjectRequest,
    handlePreviewAuth,
    PreviewAuthError
} from "./services/preview-auth.js";
import { createReverseProxy } from "./proxy/reverse-proxy.js";

/**
 * Creates the HTTP and WebSocket router server for preview and file-system domains.
 */
export function createRouterServer({
    config,
    proxy = createReverseProxy({
        previewCookieName: config.previewCookieName,
        previewTokenSecret: config.previewTokenSecret
    }),
    resolveTarget = resolveRouteTarget
}) {
    function getTarget(req) {
        const route = parseProjectHost(req.headers.host, {
            preview: config.previewBaseDomain,
            fs: config.fsBaseDomain
        });

        return {
            ...route,
            target: resolveTarget(route, config)
        };
    }

    proxy.on("proxyRes", (proxyRes, req) => {
        if (req.__isFsDomain) {
            delete proxyRes.headers["access-control-allow-origin"];
            delete proxyRes.headers["access-control-allow-methods"];
            delete proxyRes.headers["access-control-allow-headers"];
        }
    });

    const server = http.createServer((req, res) => {
        let parsedUrl;
        try {
            parsedUrl = new URL(req.url || "/", "http://localhost");
        } catch {
            return res.writeHead(400).end("Invalid request URL");
        }

        if (parsedUrl.pathname === "/healthz") {
            return res.writeHead(200).end("OK");
        }

        let resolved;

        try {
            resolved = getTarget(req);
        } catch (error) {
            return res.writeHead(400).end(error.message);
        }

        if (parsedUrl.pathname === "/__auth") {
            return handlePreviewAuth(req, res, resolved, config, parsedUrl);
        }

        if (resolved.domainType === "fs") {
            req.__isFsDomain = true;
            if (handleFsCors(req, res, resolved, config)) {
                return;
            }
        }

        let auth;

        try {
            auth = authorizeProjectRequest(req, resolved, config);
        } catch (error) {
            const statusCode = error instanceof PreviewAuthError ? error.statusCode : 401;
            const message = error instanceof PreviewAuthError ? error.message : "Authentication required";
            return res.writeHead(statusCode, {
                "Content-Type": "text/plain",
                "Cache-Control": "no-store"
            }).end(message);
        }

        console.log({
            host: req.headers.host,
            domainType: resolved.domainType,
            projectId: resolved.projectId,
            userId: auth.sub,
            target: resolved.target
        });

        proxy.web(req, res, {
            target: resolved.target
        });
    });

    // Handle WebSocket upgrade requests separately.
    server.on("upgrade", (req, socket, head) => {
        let resolved;

        try {
            resolved = getTarget(req);
        } catch {
            socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
            return socket.destroy();
        }

        let auth;

        try {
            auth = authorizeProjectRequest(req, resolved, config);
        } catch (error) {
            const statusCode = error instanceof PreviewAuthError ? error.statusCode : 401;
            const statusText = statusCode === 403 ? "Forbidden" : "Unauthorized";
            socket.write(
                `HTTP/1.1 ${statusCode} ${statusText}\r\n` +
                "Cache-Control: no-store\r\n" +
                "Connection: close\r\n\r\n"
            );
            return socket.destroy();
        }

        console.log({
            event: "ws_upgrade",
            host: req.headers.host,
            domainType: resolved.domainType,
            projectId: resolved.projectId,
            userId: auth.sub,
            target: resolved.target
        });

        proxy.ws(req, socket, head, {
            target: resolved.target
        });
    });

    server.on("close", () => {
        proxy.options?.agent?.destroy?.();
    });

    return server;
}

const isMainModule = Boolean(
    process.argv[1] &&
    pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url
);

if (isMainModule) {
    const { env } = await import("./config/env.js");
    const server = createRouterServer({ config: env });

    server.listen(env.port, "0.0.0.0", () => {
        console.log(`Router Server running on port ${env.port}`);
    });
}
