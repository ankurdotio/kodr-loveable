import { ApiError } from '../../auth/api/auth.api.js';

const LOCAL_HOST_RE = /^(localhost|127\.0\.0\.1)$/i;
const SAFE_NEXT_RE = /^\/(?!\/|\\)[^\r\n\\]*$/;

function getRuntimeLocation() {
  return typeof window !== 'undefined' && window.location
    ? window.location
    : { protocol: 'http:', host: 'localhost', hostname: 'localhost', port: '' };
}

export function getRouterDomainConfig(overrides = {}) {
  const loc = getRuntimeLocation();
  const protocol = overrides.protocol || (loc.protocol === 'https:' ? 'https' : 'http');
  const previewBaseDomain = overrides.previewBaseDomain || import.meta.env.VITE_PREVIEW_BASE_DOMAIN || 'preview.example.com';
  const fsBaseDomain = overrides.fsBaseDomain || import.meta.env.VITE_FS_BASE_DOMAIN || 'fs.example.com';
  const defaultPort = LOCAL_HOST_RE.test(loc.hostname) && loc.port && previewBaseDomain.includes('localhost')
    ? loc.port
    : '';
  const port = overrides.port ?? import.meta.env.VITE_ROUTER_PORT ?? defaultPort;

  return { protocol, previewBaseDomain, fsBaseDomain, port: port ? String(port) : '' };
}

export function buildProjectOrigin(projectId, domainType = 'preview', overrides = {}) {
  const { protocol, previewBaseDomain, fsBaseDomain, port } = getRouterDomainConfig(overrides);
  const baseDomain = domainType === 'fs' ? fsBaseDomain : previewBaseDomain;
  const portSuffix = port ? `:${port}` : '';
  return `${protocol}://${projectId}.${baseDomain}${portSuffix}`;
}

export function buildPreviewAuthUrl(projectId, domainType = 'preview', overrides = {}) {
  return `${buildProjectOrigin(projectId, domainType, overrides)}/__auth`;
}

export function buildFsUrl(projectId, path = '/', overrides = {}) {
  const safePath = sanitizeLocalPath(path);
  return `${buildProjectOrigin(projectId, 'fs', overrides)}${safePath}`;
}

export function buildProjectWebSocketUrl(projectId, path = '/', domainType = 'preview', overrides = {}) {
  const origin = buildProjectOrigin(projectId, domainType, overrides);
  const wsOrigin = origin.replace(/^http/i, 'ws');
  return `${wsOrigin}${sanitizeLocalPath(path)}`;
}

export function sanitizeLocalPath(rawPath = '/') {
  if (typeof rawPath !== 'string' || !rawPath.trim()) return '/';
  const trimmed = rawPath.trim();
  if (!SAFE_NEXT_RE.test(trimmed)) return '/';
  return trimmed;
}

async function request(path, { method = 'GET', body, accessToken } = {}) {
  let response;
  try {
    response = await fetch(`/api/v1/projects${path}`, {
      method,
      credentials: 'same-origin',
      headers: {
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  } catch (error) {
    throw new ApiError(`Unable to reach the server. Check your connection and try again. (${error.message})`);
  }

  let envelope;
  try {
    envelope = await response.json();
  } catch {
    throw new ApiError('The server returned an unreadable response. Please try again.', response.status);
  }

  if (!envelope || typeof envelope.success !== 'boolean' || typeof envelope.message !== 'string') {
    throw new ApiError('The server returned an unexpected response.', response.status);
  }

  if (!response.ok || !envelope.success) {
    const errors = Array.isArray(envelope.errors) ? envelope.errors : [];
    throw new ApiError(envelope.message, response.status, errors);
  }

  if (!Object.hasOwn(envelope, 'data')) {
    throw new ApiError('The server response is missing data.', response.status);
  }

  return envelope.data;
}

/**
 * Submits a hidden POST form to Router's /__auth endpoint so the token is never placed in URLs
 * and Router can set a host-only HttpOnly cookie before redirecting to `next`.
 */
export function submitPreviewAuthForm({ action, token, next = '/', target }) {
  if (!action || !token) {
    throw new Error('Missing preview authentication form parameters');
  }

  const form = document.createElement('form');
  form.method = 'POST';
  form.action = action;
  form.style.display = 'none';
  if (target) form.target = target;

  const tokenInput = document.createElement('input');
  tokenInput.type = 'hidden';
  tokenInput.name = 'token';
  tokenInput.value = token;

  const nextInput = document.createElement('input');
  nextInput.type = 'hidden';
  nextInput.name = 'next';
  nextInput.value = sanitizeLocalPath(next);

  form.appendChild(tokenInput);
  form.appendChild(nextInput);
  document.body.appendChild(form);

  try {
    form.submit();
  } finally {
    form.remove();
  }
}

/**
 * Performs an authenticated FS API request using the preview token in the Authorization header.
 */
export async function fetchProjectFs({
  projectId,
  path = '/',
  method = 'GET',
  body,
  previewToken,
  headers = {},
  domainOverrides,
}) {
  if (!previewToken) {
    throw new ApiError('Preview session has expired or is missing.', 401);
  }

  const url = buildFsUrl(projectId, path, domainOverrides);
  return fetch(url, {
    method,
    headers: {
      ...headers,
      Authorization: `Bearer ${previewToken}`,
    },
    ...(body ? { body } : {}),
  });
}

/**
 * Opens a WebSocket connection authenticated via Router's host-only HttpOnly cookie.
 */
export function openProjectWebSocket({
  projectId,
  path = '/',
  domainType = 'preview',
  domainOverrides,
  WebSocketImpl = globalThis.WebSocket,
}) {
  if (typeof WebSocketImpl !== 'function') {
    throw new Error('WebSocket is not supported in this browser');
  }
  const url = buildProjectWebSocketUrl(projectId, path, domainType, domainOverrides);
  return new WebSocketImpl(url);
}

export const projectsApi = {
  list: async (accessToken) => (await request('', { accessToken })).projects,
  create: async (name, accessToken) => (await request('', { method: 'POST', body: { name }, accessToken })).project,
  createPreviewSession: (projectId, accessToken) => request(`/${encodeURIComponent(projectId)}/preview-session`, {
    method: 'POST',
    accessToken,
  }),
};
