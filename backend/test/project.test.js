import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';

let database;
let app;
let User;
let Project;
let createProject;
let findProjectById;
let findProjectsByOwner;
let issueTokens;
let verifyPreviewToken;
let jwt;
let ownerA;
let ownerB;
let tokenA;
let tokenB;

before(async () => {
  database = await MongoMemoryServer.create();
  process.env.NODE_ENV = 'test';
  process.env.MONGODB_URI = database.getUri();
  process.env.ACCESS_TOKEN_SECRET = randomBytes(48).toString('hex');
  process.env.REFRESH_TOKEN_SECRET = randomBytes(48).toString('hex');
  process.env.PREVIEW_TOKEN_SECRET = randomBytes(48).toString('hex');

  ({ app } = await import('../src/app.js'));
  const { connectDB } = await import('../src/config/db.js');
  ({ User } = await import('../src/models/user.model.js'));
  ({ Project } = await import('../src/models/project.model.js'));
  ({ createProject, findProjectById, findProjectsByOwner } = await import('../src/DAO/project.dao.js'));
  ({ issueTokens, verifyPreviewToken } = await import('../src/utils/jwt.js'));
  jwt = (await import('jsonwebtoken')).default;

  await connectDB();
  ownerA = await User.create({ name: 'Alice', email: 'alice@example.com', password: 'StrongPass123' });
  ownerB = await User.create({ name: 'Bob', email: 'bob@example.com', password: 'StrongPass123' });
  tokenA = issueTokens({ id: ownerA.id, email: ownerA.email }).accessToken;
  tokenB = issueTokens({ id: ownerB.id, email: ownerB.email }).accessToken;
});

after(async () => {
  await mongoose.disconnect();
  if (database) await database.stop();
});

test('creates a project with trimmed name, owner ObjectId, and timestamps', async () => {
  const project = await createProject({ name: '  Landing Page  ', owner: ownerA._id });

  assert.match(project.id, /^[a-f0-9]{24}$/);
  assert.equal(project.name, 'Landing Page');
  assert.equal(String(project.owner), String(ownerA._id));
  assert.ok(project.createdAt instanceof Date);
  assert.ok(project.updatedAt instanceof Date);

  const populated = await Project.findById(project._id).populate('owner', 'name email');
  assert.equal(populated.owner.email, 'alice@example.com');
});

test('requires owner and valid project name at schema level', async () => {
  await assert.rejects(
    () => createProject({ name: 'Missing Owner' }),
    (error) => error.name === 'ValidationError' && Boolean(error.errors.owner)
  );
  await assert.rejects(
    () => createProject({ name: 'Invalid Owner', owner: 'not-an-object-id' }),
    (error) => error.name === 'ValidationError' && Boolean(error.errors.owner)
  );
  await assert.rejects(
    () => createProject({ name: 'A', owner: ownerA._id }),
    (error) => error.name === 'ValidationError' && Boolean(error.errors.name)
  );
  await assert.rejects(
    () => createProject({ name: 'X'.repeat(81), owner: ownerA._id }),
    (error) => error.name === 'ValidationError' && Boolean(error.errors.name)
  );
});

test('prevents reassigning project owner and queries projects by owner', async () => {
  const projectA = await createProject({ name: 'Portfolio', owner: ownerA._id });
  const projectB = await createProject({ name: 'Dashboard', owner: ownerB._id });

  await Project.updateOne({ _id: projectA._id }, { $set: { owner: ownerB._id } });
  const reloaded = await findProjectById(projectA.id);
  assert.equal(String(reloaded.owner), String(ownerA._id));

  const ownerAProjects = await findProjectsByOwner(ownerA._id);
  assert.ok(ownerAProjects.every((doc) => String(doc.owner) === String(ownerA._id)));
  assert.equal(ownerAProjects.some((doc) => doc.id === projectB.id), false);
});

test('rejects unauthenticated requests to /api/v1/projects', async () => {
  const createRes = await request(app).post('/api/v1/projects').send({ name: 'Unauthorized App' });
  assert.equal(createRes.status, 401);
  assert.equal(createRes.body.success, false);

  const listRes = await request(app).get('/api/v1/projects');
  assert.equal(listRes.status, 401);
  assert.equal(listRes.body.success, false);
});

test('POST /api/v1/projects validates name and forces owner from req.user.id', async () => {
  const invalid = await request(app)
    .post('/api/v1/projects')
    .set('Authorization', `Bearer ${tokenA}`)
    .send({ name: 'A' });
  assert.equal(invalid.status, 422);
  assert.equal(invalid.body.success, false);
  assert.equal(invalid.body.errors[0].field, 'name');

  const created = await request(app)
    .post('/api/v1/projects')
    .set('Authorization', `Bearer ${tokenA}`)
    .send({ name: '  SaaS Builder  ', owner: ownerB.id });
  assert.equal(created.status, 201);
  assert.equal(created.body.success, true);
  assert.equal(created.body.data.project.name, 'SaaS Builder');
  assert.equal(created.body.data.project.owner, ownerA.id);
  assert.match(created.body.data.project.id, /^[a-f0-9]{24}$/);
});

