import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes } from "node:crypto";
import http from "node:http";
import net from "node:net";

import { createRouterServer } from "../src/server.js";
import { resolveRouteTarget } from "../src/services/project-resolver.js";

const PREVIEW_TOKEN_SECRET = randomBytes(48).toString("hex");
const USER_ID = "507f1f77bcf86cd799439099";

function signPreviewJwt({
    sub = USER_ID,
    projectId = PROJECT_ID,
    exp = Math.floor(Date.now() / 1000) + 300,
    iss = "kodr",
    aud = "kodr-preview",
    secret = PREVIEW_TOKEN_SECRET
} = {}) {
    const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
    const payload = Buffer.from(JSON.stringify({ sub, projectId, exp, iss, aud })).toString("base64url");
    const sig = createHmac("sha256", secret).update(`${header}.${payload}`).digest("base64url");
    return `${header}.${payload}.${sig}`;
}

const WS_MAGIC = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

function encodeTextFrame(text, { masked = false } = {}) {
    const payload = Buffer.from(text, "utf8");
    assert.ok(payload.length < 126, "Test helper expects payload < 126 bytes");

    if (!masked) {
        return Buffer.concat([Buffer.from([0x81, payload.length]), payload]);
    }

    const maskKey = randomBytes(4);
    const maskedPayload = Buffer.allocUnsafe(payload.length);
    for (let i = 0; i < payload.length; i += 1) {
        maskedPayload[i] = payload[i] ^ maskKey[i % 4];
    }

    return Buffer.concat([Buffer.from([0x81, 0x80 | payload.length]), maskKey, maskedPayload]);
}

function decodeTextFrame(buffer) {
    if (buffer.length < 2) return null;
    const isMasked = (buffer[1] & 0x80) !== 0;
    const length = buffer[1] & 0x7f;
    const offset = 2 + (isMasked ? 4 : 0);
    if (buffer.length < offset + length) return null;

    const payload = Buffer.allocUnsafe(length);
    if (isMasked) {
        const maskKey = buffer.subarray(2, 6);
        for (let i = 0; i < length; i += 1) {
            payload[i] = buffer[offset + i] ^ maskKey[i % 4];
        }
    } else {
        buffer.copy(payload, 0, offset, offset + length);
    }

    return {
        text: payload.toString("utf8"),
        bytesRead: offset + length
    };
}

