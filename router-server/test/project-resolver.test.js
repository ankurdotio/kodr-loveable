import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { extractProjectId, parseProjectHost } from "../src/utils/hostname.js";
import { resolveProjectTarget, resolveRouteTarget } from "../src/services/project-resolver.js";

const PROJECT_ID = "a07f1f77bcf86cd799439011";
const DOMAIN_ROUTES = {
    preview: "preview.example.com",
    fs: "fs.example.com"
};
const CONFIG = {
    previewBaseDomain: "preview.example.com",
    fsBaseDomain: "fs.example.com",
    k8sNamespace: "default",
    projectServicePort: 80,
    fsServicePort: 8357
};

describe("hostname parsing", () => {
    it("preserves extractProjectId behavior for preview domains", () => {
        assert.equal(
            extractProjectId(`${PROJECT_ID}.preview.example.com`, "preview.example.com"),
            PROJECT_ID
        );
        assert.throws(
            () => extractProjectId(`${PROJECT_ID}.wrong.example.com`, "preview.example.com"),
            /Invalid preview domain/
        );
        assert.throws(
            () => extractProjectId("invalid-id.preview.example.com", "preview.example.com"),
            /Invalid project ID/
        );
    });

    it("detects preview domain and extracts project ID", () => {
        assert.deepEqual(
            parseProjectHost(`${PROJECT_ID}.preview.example.com`, DOMAIN_ROUTES),
            { domainType: "preview", projectId: PROJECT_ID }
        );
    });

    it("detects fs domain and extracts project ID with port and uppercase normalization", () => {
        assert.deepEqual(
            parseProjectHost(`${PROJECT_ID.toUpperCase()}.FS.EXAMPLE.COM:8080`, DOMAIN_ROUTES),
            { domainType: "fs", projectId: PROJECT_ID }
        );
    });

    it("rejects invalid project IDs for both preview and fs domains", () => {
        for (const host of [
            "invalid-id.preview.example.com",
            "invalid-id.fs.example.com",
            `nested.${PROJECT_ID}.fs.example.com`,
            `.fs.example.com`
        ]) {
            assert.throws(() => parseProjectHost(host, DOMAIN_ROUTES), /Invalid project ID/);
        }
    });

    it("rejects unsupported domains and missing/malformed hosts", () => {
        for (const host of [
            `${PROJECT_ID}.unknown.example.com`,
            "fs.example.com",
            "preview.example.com"
        ]) {
            assert.throws(() => parseProjectHost(host, DOMAIN_ROUTES), /Unsupported domain/);
        }
        assert.throws(() => parseProjectHost("", DOMAIN_ROUTES), /Missing hostname/);
        assert.throws(() => parseProjectHost("bad host name", DOMAIN_ROUTES), /Invalid hostname/);
    });
});

describe("project-resolver", () => {
    it("resolves preview routes to Kubernetes service port 80", () => {
        const route = parseProjectHost(`${PROJECT_ID}.preview.example.com`, DOMAIN_ROUTES);
        assert.equal(
            resolveRouteTarget(route, CONFIG),
            `http://workshop-service-${PROJECT_ID}.default.svc.cluster.local:80`
        );
    });

    it("resolves fs routes to Kubernetes service port 8357", () => {
        const route = parseProjectHost(`${PROJECT_ID}.fs.example.com`, DOMAIN_ROUTES);
        assert.equal(
            resolveRouteTarget(route, CONFIG),
            `http://workshop-service-${PROJECT_ID}.default.svc.cluster.local:8357`
        );
    });

    it("preserves resolveProjectTarget formatting", () => {
        assert.equal(
            resolveProjectTarget(PROJECT_ID, "apps", 8357),
            `http://workshop-service-${PROJECT_ID}.apps.svc.cluster.local:8357`
        );
    });
});
