import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { createPlatform } from '../server/app.mjs';
import { createCatalog } from '../server/catalog.mjs';
import { compress } from '../server/compress.mjs';
import { EMOJIS, limits } from '../server/config.mjs';
import { verifiedUser } from './helpers/email.mjs';

async function fixture(run, platformOptions = {}) {
  const root = mkdtempSync(join(tmpdir(), 'catalog-http-'));
  const dist = join(root, 'dist');
  mkdirSync(dist);
  const data = { title: 'Synthetic catalog', models: [{ id: 'model', name: 'Model', vendor: 'Test' }], tasks: [
    { id: 'one', title: 'One', summary: 'Summary', prompt: 'Prompt', category: '静态网页', templates: ['static'], domains: [],
      results: [{ id: 'pack', title: 'Pack work', model: 'model', scene: './' }] },
  ] };
  writeFileSync(join(dist, 'data.json'), JSON.stringify(data));
  writeFileSync(join(dist, 'index.html'), '<!doctype html><h1>Synthetic work</h1>');
  const origin = 'https://gallery.example.test';
  const platform = createPlatform({ config: { dist, dataDir: join(root, 'data'), contentTemplate: 'http://{token}.localhost',
    siteOrigins: [origin], admins: [], cdn: [], capture: false, secureCookies: false,
    moderation: { enabled: false }, readLimits: { api: 1000, catalog: 1000 } }, limits, ...platformOptions });
  const site = createServer(platform.handleSite).listen(0, '127.0.0.1');
  await new Promise(resolve => site.once('listening', resolve));
  const base = `http://127.0.0.1:${site.address().port}`;
  const member = await verifiedUser(platform.auth, 'member');
  const admin = platform.auth.createAdmin('root', 'correct horse');
  platform.auth.bindEmail(admin.id, 'root@example.test');
  const cookies = {};
  for (const [name, user] of Object.entries({ member, admin })) {
    platform.auth.startSession({ setHeader: (_name, value) => { cookies[name] = value.split(';')[0]; } }, user.id);
  }
  async function call(path, { who, method = 'GET', body, headers = {}, raw = false } = {}) {
    const response = await fetch(base + path, { method, headers: { origin, ...(who ? { cookie: cookies[who] } : {}),
      ...(body !== undefined ? { 'content-type': raw ? 'text/html' : 'application/json' } : {}), ...headers },
    body: body === undefined ? undefined : raw ? body : JSON.stringify(body) });
    const text = await response.text();
    return { status: response.status, headers: response.headers, text, data: text ? JSON.parse(text) : null };
  }
  try { await run({ platform, call, member, admin, dist, data, root, origin }); }
  finally {
    site.closeAllConnections();
    await new Promise(resolve => site.close(resolve));
    await platform.close();
    rmSync(root, { recursive: true, force: true });
  }
}

test('published boards follow local/external withdrawals and discard an in-flight old pool', async () => fixture(async ({ platform, call, admin, data, dist, root }) => {
  Object.assign(data.tasks[0].results[0], { generationMode: 'single-turn', humanIntervention: 'none' });
  data.models.push({ id: 'opponent', name: 'Opponent' });
  data.tasks[0].results.push({ ...data.tasks[0].results[0], id: 'peer', model: 'opponent' });
  writeFileSync(join(dist, 'data.json'), JSON.stringify(data));
  const identity = id => {
    const work = platform.library.work('one', id);
    return JSON.stringify({ ...work, digest: createCatalog(dist).snapshot().entryDigest(work) });
  };
  for (let i = 0; i < 21; i++) platform.db.prepare(`INSERT INTO votes
    (id,match_id,task_id,a_work,b_work,pair_key,choice,created_at,source,a_identity,b_identity,visitor_hash)
    VALUES (?,?, 'one','pack','peer','pack+peer','a',?,'arena',?,?,?)`)
    .run(`threshold-${i}`, `threshold-match-${i}`, i, identity('pack'), identity('peer'), `visitor-${i}`);
  const path = '/api/leaderboard?by=model';
  const first = (await call(path)).data;
  assert.equal(first.rows.find(row => row.model === 'model').works, 1);
  platform.library.setFaceSettings(admin, 'one', 'pack', { show_arena: false });
  assert.equal((await call(path)).data.rows.find(row => row.model === 'model').works, 0, 'local writes invalidate without waiting ten minutes');
  const external = new DatabaseSync(join(root, 'data/platform.db'));
  try { external.exec('UPDATE work_overrides SET show_arena = 1'); } finally { external.close(); }
  assert.equal((await call(path)).data.rows.find(row => row.model === 'model').works, 1);
  platform.arena.invalidate();
  const eligible = platform.library.eligible;
  let changed = false;
  platform.library.eligible = (...args) => {
    const pool = eligible.apply(platform.library, args);
    if (!changed) { changed = true; setImmediate(() => platform.library.setFaceSettings(admin, 'one', 'pack', { show_arena: false })); }
    return pool;
  };
  const results = await Promise.all([call(path), call(path)]);
  assert.ok(changed);
  assert.ok(results.every((result) => result.status === 200 && result.data.rows.find(row => row.model === 'model').works === 0));
}));

