import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import jwt from 'jsonwebtoken';

let database;
let app;
let accessToken;
let refreshCookie;
let userId;
const registration = { name: 'Alex Morgan', email: 'Alex@example.com', password: 'StrongPass123' };

function cookie(response) {
  return response.headers['set-cookie'][0].split(';')[0];
}

function assertSuccess(response, status) {
  assert.equal(response.status, status);
  assert.equal(response.body.success, true);
  assert.ok(Object.hasOwn(response.body, 'data'));
  assert.equal(Object.hasOwn(response.body, 'errors'), false);
}

function assertFailure(response, status) {
  assert.equal(response.status, status);
  assert.equal(response.body.success, false);
  assert.ok(Array.isArray(response.body.errors));
  assert.equal(Object.hasOwn(response.body, 'data'), false);
}

before(async () => {
  database = await MongoMemoryServer.create();
  process.env.NODE_ENV = 'test';
  process.env.MONGODB_URI = database.getUri();
  process.env.ACCESS_TOKEN_SECRET = randomBytes(48).toString('hex');
  process.env.REFRESH_TOKEN_SECRET = randomBytes(48).toString('hex');
  process.env.PREVIEW_TOKEN_SECRET = randomBytes(48).toString('hex');
  ({ app } = await import('../src/app.js'));
  const { connectDB } = await import('../src/config/db.js');
  await connectDB();
  await mongoose.connection.collection('users').createIndex({ email: 1 }, { unique: true });
});

after(async () => {
  await mongoose.disconnect();
  if (database) await database.stop();
});

test('registration rejects invalid fields and oversized UTF-8 passwords', async () => {
  const response = await request(app).post('/api/v1/auth/register').send({
    name: 'A', email: 'invalid', password: 'short',
  });
  assertFailure(response, 422);
  assert.deepEqual(response.body.errors.map((error) => error.field), ['name', 'email', 'password']);
  const oversized = await request(app).post('/api/v1/auth/register').send({
    ...registration, password: `Password1${'é'.repeat(35)}`,
  });
  assertFailure(oversized, 422);
});

test('register persists a hash, normalizes email, and returns only public fields', async () => {
  const response = await request(app).post('/api/v1/auth/register').send(registration);
  assertSuccess(response, 201);
  assert.equal(response.body.data.user.email, 'alex@example.com');
  assert.deepEqual(Object.keys(response.body.data.user).sort(), ['createdAt', 'email', 'id', 'name']);
  const header = response.headers['set-cookie'][0];
  assert.match(header, /HttpOnly/);
  assert.match(header, /SameSite=Strict/);
  assert.match(header, /Path=\/api\/v1\/auth/);
  assert.match(header, /Max-Age=604800/);
  assert.equal(response.headers['cache-control'], 'no-store');
  accessToken = response.body.data.accessToken;
  refreshCookie = cookie(response);
  userId = response.body.data.user.id;
  const persisted = await mongoose.connection.collection('users').findOne({ email: 'alex@example.com' });
  assert.notEqual(persisted.password, registration.password);
  assert.match(persisted.password, /^\$2[ab]\$10\$/);
  assert.equal(persisted.refreshToken, refreshCookie.split('=')[1]);
  const claims = jwt.decode(accessToken);
  assert.equal(claims.exp - claims.iat, 15 * 60);
  const refreshClaims = jwt.decode(persisted.refreshToken);
  assert.equal(refreshClaims.exp - refreshClaims.iat, 7 * 24 * 60 * 60);
});

test('duplicate email returns the standard conflict envelope', async () => {
  const response = await request(app).post('/api/v1/auth/register').send(registration);
  assertFailure(response, 409);
  assert.equal(response.body.errors[0].field, 'email');
});

