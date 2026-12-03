import http from "node:http";
import httpProxy from "http-proxy";
import { stripProxyCredentials } from "../services/preview-auth.js";

/**
 * Creates a pooled HTTP agent to reuse upstream TCP connections and avoid socket exhaustion.
 */
export function createProxyAgent() {
    return new http.Agent({
        keepAlive: true,
        keepAliveMsecs: 1000,
        maxSockets: 100,
        maxFreeSockets: 256,
        maxTotalSockets: 1024
    });
}

/**
 * Creates a configured http-proxy instance with connection pooling, credential stripping, and error handling.
 */
export function createReverseProxy({
    agent = createProxyAgent(),
    previewCookieName = "previewToken",
    previewTokenSecret
} = {}) {
    const proxyServer = httpProxy.createProxyServer({
        agent,
        changeOrigin: true,
        xfwd: true,
        ws: true,
        proxyTimeout: 30000,
        timeout: 35000
    });

    const sanitizeOutgoing = (proxyReq, req) => {
        stripProxyCredentials(proxyReq, req, {
            cookieName: previewCookieName,
            previewTokenSecret
        });
    };

    proxyServer.on("proxyReq", sanitizeOutgoing);
    proxyServer.on("proxyReqWs", sanitizeOutgoing);

    proxyServer.on("error", (error, req, res) => {
        console.error("Proxy error:", error.message);

        if (!res || res.destroyed) {
            return;
        }

        if (typeof res.writeHead === "function") {
            if (!res.headersSent) {
                res.writeHead(502, {
                    "Content-Type": "text/plain"
                });
                res.end("Project is temporarily unavailable");
            }
            return;
        }

        // WebSocket upgrade errors pass a net.Socket instead of an HTTP ServerResponse.
        if (res.writable) {
            res.write("HTTP/1.1 502 Bad Gateway\r\n\r\nProject is temporarily unavailable");
        }
        res.destroy();
    });

    return proxyServer;
}

export const proxy = createReverseProxy();