test('public catalog revalidates one anonymous snapshot without touching sessions or ranking', async () => fixture(async ({ platform, call, origin }) => {
  const first = await call('/api/catalog');
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('cache-control'), 'public, no-cache');
  assert.match(first.headers.get('server-timing'), /miss/);
  const sessions = platform.db.prepare('SELECT * FROM sessions ORDER BY token_hash').all();
  const allWorks = platform.library.allWorks;
  const leaderboard = platform.arena.leaderboard;
  const totals = platform.arena.totals;
  platform.library.allWorks = () => { throw new Error('warm catalog and session must not enumerate works'); };
  platform.arena.leaderboard = () => { throw new Error('catalog and session must not wait for ranking'); };
  platform.arena.totals = () => { throw new Error('catalog and session must not scan ballots'); };
  try {
    for (const who of [undefined, 'member', 'admin']) {
      const response = await call('/api/catalog', { who });
      assert.equal(response.text, first.text);
      assert.equal(response.headers.get('etag'), first.headers.get('etag'));
      assert.match(response.headers.get('server-timing'), /hit/);
      const revalidated = await call('/api/catalog', { who, headers: { 'if-none-match': `W/${first.headers.get('etag')}` } });
      assert.equal(revalidated.status, 304);
      assert.equal(revalidated.text, '');
    }
    assert.deepEqual(platform.db.prepare('SELECT * FROM sessions ORDER BY token_hash').all(), sessions);
    for (const who of [undefined, 'member', 'admin']) {
      const result = await call('/api/session', { who });
      assert.equal(result.status, 200);
      assert.equal(result.headers.get('cache-control'), 'no-store');
      assert.equal(Boolean(result.data.user), Boolean(who));
      assert.equal(Object.hasOwn(result.data, 'review'), false);
    }
    assert.equal((await call('/api/catalog', { headers: { 'if-none-match': first.headers.get('etag') } })).status, 304,
      'session last_seen writes do not invalidate the public snapshot');
    const head = await call('/api/catalog', { method: 'HEAD', headers: { 'accept-encoding': 'identity' } });
    assert.equal(head.status, 200);
    assert.equal(head.text, '');
    assert.equal(Number(head.headers.get('content-length')), Buffer.byteLength(first.text));
  } finally { platform.library.allWorks = allWorks; platform.arena.leaderboard = leaderboard; platform.arena.totals = totals; }
  for (const key of ['user', 'me', 'review', 'reactions', 'arena', 'totals']) assert.equal(Object.hasOwn(first.data, key), false);
  for (const item of [...first.data.works, ...first.data.questions]) assert.equal(Object.hasOwn(item, 'mine'), false);
  const preflight = await call('/api/catalog', { method: 'OPTIONS', headers: {
    'access-control-request-method': 'GET', 'access-control-request-headers': 'If-None-Match',
  } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), origin);
  assert.match(preflight.headers.get('access-control-allow-headers'), /If-None-Match/);
  assert.match(first.headers.get('access-control-expose-headers'), /ETag/);
  assert.equal((await call('/api/catalog?page=1')).status, 400);
}));