test('GET /api/v1/projects returns only the authenticated user projects', async () => {
  const createdB = await request(app)
    .post('/api/v1/projects')
    .set('Authorization', `Bearer ${tokenB}`)
    .send({ name: 'Bob Private Site' });
  assert.equal(createdB.status, 201);

  const listA = await request(app)
    .get('/api/v1/projects')
    .set('Authorization', `Bearer ${tokenA}`);
  assert.equal(listA.status, 200);
  assert.equal(listA.body.success, true);
  assert.ok(listA.body.data.projects.length >= 1);
  assert.ok(listA.body.data.projects.every((p) => p.owner === ownerA.id));
  assert.equal(listA.body.data.projects.some((p) => p.id === createdB.body.data.project.id), false);

  const listB = await request(app)
    .get('/api/v1/projects')
    .set('Authorization', `Bearer ${tokenB}`);
  assert.equal(listB.status, 200);
  assert.ok(listB.body.data.projects.every((p) => p.owner === ownerB.id));
  assert.ok(listB.body.data.projects.some((p) => p.id === createdB.body.data.project.id));
});

test('POST /api/v1/projects/:projectId/preview-session enforces auth, existence, and ownership', async () => {
  const projectA = await createProject({ name: 'Private Preview App', owner: ownerA._id });
  const missingId = new mongoose.Types.ObjectId().toString();

  const unauth = await request(app).post(`/api/v1/projects/${projectA.id}/preview-session`);
  assert.equal(unauth.status, 401);

  const invalidId = await request(app)
    .post('/api/v1/projects/not-an-id/preview-session')
    .set('Authorization', `Bearer ${tokenA}`);
  assert.equal(invalidId.status, 422);

  const missing = await request(app)
    .post(`/api/v1/projects/${missingId}/preview-session`)
    .set('Authorization', `Bearer ${tokenA}`);
  assert.equal(missing.status, 404);

  const forbidden = await request(app)
    .post(`/api/v1/projects/${projectA.id}/preview-session`)
    .set('Authorization', `Bearer ${tokenB}`);
  assert.equal(forbidden.status, 403);

  const allowed = await request(app)
    .post(`/api/v1/projects/${projectA.id}/preview-session`)
    .set('Authorization', `Bearer ${tokenA}`);
  assert.equal(allowed.status, 200);
  assert.equal(allowed.body.success, true);
  assert.equal(allowed.headers['cache-control'], 'no-store');
  assert.equal(allowed.headers['set-cookie'], undefined);
  assert.equal(allowed.body.data.expiresIn, 300);

  const claims = verifyPreviewToken(allowed.body.data.previewToken);
  assert.equal(claims.sub, ownerA.id);
  assert.equal(claims.projectId, projectA.id);
  assert.equal(claims.exp - claims.iat, 300);

  // Access and refresh secrets must not verify preview tokens.
  assert.throws(() => jwt.verify(allowed.body.data.previewToken, process.env.ACCESS_TOKEN_SECRET));
  assert.throws(() => jwt.verify(allowed.body.data.previewToken, process.env.REFRESH_TOKEN_SECRET));

  const expired = jwt.sign(
    { sub: ownerA.id, projectId: projectA.id },
    process.env.PREVIEW_TOKEN_SECRET,
    { algorithm: 'HS256', issuer: 'kodr', audience: 'kodr-preview', expiresIn: -1 }
  );
  assert.throws(() => verifyPreviewToken(expired), /jwt expired/);
});

test('env configuration rejects missing or reused PREVIEW_TOKEN_SECRET and supports PREVIEW_COOKIE_DOMAIN', async () => {
  const { execFileSync } = await import('node:child_process');
  const runCheck = (overrides) => execFileSync(
    process.execPath,
    ['-e', "import('./src/config/env.js').then(m => console.log(JSON.stringify({ ttl: m.env.previewTokenTtlSeconds, cookieDomain: m.env.previewCookieDomain })))"],
    {
      cwd: new URL('..', import.meta.url),
      env: { ...process.env, ...overrides },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );

  assert.throws(() => runCheck({ PREVIEW_TOKEN_SECRET: 'short' }));
  assert.throws(() => runCheck({ PREVIEW_TOKEN_SECRET: process.env.ACCESS_TOKEN_SECRET }));
  assert.throws(() => runCheck({ PREVIEW_TOKEN_TTL_SECONDS: '3600' }));

  const configured = JSON.parse(runCheck({
    PREVIEW_TOKEN_TTL_SECONDS: '120',
    PREVIEW_COOKIE_DOMAIN: '.example.com',
  }));
  assert.deepEqual(configured, { ttl: 120, cookieDomain: '.example.com' });
});

