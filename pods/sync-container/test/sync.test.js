import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { hydrateProject } from "../src/hydrate.js";
import { uploadDefaultBundle } from "../src/upload-default-bundle.js";
import { createUploader } from "../src/uploader.js";

function makeConfig(syncDir) {
  return {
    projectId: "proj-1",
    s3Bucket: "test-bucket",
    awsRegion: "ap-south-1",
    syncDir,
    bundleFilename: "repo.bundle",
    bundlePath: path.join(syncDir, "repo.bundle"),
    defaultTemplateKey: "templates/nextjs/repo.bundle",
    projectBundleKey: "projects/proj-1/repo.bundle",
    pollIntervalMs: 5000,
    uploadRetries: 2,
  };
}

test("hydrateProject downloads existing project bundle for returning user", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "kodr-hydrate-ret-"));
  const config = makeConfig(tempDir);
  const calls = [];

  const s3Service = {
    async bundleExists(key) {
      calls.push(["exists", key]);
      return key === config.projectBundleKey;
    },
    async copyBundle() {
      throw new Error("should not copy template for returning user");
    },
    async downloadBundle(key, dest) {
      calls.push(["download", key, dest]);
      await fs.writeFile(dest, "bundle-bytes");
    },
  };

  try {
    const result = await hydrateProject({ config, s3Service });
    assert.equal(result.isNewProject, false);
    assert.equal(await fs.readFile(config.bundlePath, "utf8"), "bundle-bytes");
    assert.deepEqual(calls, [
      ["exists", config.projectBundleKey],
      ["download", config.projectBundleKey, config.bundlePath],
    ]);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test("hydrateProject copies default template and downloads for new user", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "kodr-hydrate-new-"));
  const config = makeConfig(tempDir);
  const calls = [];

  const s3Service = {
    async bundleExists(key) {
      calls.push(["exists", key]);
      return key === config.defaultTemplateKey;
    },
    async copyBundle(src, dest) {
      calls.push(["copy", src, dest]);
    },
    async downloadBundle(key, dest) {
      calls.push(["download", key, dest]);
      await fs.writeFile(dest, "template-bundle");
    },
  };

  try {
    const result = await hydrateProject({ config, s3Service });
    assert.equal(result.isNewProject, true);
    assert.equal(await fs.readFile(config.bundlePath, "utf8"), "template-bundle");
    assert.deepEqual(calls, [
      ["exists", config.projectBundleKey],
      ["exists", config.defaultTemplateKey],
      ["copy", config.defaultTemplateKey, config.projectBundleKey],
      ["download", config.projectBundleKey, config.bundlePath],
    ]);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test("uploader skips baseline bundle on boot and uploads when repo.bundle updates", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "kodr-uploader-"));
  const config = makeConfig(tempDir);
  await fs.writeFile(config.bundlePath, "initial-bundle");

  const uploads = [];
  const s3Service = {
    async uploadBundle(srcPath, key) {
      uploads.push({ srcPath, key, content: await fs.readFile(srcPath, "utf8") });
    },
  };

  const uploader = createUploader({ config, s3Service });

  try {
    await uploader.start();
    await uploader.syncIfChanged();
    assert.equal(uploads.length, 0);

    await new Promise((r) => setTimeout(r, 25));
    await fs.writeFile(config.bundlePath, "updated-bundle");
    await uploader.syncIfChanged();

    assert.ok(uploads.length >= 1);
    assert.equal(uploads.at(-1).key, config.projectBundleKey);
    assert.equal(uploads.at(-1).content, "updated-bundle");
  } finally {
    await uploader.stop();
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test("uploadDefaultBundle skips upload when template already exists in S3", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "kodr-def-skip-"));
  const localBundle = path.join(tempDir, "repo.bundle");
  await fs.writeFile(localBundle, "default-bundle");
  const config = makeConfig(tempDir);

  let uploadCalled = false;
  const s3Service = {
    async bundleExists() {
      return true;
    },
    async uploadBundle() {
      uploadCalled = true;
    },
  };

  try {
    const result = await uploadDefaultBundle({ config, s3Service, filePath: localBundle });
    assert.equal(result.uploaded, false);
    assert.equal(result.reason, "already_exists");
    assert.equal(uploadCalled, false);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test("uploadDefaultBundle builds bundle from template and uploads when missing in S3 (and when force=true)", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "kodr-def-up-"));
  const outFile = path.join(tempDir, "repo.bundle");
  const config = makeConfig(tempDir);

  const uploads = [];
  const s3Service = {
    async bundleExists() {
      return uploads.length > 0;
    },
    async uploadBundle(src, key) {
      const stat = await fs.stat(src);
      uploads.push({ src, key, size: stat.size });
    },
  };

  try {
    const first = await uploadDefaultBundle({ config, s3Service, outFile });
    assert.equal(first.uploaded, true);
    assert.equal(uploads.length, 1);
    assert.equal(uploads[0].key, config.defaultTemplateKey);
    assert.ok(uploads[0].size > 0);

    const forced = await uploadDefaultBundle({
      config,
      s3Service,
      outFile,
      force: true,
    });
    assert.equal(forced.uploaded, true);
    assert.equal(uploads.length, 2);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test("uploader.stop throws when final sync upload fails", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "kodr-uploader-fail-"));
  const config = makeConfig(tempDir);
  await fs.writeFile(config.bundlePath, "initial-bundle");

  const s3Service = {
    async uploadBundle() {
      throw new Error("s3 unavailable");
    },
  };

  const uploader = createUploader({ config, s3Service });

  try {
    await uploader.start();
    await new Promise((r) => setTimeout(r, 25));
    await fs.writeFile(config.bundlePath, "unsaved-bundle");

    await assert.rejects(() => uploader.stop(), /s3 unavailable/);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});