test('catalog immediately follows question/work visibility, moderation, profiles, external writes and package replacement', async () => fixture(async ({ platform, call, member, dist, data, root }) => {
  let current = await call('/api/catalog');
  async function changed(check) {
    const next = await call('/api/catalog', { headers: { 'if-none-match': current.headers.get('etag') } });
    assert.equal(next.status, 200);
    assert.notEqual(next.headers.get('etag'), current.headers.get('etag'));
    check(next.data);
    current = next;
  }
  const edited = await call('/api/admin/questions/one/meta', { who: 'admin', method: 'POST', body: { title: 'New title' } });
  assert.equal(edited.status, 200, edited.text);
  await changed(value => assert.equal(value.questions[0].title, 'New title'));
  const draft = await call('/api/drafts?task=one&name=work.html', { who: 'member', method: 'POST', raw: true,
    body: '<!doctype html><h1>Uploaded work</h1>' });
  assert.equal(draft.status, 200, draft.text);
  const before = (await call('/api/activity', { who: 'admin' })).data.review.unverified;
  await platform.featured.drain();
  const totals = platform.arena.totals();
  await totals;
  const submitted = await call('/api/works', { who: 'member', method: 'POST', body: {
    draftId: draft.data.draft.id, confirmed: true, title: 'Upload', modelId: 'model', effort: 'Default',
    providerId: 'official', harnessOther: 'Test', generationMode: 'single-turn', humanIntervention: 'none',
  } });
  assert.equal(submitted.status, 200, submitted.text);
  const id = submitted.data.work.id;
  assert.equal(platform.arena.totals(), totals, 'a private pending upload must not trigger another full ballot scan');
  const pending = await call('/api/activity', { who: 'admin' });
  assert.equal(pending.data.review.unverified, before + 1);
  assert.equal(pending.data.workAccess.some(item => item.id === id), false);
  assert.equal((await call('/api/session', { who: 'member' })).data.me.pending, 1);
  assert.equal((await call('/api/catalog', { headers: { 'if-none-match': current.headers.get('etag') } })).status, 304);
  assert.equal((await call('/api/works/one/' + id + '/review', { who: 'admin', method: 'POST', body: { status: 'verified' } })).status, 200);
  assert.notEqual(platform.arena.totals(), totals, 'verification must refresh ballot eligibility immediately');
  await changed(value => {
    const work = value.works.find(item => item.id === id);
    assert.ok(work);
    for (const key of ['mine', 'moderation', 'audience', 'arena', 'bytes', 'checks', 'trial', 'sourceName', 'root', 'entry', 'reviewer'])
      assert.equal(Object.hasOwn(work, key), false, key);
    assert.equal(work.files, 1);
  });
  const other = await verifiedUser(platform.auth, 'other');
  let cookie;
  platform.auth.startSession({ setHeader: (_name, value) => { cookie = value.split(';')[0]; } }, other.id);
  const activity = await call('/api/activity', { who: 'member' });
  assert.equal(activity.status, 200);
  assert.equal(activity.headers.get('cache-control'), 'no-store');
  assert.equal(activity.data.workAccess.find(item => item.id === id).mine, true);
  assert.equal(activity.data.workAccess.find(item => item.id === id).arena.state, 'in_pool');
  const peer = await call('/api/activity', { headers: { cookie } });
  assert.deepEqual(peer.data.workAccess.find(item => item.id === id), { task: 'one', id, mine: false });
  assert.equal(Object.hasOwn(activity.data, 'works'), false);
  assert.deepEqual((await call('/api/activity')).data.workAccess, [], 'anonymous activity does not repeat per-work access flags');
  const legacy = await call('/api/bootstrap', { who: 'member' });
  assert.equal(legacy.data.works.find(item => item.id === id).mine, true);
  assert.ok(legacy.data.works.find(item => item.id === id).checks);
  assert.ok(legacy.data.works.find(item => item.id === id).bytes > 0, 'the owner still sees the size');
  assert.ok((await call('/api/bootstrap', { who: 'admin' })).data.works.find(item => item.id === id).bytes > 0, 'staff still see the size');
  platform.db.prepare('UPDATE users SET nickname = ? WHERE id = ?').run('Display name', member.id);
  await changed(value => assert.equal(value.works.find(item => item.id === id).author.name, 'Display name'));
  const external = new DatabaseSync(join(root, 'data', 'platform.db'));
  try { external.prepare('UPDATE users SET nickname = ? WHERE id = ?').run('External name', member.id); }
  finally { external.close(); }
  await changed(value => assert.equal(value.works.find(item => item.id === id).author.name, 'External name'));
  assert.equal((await call(`/api/works/one/${id}/moderation`, { who: 'admin', method: 'POST',
    body: { status: 'rejected', reason: 'Synthetic rejection' } })).status, 200);
  await changed(value => assert.equal(value.works.some(item => item.id === id), false));
  assert.equal((await call('/api/questions/one/moderation', { who: 'admin', method: 'POST',
    body: { status: 'rejected', reason: 'Synthetic rejection' } })).status, 200);
  await changed(value => {
    assert.equal(value.questions.length, 0);
    assert.equal(value.works.length, 0);
  });
  data.tasks.push({ ...data.tasks[0], id: 'two', title: 'New packaged question', results: [] });
  writeFileSync(join(dist, 'data.json'), JSON.stringify(data));
  await changed(value => assert.equal(value.questions[0].id, 'two'));
}));

