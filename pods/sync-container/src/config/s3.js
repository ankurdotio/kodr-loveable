import { S3Client } from "@aws-sdk/client-s3";

export function createS3Client(config) {
  return new S3Client({
    region: config.awsRegion,
    ...(config.s3Endpoint ? { endpoint: config.s3Endpoint } : {}),
    ...(config.s3ForcePathStyle ? { forcePathStyle: true } : {}),
  });
}
