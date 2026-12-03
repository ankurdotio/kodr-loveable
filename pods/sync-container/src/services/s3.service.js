import {
  CopyObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";

function isNotFoundError(error) {
  const status = error?.$metadata?.httpStatusCode;
  return status === 404 || error?.name === "NotFound" || error?.name === "NoSuchKey";
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function createS3Service({ s3, config }) {
  async function bundleExists(key) {
    try {
      await s3.send(new HeadObjectCommand({ Bucket: config.s3Bucket, Key: key }));
      return true;
    } catch (error) {
      if (isNotFoundError(error)) return false;
      throw error;
    }
  }

  async function copyBundle(sourceKey, destKey) {
    const encodedSource = `${config.s3Bucket}/${sourceKey}`
      .split("/")
      .map(encodeURIComponent)
      .join("/");

    await s3.send(
      new CopyObjectCommand({
        Bucket: config.s3Bucket,
        CopySource: encodedSource,
        Key: destKey,
      }),
    );
  }

  async function downloadBundle(key, destPath) {
    const response = await s3.send(
      new GetObjectCommand({ Bucket: config.s3Bucket, Key: key }),
    );

    if (!response.Body) {
      throw new Error(`Empty S3 response body for key: ${key}`);
    }

    await fs.mkdir(path.dirname(destPath), { recursive: true });
    const tempPath = `${destPath}.tmp`;

    await pipeline(response.Body, fsSync.createWriteStream(tempPath));
    await fs.rename(tempPath, destPath);
  }

  async function uploadBundle(srcPath, key) {
    let lastError;

    for (let attempt = 1; attempt <= config.uploadRetries; attempt += 1) {
      try {
        const body = fsSync.createReadStream(srcPath);
        await s3.send(
          new PutObjectCommand({
            Bucket: config.s3Bucket,
            Key: key,
            Body: body,
            ContentType: "application/octet-stream",
          }),
        );
        return;
      } catch (error) {
        lastError = error;
        if (attempt < config.uploadRetries) {
          const backoffMs = 500 * 2 ** (attempt - 1);
          console.warn(
            `[sync] upload attempt ${attempt}/${config.uploadRetries} failed, retrying in ${backoffMs}ms`,
            error?.message || error,
          );
          await sleep(backoffMs);
        }
      }
    }

    throw lastError;
  }

  return {
    bundleExists,
    copyBundle,
    downloadBundle,
    uploadBundle,
  };
}