test('a moderation write during a shared cold catalog build is visible before responses leave', async () => fixture(async ({ platform, call, admin, dist, data }) => {
  data.tasks[0].results = Array.from({ length: 96 }, (_, i) => ({ ...data.tasks[0].results[0], id: `work-${i}` }));
  writeFileSync(join(dist, 'data.json'), JSON.stringify(data));
  await call('/api/session');
  await new Promise(resolve => setImmediate(resolve));
  const toPublic = platform.library.toPublic;
  let serialized = 0, changed = false;
  platform.library.toPublic = (...args) => {
    if (++serialized === 1) setImmediate(() => {
      platform.library.setFaceSettings(admin, 'one', 'work-0', { show_gallery: false });
      changed = true;
    });
    return toPublic.apply(platform.library, args);
  };
  try {
    const [a, b] = await Promise.all([call('/api/catalog'), call('/api/catalog', { who: 'admin' })]);
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    assert.equal(changed, true);
    assert.equal(a.data.works.length, 95);
    assert.equal(a.data.works.some(work => work.id === 'work-0'), false);
    assert.equal(a.text, b.text);
    assert.ok(serialized <= 192, `two catalog revisions and the moderation response share builds (${serialized} serialized)`);
    assert.equal((await call('/api/catalog', { headers: { 'if-none-match': a.headers.get('etag') } })).status, 304);
  } finally { platform.library.toPublic = toPublic; }
}));

test('activity shares public pools across viewers, keeps private fields separate and invalidates on moderation/external writes', async () => fixture(async ({ platform, call, admin, root, data, dist }) => {
  Object.assign(data.tasks[0].results[0], { generationMode: 'single-turn', humanIntervention: 'none' });
  writeFileSync(join(dist, 'data.json'), JSON.stringify(data));
  // Persist the featured refresh before counting pool builds; its asynchronous fit is independent.
  await call('/api/activity'); await platform.featured?.drain?.();
  const eligible = platform.library.eligible;
  let builds = 0;
  platform.library.eligible = (...args) => { builds++; return eligible.apply(platform.library, args); };
  try {
    const [anonymous, member, staff] = await Promise.all([call('/api/activity'), call('/api/activity', { who: 'member' }), call('/api/activity', { who: 'admin' })]);
    assert.equal(anonymous.data.arena.one.works, 1);
    assert.deepEqual(anonymous.data.arena, member.data.arena);
    assert.deepEqual(member.data.arena, staff.data.arena);
    assert.equal(Object.hasOwn(anonymous.data, 'arenaModels'), false);
    assert.equal(anonymous.data.review, null); assert.deepEqual(anonymous.data.workAccess, []);
    assert.ok(staff.data.review); assert.ok(staff.data.workAccess.length);
    const warmBuilds = builds;
    await call('/api/activity'); assert.equal(builds, warmBuilds, 'warm reads must not rebuild pools');
    platform.library.setFaceSettings(admin, 'one', 'pack', { show_arena: false });
    const hidden = await call('/api/activity'); assert.equal(hidden.data.arena.one.works, 0);
    assert.ok(builds > warmBuilds);
    const external = new DatabaseSync(join(root, 'data', 'platform.db'));
    try { external.exec('UPDATE work_overrides SET show_arena = 1'); } finally { external.close(); }
    assert.equal((await call('/api/activity')).data.arena.one.works, 1);
  } finally { platform.library.eligible = eligible; }
}));

test('activity rebuilds after withdrawal during an in-flight shared pool calculation', async () => fixture(async ({ platform, call, admin, data, dist }) => {
  Object.assign(data.tasks[0].results[0], { generationMode: 'single-turn', humanIntervention: 'none' });
  writeFileSync(join(dist, 'data.json'), JSON.stringify(data));
  const eligible = platform.library.eligible;
  let changed = false;
  platform.library.eligible = (...args) => {
    const pool = eligible.apply(platform.library, args);
    if (!changed) { changed = true; setImmediate(() => platform.library.setFaceSettings(admin, 'one', 'pack', { show_arena: false })); }
    return pool;
  };
  try {
    const results = await Promise.all([call('/api/activity'), call('/api/activity', { who: 'admin' })]);
    for (const result of results) { assert.equal(result.status, 200); assert.equal(result.data.arena.one.works, 0); }
  } finally { platform.library.eligible = eligible; }
}));

