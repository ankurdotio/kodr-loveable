import fsSync from "node:fs";
import fs from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { loadConfig } from "./config/env.js";
import { createS3Client } from "./config/s3.js";
import { createS3Service } from "./services/s3.service.js";

async function readMtimeMs(filePath) {
  try {
    const stats = await fs.stat(filePath);
    return stats.isFile() ? stats.mtimeMs : 0;
  } catch (error) {
    if (error?.code === "ENOENT") return 0;
    throw error;
  }
}

export function createUploader({ config, s3Service }) {
  let lastUploadedMtimeMs = 0;
  let syncing = false;
  let pendingResync = false;
  let activeSyncPromise = null;
  let watcher = null;
  let pollTimer = null;

  async function syncIfChanged() {
    if (syncing) {
      pendingResync = true;
      return activeSyncPromise;
    }

    syncing = true;
    activeSyncPromise = (async () => {
      let uploaded = false;
      try {
        do {
          pendingResync = false;
          const currentMtimeMs = await readMtimeMs(config.bundlePath);

          if (currentMtimeMs <= lastUploadedMtimeMs) {
            continue;
          }

          await s3Service.uploadBundle(config.bundlePath, config.projectBundleKey);
          lastUploadedMtimeMs = currentMtimeMs;
          uploaded = true;
          console.log(
            `[sync] uploaded ${config.bundlePath} -> s3://${config.s3Bucket}/${config.projectBundleKey}`,
          );
        } while (pendingResync);
        return { ok: true, uploaded };
      } catch (error) {
        console.error("[sync] upload failed:", error);
        return { ok: false, error };
      } finally {
        syncing = false;
        activeSyncPromise = null;
      }
    })();

    return activeSyncPromise;
  }

  async function start() {
    await fs.mkdir(config.syncDir, { recursive: true });

    // Baseline mtime from initContainer hydration so we don't re-upload unchanged bundle on boot.
    lastUploadedMtimeMs = await readMtimeMs(config.bundlePath);
    console.log(
      `[sync] watching ${config.bundlePath} (baseline mtime=${lastUploadedMtimeMs})`,
    );

    watcher = fsSync.watch(config.syncDir, (_eventType, filename) => {
      if (!filename || filename === config.bundleFilename) {
        void syncIfChanged();
      }
    });

    watcher.on("error", (error) => {
      console.error("[sync] fs.watch error:", error);
    });

    pollTimer = setInterval(() => {
      void syncIfChanged();
    }, config.pollIntervalMs);
  }

  async function stop() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }

    if (watcher) {
      watcher.close();
      watcher = null;
    }

    if (activeSyncPromise) {
      await activeSyncPromise;
    }

    const result = await syncIfChanged();
    if (!result.ok) {
      throw result.error;
    }
  }

  return {
    start,
    stop,
    syncIfChanged,
    getLastUploadedMtimeMs: () => lastUploadedMtimeMs,
  };
}

async function main() {
  const config = loadConfig();
  const s3 = createS3Client(config);
  const s3Service = createS3Service({ s3, config });
  const uploader = createUploader({ config, s3Service });

  await uploader.start();

  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;

    console.log(`[sync] received ${signal}, flushing pending bundle upload`);
    try {
      await uploader.stop();
      process.exit(0);
    } catch (error) {
      console.error("[sync] flush on shutdown failed:", error);
      process.exit(1);
    }
  };

  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch((error) => {
    console.error("[sync] fatal error:", error);
    process.exit(1);
  });
}
