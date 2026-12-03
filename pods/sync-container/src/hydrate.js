import fs from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { loadConfig } from "./config/env.js";
import { createS3Client } from "./config/s3.js";
import { createS3Service } from "./services/s3.service.js";

/**
 * InitContainer entrypoint:
 * - Returning project: downloads projects/<projectId>/repo.bundle -> /sync/repo.bundle
 * - New project: copies templates/nextjs/repo.bundle -> projects/<projectId>/repo.bundle
 *   in S3, then downloads it to /sync/repo.bundle
 */
export async function hydrateProject({ config, s3Service }) {
  await fs.mkdir(config.syncDir, { recursive: true });

  const hasProjectBundle = await s3Service.bundleExists(config.projectBundleKey);

  if (hasProjectBundle) {
    console.log(
      `[hydrate] returning project=${config.projectId}, downloading s3://${config.s3Bucket}/${config.projectBundleKey}`,
    );
    await s3Service.downloadBundle(config.projectBundleKey, config.bundlePath);
    console.log(`[hydrate] saved bundle to ${config.bundlePath}`);
    return { isNewProject: false, bundlePath: config.bundlePath };
  }

  const hasTemplateBundle = await s3Service.bundleExists(config.defaultTemplateKey);
  if (!hasTemplateBundle) {
    throw new Error(
      `Default template bundle not found at s3://${config.s3Bucket}/${config.defaultTemplateKey}`,
    );
  }

  console.log(
    `[hydrate] new project=${config.projectId}, initializing from s3://${config.s3Bucket}/${config.defaultTemplateKey}`,
  );
  await s3Service.copyBundle(config.defaultTemplateKey, config.projectBundleKey);
  await s3Service.downloadBundle(config.projectBundleKey, config.bundlePath);
  console.log(`[hydrate] initialized project bundle at ${config.bundlePath}`);

  return { isNewProject: true, bundlePath: config.bundlePath };
}

async function main() {
  const config = loadConfig();
  const s3 = createS3Client(config);
  const s3Service = createS3Service({ s3, config });

  await hydrateProject({ config, s3Service });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch((error) => {
    console.error("[hydrate] fatal error:", error);
    process.exit(1);
  });
}
