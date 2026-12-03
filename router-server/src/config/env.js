import dotenv from "dotenv";
import { fileURLToPath } from "node:url";
import { parseAllowedOrigins } from "../utils/cors.js";

dotenv.config({
    path: fileURLToPath(new URL("../../.env", import.meta.url)),
    quiet: true
});

const VALID_NODE_ENVS = ["development", "test", "production"];
const VALID_SAME_SITES = ["Lax", "Strict", "None"];
const VALID_SECURE_MODES = ["auto", "true", "false"];
const DNS_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const DOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
const COOKIE_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

function parsePort(rawValue, defaultValue, name) {
    const port = Number(rawValue?.trim() || defaultValue);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error(`Invalid ${name}: must be an integer between 1 and 65535`);
    }
    return port;
}

function parseDomain(rawValue, defaultValue, name) {
    const domain = (rawValue?.trim() || defaultValue || "").toLowerCase();
    if (!domain) {
        throw new Error(`Missing environment variable: ${name}`);
    }
    if (domain.length > 253 || !DOMAIN_RE.test(domain)) {
        throw new Error(`Invalid ${name}: must be a valid hostname without protocol or port`);
    }
    return domain;
}

const nodeEnv = process.env.NODE_ENV?.trim() || "development";
if (!VALID_NODE_ENVS.includes(nodeEnv)) {
    throw new Error("NODE_ENV must be development, test, or production");
}

const previewBaseDomain = parseDomain(process.env.PREVIEW_BASE_DOMAIN, undefined, "PREVIEW_BASE_DOMAIN");
const fsBaseDomain = parseDomain(process.env.FS_BASE_DOMAIN, "fs.example.com", "FS_BASE_DOMAIN");
if (previewBaseDomain === fsBaseDomain) {
    throw new Error("PREVIEW_BASE_DOMAIN and FS_BASE_DOMAIN must be different");
}

const k8sNamespace = (process.env.K8S_NAMESPACE?.trim() || "default").toLowerCase();
if (!DNS_LABEL_RE.test(k8sNamespace)) {
    throw new Error("Invalid K8S_NAMESPACE: must be a valid Kubernetes DNS label");
}

const previewTokenSecret = process.env.PREVIEW_TOKEN_SECRET?.trim();
if (!previewTokenSecret) {
    throw new Error("Missing environment variable: PREVIEW_TOKEN_SECRET");
}
if (previewTokenSecret.length < 32) {
    throw new Error("PREVIEW_TOKEN_SECRET must contain at least 32 characters");
}

const previewCookieName = process.env.PREVIEW_COOKIE_NAME?.trim() || "previewToken";
if (!COOKIE_NAME_RE.test(previewCookieName)) {
    throw new Error("Invalid PREVIEW_COOKIE_NAME");
}

const rawSameSite = (process.env.PREVIEW_COOKIE_SAMESITE?.trim() || "Lax").toLowerCase();
const previewCookieSameSite = VALID_SAME_SITES.find((v) => v.toLowerCase() === rawSameSite);
if (!previewCookieSameSite) {
    throw new Error("PREVIEW_COOKIE_SAMESITE must be Lax, Strict, or None");
}

const previewCookieSecure = (process.env.PREVIEW_COOKIE_SECURE?.trim() || "auto").toLowerCase();
if (!VALID_SECURE_MODES.includes(previewCookieSecure)) {
    throw new Error("PREVIEW_COOKIE_SECURE must be auto, true, or false");
}
if (previewCookieSameSite === "None" && previewCookieSecure === "false") {
    throw new Error("PREVIEW_COOKIE_SAMESITE=None requires Secure cookies");
}

const port = parsePort(process.env.PORT, 8080, "PORT");
const projectServicePort = parsePort(process.env.PROJECT_SERVICE_PORT, 80, "PROJECT_SERVICE_PORT");
const fsServicePort = parsePort(process.env.FS_SERVICE_PORT, 8357, "FS_SERVICE_PORT");
const fsAllowedOrigins = parseAllowedOrigins(process.env.FS_ALLOWED_ORIGINS);

export const env = Object.freeze({
    nodeEnv,
    port,
    previewBaseDomain,
    fsBaseDomain,
    k8sNamespace,
    projectServicePort,
    fsServicePort,
    fsAllowedOrigins,
    previewTokenSecret,
    previewCookieName,
    previewCookieSameSite,
    previewCookieSecure
});
