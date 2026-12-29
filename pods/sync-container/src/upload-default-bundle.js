import "dotenv/config";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { loadConfig } from "./config/env.js";
import { createS3Client } from "./config/s3.js";
import { createS3Service } from "./services/s3.service.js";

const execFileP = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_TEMPLATE_DIR = path.resolve(here, "../template");
const SKIP_ENTRIES = new Set(["node_modules", ".next", ".git", ".DS_Store"]);

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "Kodr Agent",
  GIT_AUTHOR_EMAIL: "agent@kodr.local",
  GIT_COMMITTER_NAME: "Kodr Agent",
  GIT_COMMITTER_EMAIL: "agent@kodr.local",
};

function parseArgs(argv) {
  const args = {
    templateDir: process.env.TEMPLATE_DIR?.trim() || DEFAULT_TEMPLATE_DIR,
    file: process.env.DEFAULT_BUNDLE_PATH?.trim() || "",
    out: "",
    force: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--template" && argv[i + 1]) {
      args.templateDir = path.resolve(argv[++i]);
    } else if (argv[i] === "--file" && argv[i + 1]) {
      args.file = path.resolve(argv[++i]);
    } else if (argv[i] === "--out" && argv[i + 1]) {
      args.out = path.resolve(argv[++i]);
    } else if (argv[i] === "--force") {
      args.force = true;
    }
  }

  return args;
}

/**
 * Packs a template directory into a verified Git bundle with an initial commit.
 */
export async function createBundleFromTemplate(templateDir, outFile) {
  const tmpRepo = await fs.mkdtemp(path.join(os.tmpdir(), "kodr-tpl-repo-"));
  const git = (...args) => execFileP("git", args, { cwd: tmpRepo, env: GIT_ENV });

  try {
    await fs.cp(templateDir, tmpRepo, {
      recursive: true,
      filter: (src) => !SKIP_ENTRIES.has(path.basename(src)),
    });

    await git("init", "--quiet", "-b", "main");
    await git("add", "-A");
    await git("commit", "--quiet", "-m", "Initial Next.js boilerplate");

    await fs.mkdir(path.dirname(outFile), { recursive: true });
    await git("bundle", "create", outFile, "--all");
    await git("bundle", "verify", outFile);
  } finally {
    await fs.rm(tmpRepo, { recursive: true, force: true });
  }
}

/**
 * Builds the default Next.js template bundle (unless --file is provided) and uploads it
 * to S3 at DEFAULT_TEMPLATE_KEY only if it is not already present (unless force=true).
 */
export async function uploadDefaultBundle({
  config,
  s3Service,
  templateDir = DEFAULT_TEMPLATE_DIR,
  filePath = "",
  outFile = "",
  force = false,
}) {
  const exists = await s3Service.bundleExists(config.defaultTemplateKey);
  if (exists && !force) {
    console.log(
      `[upload-default] s3://${config.s3Bucket}/${config.defaultTemplateKey} already exists, skipping upload (use --force to overwrite)`,
    );
    return { uploaded: false, reason: "already_exists", key: config.defaultTemplateKey };
  }

  let bundleToUpload = filePath;
  let tempDirToClean = "";

  try {
    if (bundleToUpload) {
      const stats = await fs.stat(bundleToUpload);
      if (!stats.isFile()) {
        throw new Error(`Not a file: ${bundleToUpload}`);
      }
    } else {
      if (outFile) {
        bundleToUpload = outFile;
      } else {
        tempDirToClean = await fs.mkdtemp(path.join(os.tmpdir(), "kodr-tpl-bundle-"));
        bundleToUpload = path.join(tempDirToClean, "repo.bundle");
      }

      console.log(`[upload-default] creating git bundle from ${templateDir}`);
      await createBundleFromTemplate(templateDir, bundleToUpload);
    }

    console.log(
      `[upload-default] uploading ${bundleToUpload} -> s3://${config.s3Bucket}/${config.defaultTemplateKey}`,
    );
    await s3Service.uploadBundle(bundleToUpload, config.defaultTemplateKey);
    console.log(`[upload-default] uploaded s3://${config.s3Bucket}/${config.defaultTemplateKey}`);

    return { uploaded: true, key: config.defaultTemplateKey };
  } finally {
    if (tempDirToClean) {
      await fs.rm(tempDirToClean, { recursive: true, force: true });
    }
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const config = loadConfig({ requireProjectId: false });
  const s3 = createS3Client(config);
  const s3Service = createS3Service({ s3, config });

  await uploadDefaultBundle({
    config,
    s3Service,
    templateDir: args.templateDir,
    filePath: args.file,
    outFile: args.out,
    force: args.force,
  });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch((error) => {
    console.error("[upload-default] fatal error:", error);
    process.exit(1);
  });
}