test('me requires a valid access token and never exposes secrets', async () => {
  assertFailure(await request(app).get('/api/v1/auth/me'), 401);
  assertFailure(await request(app).get('/api/v1/auth/me').set('Authorization', 'Bearer garbage'), 401);
  const response = await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${accessToken}`);
  assertSuccess(response, 200);
  assert.equal(response.body.data.user.id, userId);
  assert.equal(response.body.data.user.password, undefined);
  assert.equal(response.body.data.user.refreshToken, undefined);
  const expired = jwt.sign({ id: userId, email: 'alex@example.com' }, process.env.ACCESS_TOKEN_SECRET, {
    expiresIn: -1, issuer: 'kodr', audience: 'kodr-web',
  });
  assertFailure(await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${expired}`), 401);
  const malformed = jwt.sign({ id: 'not-an-id', email: 'alex@example.com' }, process.env.ACCESS_TOKEN_SECRET, {
    issuer: 'kodr', audience: 'kodr-web',
  });
  assertFailure(await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${malformed}`), 401);
});

test('refresh rotates immediately and rejects replay and concurrent rotation', async () => {
  const originalCookie = refreshCookie;
  const originalAccess = accessToken;
  const response = await request(app).post('/api/v1/auth/refresh').set('Cookie', originalCookie);
  assertSuccess(response, 200);
  refreshCookie = cookie(response);
  accessToken = response.body.data.accessToken;
  assert.notEqual(refreshCookie, originalCookie);
  assert.notEqual(accessToken, originalAccess);
  assertFailure(await request(app).post('/api/v1/auth/refresh').set('Cookie', originalCookie), 401);
  assertFailure(await request(app).post('/api/v1/auth/refresh'), 401);
  const pair = await Promise.all([
    request(app).post('/api/v1/auth/refresh').set('Cookie', refreshCookie),
    request(app).post('/api/v1/auth/refresh').set('Cookie', refreshCookie),
  ]);
  assert.deepEqual(pair.map((result) => result.status).sort(), [200, 401]);
  const winner = pair.find((result) => result.status === 200);
  refreshCookie = cookie(winner);
  accessToken = winner.body.data.accessToken;
  // A stale logout must not invalidate the winning session.
  assertSuccess(await request(app).post('/api/v1/auth/logout').set('Cookie', originalCookie), 200);
  const stillActive = await request(app).post('/api/v1/auth/refresh').set('Cookie', refreshCookie);
  assertSuccess(stillActive, 200);
  refreshCookie = cookie(stillActive);
});

test('login rejects missing users, wrong passwords, and invalid fields identically', async () => {
  const bodies = [
    { email: 'missing@example.com', password: 'StrongPass123' },
    { email: 'alex@example.com', password: 'WrongPass123' },
    { email: 'not-email', password: '' },
  ];
  for (const body of bodies) {
    const response = await request(app).post('/api/v1/auth/login').send(body);
    assertFailure(response, 401);
    assert.equal(response.body.message, 'Invalid credentials');
    assert.deepEqual(response.body.errors, []);
  }
});

test('login creates a session; logout clears persisted token and blocks refresh', async () => {
  const loggedIn = await request(app).post('/api/v1/auth/login').send({
    email: 'ALEX@example.com', password: registration.password,
  });
  assertSuccess(loggedIn, 200);
  const currentCookie = cookie(loggedIn);
  assertFailure(await request(app).post('/api/v1/auth/refresh').set('Cookie', refreshCookie), 401);
  const loggedOut = await request(app).post('/api/v1/auth/logout').set('Cookie', currentCookie);
  assertSuccess(loggedOut, 200);
  assert.match(loggedOut.headers['set-cookie'][0], /Expires=Thu, 01 Jan 1970/);
  assert.match(loggedOut.headers['set-cookie'][0], /Path=\/api\/v1\/auth/);
  assertFailure(await request(app).post('/api/v1/auth/refresh').set('Cookie', currentCookie), 401);
  const persisted = await mongoose.connection.collection('users').findOne({ email: 'alex@example.com' });
  assert.equal(persisted.refreshToken, null);
  assertSuccess(await request(app).post('/api/v1/auth/logout'), 200);
  const invalid = await request(app).post('/api/v1/auth/logout').set('Cookie', 'refreshToken=invalid');
  assertFailure(invalid, 401);
  assert.match(invalid.headers['set-cookie'][0], /Expires=Thu, 01 Jan 1970/);
});

test('malformed JSON and unknown routes use the same error envelope', async () => {
  assertFailure(await request(app).get('/api/v1/missing'), 404);
  const response = await request(app).post('/api/v1/auth/login')
    .set('Content-Type', 'application/json').send('{ broken');
  assertFailure(response, 400);
});