function attachWebSocketEcho(httpServer, upstreamLabel) {
    httpServer.on("upgrade", (req, socket) => {
        const key = req.headers["sec-websocket-key"];
        const accept = createHash("sha1").update(`${key}${WS_MAGIC}`).digest("base64");

        socket.write(
            "HTTP/1.1 101 Switching Protocols\r\n" +
            "Upgrade: websocket\r\n" +
            "Connection: Upgrade\r\n" +
            `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
        );

        let buffer = Buffer.alloc(0);
        socket.on("data", (chunk) => {
            buffer = Buffer.concat([buffer, chunk]);
            const frame = decodeTextFrame(buffer);
            if (!frame) return;
            buffer = buffer.subarray(frame.bytesRead);

            const reply = JSON.stringify({
                upstream: upstreamLabel,
                url: req.url,
                forwardedProto: req.headers["x-forwarded-proto"],
                echo: frame.text
            });
            socket.write(encodeTextFrame(reply));
            socket.end();
        });
    });
}

function wsRoundTrip({ port, host, path = "/", headers = {}, message }) {
    return new Promise((resolve, reject) => {
        const key = randomBytes(16).toString("base64");
        const headerLines = Object.entries(headers)
            .map(([name, value]) => `${name}: ${value}`)
            .join("\r\n");
        const socket = net.connect(port, "127.0.0.1", () => {
            socket.write(
                `GET ${path} HTTP/1.1\r\n` +
                `Host: ${host}\r\n` +
                (headerLines ? `${headerLines}\r\n` : "") +
                `Upgrade: websocket\r\n` +
                `Connection: Upgrade\r\n` +
                `Sec-WebSocket-Key: ${key}\r\n` +
                `Sec-WebSocket-Version: 13\r\n\r\n`
            );
        });

        let buffer = Buffer.alloc(0);
        let upgraded = false;

        socket.on("data", (chunk) => {
            buffer = Buffer.concat([buffer, chunk]);

            if (!upgraded) {
                const headerEnd = buffer.indexOf("\r\n\r\n");
                if (headerEnd === -1) return;

                const headerText = buffer.subarray(0, headerEnd).toString("utf8");
                if (!headerText.startsWith("HTTP/1.1 101")) {
                    socket.destroy();
                    return resolve({ statusLine: headerText.split("\r\n")[0], payload: null });
                }

                upgraded = true;
                buffer = buffer.subarray(headerEnd + 4);
                socket.write(encodeTextFrame(message, { masked: true }));
            }

            if (upgraded && buffer.length > 0) {
                const frame = decodeTextFrame(buffer);
                if (frame) {
                    socket.destroy();
                    resolve({ statusLine: "HTTP/1.1 101 Switching Protocols", payload: JSON.parse(frame.text) });
                }
            }
        });

        socket.on("error", reject);
    });
}

const PROJECT_ID = "a07f1f77bcf86cd799439011";
const SECOND_PROJECT_ID = "c09f1f77bcf86cd799439013";
const MISSING_PROJECT_ID = "b08f1f77bcf86cd799439012";

const CONFIG = {
    nodeEnv: "test",
    previewBaseDomain: "preview.example.com",
    fsBaseDomain: "fs.example.com",
    k8sNamespace: "default",
    projectServicePort: 80,
    fsServicePort: 8357,
    fsAllowedOrigins: ["http://app.example.com", "http://localhost:5173"],
    previewTokenSecret: PREVIEW_TOKEN_SECRET,
    previewCookieName: "previewToken",
    previewCookieSameSite: "Lax",
    previewCookieSecure: "auto"
};

function startMockServer(handler) {
    return new Promise((resolve) => {
        const server = http.createServer(handler);
        server.listen(0, "127.0.0.1", () => {
            resolve({ server, port: server.address().port });
        });
    });
}

function closeServer(server) {
    return new Promise((resolve) => server.close(() => resolve()));
}

function getUnusedPort() {
    return new Promise((resolve) => {
        const srv = net.createServer();
        srv.listen(0, "127.0.0.1", () => {
            const { port } = srv.address();
            srv.close(() => resolve(port));
        });
    });
}

function httpRequest({ port, host, path = "/", method = "GET", headers = {}, body = null }) {
    return new Promise((resolve, reject) => {
        const req = http.request(
            {
                hostname: "127.0.0.1",
                port,
                path,
                method,
                headers: {
                    ...(host ? { Host: host } : {}),
                    ...headers
                }
            },
            (res) => {
                const chunks = [];
                res.on("data", (chunk) => chunks.push(chunk));
                res.on("end", () => {
                    resolve({
                        status: res.statusCode,
                        headers: res.headers,
                        body: Buffer.concat(chunks).toString("utf8")
                    });
                });
            }
        );
        req.on("error", reject);
        if (body) req.write(body);
        req.end();
    });
}

async function createProjectUpstreams(projectTag) {
    const receivedAuthUrls = [];
    const stats = { httpHits: 0, wsHits: 0 };
    const nextjs = await startMockServer((req, res) => {
        stats.httpHits += 1;
        if (req.url.startsWith("/__auth")) {
            receivedAuthUrls.push(req.url);
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({
            project: projectTag,
            upstream: "nextjs",
            url: req.url,
            method: req.method,
            connectionHeader: req.headers.connection,
            remotePort: req.socket.remotePort,
            cookieHeader: req.headers.cookie || null,
            authorizationHeader: req.headers.authorization || null,
            forwardedHost: req.headers["x-forwarded-host"],
            customHeader: req.headers["x-test-header"]
        }));
    });
    nextjs.server.on("upgrade", () => { stats.wsHits += 1; });
    attachWebSocketEcho(nextjs.server, `${projectTag}:nextjs`);

    const fs = await startMockServer((req, res) => {
        stats.httpHits += 1;
        if (req.url.startsWith("/__auth")) {
            receivedAuthUrls.push(req.url);
        }
        const chunks = [];
        req.on("data", (chunk) => chunks.push(chunk));
        req.on("end", () => {
            res.writeHead(200, {
                "Content-Type": "application/json",
                "Access-Control-Allow-Origin": "*"
            });
            res.end(JSON.stringify({
                project: projectTag,
                upstream: "mini-http-fs",
                url: req.url,
                method: req.method,
                body: Buffer.concat(chunks).toString("utf8"),
                cookieHeader: req.headers.cookie || null,
                authorizationHeader: req.headers.authorization || null,
                forwardedHost: req.headers["x-forwarded-host"],
                customHeader: req.headers["x-test-header"]
            }));
        });
    });
    fs.server.on("upgrade", () => { stats.wsHits += 1; });
    attachWebSocketEcho(fs.server, `${projectTag}:mini-http-fs`);

    return { nextjs, fs, receivedAuthUrls, stats };
}

describe("router-server HTTP & WebSocket integration", () => {
    let upstreamsByProject;
    let closedPort;
    let routerServer;
    let routerPort;
    const resolvedK8sTargets = [];

    before(async () => {
        const [projectA, projectB] = await Promise.all([
            createProjectUpstreams("project-a"),
            createProjectUpstreams("project-b")
        ]);
        upstreamsByProject = {
            [PROJECT_ID]: projectA,
            [SECOND_PROJECT_ID]: projectB
        };

        closedPort = await getUnusedPort();

        routerServer = createRouterServer({
            config: CONFIG,
            resolveTarget: (route, cfg) => {
                const k8sTarget = resolveRouteTarget(route, cfg);
                resolvedK8sTargets.push(k8sTarget);

                const projectUpstreams = upstreamsByProject[route.projectId];
                if (!projectUpstreams) {
                    return `http://127.0.0.1:${closedPort}`;
                }

                const localPort = route.domainType === "fs"
                    ? projectUpstreams.fs.port
                    : projectUpstreams.nextjs.port;
                return `http://127.0.0.1:${localPort}`;
            }
        });

        await new Promise((resolve) => {
            routerServer.listen(0, "127.0.0.1", () => {
                routerPort = routerServer.address().port;
                resolve();
            });
        });
    });

    after(async () => {
        await closeServer(routerServer);
        await Promise.all(
            Object.values(upstreamsByProject).flatMap(({ nextjs, fs }) => [
                closeServer(nextjs.server),
                closeServer(fs.server)
            ])
        );
    });

    it("responds 200 OK on /healthz", async () => {
        const res = await httpRequest({ port: routerPort, path: "/healthz" });
        assert.equal(res.status, 200);
        assert.equal(res.body, "OK");
    });

    it("routes preview domain requests to Next.js mock server and preserves path, query, and headers", async () => {
        const token = signPreviewJwt({ projectId: PROJECT_ID });
        const res = await httpRequest({
            port: routerPort,
            host: `${PROJECT_ID}.preview.example.com`,
            path: "/app/page?view=preview&id=42",
            headers: {
                Cookie: `previewToken=${token}`,
                "x-test-header": "preview-check"
            }
        });

        assert.equal(res.status, 200);
        const payload = JSON.parse(res.body);
        assert.equal(payload.upstream, "nextjs");
        assert.equal(payload.url, "/app/page?view=preview&id=42");
        assert.equal(payload.forwardedHost, `${PROJECT_ID}.preview.example.com`);
        assert.equal(payload.customHeader, "preview-check");
        assert.equal(
            resolvedK8sTargets.at(-1),
            `http://workshop-service-${PROJECT_ID}.default.svc.cluster.local:80`
        );
    });

    it("routes fs domain requests to Mini HTTP mock server via service port 8357 and preserves path, query, method, and body", async () => {
        const token = signPreviewJwt({ projectId: PROJECT_ID });
        const res = await httpRequest({
            port: routerPort,
            host: `${PROJECT_ID}.fs.example.com`,
            method: "POST",
            path: "/files/write?path=src/App.jsx&overwrite=true",
            headers: {
                Authorization: `Bearer ${token}`,
                "x-test-header": "fs-check",
                "Content-Type": "text/plain"
            },
            body: "export default function App() {}"
        });

        assert.equal(res.status, 200);
        const payload = JSON.parse(res.body);
        assert.equal(payload.upstream, "mini-http-fs");
        assert.equal(payload.method, "POST");
        assert.equal(payload.url, "/files/write?path=src/App.jsx&overwrite=true");
        assert.equal(payload.body, "export default function App() {}");
        assert.equal(payload.forwardedHost, `${PROJECT_ID}.fs.example.com`);
        assert.equal(payload.customHeader, "fs-check");
        assert.equal(payload.authorizationHeader, null);
        assert.equal(
            resolvedK8sTargets.at(-1),
            `http://workshop-service-${PROJECT_ID}.default.svc.cluster.local:8357`
        );
    });

    it("returns 400 for invalid project IDs", async () => {
        for (const host of [
            "invalid-id.preview.example.com",
            "invalid-id.fs.example.com"
        ]) {
            const res = await httpRequest({ port: routerPort, host, path: "/" });
            assert.equal(res.status, 400);
            assert.match(res.body, /Invalid project ID/);
        }
    });

    it("returns 400 for unsupported domains", async () => {
        const res = await httpRequest({
            port: routerPort,
            host: `${PROJECT_ID}.unknown.example.com`,
            path: "/"
        });
        assert.equal(res.status, 400);
        assert.match(res.body, /Unsupported domain/);
    });

    it("returns 502 Bad Gateway when project service is unavailable", async () => {
        const token = signPreviewJwt({ projectId: MISSING_PROJECT_ID });
        const res = await httpRequest({
            port: routerPort,
            host: `${MISSING_PROJECT_ID}.fs.example.com`,
            path: "/files",
            headers: { Authorization: `Bearer ${token}` }
        });
        assert.equal(res.status, 502);
        assert.equal(res.body, "Project is temporarily unavailable");
    });

    it("handles WebSocket upgrade errors without crashing when error handler receives a socket", async () => {
        const token = signPreviewJwt({ projectId: MISSING_PROJECT_ID });
        const rawResponse = await new Promise((resolve, reject) => {
            const socket = net.connect(routerPort, "127.0.0.1", () => {
                socket.write(
                    `GET /ws HTTP/1.1\r\n` +
                    `Host: ${MISSING_PROJECT_ID}.preview.example.com\r\n` +
                    `Cookie: previewToken=${token}\r\n` +
                    `Upgrade: websocket\r\n` +
                    `Connection: Upgrade\r\n` +
                    `Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n` +
                    `Sec-WebSocket-Version: 13\r\n\r\n`
                );
            });

            const chunks = [];
            socket.on("data", (chunk) => chunks.push(chunk));
            socket.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
            socket.on("close", () => resolve(Buffer.concat(chunks).toString("utf8")));
            socket.on("error", reject);
        });

        assert.match(rawResponse, /^HTTP\/1\.1 502 Bad Gateway/);

        // Confirm router server stays alive after the WebSocket proxy error.
        const health = await httpRequest({ port: routerPort, path: "/healthz" });
        assert.equal(health.status, 200);
    });

    it("proxies WebSocket connections on preview domain to Next.js mock server", async () => {
        const token = signPreviewJwt({ projectId: PROJECT_ID });
        const result = await wsRoundTrip({
            port: routerPort,
            host: `${PROJECT_ID}.preview.example.com`,
            path: "/_next/webpack-hmr?page=/",
            headers: { Cookie: `previewToken=${token}` },
            message: "ping-preview-ws"
        });

        assert.equal(result.statusLine, "HTTP/1.1 101 Switching Protocols");
        assert.deepEqual(result.payload, {
            upstream: "project-a:nextjs",
            url: "/_next/webpack-hmr?page=/",
            forwardedProto: "ws",
            echo: "ping-preview-ws"
        });
    });

    it("proxies WebSocket connections on fs domain to Mini HTTP mock server", async () => {
        const token = signPreviewJwt({ projectId: PROJECT_ID });
        const result = await wsRoundTrip({
            port: routerPort,
            host: `${PROJECT_ID}.fs.example.com`,
            path: "/watch?dir=src",
            headers: { Cookie: `previewToken=${token}` },
            message: "ping-fs-ws"
        });

        assert.equal(result.statusLine, "HTTP/1.1 101 Switching Protocols");
        assert.deepEqual(result.payload, {
            upstream: "project-a:mini-http-fs",
            url: "/watch?dir=src",
            forwardedProto: "ws",
            echo: "ping-fs-ws"
        });
    });

    it("routes multiple projects independently for preview, fs, and WebSocket requests", async () => {
        const tokenA = signPreviewJwt({ projectId: PROJECT_ID });
        const tokenB = signPreviewJwt({ projectId: SECOND_PROJECT_ID });
        const [aPreview, bPreview, aFs, bFs, aWs, bWs] = await Promise.all([
            httpRequest({
                port: routerPort,
                host: `${PROJECT_ID}.preview.example.com`,
                path: "/p1",
                headers: { Cookie: `previewToken=${tokenA}` }
            }),
            httpRequest({
                port: routerPort,
                host: `${SECOND_PROJECT_ID}.preview.example.com`,
                path: "/p2",
                headers: { Cookie: `previewToken=${tokenB}` }
            }),
            httpRequest({
                port: routerPort,
                host: `${PROJECT_ID}.fs.example.com`,
                path: "/fs1",
                headers: { Authorization: `Bearer ${tokenA}` }
            }),
            httpRequest({
                port: routerPort,
                host: `${SECOND_PROJECT_ID}.fs.example.com`,
                path: "/fs2",
                headers: { Authorization: `Bearer ${tokenB}` }
            }),
            wsRoundTrip({
                port: routerPort,
                host: `${PROJECT_ID}.fs.example.com`,
                path: "/ws1",
                headers: { Cookie: `previewToken=${tokenA}` },
                message: "hello-a"
            }),
            wsRoundTrip({
                port: routerPort,
                host: `${SECOND_PROJECT_ID}.fs.example.com`,
                path: "/ws2",
                headers: { Cookie: `previewToken=${tokenB}` },
                message: "hello-b"
            })
        ]);

        assert.equal(JSON.parse(aPreview.body).project, "project-a");
        assert.equal(JSON.parse(aPreview.body).upstream, "nextjs");
        assert.equal(JSON.parse(bPreview.body).project, "project-b");
        assert.equal(JSON.parse(bPreview.body).upstream, "nextjs");

        assert.equal(JSON.parse(aFs.body).project, "project-a");
        assert.equal(JSON.parse(aFs.body).upstream, "mini-http-fs");
        assert.equal(JSON.parse(bFs.body).project, "project-b");
        assert.equal(JSON.parse(bFs.body).upstream, "mini-http-fs");

        assert.equal(aWs.payload.upstream, "project-a:mini-http-fs");
        assert.equal(aWs.payload.echo, "hello-a");
        assert.equal(bWs.payload.upstream, "project-b:mini-http-fs");
        assert.equal(bWs.payload.echo, "hello-b");

        assert.ok(resolvedK8sTargets.includes(`http://workshop-service-${PROJECT_ID}.default.svc.cluster.local:80`));
        assert.ok(resolvedK8sTargets.includes(`http://workshop-service-${SECOND_PROJECT_ID}.default.svc.cluster.local:80`));
        assert.ok(resolvedK8sTargets.includes(`http://workshop-service-${PROJECT_ID}.default.svc.cluster.local:8357`));
        assert.ok(resolvedK8sTargets.includes(`http://workshop-service-${SECOND_PROJECT_ID}.default.svc.cluster.local:8357`));
    });

    it("rejects WebSocket upgrades for invalid domains with 400 Bad Request", async () => {
        const result = await wsRoundTrip({
            port: routerPort,
            host: `${PROJECT_ID}.unknown.example.com`,
            path: "/ws",
            message: "should-fail"
        });

        assert.equal(result.statusLine, "HTTP/1.1 400 Bad Request");
        assert.equal(result.payload, null);
    });

    it("reuses pooled keep-alive upstream TCP connections across sequential requests", async () => {
        const token = signPreviewJwt({ projectId: PROJECT_ID });
        const first = await httpRequest({
            port: routerPort,
            host: `${PROJECT_ID}.preview.example.com`,
            path: "/asset-1.js",
            headers: { Cookie: `previewToken=${token}` }
        });
        const second = await httpRequest({
            port: routerPort,
            host: `${PROJECT_ID}.preview.example.com`,
            path: "/asset-2.js",
            headers: { Cookie: `previewToken=${token}` }
        });

        const firstBody = JSON.parse(first.body);
        const secondBody = JSON.parse(second.body);
        assert.equal(firstBody.connectionHeader, "keep-alive");
        assert.equal(secondBody.connectionHeader, "keep-alive");
        assert.equal(firstBody.remotePort, secondBody.remotePort);
    });

    it("POST /__auth verifies valid preview token, sets host-only HttpOnly cookie, and redirects 303 without forwarding upstream", async () => {
        const token = signPreviewJwt({ projectId: PROJECT_ID });
        const formBody = new URLSearchParams({ token, next: "/editor?tab=files" }).toString();

        const res = await httpRequest({
            port: routerPort,
            host: `${PROJECT_ID}.preview.example.com`,
            method: "POST",
            path: "/__auth",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: formBody
        });

        assert.equal(res.status, 303);
        assert.equal(res.headers.location, "/editor?tab=files");
        assert.equal(res.headers["cache-control"], "no-store");
        const setCookie = res.headers["set-cookie"]?.[0];
        assert.ok(setCookie);
        assert.match(setCookie, new RegExp(`^previewToken=${token.replace(/\./g, "\\.")};`));
        assert.match(setCookie, /Path=\//);
        assert.match(setCookie, /HttpOnly/);
        assert.match(setCookie, /SameSite=Lax/);
        assert.equal(/Domain=/i.test(setCookie), false);

        const getAuth = await httpRequest({
            port: routerPort,
            host: `${PROJECT_ID}.fs.example.com`,
            method: "GET",
            path: "/__auth?token=ignored"
        });
        assert.equal(getAuth.status, 405);
        assert.equal(upstreamsByProject[PROJECT_ID].receivedAuthUrls.length, 0);
    });

    it("POST /__auth rejects invalid, expired, missing, mismatched, oversized, and open-redirect requests", async () => {
        const missingToken = await httpRequest({
            port: routerPort,
            host: `${PROJECT_ID}.preview.example.com`,
            method: "POST",
            path: "/__auth",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ next: "/" })
        });
        assert.equal(missingToken.status, 401);
        assert.equal(missingToken.headers["set-cookie"], undefined);

        const badSig = await httpRequest({
            port: routerPort,
            host: `${PROJECT_ID}.preview.example.com`,
            method: "POST",
            path: "/__auth",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ token: signPreviewJwt({ secret: "wrong-secret-0123456789012345678901" }) })
        });
        assert.equal(badSig.status, 401);

        const expired = await httpRequest({
            port: routerPort,
            host: `${PROJECT_ID}.fs.example.com`,
            method: "POST",
            path: "/__auth",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ token: signPreviewJwt({ exp: Math.floor(Date.now() / 1000) - 10 }) })
        });
        assert.equal(expired.status, 401);

        const wrongProject = await httpRequest({
            port: routerPort,
            host: `${PROJECT_ID}.preview.example.com`,
            method: "POST",
            path: "/__auth",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ token: signPreviewJwt({ projectId: SECOND_PROJECT_ID }) })
        });
        assert.equal(wrongProject.status, 403);
        assert.equal(wrongProject.headers["set-cookie"], undefined);

        for (const badNext of ["https://evil.com", "//evil.com", "/\\evil.com"]) {
            const badRedirect = await httpRequest({
                port: routerPort,
                host: `${PROJECT_ID}.preview.example.com`,
                method: "POST",
                path: "/__auth",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ token: signPreviewJwt(), next: badNext })
            });
            assert.equal(badRedirect.status, 400);
            assert.equal(badRedirect.headers["set-cookie"], undefined);
        }

        const oversized = await httpRequest({
            port: routerPort,
            host: `${PROJECT_ID}.preview.example.com`,
            method: "POST",
            path: "/__auth",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: `token=${"a".repeat(5000)}`
        });
        assert.equal(oversized.status, 413);
        assert.equal(upstreamsByProject[PROJECT_ID].receivedAuthUrls.length, 0);
    });

    it("strips preview cookies and preview tokens before forwarding while preserving app cookies", async () => {
        const previewJwt = signPreviewJwt({ projectId: PROJECT_ID });

        const withPreviewToken = await httpRequest({
            port: routerPort,
            host: `${PROJECT_ID}.preview.example.com`,
            path: "/dashboard",
            headers: {
                Cookie: `previewToken=${previewJwt}; app_session=keep-me; theme=dark`,
                Authorization: `Bearer ${previewJwt}`,
                "x-preview-token": previewJwt
            }
        });
        const previewBody = JSON.parse(withPreviewToken.body);
        assert.equal(previewBody.cookieHeader, "app_session=keep-me; theme=dark");
        assert.equal(previewBody.authorizationHeader, null);

        const withAppAuth = await httpRequest({
            port: routerPort,
            host: `${PROJECT_ID}.fs.example.com`,
            path: "/api",
            headers: {
                Cookie: `previewToken=${previewJwt}`,
                Authorization: "Bearer app-own-token"
            }
        });
        const fsBody = JSON.parse(withAppAuth.body);
        assert.equal(fsBody.cookieHeader, null);
        assert.equal(fsBody.authorizationHeader, "Bearer app-own-token");
    });

    it("rejects unauthorized HTTP requests (401/403) without forwarding to project services", async () => {
        const stats = upstreamsByProject[PROJECT_ID].stats;
        const initialHttpHits = stats.httpHits;

        const missing = await httpRequest({
            port: routerPort,
            host: `${PROJECT_ID}.preview.example.com`,
            path: "/secret"
        });
        assert.equal(missing.status, 401);

        const invalidSig = await httpRequest({
            port: routerPort,
            host: `${PROJECT_ID}.fs.example.com`,
            path: "/files",
            headers: { Authorization: `Bearer ${signPreviewJwt({ secret: "wrong-secret-0123456789012345678901" })}` }
        });
        assert.equal(invalidSig.status, 401);

        const expired = await httpRequest({
            port: routerPort,
            host: `${PROJECT_ID}.preview.example.com`,
            path: "/secret",
            headers: { Cookie: `previewToken=${signPreviewJwt({ exp: Math.floor(Date.now() / 1000) - 5 })}` }
        });
        assert.equal(expired.status, 401);

        const mismatch = await httpRequest({
            port: routerPort,
            host: `${PROJECT_ID}.preview.example.com`,
            path: "/secret",
            headers: { Cookie: `previewToken=${signPreviewJwt({ projectId: SECOND_PROJECT_ID })}` }
        });
        assert.equal(mismatch.status, 403);

        assert.equal(stats.httpHits, initialHttpHits);
    });

    it("rejects unauthorized WebSocket upgrades (401/403) without forwarding to project services", async () => {
        const stats = upstreamsByProject[PROJECT_ID].stats;
        const initialWsHits = stats.wsHits;

        const missing = await wsRoundTrip({
            port: routerPort,
            host: `${PROJECT_ID}.preview.example.com`,
            path: "/ws",
            message: "blocked"
        });
        assert.equal(missing.statusLine, "HTTP/1.1 401 Unauthorized");

        const expired = await wsRoundTrip({
            port: routerPort,
            host: `${PROJECT_ID}.fs.example.com`,
            path: "/ws",
            headers: { Cookie: `previewToken=${signPreviewJwt({ exp: Math.floor(Date.now() / 1000) - 5 })}` },
            message: "blocked"
        });
        assert.equal(expired.statusLine, "HTTP/1.1 401 Unauthorized");

        const mismatch = await wsRoundTrip({
            port: routerPort,
            host: `${PROJECT_ID}.preview.example.com`,
            path: "/ws",
            headers: { Cookie: `previewToken=${signPreviewJwt({ projectId: SECOND_PROJECT_ID })}` },
            message: "blocked"
        });
        assert.equal(mismatch.statusLine, "HTTP/1.1 403 Forbidden");

        assert.equal(stats.wsHits, initialWsHits);
    });

    it("allows HTTP and WebSocket requests end-to-end using the HttpOnly cookie set by POST /__auth", async () => {
        const token = signPreviewJwt({ projectId: PROJECT_ID });
        const authRes = await httpRequest({
            port: routerPort,
            host: `${PROJECT_ID}.preview.example.com`,
            method: "POST",
            path: "/__auth",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({ token, next: "/app" }).toString()
        });
        assert.equal(authRes.status, 303);

        const cookiePair = authRes.headers["set-cookie"][0].split(";")[0];

        const httpRes = await httpRequest({
            port: routerPort,
            host: `${PROJECT_ID}.preview.example.com`,
            path: "/app",
            headers: { Cookie: cookiePair }
        });
        assert.equal(httpRes.status, 200);
        assert.equal(JSON.parse(httpRes.body).cookieHeader, null);

        const wsRes = await wsRoundTrip({
            port: routerPort,
            host: `${PROJECT_ID}.preview.example.com`,
            path: "/ws",
            headers: { Cookie: cookiePair },
            message: "authorized-ws"
        });
        assert.equal(wsRes.statusLine, "HTTP/1.1 101 Switching Protocols");
        assert.equal(wsRes.payload.echo, "authorized-ws");
    });

    it("handles FS CORS OPTIONS preflight and enforces explicit allowed origins without weakening auth", async () => {
        const stats = upstreamsByProject[PROJECT_ID].stats;
        const initialHits = stats.httpHits;

        const allowedPreflight = await httpRequest({
            port: routerPort,
            host: `${PROJECT_ID}.fs.example.com`,
            method: "OPTIONS",
            path: "/files",
            headers: {
                Origin: "http://app.example.com",
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "Authorization"
            }
        });
        assert.equal(allowedPreflight.status, 204);
        assert.equal(allowedPreflight.headers["access-control-allow-origin"], "http://app.example.com");
        assert.match(allowedPreflight.headers["access-control-allow-headers"], /Authorization/);
        assert.match(allowedPreflight.headers["access-control-allow-methods"], /POST/);
        assert.match(allowedPreflight.headers.vary, /Origin/);

        const disallowedPreflight = await httpRequest({
            port: routerPort,
            host: `${PROJECT_ID}.fs.example.com`,
            method: "OPTIONS",
            path: "/files",
            headers: { Origin: "https://evil.com" }
        });
        assert.equal(disallowedPreflight.status, 403);
        assert.equal(disallowedPreflight.headers["access-control-allow-origin"], undefined);

        // Preflights must not reach upstream project containers.
        assert.equal(stats.httpHits, initialHits);

        // Actual FS request without token must still fail with 401 even from an allowed origin.
        const unauthAllowedOrigin = await httpRequest({
            port: routerPort,
            host: `${PROJECT_ID}.fs.example.com`,
            path: "/files",
            headers: { Origin: "http://app.example.com" }
        });
        assert.equal(unauthAllowedOrigin.status, 401);
        assert.equal(unauthAllowedOrigin.headers["access-control-allow-origin"], "http://app.example.com");
        assert.equal(stats.httpHits, initialHits);

        // Authorized FS request from allowed origin echoes exact origin (overriding any upstream *).
        const token = signPreviewJwt({ projectId: PROJECT_ID });
        const authAllowed = await httpRequest({
            port: routerPort,
            host: `${PROJECT_ID}.fs.example.com`,
            path: "/files",
            headers: {
                Origin: "http://localhost:5173",
                Authorization: `Bearer ${token}`
            }
        });
        assert.equal(authAllowed.status, 200);
        assert.equal(authAllowed.headers["access-control-allow-origin"], "http://localhost:5173");
        assert.match(authAllowed.headers.vary, /Origin/);

        // Authorized FS request from disallowed origin omits Access-Control-Allow-Origin.
        const authDisallowed = await httpRequest({
            port: routerPort,
            host: `${PROJECT_ID}.fs.example.com`,
            path: "/files",
            headers: {
                Origin: "https://evil.com",
                Authorization: `Bearer ${token}`
            }
        });
        assert.equal(authDisallowed.status, 200);
        assert.equal(authDisallowed.headers["access-control-allow-origin"], undefined);
    });
});
