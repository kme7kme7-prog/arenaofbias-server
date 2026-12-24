import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir as osTmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';
import test from 'node:test';
import { createPlatform } from '../server/app.mjs';
import { planDigest } from '../server/batch-plan.mjs';
import { batchConfig, limits } from '../server/config.mjs';
import { inspectUpload } from '../server/inspect.mjs';
import { isBlockedAddress, resolvePublic } from '../server/egress.mjs';

// macOS puts tmpdir behind a symlink (/var -> /private/var); the batch tool only accepts real paths.
const tmpdir = () => realpathSync(osTmpdir());

const html = '<!doctype html><html><head><title>台灯</title></head><body><h1>台灯</h1></body></html>';

function sha(value) {
  return createHash('sha256').update(value).digest('hex');
}

function planFor(batch, body, extra = {}) {
  const bytes = Buffer.from(body);
  const plan = {
    batch,
    clientName: 'aob-batch',
    works: [{
      key: 'lamp-01', task: 'one', title: '台灯', modelId: 'ma', effort: 'High', providerId: 'official',
      harnessOther: 'local', generationMode: 'single-turn', humanIntervention: 'none',
      compressedBytes: bytes.length,
      files: [{ path: 'index.html', size: bytes.length, sha256: sha(bytes) }],
      autoVerify: false, publish: true, show_gallery: true, pipeline: 'staff', role: 'admin',
      ...extra,
    }],
  };
  const packed = planDigest(plan);
  return { plan: packed.plan, digest: packed.digest, body: bytes };
}

