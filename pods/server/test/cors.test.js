// Unit tests for lib/cors.js. Run from pods/server:  npm test   (node --test, no extra packages)
import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeOrigin, parseOrigins, parseHeaders, parseBool, makeCors } from "../lib/cors.js";

// Minimal stand-ins for Express's req/res: enough for the middleware
function call(cors, { method = "GET", origin, vary } = {}) {
  const headers = {};
  if (vary) headers["vary"] = vary;
  let status = 200;
  let ended = false;
  let nextCalled = false;
  const res = {
    getHeader: (k) => headers[k.toLowerCase()],
    setHeader: (k, v) => { headers[k.toLowerCase()] = v; },
    status(code) { status = code; return this; },
    end() { ended = true; return this; },
  };
  const req = { method, headers: origin === undefined ? {} : { origin } };
  cors(req, res, () => { nextCalled = true; });
  return { headers, status, ended, nextCalled };
}

test("normalizeOrigin: trims, lowercases, drops trailing slashes", () => {
  assert.equal(normalizeOrigin("  HTTPS://App.Example.com/ "), "https://app.example.com");
  assert.equal(normalizeOrigin("http://localhost:5173//"), "http://localhost:5173");
  assert.equal(normalizeOrigin(undefined), "");
});

test("parseOrigins: normalizes, skips empty entries, removes duplicates", () => {
  assert.deepEqual(
    parseOrigins(" http://localhost:5173/, ,HTTP://App.Localhost,http://app.localhost,"),
    ["http://localhost:5173", "http://app.localhost"]
  );
  assert.deepEqual(parseOrigins(""), []);
  assert.deepEqual(parseOrigins(undefined), []);
});

test("parseOrigins: refuses wildcards, paths and non-http origins", () => {
  assert.throws(() => parseOrigins("*"), /wildcards/);
  assert.throws(() => parseOrigins("https://*.example.com"), /wildcards/);
  assert.throws(() => parseOrigins("https://example.com/app"), /without a path/);
  assert.throws(() => parseOrigins("ftp://example.com"), /without a path/);
  assert.throws(() => parseOrigins("example.com"), /not a valid origin/);
});

test("parseHeaders: always has Authorization and Content-Type, adds extras once", () => {
  assert.deepEqual(parseHeaders(""), ["Authorization", "Content-Type"]);
  assert.deepEqual(parseHeaders(" X-Request-Id, content-type ,,X-Request-Id"), ["Authorization", "Content-Type", "X-Request-Id"]);
  assert.throws(() => parseHeaders("Bad Header"), /not a valid header name/);
});

test("parseBool: only 'true' is true", () => {
  assert.equal(parseBool("true"), true);
  assert.equal(parseBool(" TRUE "), true);
  for (const v of ["", "1", "yes", "false", undefined]) assert.equal(parseBool(v), false);
});

const cors = makeCors({ origins: parseOrigins("http://localhost:5173,https://app.example.com"), headers: parseHeaders("") });

test("allowed origin: headers set, origin echoed as sent, request continues", () => {
  const r = call(cors, { origin: "https://App.Example.com" });
  assert.equal(r.headers["access-control-allow-origin"], "https://App.Example.com");
  assert.equal(r.headers["access-control-allow-headers"], "Authorization, Content-Type");
  assert.equal(r.headers["access-control-allow-credentials"], undefined); // off by default
  assert.equal(r.headers["vary"], "Origin");
  assert.equal(r.nextCalled, true);
});

test("other origin or no origin: no CORS headers, request still continues (auth decides)", () => {
  for (const origin of ["https://evil.example.com", undefined]) {
    const r = call(cors, { origin });
    assert.equal(r.headers["access-control-allow-origin"], undefined);
    assert.equal(r.headers["vary"], "Origin");
    assert.equal(r.nextCalled, true);
  }
});

test("preflight: 204 for an allowed origin, 403 otherwise, never reaches the routes", () => {
  const ok = call(cors, { method: "OPTIONS", origin: "http://localhost:5173" });
  assert.equal(ok.status, 204);
  assert.equal(ok.ended, true);
  assert.equal(ok.nextCalled, false);
  const bad = call(cors, { method: "OPTIONS", origin: "http://localhost:9999" });
  assert.equal(bad.status, 403);
  assert.equal(bad.headers["access-control-allow-origin"], undefined);
  assert.equal(bad.nextCalled, false);
});

test("extra headers and credentials when configured", () => {
  const c = makeCors({ origins: ["http://app.localhost"], headers: parseHeaders("X-Request-Id"), credentials: true });
  const r = call(c, { method: "OPTIONS", origin: "http://app.localhost" });
  assert.equal(r.headers["access-control-allow-headers"], "Authorization, Content-Type, X-Request-Id");
  assert.equal(r.headers["access-control-allow-credentials"], "true");
});

test("Vary keeps an existing value", () => {
  assert.equal(call(cors, { origin: "http://localhost:5173", vary: "Accept-Encoding" }).headers["vary"], "Accept-Encoding, Origin");
  assert.equal(call(cors, { origin: "http://localhost:5173", vary: "accept-encoding, origin" }).headers["vary"], "accept-encoding, origin");
});