test('activity shares only public computations and drops them on the relevant writes', async () => fixture(async ({ platform, call, member, admin }) => {
  await call('/api/activity');
  await platform.featured.drain();
  const builds = { read: 0, reactionCounts: 0, memberAccessIndex: 0 };
  for (const [object, name] of [[platform.featured, 'read'], [platform.library, 'reactionCounts'], [platform.library, 'memberAccessIndex']]) {
    const original = object[name];
    object[name] = function (...args) { builds[name]++; return original.apply(this, args); };
  }
  platform.library.setFaceSettings(admin, 'one', 'pack', { show_gallery: true });
  const activity = async who => (await call('/api/activity', { who })).data;
  await Promise.all([activity(), activity('member'), activity('member')]);
  assert.deepEqual(builds, { read: 1, reactionCounts: 1, memberAccessIndex: 1 });
  platform.library.react(member, 'one', 'pack', EMOJIS[0]);
  const anon = await activity(), personal = await activity('member');
  assert.deepEqual(anon.reactions.mine, {});
  assert.equal(anon.reactions.counts['one/pack'][EMOJIS[0]], 1);
  assert.deepEqual(personal.reactions.mine['one/pack'], [EMOJIS[0]]);
  assert.deepEqual(builds, { read: 1, reactionCounts: 2, memberAccessIndex: 1 });
  platform.db.exec("UPDATE featured_refreshes SET day = day WHERE task_id = 'one'");
  await activity();
  assert.equal(builds.read, 2);
  platform.library.setFaceSettings(admin, 'one', 'pack', { show_gallery: false });
  const hidden = await activity('member');
  assert.deepEqual(hidden.reactions, { counts: {}, mine: {} });
  assert.deepEqual(hidden.workAccess, []);
  assert.equal(builds.memberAccessIndex, 2);
}));

test('activity shares one upload read for staff access and review counts', async () => fixture(async ({ platform, call }) => {
  await call('/api/activity'); await platform.featured.drain();
  const statements = Object.getPrototypeOf(platform.db.prepare('SELECT 1'));
  const all = statements.all;
  let uploadReads = 0;
  statements.all = function (...args) {
    if (/FROM works\s+LEFT JOIN users owner/.test(this.sourceSQL) && !this.sourceSQL.includes('works.task_id = ?')) uploadReads++;
    return Reflect.apply(all, this, args);
  };
  try {
    const response = await call('/api/activity', { who: 'admin' });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.ok(response.data.review);
    assert.equal(response.data.workAccess.length, 1);
    assert.equal(uploadReads, 1, 'access and staff review should share the same fresh upload rows');
  } finally { statements.all = all; }
}));

test('reaction reads check each work once across emojis and personal reactions and observe withdrawals', async () => fixture(async ({ platform, call, admin, member }) => {
  const draft = await call('/api/drafts?task=one&name=work.html', { who: 'member', method: 'POST', raw: true,
    body: '<!doctype html><h1>Reaction work</h1>' });
  const submitted = await call('/api/works', { who: 'member', method: 'POST', body: {
    draftId: draft.data.draft.id, confirmed: true, title: 'Reaction work', modelId: 'model', effort: 'Default',
    providerId: 'official', harnessOther: 'Test', generationMode: 'single-turn', humanIntervention: 'none',
  } });
  assert.equal(submitted.status, 200, submitted.text);
  const id = submitted.data.work.id;
  platform.library.review(admin, 'one', id, { status: 'verified', show_gallery: true });
  platform.library.reviewContent(admin, 'one', id, { status: 'approved' });
  for (const emoji of EMOJIS) platform.library.react(member, 'one', id, emoji);
  const statements = Object.getPrototypeOf(platform.db.prepare('SELECT 1'));
  const get = statements.get;
  let workReads = 0;
  statements.get = function (...args) {
    if (/FROM works\s+LEFT JOIN users owner/.test(this.sourceSQL)) workReads++;
    return Reflect.apply(get, this, args);
  };
  try {
    const summary = platform.library.reactionSummary(member);
    assert.deepEqual(summary.counts[`one/${id}`], Object.fromEntries(EMOJIS.map(emoji => [emoji, 1])));
    assert.deepEqual(new Set(summary.mine[`one/${id}`]), new Set(EMOJIS));
    assert.equal(workReads, 1, 'all emoji rows and the user list share one visibility check');
    platform.library.setFaceSettings(admin, 'one', id, { show_gallery: false });
    assert.deepEqual(platform.library.reactionSummary(member), { counts: {}, mine: {} });
    platform.library.setFaceSettings(admin, 'one', id, { show_gallery: true });
    assert.ok(platform.library.reactionSummary(null).counts[`one/${id}`]);
    platform.library.reviewContent(admin, 'one', id, { status: 'rejected', reason: 'Withdraw reaction work' });
    assert.deepEqual(platform.library.reactionSummary(member), { counts: {}, mine: {} });
  } finally { statements.get = get; }
}));