function zip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const data = Buffer.from(entry.data ?? '');
    const method = entry.method ?? 0;
    const payload = method === 8 ? deflateRawSync(data) : data;
    const sum = entry.crc ?? (crc32(data) >>> 0);
    const local = Buffer.alloc(30 + name.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(sum, 14);
    local.writeUInt32LE(entry.packedSize ?? payload.length, 18);
    local.writeUInt32LE(entry.rawSize ?? data.length, 22);
    local.writeUInt16LE(name.length, 26);
    name.copy(local, 30);
    const central = Buffer.alloc(46 + name.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(entry.madeBy ?? 0x0314, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(sum, 16);
    central.writeUInt32LE(entry.packedSize ?? payload.length, 20);
    central.writeUInt32LE(entry.rawSize ?? data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(entry.external ?? 0x81a40000, 38);
    central.writeUInt32LE(offset, 42);
    name.copy(central, 46);
    locals.push(local, payload);
    centrals.push(central);
    offset += local.length + payload.length;
  }
  const central = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(central.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, central, eocd]);
}

async function withPlatform(run, batch = {}) {
  const root = mkdtempSync(join(tmpdir(), 'batch-upload-'));
  const dist = join(root, 'dist');
  mkdirSync(join(dist, 'results', 'one', 'a'), { recursive: true });
  writeFileSync(join(dist, 'results', 'one', 'a', 'index.html'), html);
  writeFileSync(join(dist, 'data.json'), JSON.stringify({ schemaVersion: 1, title: '测试', models: [
    { id: 'ma', name: '模型甲', vendor: '甲' },
  ], tasks: [
    { id: 'one', title: '测试题', category: '建模', domains: ['物理'], prompt: '题', templates: ['static'], results: [
      { id: 'a', title: '精选', model: 'ma', scene: 'results/one/a/' },
    ] },
    { id: 'two', title: '第二题', category: '建模', domains: ['物理'], prompt: '题二', templates: ['static'], results: [] },
    { id: 'textone', title: '文本题', category: '文学', domains: ['文学艺术'], prompt: '写一段', templates: ['text'], results: [] },
  ] }));
  const platform = createPlatform({ config: { dist, dataDir: join(root, 'state'), admin: join(process.cwd(), 'admin'),
    contentTemplate: 'http://{token}.localhost', siteOrigins: [], admins: ['root'], cdn: [], capture: false,
    secureCookies: false, trustProxy: false, moderation: { enabled: false },
    batch: { enabled: true, diskFloorBytes: 0, diskFloorRatio: 0, inodeFloor: 0, screenshotReserve: 1024,
      worksPerWindow: 30, moderationQueueMax: 64, captureQueueMax: 32, ...batch } }, limits });
  const server = createServer(platform.handleSite);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const cookies = new Map();
  async function call(who, method, path, { json, raw, headers = {} } = {}) {
    const requestHeaders = { ...headers };
    if (method !== 'GET' && method !== 'HEAD') requestHeaders.origin = base;
    if (who && cookies.get(who)) requestHeaders.cookie = cookies.get(who);
    let body;
    if (json !== undefined) {
      body = JSON.stringify(json);
      requestHeaders['content-type'] = 'application/json';
    } else if (raw !== undefined) body = raw;
    const response = await fetch(base + path, { method, headers: requestHeaders, body });
    const cookie = response.headers.get('set-cookie');
    if (who && cookie) cookies.set(who, cookie.split(';')[0]);
    const text = await response.text();
    let data = {};
    try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
    return { status: response.status, data, retryAfter: response.headers.get('retry-after') };
  }
  try {
    platform.auth.createAdmin('root', 'correct horse');
    const senior = platform.db.prepare("SELECT * FROM users WHERE name = 'root'").get();
    platform.auth.bindEmail(senior.id, 'root@example.test');
    const staff = await platform.auth.register('mod', 'correct horse');
    platform.auth.bindEmail(staff.id, 'mod@example.test');
    platform.auth.setRole(senior, staff.id, 'moderator');
    const other = await platform.auth.register('other', 'correct horse');
    platform.auth.bindEmail(other.id, 'other@example.test');
    platform.auth.setRole(senior, other.id, 'moderator');
    assert.equal((await call('root', 'POST', '/api/auth/login', { json: { name: 'root', password: 'correct horse' } })).status, 200);
    assert.equal((await call('mod', 'POST', '/api/auth/login', { json: { name: 'mod', password: 'correct horse' } })).status, 200);
    assert.equal((await call('other', 'POST', '/api/auth/login', { json: { name: 'other', password: 'correct horse' } })).status, 200);
    await run({ platform, call, base, root, staffId: staff.id });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await platform.close();
    rmSync(root, { recursive: true, force: true });
  }
}

async function grantFor(call, batch, body = html) {
  const packed = planFor(batch, body);
  const registered = await call(null, 'POST', '/api/batch/device', { json: { ...packed.plan, payloadDigest: packed.digest } });
  assert.equal(registered.status, 200, JSON.stringify(registered.data));
  assert.equal(registered.data.payloadDigest, packed.digest);
  const viewed = await call('mod', 'GET', `/api/batch/device/${registered.data.user_code}`);
  assert.equal(viewed.status, 200);
  assert.equal(viewed.data.payloadDigest, packed.digest);
  assert.equal(viewed.data.works[0].files[0].sha256, packed.plan.works[0].files[0].sha256);
  const approved = await call('mod', 'POST', `/api/batch/${batch}/approve`, { json: { userCode: registered.data.user_code, payloadDigest: viewed.data.payloadDigest } });
  assert.equal(approved.status, 200, JSON.stringify(approved.data));
  const polled = await call(null, 'POST', '/api/batch/device/poll', { json: { device_code: registered.data.device_code } });
  assert.equal(polled.status, 200, JSON.stringify(polled.data));
  assert.equal(polled.data.tokenType, 'batch-grant');
  assert.match(polled.data.token, /^aobb_/);
  return { ...packed, token: polled.data.token, device: registered.data.device_code };
}

async function keyFor(call, who, label = 'test') {
  const created = await call(who, 'POST', '/api/batch/keys', { json: { label } });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  assert.equal(created.data.tokenType, 'batch-key');
  assert.match(created.data.token, /^aobk_/);
  return created.data;
}

test('batch grant stays unverified while the cookie path still auto-verifies', async () => {
  await withPlatform(async ({ platform, call }) => {
    let queued = 0;
    let captured = 0;
    const enqueue = platform.moderator.enqueue.bind(platform.moderator);
    const shoot = platform.capturer.enqueue.bind(platform.capturer);
    platform.moderator.enqueue = (work) => { queued += 1; assert.equal(work.moderation.status, 'pending'); return enqueue(work); };
    platform.capturer.enqueue = (work) => { captured += 1; return shoot(work); };
    const granted = await grantFor(call, 'lamp01');
    const logs = [];
    const methods = ['log', 'info', 'warn', 'error', 'debug'];
    const previous = Object.fromEntries(methods.map((method) => [method, console[method]]));
    for (const method of methods) console[method] = (...args) => logs.push(args.map((item) => String(item)).join(' '));
    let uploaded;
    try {
      uploaded = await call(null, 'PUT', '/api/batch/lamp01/works/lamp-01', {
        raw: granted.body,
        headers: { authorization: `Bearer ${granted.token}`, 'idempotency-key': 'lamp-01' },
      });
    } finally {
      for (const method of methods) console[method] = previous[method];
    }
    assert.equal(uploaded.status, 201, JSON.stringify(uploaded.data));
    assert.equal(uploaded.data.status, 'unverified');
    assert.equal(uploaded.data.moderation, 'pending');
    const row = platform.db.prepare('SELECT status, moderation, show_gallery, show_arena, show_entertainment, author_role FROM works WHERE id = ?').get(uploaded.data.workId);
    assert.equal(row.status, 'unverified');
    assert.equal(JSON.parse(row.moderation).status, 'pending');
    assert.equal(JSON.parse(row.moderation).source, undefined);
    assert.equal(row.show_gallery, 0);
    assert.equal(row.show_arena, 0);
    assert.equal(row.show_entertainment, 0);
    assert.equal(row.author_role, 'moderator');
    assert.equal(queued, 1);
    assert.equal(captured, 0);
    const replay = await call(null, 'PUT', '/api/batch/lamp01/works/lamp-01', {
      raw: granted.body, headers: { authorization: `Bearer ${granted.token}`, 'idempotency-key': 'lamp-01' },
    });
    assert.equal(replay.status, 200);
    assert.equal(replay.data.workId, uploaded.data.workId);
    assert.equal(platform.db.prepare('SELECT COUNT(*) AS n FROM works WHERE deleted_at IS NULL').get().n, 1);
    const changed = Buffer.from(html.replace('台灯', '灯台'));
    assert.equal(changed.length, granted.body.length);
    const mismatch = await call(null, 'PUT', '/api/batch/lamp01/works/lamp-01', {
      raw: changed, headers: { authorization: `Bearer ${granted.token}`, 'idempotency-key': 'lamp-01' },
    });
    assert.equal(mismatch.status, 409);
    assert.equal(mismatch.data.code, 'digest_mismatch');
    assert.equal(platform.db.prepare('SELECT COUNT(*) AS n FROM works').get().n, 1);
    const listed = await call(null, 'GET', '/api/bootstrap');
    assert.equal(listed.status, 200);
    assert.equal((listed.data.works ?? []).some((work) => work.id === uploaded.data.workId), false);
    const draft = await call('mod', 'POST', '/api/drafts?task=one&name=staff.html', { raw: Buffer.from(html) });
    const submitted = await call('mod', 'POST', '/api/works', { json: { draftId: draft.data.draft.id, confirmed: true, modelId: 'ma', effort: 'High', providerId: 'official' } });
    assert.equal(submitted.status, 200, JSON.stringify(submitted.data));
    assert.equal(submitted.data.work.status, 'verified');
    assert.equal(submitted.data.work.moderation.status, 'approved');
    const audit = platform.db.prepare('SELECT detail, action FROM audit').all().map((row) => `${row.action} ${row.detail}`).join('\n');
    assert.equal(audit.includes(granted.token), false);
    assert.equal(audit.includes(granted.device), false);
    assert.equal(logs.join('\n').includes(granted.token), false);
    assert.equal(logs.join('\n').includes(granted.device), false);
    assert.equal(platform.db.prepare("SELECT COUNT(*) AS n FROM audit WHERE work_id = ? AND action = 'verified'").get(uploaded.data.workId).n, 0);
  });
});

test('batch grant rejects scope changes, mixing, other users, and a changed role', async () => {
  await withPlatform(async ({ platform, call, staffId }) => {
    const granted = await grantFor(call, 'lamp02');
    const auth = { authorization: `Bearer ${granted.token}` };
    const denied = [
      ['POST', '/api/works/one/nope/review', { json: { status: 'verified' } }],
      ['POST', '/api/works/one/nope/moderation', { json: { status: 'approved' } }],
      ['POST', '/api/admin/works/upload?task=one&name=x.html', { raw: granted.body }],
      ['POST', '/api/admin/inbox?name=x.html', { raw: granted.body }],
      ['POST', `/api/admin/users/${staffId}/role`, { json: { role: 'admin' } }],
      ['POST', '/api/drafts?task=one&name=x.html', { raw: granted.body }],
      ['GET', '/api/dots/moderation/works'],
    ];
    for (const [method, path, options] of denied) {
      const response = await call(null, method, path, { ...options, headers: auth });
      assert.equal(response.status, 403, `${method} ${path} ${JSON.stringify(response.data)}`);
    }
    const mixed = await call('mod', 'PUT', '/api/batch/lamp02/works/lamp-01', {
      raw: granted.body, headers: { ...auth, 'idempotency-key': 'lamp-01' },
    });
    assert.equal(mixed.status, 403);
    assert.equal(mixed.data.code, 'batch_forbidden');
    const other = await call('other', 'GET', '/api/batch/lamp02');
    assert.equal(other.status, 404);
    assert.equal(JSON.stringify(other.data).includes('台灯'), false);
    const otherCancel = await call('other', 'POST', '/api/batch/lamp02/cancel', { json: {} });
    assert.equal(otherCancel.status, 404);
    assert.equal(JSON.stringify(otherCancel.data).includes('台灯'), false);
    const wrongTask = await call(null, 'PUT', '/api/batch/lamp02/works/lamp-01?task=two', {
      raw: granted.body, headers: { ...auth, 'idempotency-key': 'lamp-01' },
    });
    assert.equal(wrongTask.status, 403, JSON.stringify(wrongTask.data));
    // Senior admins may approve too now, but this batch was already confirmed and consumed.
    const senior = await call('root', 'POST', '/api/batch/lamp02/approve', { json: { userCode: 'AAAAAAAAAA', payloadDigest: granted.digest } });
    assert.equal(senior.status, 404);
    const uploaded = await call(null, 'PUT', '/api/batch/lamp02/works/lamp-01', {
      raw: granted.body, headers: { ...auth, 'idempotency-key': 'lamp-01' },
    });
    assert.equal(uploaded.status, 201, JSON.stringify(uploaded.data));
    const id = uploaded.data.workId;
    platform.auth.setRole(platform.db.prepare("SELECT * FROM users WHERE name = 'root'").get(), staffId, 'user');
    const downgraded = await call(null, 'PUT', '/api/batch/lamp02/works/lamp-01', {
      raw: granted.body, headers: { ...auth, 'idempotency-key': 'lamp-01' },
    });
    assert.equal(downgraded.status, 403);
    assert.equal(platform.db.prepare('SELECT status FROM works WHERE id = ?').get(id).status, 'unverified');
    platform.auth.setRole(platform.db.prepare("SELECT * FROM users WHERE name = 'root'").get(), staffId, 'moderator');
    const revived = await call(null, 'PUT', '/api/batch/lamp02/works/lamp-01', {
      raw: granted.body, headers: { ...auth, 'idempotency-key': 'lamp-01' },
    });
    assert.equal(revived.status, 403);
    assert.equal(platform.db.prepare('SELECT COUNT(*) AS n FROM works').get().n, 1);
  });
});

test('mid-upload role downgrade, revoke, and expiry leave no work row', async () => {
  const phases = [
    (platform, staffId) => platform.auth.setRole(platform.db.prepare("SELECT * FROM users WHERE name = 'root'").get(), staffId, 'user'),
    (platform) => platform.db.prepare('UPDATE batch_grants SET revoked_at = 1').run(),
    (platform) => platform.db.prepare('UPDATE batch_grants SET expires_at = 1').run(),
  ];
  for (const [index, phase] of phases.entries()) {
    let platformRef;
    let staffRef;
    let action = async () => {};
    await withPlatform(async ({ platform, call, staffId }) => {
      platformRef = platform;
      staffRef = staffId;
      action = async () => phase(platformRef, staffRef);
      const granted = await grantFor(call, `lamp3${index}`);
      const before = platform.db.prepare('SELECT COUNT(*) AS n FROM works').get().n;
      const response = await call(null, 'PUT', `/api/batch/lamp3${index}/works/lamp-01`, {
        raw: granted.body,
        headers: { authorization: `Bearer ${granted.token}`, 'idempotency-key': 'lamp-01' },
      });
      assert.equal(response.status, 403, JSON.stringify(response.data));
      assert.equal(platform.db.prepare('SELECT COUNT(*) AS n FROM works').get().n, before);
      assert.equal(platform.db.prepare("SELECT COUNT(*) AS n FROM batch_reservations WHERE state = 'held'").get().n, 0);
    }, { beforeCommit: () => action() });
  }
});

test('disk reservation still rejects; queue pressure no longer rejects before accept', async () => {
  await withPlatform(async ({ platform, call }) => {
    const granted = await grantFor(call, 'lampdisk');
    platform.db.prepare(`INSERT INTO batch_reservations (
      id, user_id, batch_id, work_key, compressed_bytes, expanded_bytes, staging_bytes, screenshot_bytes, inodes, state, created_at)
      VALUES ('held-other', 'someone', 'other', 'x', 4500, 0, 0, 0, 0, 'held', 1)`).run();
    const response = await call(null, 'PUT', '/api/batch/lampdisk/works/lamp-01', {
      raw: granted.body, headers: { authorization: `Bearer ${granted.token}`, 'idempotency-key': 'lamp-01' },
    });
    assert.equal(response.status, 507, JSON.stringify(response.data));
    assert.equal(response.data.code, 'insufficient_storage');
    assert.equal(platform.db.prepare('SELECT COUNT(*) AS n FROM works').get().n, 0);
    platform.db.prepare("UPDATE batch_reservations SET state = 'released' WHERE id = 'held-other'").run();
    const ok = await call(null, 'PUT', '/api/batch/lampdisk/works/lamp-01', {
      raw: granted.body, headers: { authorization: `Bearer ${granted.token}`, 'idempotency-key': 'lamp-01' },
    });
    assert.equal(ok.status, 201, JSON.stringify(ok.data));
  }, { statfs: () => ({ bytes: 5000, capacity: 100000, inodes: 1000 }) });

  await withPlatform(async ({ platform, call }) => {
    let queued = 0;
    const enqueue = platform.moderator.enqueue.bind(platform.moderator);
    platform.moderator.enqueue = (work) => { queued += 1; return enqueue(work); };
    Object.defineProperty(platform.moderator, 'depth', { configurable: true, get: () => 999 });
    Object.defineProperty(platform.capturer, 'depth', { configurable: true, get: () => 999 });
    const granted = await grantFor(call, 'lampqueue');
    const response = await call(null, 'PUT', '/api/batch/lampqueue/works/lamp-01', {
      raw: granted.body, headers: { authorization: `Bearer ${granted.token}`, 'idempotency-key': 'lamp-01' },
    });
    assert.equal(response.status, 201, JSON.stringify(response.data));
    assert.equal(response.data.status, 'unverified');
    assert.equal(response.data.moderation, 'pending');
    const row = platform.db.prepare('SELECT status, moderation, show_gallery, show_arena, show_entertainment FROM works WHERE id = ?').get(response.data.workId);
    assert.equal(row.status, 'unverified');
    assert.equal(JSON.parse(row.moderation).status, 'pending');
    assert.equal(row.show_gallery, 0);
    assert.equal(row.show_arena, 0);
    assert.equal(row.show_entertainment, 0);
    assert.equal(queued, 1);
  }, { moderationQueueMax: 0, captureQueueMax: 0 });
});

test('batch upload still accepts when only the capture queue reports full', async () => {
  await withPlatform(async ({ platform, call }) => {
    let queued = 0;
    const enqueue = platform.moderator.enqueue.bind(platform.moderator);
    platform.moderator.enqueue = (work) => { queued += 1; return enqueue(work); };
    Object.defineProperty(platform.capturer, 'depth', { configurable: true, get: () => 999 });
    const granted = await grantFor(call, 'lampcap');
    const response = await call(null, 'PUT', '/api/batch/lampcap/works/lamp-01', {
      raw: granted.body, headers: { authorization: `Bearer ${granted.token}`, 'idempotency-key': 'lamp-01' },
    });
    assert.equal(response.status, 201, JSON.stringify(response.data));
    assert.equal(response.data.status, 'unverified');
    assert.equal(response.data.moderation, 'pending');
    const row = platform.db.prepare('SELECT status, moderation, show_gallery, show_arena, show_entertainment FROM works WHERE id = ?').get(response.data.workId);
    assert.equal(row.status, 'unverified');
    assert.equal(JSON.parse(row.moderation).status, 'pending');
    assert.equal(row.show_gallery, 0);
    assert.equal(row.show_arena, 0);
    assert.equal(row.show_entertainment, 0);
    assert.equal(queued, 1);
  }, { captureQueueMax: 0 });
});

test('unsafe packages are rejected and cancel removes only uncommitted staging', async () => {
  const limitsForInspect = { ...limits, inflateBudgetMs: 50 };
  assert.throws(() => inspectUpload(zip([{ name: '../secret.html', data: html }]), 'bad.zip', { limits, cdn: [], policy: 'batch' }), /不安全/);
  assert.throws(() => inspectUpload(zip([{ name: 'link.html', data: html, external: 0xa0000000, madeBy: 0 }]), 'link.zip', { limits, cdn: [], policy: 'batch' }), /符号链接/);
  const bomb = zip([{ name: 'index.html', data: html, method: 8, rawSize: 5 * 1024 * 1024, packedSize: 20 }]);
  assert.throws(() => inspectUpload(bomb, 'bomb.zip', { limits, cdn: [], policy: 'batch' }), /压缩比例|解压|损坏/);
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  assert.throws(() => inspectUpload(png, 'index.html', { limits, cdn: [], policy: 'batch' }), /图片/);
  assert.throws(() => inspectUpload(Buffer.alloc(0), 'index.html', { limits: limitsForInspect, cdn: [] }), /空/);

  await withPlatform(async ({ platform, call }) => {
    const hostile = zip([{ name: '../secret.html', data: html }]);
    const packed = planFor('lampsafe', hostile);
    const registered = await call(null, 'POST', '/api/batch/device', { json: { ...packed.plan, payloadDigest: packed.digest } });
    assert.equal(registered.status, 200, JSON.stringify(registered.data));
    await call('mod', 'POST', '/api/batch/lampsafe/approve', { json: { userCode: registered.data.user_code, payloadDigest: packed.digest } });
    const polled = await call(null, 'POST', '/api/batch/device/poll', { json: { device_code: registered.data.device_code } });
    const response = await call(null, 'PUT', '/api/batch/lampsafe/works/lamp-01', {
      raw: hostile, headers: { authorization: `Bearer ${polled.data.token}`, 'idempotency-key': 'lamp-01' },
    });
    assert.equal(response.status, 400, JSON.stringify(response.data));
    assert.equal(platform.db.prepare('SELECT COUNT(*) AS n FROM works').get().n, 0);
    const status = await call(null, 'GET', '/api/batch/lampsafe', { headers: { authorization: `Bearer ${polled.data.token}` } });
    assert.equal(status.status, 200);
    assert.equal(status.data.works[0].workId, null);
    const cancelled = await call(null, 'POST', '/api/batch/lampsafe/cancel', { headers: { authorization: `Bearer ${polled.data.token}` }, json: {} });
    assert.equal(cancelled.status, 200);
    assert.deepEqual(cancelled.data.kept, []);
    const again = await call(null, 'POST', '/api/batch/lampsafe/cancel', { headers: { authorization: `Bearer ${polled.data.token}` }, json: {} });
    assert.equal(again.status, 200);
  });
});

test('batch routes stay closed when the feature flag is off', async () => {
  await withPlatform(async ({ call }) => {
    const packed = planFor('lampoff', html);
    const registered = await call(null, 'POST', '/api/batch/device', { json: { ...packed.plan, payloadDigest: packed.digest } });
    assert.equal(registered.status, 403);
    assert.equal(registered.data.code, 'batch_forbidden');
    const upload = await call(null, 'PUT', '/api/batch/lampoff/works/lamp-01', {
      raw: Buffer.from(html), headers: { authorization: 'Bearer aobb_example', 'idempotency-key': 'lamp-01' },
    });
    assert.equal(upload.status, 403);
    assert.equal(upload.data.code, 'batch_forbidden');
  }, { enabled: false });
});

test('egress refuses private, metadata, and mixed DNS answers', async () => {
  assert.equal(isBlockedAddress('8.8.8.8'), false);
  for (const address of ['127.0.0.1', '10.1.2.3', '169.254.169.254', '172.16.0.1', '192.168.1.1', '::1', '::ffff:127.0.0.1', 'fd00::1']) {
    assert.equal(isBlockedAddress(address), true, address);
  }
  assert.equal(isBlockedAddress('127.0.0.1', { allowLoopback: true }), false);
  const rebound = await resolvePublic('cdn.example', { lookup: async () => [{ address: '8.8.8.8', family: 4 }, { address: '169.254.169.254', family: 4 }] });
  assert.equal(rebound.ok, false);
  const metadata = await resolvePublic('metadata.google.internal', { lookup: async () => [{ address: '8.8.8.8', family: 4 }] });
  assert.equal(metadata.ok, false);
  const failed = await resolvePublic('cdn.example', { lookup: async () => { throw new Error('servfail'); } });
  assert.equal(failed.ok, false);
});

test('batch upload keys: issue, list without plaintext, and refuse pure Bearer', async () => {
  await withPlatform(async ({ platform, call }) => {
    const created = await keyFor(call, 'mod', '夜间自动投稿');
    assert.equal(created.label, '夜间自动投稿');
    assert.ok(created.expiresAt);
    assert.ok(created.createdAt);
    const hash = sha(created.token);
    assert.equal(platform.db.prepare('SELECT token_hash FROM batch_keys WHERE id = ?').get(created.id).token_hash, hash);
    const listed = await call('mod', 'GET', '/api/batch/keys');
    assert.equal(listed.status, 200, JSON.stringify(listed.data));
    const mine = listed.data.keys.find((key) => key.id === created.id);
    assert.ok(mine);
    assert.equal(mine.label, '夜间自动投稿');
    assert.equal(mine.token, undefined);
    assert.equal(mine.tokenHash, undefined);
    assert.equal(mine.hash, undefined);
    assert.equal(JSON.stringify(listed.data).includes(created.token), false);
    const others = await call('other', 'GET', '/api/batch/keys');
    assert.equal(others.status, 200);
    assert.equal(others.data.keys.some((key) => key.id === created.id), false);
    const bearer = await call(null, 'GET', '/api/batch/keys', { headers: { authorization: 'Bearer aobb_x' } });
    assert.equal(bearer.status, 401);
    const bearerPost = await call(null, 'POST', '/api/batch/keys', { json: { label: 'x' }, headers: { authorization: 'Bearer aobk_x' } });
    assert.equal(bearerPost.status, 403);
    const revoked = await call('root', 'DELETE', `/api/batch/keys/${created.id}`);
    assert.equal(revoked.status, 200, JSON.stringify(revoked.data));
    assert.equal(platform.db.prepare('SELECT revoked_at FROM batch_keys WHERE id = ?').get(created.id).revoked_at != null, true);
  });
});

test('a key registers directly to a batch grant and uploads stay unverified', async () => {
  await withPlatform(async ({ platform, call }) => {
    const key = await keyFor(call, 'mod', 'k1');
    const packed = planFor('lampkey', html);
    const registered = await call(null, 'POST', '/api/batch/device', {
      json: { ...packed.plan, payloadDigest: packed.digest },
      headers: { authorization: `Bearer ${key.token}` },
    });
    assert.equal(registered.status, 200, JSON.stringify(registered.data));
    assert.equal(registered.data.tokenType, 'batch-grant');
    assert.match(registered.data.token, /^aobb_/);
    assert.equal(registered.data.batchId, 'lampkey');
    assert.equal(registered.data.device_code, undefined);
    assert.equal(registered.data.user_code, undefined);
    assert.ok(platform.db.prepare('SELECT last_used_at FROM batch_keys WHERE id = ?').get(key.id).last_used_at);
    assert.equal(platform.db.prepare("SELECT status FROM batch_devices WHERE batch_id = 'lampkey'").get().status, 'consumed');
    const uploaded = await call(null, 'PUT', '/api/batch/lampkey/works/lamp-01', {
      raw: packed.body, headers: { authorization: `Bearer ${registered.data.token}`, 'idempotency-key': 'lamp-01' },
    });
    assert.equal(uploaded.status, 201, JSON.stringify(uploaded.data));
    assert.equal(uploaded.data.status, 'unverified');
    assert.equal(uploaded.data.moderation, 'pending');
    const row = platform.db.prepare('SELECT status, show_gallery, show_arena, show_entertainment FROM works WHERE id = ?').get(uploaded.data.workId);
    assert.equal(row.status, 'unverified');
    assert.equal(row.show_gallery, 0);
    assert.equal(row.show_arena, 0);
    assert.equal(row.show_entertainment, 0);
    assert.equal(platform.db.prepare('SELECT key_id FROM batch_grants WHERE batch_id = ?').get('lampkey').key_id, key.id);
  });
});

test('key registration rejects other token kinds and grants stay batch-bound', async () => {
  await withPlatform(async ({ call }) => {
    const packed = planFor('lampcross', html);
    for (const token of ['aobb_x', 'aobc_x', 'aobd_x']) {
      const rejected = await call(null, 'POST', '/api/batch/device', {
        json: { ...packed.plan, payloadDigest: packed.digest },
        headers: { authorization: `Bearer ${token}` },
      });
      assert.equal(rejected.status, 403, token);
      assert.equal(rejected.data.code, 'batch_forbidden', token);
    }
    const random = await call(null, 'POST', '/api/batch/device', {
      json: { ...packed.plan, payloadDigest: packed.digest },
      headers: { authorization: 'Bearer aobx_whatever' },
    });
    assert.equal(random.status, 401);
    const key = await keyFor(call, 'mod', 'cross');
    const first = await call(null, 'POST', '/api/batch/device', {
      json: { ...packed.plan, payloadDigest: packed.digest },
      headers: { authorization: `Bearer ${key.token}` },
    });
    assert.equal(first.status, 200, JSON.stringify(first.data));
    const wrong = await call(null, 'PUT', '/api/batch/otherbatch/works/lamp-01', {
      raw: Buffer.from(html), headers: { authorization: `Bearer ${first.data.token}`, 'idempotency-key': 'lamp-01' },
    });
    assert.equal(wrong.status, 403);
    assert.equal(wrong.data.code, 'batch_forbidden');
  });
});

test('expired, revoked, and role-changed keys stop issuing and uploading', async () => {
  await withPlatform(async ({ platform, call, staffId }) => {
    const root = platform.db.prepare("SELECT * FROM users WHERE name = 'root'").get();

    const expired = await keyFor(call, 'mod', 'expired');
    platform.db.prepare('UPDATE batch_keys SET expires_at = 1 WHERE id = ?').run(expired.id);
    const packed = planFor('lampkey2', html);
    const expiredReg = await call(null, 'POST', '/api/batch/device', {
      json: { ...packed.plan, payloadDigest: packed.digest },
      headers: { authorization: `Bearer ${expired.token}` },
    });
    assert.equal(expiredReg.status, 403);
    assert.equal(expiredReg.data.code, 'batch_forbidden');

    const revoked = await keyFor(call, 'mod', 'revoked');
    const issued = await call(null, 'POST', '/api/batch/device', {
      json: { ...packed.plan, payloadDigest: packed.digest },
      headers: { authorization: `Bearer ${revoked.token}` },
    });
    assert.equal(issued.status, 200, JSON.stringify(issued.data));
    const grantId = platform.db.prepare('SELECT id FROM batch_grants WHERE key_id = ?').get(revoked.id).id;
    const revoke = await call('mod', 'DELETE', `/api/batch/keys/${revoked.id}`);
    assert.equal(revoke.status, 200);
    assert.equal(platform.db.prepare('SELECT revoked_at FROM batch_grants WHERE id = ?').get(grantId).revoked_at != null, true);
    const revokedReg = await call(null, 'POST', '/api/batch/device', {
      json: { ...planFor('lampkey3', html).plan, payloadDigest: planFor('lampkey3', html).digest },
      headers: { authorization: `Bearer ${revoked.token}` },
    });
    assert.equal(revokedReg.status, 403);
    const deadUpload = await call(null, 'PUT', '/api/batch/lampkey2/works/lamp-01', {
      raw: Buffer.from(html), headers: { authorization: `Bearer ${issued.data.token}`, 'idempotency-key': 'lamp-01' },
    });
    assert.equal(deadUpload.status, 403);

    const downKey = await keyFor(call, 'mod', 'downgrade');
    const downGrant = await call(null, 'POST', '/api/batch/device', {
      json: { ...planFor('lampkey4', html).plan, payloadDigest: planFor('lampkey4', html).digest },
      headers: { authorization: `Bearer ${downKey.token}` },
    });
    assert.equal(downGrant.status, 200);
    platform.auth.setRole(root, staffId, 'user');
    const downReg = await call(null, 'POST', '/api/batch/device', {
      json: { ...planFor('lampkey5', html).plan, payloadDigest: planFor('lampkey5', html).digest },
      headers: { authorization: `Bearer ${downKey.token}` },
    });
    assert.equal(downReg.status, 403);
    const downUpload = await call(null, 'PUT', '/api/batch/lampkey4/works/lamp-01', {
      raw: Buffer.from(html), headers: { authorization: `Bearer ${downGrant.data.token}`, 'idempotency-key': 'lamp-01' },
    });
    assert.equal(downUpload.status, 403);
    platform.auth.setRole(root, staffId, 'moderator');
    const revivedReg = await call(null, 'POST', '/api/batch/device', {
      json: { ...planFor('lampkey6', html).plan, payloadDigest: planFor('lampkey6', html).digest },
      headers: { authorization: `Bearer ${downKey.token}` },
    });
    assert.equal(revivedReg.status, 403);
  });
});

test('promoting a moderator to admin invalidates their old key', async () => {
  await withPlatform(async ({ platform, call, staffId }) => {
    const root = platform.db.prepare("SELECT * FROM users WHERE name = 'root'").get();
    const key = await keyFor(call, 'mod', 'promo');
    platform.auth.setRole(root, staffId, 'admin');
    const packed = planFor('lampkey7', html);
    const reg = await call(null, 'POST', '/api/batch/device', {
      json: { ...packed.plan, payloadDigest: packed.digest },
      headers: { authorization: `Bearer ${key.token}` },
    });
    assert.equal(reg.status, 403);
    assert.equal(reg.data.code, 'batch_forbidden');
  });
});

test('a senior admin can issue a key, register, and upload', async () => {
  await withPlatform(async ({ platform, call }) => {
    const key = await keyFor(call, 'root', 'admin-key');
    const packed = planFor('lampadmin', html);
    const reg = await call(null, 'POST', '/api/batch/device', {
      json: { ...packed.plan, payloadDigest: packed.digest },
      headers: { authorization: `Bearer ${key.token}` },
    });
    assert.equal(reg.status, 200, JSON.stringify(reg.data));
    assert.match(reg.data.token, /^aobb_/);
    const uploaded = await call(null, 'PUT', '/api/batch/lampadmin/works/lamp-01', {
      raw: packed.body, headers: { authorization: `Bearer ${reg.data.token}`, 'idempotency-key': 'lamp-01' },
    });
    assert.equal(uploaded.status, 201, JSON.stringify(uploaded.data));
    assert.equal(uploaded.data.status, 'unverified');
    assert.equal(uploaded.data.moderation, 'pending');
  });
});

test("one moderator's key cannot be used for another moderator's batch", async () => {
  await withPlatform(async ({ call }) => {
    const key = await keyFor(call, 'mod', 'a-key');
    const packed = planFor('lampowner', html);
    const reg = await call(null, 'POST', '/api/batch/device', {
      json: { ...packed.plan, payloadDigest: packed.digest },
      headers: { authorization: `Bearer ${key.token}` },
    });
    assert.equal(reg.status, 200, JSON.stringify(reg.data));
    const otherView = await call('other', 'GET', '/api/batch/lampowner');
    assert.equal(otherView.status, 404);
    const otherCancel = await call('other', 'POST', '/api/batch/lampowner/cancel', { json: {} });
    assert.equal(otherCancel.status, 404);
  });
});

test('a moderator without a mailbox cannot issue a key or register with one', async () => {
  await withPlatform(async ({ platform, call }) => {
    const root = platform.db.prepare("SELECT * FROM users WHERE name = 'root'").get();
    const noMail = await platform.auth.register('nomail', 'correct horse');
    platform.auth.setRole(root, noMail.id, 'moderator');
    await call('nomail', 'POST', '/api/auth/login', { json: { name: 'nomail', password: 'correct horse' } });
    const created = await call('nomail', 'POST', '/api/batch/keys', { json: { label: 'x' } });
    assert.equal(created.status, 403);
    assert.equal(created.data.code, 'email_required');
    const current = platform.auth.byId(noMail.id);
    const token = 'aobk_direct';
    platform.db.prepare(`INSERT INTO batch_keys (id, token_hash, user_id, role_security_version, label, created_at, expires_at) VALUES (?,?,?,?,?,?,?)`)
      .run('direct-key', sha(token), current.id, current.role_security_version ?? 0, 'direct', Date.now(), Date.now() + 100000);
    const packed = planFor('lampnomail', html);
    const reg = await call(null, 'POST', '/api/batch/device', {
      json: { ...packed.plan, payloadDigest: packed.digest },
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(reg.status, 403);
    assert.equal(reg.data.code, 'email_required');
  });
});

test('registration without a key still returns a device code for manual confirmation', async () => {
  await withPlatform(async ({ call }) => {
    const packed = planFor('lampoldflow', html);
    const registered = await call(null, 'POST', '/api/batch/device', { json: { ...packed.plan, payloadDigest: packed.digest } });
    assert.equal(registered.status, 200, JSON.stringify(registered.data));
    assert.match(registered.data.device_code, /^aobc_/);
    assert.equal(registered.data.token, undefined);
    assert.ok(registered.data.user_code);
  });
});


const GiB = 1024 * 1024 * 1024;

function multiPlan(batch, count, filesPerWork = 1) {
  const bytes = Buffer.from(html);
  const works = Array.from({ length: count }, (_, index) => ({
    key: 'lamp-' + String(index).padStart(3, '0'), task: 'one', title: '台灯', modelId: 'ma', effort: 'High', providerId: 'official',
    harnessOther: 'local', generationMode: 'single-turn', humanIntervention: 'none',
    compressedBytes: bytes.length,
    files: Array.from({ length: filesPerWork }, (_, f) => ({
      path: f === 0 ? 'index.html' : 'assets/part-' + String(f).padStart(3, '0') + '.js',
      size: f === 0 ? bytes.length : 10,
      sha256: sha(f === 0 ? bytes : 'x'),
    })),
  }));
  const packed = planDigest({ batch, clientName: 'aob-batch', works });
  return { plan: packed.plan, digest: packed.digest, body: bytes };
}

async function registerWithKey(call, packed) {
  const key = await keyFor(call, 'mod', 'relax');
  return call(null, 'POST', '/api/batch/device', {
    json: { ...packed.plan, payloadDigest: packed.digest },
    headers: { authorization: 'Bearer ' + key.token },
  });
}

test('relaxed defaults: 200 works per batch, 200 uploads per 10 minutes, 1 GiB disk floor, 1 MiB registration body', () => {
  const defaults = batchConfig({});
  assert.equal(defaults.maxWorks, 200);
  assert.equal(defaults.worksPerWindow, 200);
  assert.equal(defaults.diskFloorBytes, GiB);
  assert.equal(defaults.diskFloorRatio, 0);
  assert.equal(Math.max(defaults.diskFloorBytes, Math.floor(59 * GiB * defaults.diskFloorRatio)), GiB);
  assert.equal(defaults.deviceBodyBytes, 1024 * 1024);
  assert.equal(defaults.maxCompressed, 100 * 1024 * 1024);
  assert.equal(defaults.maxExpanded, 300 * 1024 * 1024);
  assert.equal(batchConfig({ BATCH_DISK_FLOOR_RATIO: '0.12' }).diskFloorRatio, 0.12);
});

test('a 200-work plan registers under the default body limit and 201 works are refused', async () => {
  const defaults = batchConfig({});
  await withPlatform(async ({ call }) => {
    const twoHundred = multiPlan('twohundred', 200, 12);
    const size = Buffer.byteLength(JSON.stringify({ ...twoHundred.plan, payloadDigest: twoHundred.digest }));
    assert.ok(size > 64 * 1024, 'registration body ' + size + ' should exceed the old 64 KiB limit');
    assert.ok(size < defaults.deviceBodyBytes, 'registration body ' + size + ' must fit in 1 MiB');
    const registered = await registerWithKey(call, twoHundred);
    assert.equal(registered.status, 200, JSON.stringify(registered.data));
    assert.match(registered.data.token, /^aobb_/);
    const tooMany = await registerWithKey(call, multiPlan('twohundredone', 201));
    assert.equal(tooMany.status, 413, JSON.stringify(tooMany.data));
    assert.match(tooMany.data.error, /一批最多 200 件作品/);
  }, { maxWorks: defaults.maxWorks, deviceBodyBytes: defaults.deviceBodyBytes });
});

test('upload rate follows worksPerWindow (default is 200; probe with 5 to stay under the global write limit)', async () => {
  const defaults = batchConfig({});
  assert.equal(defaults.worksPerWindow, 200);
  await withPlatform(async ({ call }) => {
    const packed = multiPlan('ratebatch', 1);
    const registered = await registerWithKey(call, packed);
    assert.equal(registered.status, 200, JSON.stringify(registered.data));
    const put = () => call(null, 'PUT', '/api/batch/ratebatch/works/lamp-000', {
      raw: packed.body, headers: { authorization: 'Bearer ' + registered.data.token, 'idempotency-key': 'lamp-000' },
    });
    const first = await put();
    assert.equal(first.status, 201, JSON.stringify(first.data));
    for (let i = 2; i <= 5; i += 1) {
      const replay = await put();
      assert.equal(replay.status, 200, 'request ' + i + ': ' + JSON.stringify(replay.data));
    }
    const over = await put();
    assert.equal(over.status, 429, JSON.stringify(over.data));
    assert.equal(over.data.code, 'batch_rate');
  }, { worksPerWindow: 5 });
});

test('default disk floor keeps exactly 1 GiB free on a 59 GiB disk', async () => {
  const defaults = batchConfig({});
  const capacity = 59 * GiB;
  const disk = { free: 0 };
  const run = (free) => { let result; return withPlatform(async ({ call }) => {
    disk.free = free;
    const packed = multiPlan('diskbatch', 1);
    const registered = await registerWithKey(call, packed);
    assert.equal(registered.status, 200, JSON.stringify(registered.data));
    result = await call(null, 'PUT', '/api/batch/diskbatch/works/lamp-000', {
      raw: packed.body, headers: { authorization: 'Bearer ' + registered.data.token, 'idempotency-key': 'lamp-000' },
    });
  }, {
    diskFloorBytes: defaults.diskFloorBytes,
    diskFloorRatio: defaults.diskFloorRatio,
    inodeFloor: defaults.inodeFloor,
    screenshotReserve: defaults.screenshotReserve,
    statfs: () => ({ bytes: disk.free, capacity, inodes: 10_000_000 }),
  }).then(() => result); };
  const need = 3 * Buffer.byteLength(html) + defaults.screenshotReserve;
  // 2 GiB free afterwards is below the old 12% line (about 7 GiB) but above 1 GiB.
  const relaxed = await run(2 * GiB + need);
  assert.equal(relaxed.status, 201, JSON.stringify(relaxed.data));
  const exact = await run(GiB + need);
  assert.equal(exact.status, 201, JSON.stringify(exact.data));
  const below = await run(GiB + need - 1);
  assert.equal(below.status, 507, JSON.stringify(below.data));
  assert.equal(below.data.code, 'insufficient_storage');
});
test('batch upload accepts a text-task markdown file with the text template', async () => {
  const markdown = '# 台灯\n\n一段**正文**。\n';
  const bytes = Buffer.from(markdown, 'utf8');
  await withPlatform(async ({ platform, call }) => {
    const plan = {
      batch: 'textbatch',
      clientName: 'aob-batch',
      works: [{
        key: 'essay-01', task: 'textone', title: '短文', modelId: 'ma', effort: 'High', providerId: 'official',
        harnessOther: 'local', generationMode: 'single-turn', humanIntervention: 'none',
        compressedBytes: bytes.length,
        files: [{ path: 'answer.md', size: bytes.length, sha256: sha(bytes) }],
      }],
    };
    const packed = planDigest(plan);
    const registered = await call(null, 'POST', '/api/batch/device', { json: { ...packed.plan, payloadDigest: packed.digest } });
    assert.equal(registered.status, 200, JSON.stringify(registered.data));
    await call('mod', 'POST', '/api/batch/textbatch/approve', { json: { userCode: registered.data.user_code, payloadDigest: packed.digest } });
    const polled = await call(null, 'POST', '/api/batch/device/poll', { json: { device_code: registered.data.device_code } });
    assert.equal(polled.status, 200, JSON.stringify(polled.data));
    const uploaded = await call(null, 'PUT', '/api/batch/textbatch/works/essay-01', {
      raw: bytes, headers: { authorization: 'Bearer ' + polled.data.token, 'idempotency-key': 'essay-01' },
    });
    assert.equal(uploaded.status, 201, JSON.stringify(uploaded.data));
    assert.equal(uploaded.data.status, 'unverified');
    assert.equal(uploaded.data.moderation, 'pending');
    const row = platform.db.prepare('SELECT status, moderation, show_gallery, show_arena, show_entertainment, checks FROM works WHERE id = ?').get(uploaded.data.workId);
    assert.equal(row.status, 'unverified');
    assert.equal(JSON.parse(row.moderation).status, 'pending');
    assert.equal(row.show_gallery, 0);
    assert.equal(row.show_arena, 0);
    assert.equal(row.show_entertainment, 0);
    const format = JSON.parse(row.checks).find((check) => check.id === 'format');
    assert.equal(format?.template, 'text');
  });
});
