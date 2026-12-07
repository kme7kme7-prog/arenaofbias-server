import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createPlatform } from '../server/app.mjs';
import { limits } from '../server/config.mjs';
import { verifiedUser } from './helpers/email.mjs';

const DAY = 86400e3;

async function withPlatform(run) {
  const root = mkdtempSync(join(tmpdir(), 'guided-user-profile-'));
  const dist = join(root, 'dist');
  mkdirSync(dist);
  writeFileSync(join(dist, 'data.json'), JSON.stringify({
    title: 'Test Gallery',
    models: [
      { id: 'ma', name: 'Model A', vendor: 'Lab A' },
      { id: 'gray-m', name: 'Gray Secret', vendor: 'Lab G' },
    ],
    tasks: [{ id: 'pack-task', title: 'Pack Task', results: [] }],
  }));
  const platform = createPlatform({
    config: {
      dist, dataDir: join(root, 'state'), contentTemplate: 'http://{token}.localhost',
      siteOrigins: [], admins: ['root'], cdn: [], capture: false, secureCookies: false, trustProxy: false,
    },
    limits,
  });
  const server = createServer(platform.handleSite).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const cookies = new Map();
  const users = {};

  async function call(who, method, path, body) {
    const headers = { origin: base, ...(who && cookies.has(who) ? { cookie: cookies.get(who) } : {}) };
    if (body !== undefined) headers['content-type'] = 'application/json';
    const response = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    if (who && response.headers.get('set-cookie')) cookies.set(who, response.headers.get('set-cookie').split(';')[0]);
    return { status: response.status, data: await response.json() };
  }

  const now = Date.now();
  function addWork(id, ownerKey, options = {}) {
    const {
      task = 'pack-task',
      status = 'verified',
      moderation = { status: 'approved' },
      showGallery = 1,
      showArena = 1,
      deletedAt = null,
      modelId = 'ma',
      createdAt = now - DAY,
    } = options;
    platform.db.prepare(`INSERT INTO works
      (id, task_id, owner_id, title, model_id, model_other, content_key, source_name, root, entry, file_count, bytes, digest, checks, trial,
      created_at, updated_at, status, moderation, show_gallery, show_arena, deleted_at, reviewed_gallery_at)
      VALUES (?, ?, ?, ?, ?, '', ?, 'test.html', '', 'index.html', 1, 100, ?, '[]', '{}', ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, task, users[ownerKey].id, `Work ${id}`, modelId, `key-${id}`, `digest-${id}`, createdAt, createdAt,
        status, JSON.stringify(moderation), showGallery, showArena, deletedAt, status === 'verified' ? createdAt : null);
  }
  function addQuestion(id, ownerKey, status = 'approved', tags = []) {
    platform.db.prepare(`INSERT INTO questions (id, owner_id, title, summary, prompt, tags, templates, created_at, moderation, category, domains)
      VALUES (?, ?, ?, 'Summary', 'Prompt text', ?, '["static"]', ?, ?, '静态网页', '["计算机技术"]')`)
      .run(id, users[ownerKey].id, `Question ${id}`, JSON.stringify(tags), now - DAY, JSON.stringify({ status, at: now - 1000 }));
  }

  try {
    for (const name of ['alice', 'bob', 'mod']) users[name] = await verifiedUser(platform.auth, name);
    users.root = platform.auth.createAdmin('root', 'correct horse');
    platform.db.prepare("UPDATE users SET role = 'moderator' WHERE id = ?").run(users.mod.id);
    platform.db.prepare("UPDATE users SET nickname = '爱丽丝' WHERE id = ?").run(users.alice.id);
    for (const name of ['alice', 'bob', 'mod', 'root']) {
      assert.equal((await call(name, 'POST', '/api/auth/login', { name, password: 'correct horse' })).status, 200);
    }
    await run({ ...platform, users, call, addWork, addQuestion });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await platform.close();
    rmSync(root, { recursive: true, force: true });
  }
}

test('guided catalog includes author.id while non-guided catalog stays unchanged', async () => withPlatform(async ({ users, call, addWork, addQuestion }) => {
  addQuestion('q-pub', 'alice', 'approved');
  addWork('w-pub', 'alice', { task: 'q-pub', status: 'verified' });

  const nonGuided = await call(null, 'GET', '/api/catalog');
  assert.equal(nonGuided.status, 200);
  const nonGuidedQ = nonGuided.data.questions.find((q) => q.id === 'q-pub');
  const nonGuidedW = nonGuided.data.works.find((w) => w.id === 'w-pub');
  assert.equal(Object.hasOwn(nonGuidedQ.author, 'id'), false);
  assert.equal(Object.hasOwn(nonGuidedW.author, 'id'), false);

  const guided = await call(null, 'GET', '/api/catalog?guided=1');
  assert.equal(guided.status, 200);
  const guidedQ = guided.data.questions.find((q) => q.id === 'q-pub');
  const guidedW = guided.data.works.find((w) => w.id === 'w-pub');
  assert.equal(guidedQ.author.id, users.alice.id);
  assert.equal(guidedW.author.id, users.alice.id);

  // Pack tasks have no owner_id and must not emit author.id
  const packQ = guided.data.questions.find((q) => q.id === 'pack-task');
  assert.equal(Object.hasOwn(packQ.author, 'id'), false);
}));

test('guided user profile enforces public, self, moderator, senior admin, and restricted-model boundaries', async () => withPlatform(async ({ db, users, call, addWork, addQuestion }) => {
  // Mark gray-m as restricted
  db.prepare('INSERT INTO restricted_models (model_key, label, created_by, created_at) VALUES (?, ?, ?, ?)').run('gray-m', 'Gray Secret', users.root.id, Date.now());
  // Alice has: 1 public question, 1 pending question, 1 rejected question
  addQuestion('q-approved', 'alice', 'approved');
  addQuestion('q-pending', 'alice', 'pending');
  addQuestion('q-rejected', 'alice', 'rejected');
  // Alice has: verified, human-approved unverified, auto-only unverified, questioned, hidden (show_gallery=0), rejected-content, deleted, and restricted work
  addWork('w-verified', 'alice', { status: 'verified', showGallery: 1 });
  addWork('w-unverified', 'alice', { status: 'unverified', moderation: { status: 'approved', source: 'human' }, showGallery: 1 });
  addWork('w-auto-unverified', 'alice', { status: 'unverified', moderation: { status: 'approved', source: 'auto' }, showGallery: 1 });
  addWork('w-questioned', 'alice', { status: 'questioned', showGallery: 1 });
  addWork('w-off', 'alice', { status: 'verified', showGallery: 0, showArena: 0 });
  addWork('w-rejected', 'alice', { status: 'unverified', moderation: { status: 'rejected', reason: 'bad' }, showGallery: 1 });
  addWork('w-deleted', 'alice', { status: 'verified', deletedAt: Date.now() });
  addWork('w-gray', 'alice', { status: 'verified', modelId: 'gray-m', showGallery: 1 });

  // 1. Anonymous visitor
  const anonOverview = await call(null, 'GET', `/api/guided/users/${users.alice.id}?view=overview`);
  assert.equal(anonOverview.status, 200);
  assert.equal(anonOverview.data.user.nickname, '爱丽丝');
  assert.equal(anonOverview.data.user.name, undefined, 'anonymous must not see login username');
  assert.equal(anonOverview.data.adminMember, undefined);
  assert.equal(anonOverview.data.counts.questions, 1);
  assert.equal(anonOverview.data.counts.works, 3, 'anonymous sees verified, unverified, questioned; hides off, rejected, deleted, gray');
  assert.ok(anonOverview.data.activity);
  assert.ok(anonOverview.data.receivedReactions);

  const anonWorks = await call(null, 'GET', `/api/guided/users/${users.alice.id}?view=works`);
  assert.deepEqual(anonWorks.data.works.map((w) => w.id).sort(), ['w-questioned', 'w-unverified', 'w-verified']);

  const anonQuestions = await call(null, 'GET', `/api/guided/users/${users.alice.id}?view=questions`);
  assert.deepEqual(anonQuestions.data.questions.map((q) => q.id), ['q-approved']);

  // 2. Self (Alice)
  const selfOverview = await call('alice', 'GET', `/api/guided/users/${users.alice.id}?view=overview`);
  assert.equal(selfOverview.status, 200);
  assert.equal(selfOverview.data.viewer.isSelf, true);
  assert.equal(selfOverview.data.user.name, 'alice');
  assert.equal(selfOverview.data.counts.questions, 3);
  assert.equal(selfOverview.data.counts.works, 6, 'self sees off, auto-unverified and rejected too, but still excludes deleted and restricted');

  const selfWorks = await call('alice', 'GET', `/api/guided/users/${users.alice.id}?view=works`);
  assert.deepEqual(selfWorks.data.works.map((w) => w.id).sort(), ['w-auto-unverified', 'w-off', 'w-questioned', 'w-rejected', 'w-unverified', 'w-verified']);

  // 3. Moderator (Lv2)
  const modOverview = await call('mod', 'GET', `/api/guided/users/${users.alice.id}?view=overview`);
  assert.equal(modOverview.status, 200);
  assert.equal(modOverview.data.viewer.canManageWorks, true);
  assert.equal(modOverview.data.viewer.canManageQuestions, false);
  assert.equal(modOverview.data.viewer.canManageRole, false);
  assert.equal(modOverview.data.adminMember, undefined);
  assert.equal(modOverview.data.counts.questions, 1, 'moderator does not see unapproved questions');
  assert.equal(modOverview.data.counts.works, 6, 'moderator sees non-restricted works including off/rejected');

  const modWorks = await call('mod', 'GET', `/api/guided/users/${users.alice.id}?view=works&filter=off`);
  assert.deepEqual(modWorks.data.works.map((w) => w.id), ['w-off']);
  assert.equal(modWorks.data.works[0].bucket, 'off');

  // 4. Senior Admin (Lv3)
  const rootOverview = await call('root', 'GET', `/api/guided/users/${users.alice.id}?view=overview`);
  assert.equal(rootOverview.status, 200);
  assert.equal(rootOverview.data.viewer.canManageQuestions, true);
  assert.equal(rootOverview.data.viewer.canManageRole, true);
  assert.equal(rootOverview.data.adminMember.name, 'alice');
  assert.equal(rootOverview.data.counts.questions, 3);
  assert.equal(rootOverview.data.counts.works, 7, 'senior sees restricted work too');

  const rootWorks = await call('root', 'GET', `/api/guided/users/${users.alice.id}?view=works&page=1&pageSize=2`);
  assert.equal(rootWorks.data.total, 7);
  assert.equal(rootWorks.data.works.length, 2);

  const rootQuestions = await call('root', 'GET', `/api/guided/users/${users.alice.id}?view=questions&filter=waiting`);
  assert.deepEqual(rootQuestions.data.questions.map((q) => q.id), ['q-pending']);

  // 5. Missing user returns 404
  const missing = await call(null, 'GET', '/api/guided/users/nonexistent123?view=overview');
  assert.equal(missing.status, 404);
}));