test('review reads repeated-task works without repeating question queries per work', async () => fixture(async ({ platform, call, data, dist, admin }) => {
  data.tasks[0].results = Array.from({ length: 100 }, (_, i) => ({ ...data.tasks[0].results[0], id: `pack-${i}` }));
  writeFileSync(join(dist, 'data.json'), JSON.stringify(data));
  const expected = platform.library.allWorks().map(work => platform.library.adminWork(work, admin));
  const statements = Object.getPrototypeOf(platform.db.prepare('SELECT 1'));
  const get = statements.get;
  let questionReads = 0;
  statements.get = function (...args) {
    if (/FROM (?:questions|question_overrides)\b/.test(this.sourceSQL)) questionReads++;
    return Reflect.apply(get, this, args);
  };
  try {
    const response = await call('/api/review', { who: 'admin' });
    assert.equal(response.status, 200);
    assert.deepEqual(response.data.works, expected, 'the complete work DTOs and order stay unchanged');
    assert.deepEqual(response.data.audit, platform.library.auditLog());
    assert.equal(response.data.questions.length, 1);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.ok(questionReads <= 8, `100 works of one task performed ${questionReads} question reads`);
  } finally { statements.get = get; }
}));

test('review reads keep staff boundaries and observe decisions and removals on the next request', async () => fixture(async ({ platform, call, member, admin }) => {
  assert.equal((await call('/api/review')).status, 401);
  assert.equal((await call('/api/review', { who: 'member' })).status, 403);
  const question = await call('/api/questions', { who: 'member', method: 'POST', body: {
    title: 'Pending question', summary: 'Private until approved', prompt: 'Build a page', category: '静态网页', templates: ['static'], tags: [],
  } });
  assert.equal(question.status, 200, question.text);
  const draft = await call('/api/drafts?task=one&name=work.html', { who: 'member', method: 'POST', raw: true,
    body: '<!doctype html><title>Upload</title><h1>Pending work</h1>' });
  assert.equal(draft.status, 200, draft.text);
  const submitted = await call('/api/works', { who: 'member', method: 'POST', body: {
    draftId: draft.data.draft.id, confirmed: true, title: 'Pending upload', modelId: 'model', effort: 'Default',
    providerId: 'official', harnessOther: 'Test', generationMode: 'single-turn', humanIntervention: 'none',
  } });
  assert.equal(submitted.status, 200, submitted.text);
  const id = submitted.data.work.id;
  const first = (await call('/api/review', { who: 'admin' })).data;
  assert.equal(first.works.find(work => work.id === id).status, 'unverified');
  assert.ok(first.questions.some(item => item.id === question.data.question.id));
  const publicBefore = (await call('/api/catalog')).data;
  assert.ok(!publicBefore.works.some(work => work.id === id));
  assert.ok(!publicBefore.questions.some(item => item.id === question.data.question.id));

  platform.auth.promote(member.name, 'moderator');
  const moderator = await call('/api/review', { who: 'member' });
  assert.equal(moderator.status, 200);
  assert.deepEqual(moderator.data.questions, []);
  assert.equal(moderator.data.works.find(work => work.id === id).mine, true);

  const decided = await call(`/api/works/one/${id}/review`, { who: 'admin', method: 'POST', body: { status: 'verified' } });
  assert.equal(decided.status, 200, decided.text);
  const after = (await call('/api/review', { who: 'admin' })).data.works.find(work => work.id === id);
  assert.equal(after.status, 'verified');
  assert.ok(after.reviewed.gallery);
  assert.equal(after.mine, false);
  assert.deepEqual(after, platform.library.adminWork(platform.library.work('one', id), admin));

  const removed = await call(`/api/works/one/${id}`, { who: 'admin', method: 'DELETE' });
  assert.equal(removed.status, 200, removed.text);
  assert.ok(!(await call('/api/review', { who: 'admin' })).data.works.some(work => work.id === id));
  platform.auth.promote(member.name, 1);
  assert.equal((await call('/api/review', { who: 'member' })).status, 403, 'revoking staff access applies to the existing session');
}));

