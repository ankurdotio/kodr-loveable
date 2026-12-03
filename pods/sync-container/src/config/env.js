import path from "node:path";

function requireEnv(name) {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function parsePositiveInt(value, fallback) {
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function loadConfig({ requireProjectId = true } = {}) {
  const projectId = requireProjectId
    ? requireEnv("PROJECT_ID")
    : process.env.PROJECT_ID?.trim() || "";
  const s3Bucket = requireEnv("S3_BUCKET");
  const awsRegion = requireEnv("AWS_REGION");

  const syncDir = process.env.SYNC_DIR?.trim() || "/sync";
  const bundleFilename = process.env.BUNDLE_FILENAME?.trim() || "repo.bundle";
  const defaultTemplateKey =
    process.env.DEFAULT_TEMPLATE_KEY?.trim() || "templates/nextjs/repo.bundle";
  const projectBundleKey =
    process.env.PROJECT_BUNDLE_KEY?.trim() ||
    (projectId ? `projects/${projectId}/${bundleFilename}` : "");

  return {
    projectId,
    s3Bucket,
    awsRegion,
    s3Endpoint: process.env.S3_ENDPOINT?.trim() || undefined,
    s3ForcePathStyle: process.env.S3_FORCE_PATH_STYLE === "true",
    syncDir,
    bundleFilename,
    bundlePath: path.join(syncDir, bundleFilename),
    defaultTemplateKey,
    projectBundleKey,
    pollIntervalMs: parsePositiveInt(process.env.POLL_INTERVAL_MS, 3000),
    uploadRetries: parsePositiveInt(process.env.UPLOAD_RETRIES, 3),
  };
}
