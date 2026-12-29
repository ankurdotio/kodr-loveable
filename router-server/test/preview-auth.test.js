import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";

import {
    authorizeProjectRequest,
    buildPreviewCookie,
    sanitizeRedirectPath,
    verifyPreviewToken
} from "../src/services/preview-auth.js";
import { parseAllowedOrigins } from "../src/utils/cors.js";

const SECRET = randomBytes(48).toString("hex");
const USER_ID = "507f1f77bcf86cd799439099";
const PROJECT_ID = "a07f1f77bcf86cd799439011";

function makeJwt(overrides = {}, headerOverrides = {}, secret = SECRET) {
    const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT", ...headerOverrides })).toString("base64url");
    const payload = Buffer.from(JSON.stringify({
        sub: USER_ID,
        projectId: PROJECT_ID,
        exp: Math.floor(Date.now() / 1000) + 300,
        iss: "kodr",
        aud: "kodr-preview",
        ...overrides
    })).toString("base64url");
    const sig = createHmac("sha256", secret).update(`${header}.${payload}`).digest("base64url");
    return `${header}.${payload}.${sig}`;
}

describe("preview-auth service", () => {
    it("verifies valid HS256 preview tokens", () => {
        const token = makeJwt();
        const claims = verifyPreviewToken(token, SECRET);

        assert.equal(claims.sub, USER_ID);
        assert.equal(claims.projectId, PROJECT_ID);
        assert.equal(typeof claims.exp, "number");
    });

    it("rejects invalid signature, alg, issuer, audience, claims, and expired tokens", () => {
        assert.throws(() => verifyPreviewToken(makeJwt({}, {}, "other-secret-0123456789012345678901"), SECRET), /Invalid preview token/);
        assert.throws(() => verifyPreviewToken(makeJwt({}, { alg: "none" }), SECRET), /Invalid preview token/);
        assert.throws(() => verifyPreviewToken(makeJwt({ iss: "other" }), SECRET), /Invalid preview token/);
        assert.throws(() => verifyPreviewToken(makeJwt({ aud: "kodr-web" }), SECRET), /Invalid preview token/);
        assert.throws(() => verifyPreviewToken(makeJwt({ sub: "bad-user" }), SECRET), /Invalid preview token claims/);
        assert.throws(() => verifyPreviewToken(makeJwt({ projectId: "bad-project" }), SECRET), /Invalid preview token claims/);
        assert.throws(() => verifyPreviewToken(makeJwt({ exp: Math.floor(Date.now() / 1000) - 1 }), SECRET), /Expired preview token/);
    });

    it("validates local relative redirect paths and rejects open redirects", () => {
        assert.equal(sanitizeRedirectPath(undefined), "/");
        assert.equal(sanitizeRedirectPath(""), "/");
        assert.equal(sanitizeRedirectPath("/app/index?foo=1"), "/app/index?foo=1");

        for (const bad of ["https://evil.com", "//evil.com", "/\\evil.com", "/ok\r\nSet-Cookie: x=1"]) {
            assert.throws(() => sanitizeRedirectPath(bad), /Invalid redirect path/);
        }
    });

    it("builds host-only HttpOnly cookies without Domain attribute", () => {
        const cookie = buildPreviewCookie({
            cookieName: "previewToken",
            token: "abc.def.ghi",
            maxAge: 300,
            sameSite: "Lax",
            secure: true
        });

        assert.match(cookie, /^previewToken=abc\.def\.ghi; Path=\/; Max-Age=300; HttpOnly; SameSite=Lax; Secure$/);
        assert.equal(/Domain=/i.test(cookie), false);
    });

    it("builds a Secure, Partitioned cookie for SameSite=None iframe previews", () => {
        const cookie = buildPreviewCookie({
            cookieName: "previewToken",
            token: "abc.def.ghi",
            maxAge: 300,
            sameSite: "None"
        });

        assert.match(cookie, /^previewToken=abc\.def\.ghi; Path=\/; Max-Age=300; HttpOnly; SameSite=None; Secure; Partitioned$/);
    });

    it("validates PREVIEW_TOKEN_SECRET in config/env.js", () => {
        const runEnv = (overrides) => execFileSync(
            process.execPath,
            ["-e", "import('./src/config/env.js').then(m => console.log(JSON.stringify({ cookie: m.env.previewCookieName, sameSite: m.env.previewCookieSameSite })))"],
            {
                cwd: new URL("..", import.meta.url),
                env: { ...process.env, ...overrides },
                encoding: "utf8",
                stdio: ["ignore", "pipe", "pipe"]
            }
        );

        assert.throws(() => runEnv({ PREVIEW_TOKEN_SECRET: "short" }));
        assert.throws(() => runEnv({ PREVIEW_COOKIE_SAMESITE: "None", PREVIEW_COOKIE_SECURE: "false" }));
        const ok = JSON.parse(runEnv({ PREVIEW_TOKEN_SECRET: SECRET }));
        assert.deepEqual(ok, { cookie: "previewToken", sameSite: "Lax" });
    });

    it("authorizes requests from preview cookie or Bearer token and rejects unauthorized callers", () => {
        const token = makeJwt();
        const resolved = { domainType: "preview", projectId: PROJECT_ID };
        const config = { previewCookieName: "previewToken", previewTokenSecret: SECRET };

        const fromCookie = authorizeProjectRequest(
            { headers: { cookie: `other=1; previewToken=${token}` } },
            resolved,
            config
        );
        assert.equal(fromCookie.sub, USER_ID);

        const fromBearer = authorizeProjectRequest(
            { headers: { authorization: `Bearer ${token}` } },
            resolved,
            config
        );
        assert.equal(fromBearer.projectId, PROJECT_ID);

        assert.throws(
            () => authorizeProjectRequest({ headers: {} }, resolved, config),
            (err) => err.statusCode === 401
        );
        assert.throws(
            () => authorizeProjectRequest(
                { headers: { cookie: `previewToken=${makeJwt({ projectId: "b08f1f77bcf86cd799439012" })}` } },
                resolved,
                config
            ),
            (err) => err.statusCode === 403
        );
    });

    it("validates FS_ALLOWED_ORIGINS and rejects wildcards or paths", () => {
        assert.deepEqual(
            parseAllowedOrigins("http://app.example.com, http://localhost:5173, http://app.example.com"),
            ["http://app.example.com", "http://localhost:5173"]
        );
        assert.deepEqual(parseAllowedOrigins(""), []);
        assert.throws(() => parseAllowedOrigins("*"), /wildcard/);
        assert.throws(() => parseAllowedOrigins("https://*.example.com"), /wildcard/);
        assert.throws(() => parseAllowedOrigins("http://app.example.com/path"), /exact origins/);
    });
});
