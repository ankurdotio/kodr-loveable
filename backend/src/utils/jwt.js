import { randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { AppError } from './AppError.js';

const options = { algorithm: 'HS256', issuer: 'kodr', audience: 'kodr-web' };
const previewOptions = { algorithm: 'HS256', issuer: 'kodr', audience: 'kodr-preview' };

/**
 * Issue unique access and refresh tokens, including for same-second rotations.
 * @param {{ id: string, email: string }} user Token subject.
 * @returns {import('../types/user.js').TokenPair} Issued tokens.
 */
export function issueTokens(user) {
  const payload = { id: user.id, email: user.email };
  return {
    accessToken: jwt.sign(payload, env.accessTokenSecret, {
      ...options, expiresIn: '15m', jwtid: randomUUID(),
    }),
    refreshToken: jwt.sign(payload, env.refreshTokenSecret, {
      ...options, expiresIn: '7d', jwtid: randomUUID(),
    }),
  };
}

/**
 * Verify token signature, expiry, audience, and payload shape.
 * @param {string} token Encoded JWT.
 * @param {'access'|'refresh'} kind Expected token type.
 * @returns {{ id: string, email: string }} Verified claims.
 * @throws {Error} For invalid or expired tokens.
 */
export function verifyToken(token, kind) {
  const payload = jwt.verify(token, kind === 'access' ? env.accessTokenSecret : env.refreshTokenSecret, {
    algorithms: ['HS256'], issuer: options.issuer, audience: options.audience,
  });
  if (typeof payload !== 'object' || !/^[a-f0-9]{24}$/i.test(payload.id || '') ||
      typeof payload.email !== 'string') {
    throw new AppError(401, 'Invalid session');
  }
  return payload;
}

/**
 * Issue a short-lived project-scoped preview JWT signed with PREVIEW_TOKEN_SECRET.
 * @param {{ userId: string, projectId: string }} subject Token subject and project scope.
 * @returns {{ token: string, expiresIn: number }} Signed preview token and TTL in seconds.
 */
export function issuePreviewToken({ userId, projectId }) {
  const expiresIn = env.previewTokenTtlSeconds;
  const token = jwt.sign(
    { sub: String(userId), projectId: String(projectId) },
    env.previewTokenSecret,
    { ...previewOptions, expiresIn, jwtid: randomUUID() }
  );
  return { token, expiresIn };
}

/**
 * Verify a project-scoped preview JWT signature, expiry, issuer, and claims.
 * @param {string} token Encoded preview JWT.
 * @returns {{ sub: string, projectId: string, exp: number, iat: number }} Verified claims.
 */
export function verifyPreviewToken(token) {
  const payload = jwt.verify(token, env.previewTokenSecret, {
    algorithms: ['HS256'], issuer: previewOptions.issuer, audience: previewOptions.audience,
  });
  if (typeof payload !== 'object' || !/^[a-f0-9]{24}$/i.test(payload.sub || '') ||
      !/^[a-f0-9]{24}$/i.test(payload.projectId || '')) {
    throw new AppError(401, 'Invalid preview token');
  }
  return payload;
}
