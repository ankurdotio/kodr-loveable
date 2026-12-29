import dotenv from 'dotenv';
import { fileURLToPath } from 'node:url';

dotenv.config({ path: fileURLToPath(new URL('../../.env', import.meta.url)), quiet: true });

const required = [ 'MONGODB_URI', 'ACCESS_TOKEN_SECRET', 'REFRESH_TOKEN_SECRET', 'PREVIEW_TOKEN_SECRET' ];
for (const key of required) {
  if (!process.env[ key ]?.trim()) throw new Error(`Missing environment variable: ${key}`);
}
const nodeEnv = process.env.NODE_ENV || 'development';
if (![ 'development', 'test', 'production' ].includes(nodeEnv)) {
  throw new Error('NODE_ENV must be development, test, or production');
}
const port = Number(process.env.PORT || 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT');
if (!/^mongodb(\+srv)?:\/\//.test(process.env.MONGODB_URI)) {
  throw new Error('MONGODB_URI must be a MongoDB connection string');
}
const secretKeys = [ 'ACCESS_TOKEN_SECRET', 'REFRESH_TOKEN_SECRET', 'PREVIEW_TOKEN_SECRET' ];
for (const key of secretKeys) {
  if (process.env[ key ].length < 32) throw new Error(`${key} must contain at least 32 characters`);
}
if (new Set(secretKeys.map((key) => process.env[ key ])).size !== secretKeys.length) {
  throw new Error('Access, refresh, and preview token secrets must be distinct');
}

const previewTokenTtlSeconds = Number(process.env.PREVIEW_TOKEN_TTL_SECONDS || 300);
if (!Number.isInteger(previewTokenTtlSeconds) || previewTokenTtlSeconds < 1 || previewTokenTtlSeconds > 900) {
  throw new Error('PREVIEW_TOKEN_TTL_SECONDS must be an integer between 1 and 900');
}

const rawCookieDomain = process.env.PREVIEW_COOKIE_DOMAIN?.trim().toLowerCase() || null;
if (rawCookieDomain && !/^\.?[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(rawCookieDomain)) {
  throw new Error('Invalid PREVIEW_COOKIE_DOMAIN');
}

export const env = Object.freeze({
  nodeEnv,
  port,
  mongoUri: process.env.MONGODB_URI,
  accessTokenSecret: process.env.ACCESS_TOKEN_SECRET,
  refreshTokenSecret: process.env.REFRESH_TOKEN_SECRET,
  previewTokenSecret: process.env.PREVIEW_TOKEN_SECRET,
  previewTokenTtlSeconds,
  previewCookieDomain: rawCookieDomain,
});