test('legacy catalog/bootstrap/work lists never read metrics; the separate endpoint bulk-reads and revalidates', async () => fixture(async ({platform,call}) => {
  const snapshot=platform.library.metricsSnapshot;
  let builds=0;
  platform.library.metricsSnapshot=()=>{builds++;return snapshot();};
  for(const path of ['/api/catalog','/api/bootstrap','/api/show1/works']) {
    assert.equal((await call(path)).status,200);
    assert.equal(builds,0,path);
  }
  platform.db.prepare("INSERT INTO work_usage(task_id,work_id,input,source,created_at,updated_at) VALUES ('one','pack',1,'api',1,1)").run();
  const first=await call('/api/works/metrics');
  assert.equal(first.data.usage.one.pack.input,1);assert.equal(builds,1);
  assert.equal(first.headers.get('cache-control'),'public, no-cache');
  const cached=await call('/api/works/metrics',{headers:{'if-none-match':first.headers.get('etag')}});
  assert.equal(cached.status,304);assert.equal(builds,1);
  // A metric change while the snapshot is yielded must rebuild maps before publishing.
  let changed=false;
  platform.library.metricsSnapshot=()=>{
    builds++;const read=snapshot();
    if(!changed){changed=true;setImmediate(()=>platform.db.exec("UPDATE work_usage SET input=3 WHERE task_id='one' AND work_id='pack'"));}
    return read;
  };
  platform.db.exec("UPDATE work_usage SET input=2 WHERE task_id='one' AND work_id='pack'");
  const before=builds;
  const latest=await call('/api/works/metrics');
  assert.equal(latest.data.usage.one.pack.input,3);
  assert.ok(builds-before>=2,'strict display revision retries with a fresh snapshot');
  assert.notEqual(latest.headers.get('etag'),first.headers.get('etag'));
  platform.library.setFaceSettings(platform.auth.byId(platform.db.prepare("SELECT id FROM users WHERE name='root'").get().id),'one','pack',{show_gallery:false});
  assert.deepEqual((await call('/api/works/metrics')).data,{usage:{},artifact:{}});
}));


test('restricted metrics stay in the senior cache and cannot escape after demotion or logout during compression', async () => {
  for(const action of ['demote','logout']) {
    let enter,release,hold=false;
    const entered=new Promise(resolve=>{enter=resolve;}), paused=new Promise(resolve=>{release=resolve;});
    await fixture(async ({platform,call,data,dist,admin})=>{
      data.tasks[0].results=Array.from({length:30},(_,i)=>({...data.tasks[0].results[0],id:`restricted-${i}`}));
      writeFileSync(join(dist,'data.json'),JSON.stringify(data));
      for(let i=0;i<30;i++)platform.db.prepare("INSERT INTO work_artifacts(task_id,work_id,artifact,updated_at) VALUES ('one',?,?,1)")
        .run(`restricted-${i}`,JSON.stringify({files:1,lines:1,bytes:6,chars:2}));
      platform.library.restricted.add('model','Synthetic restricted','root');
      const publicResult=await call('/api/works/metrics');
      assert.deepEqual(publicResult.data,{usage:{},artifact:{}});
      hold=true;
      const pending=call('/api/works/metrics',{who:'admin',headers:{'accept-encoding':'gzip'}});
      await entered;
      if(action==='demote')platform.db.prepare("UPDATE users SET role='user' WHERE id=?").run(admin.id);
      else platform.db.prepare('DELETE FROM sessions WHERE user_id=?').run(admin.id);
      release();
      const denied=await pending;
      assert.equal(denied.status,action==='demote'?403:401);
      assert.equal(denied.text.includes('restricted-'),false);
    },{compressBody:async(body,encoding)=>{if(hold){hold=false;enter();await paused;}return compress(body,encoding);}});
  }
});
