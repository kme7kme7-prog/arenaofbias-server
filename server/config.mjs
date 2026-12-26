// Platform configuration. Every value can be overridden with an environment variable;
// the defaults suit a single machine running `npm start` after `npm run build`.
import { dirname, join, resolve } from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { validateContentOrigin } from './content-path.mjs';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const env = process.env;
const int = (value, fallback) => (/^\d+$/.test(value ?? '') ? Number(value) : fallback);
const yuan = (value, fallback) => (/^\d+(?:\.\d+)?$/.test(value ?? '') ? Number(value) : fallback);
const list = (value, fallback) => (value ?? fallback).split(',').map((item) => item.trim()).filter(Boolean);

export function parseTrustProxy(value = '') {
  if (['1', 'loopback'].includes(value)) return true;
  if (['', '0'].includes(value)) return false;
  throw new Error('TRUST_PROXY must be 0, 1, or loopback');
}

// Positive overrides. Zero, blank and non-digits keep the default so a bad value
// cannot turn the capture queue's safety limits off.
function positive(source, name, fallback) {
  const raw = source[name];
  if (raw == null || raw === '' || !/^\d+$/.test(String(raw))) return fallback;
  const value = Number(raw);
  return value > 0 ? value : fallback;
}

export function captureTimeoutConfig(source = {}) {
  const ms = (name, fallback) => positive(source, name, fallback);
  return {
    task: ms('CAPTURE_TASK_TIMEOUT_MS', 180_000),
    newContext: ms('CAPTURE_NEW_CONTEXT_TIMEOUT_MS', 45_000),
    newPage: ms('CAPTURE_NEW_PAGE_TIMEOUT_MS', 30_000),
    goto: ms('CAPTURE_GOTO_TIMEOUT_MS', 45_000),
    screenshot: ms('CAPTURE_SCREENSHOT_TIMEOUT_MS', 60_000),
    close: ms('CAPTURE_CLOSE_TIMEOUT_MS', 15_000),
    connect: ms('CAPTURE_CONNECT_TIMEOUT_MS', 30_000),
    // A page that creates a WebGL context gets a longer job and screenshot limit.
    webglTask: ms('CAPTURE_WEBGL_TASK_TIMEOUT_MS', 300_000),
    webglScreenshot: ms('CAPTURE_WEBGL_SCREENSHOT_TIMEOUT_MS', 120_000),
    // While the capture service cannot be reached the queue waits and retries.
    retryBase: ms('CAPTURE_RETRY_BASE_MS', 5_000),
    retryMax: ms('CAPTURE_RETRY_MAX_MS', 60_000),
    unavailable: ms('CAPTURE_UNAVAILABLE_MAX_MS', 1_800_000),
  };
}

// WebGL frame cap and the entry page size that skips screenshots.
export function captureOptionsConfig(source = {}) {
  return {
    webglFps: positive(source, 'CAPTURE_WEBGL_FPS', 8),
    maxPageBytes: positive(source, 'CAPTURE_MAX_PAGE_BYTES', 5 * 1024 * 1024),
  };
}

const port = int(env.PORT, 5173);
const contentPort = int(env.CONTENT_PORT, 5180);

// Only the verified Three.js release is allowed from this package mirror.
export const THREE_MIRROR_PATH = '/three/0.170.0/files/';

export const config = {
  usage: { showCost: env.USAGE_SHOW_COST === '1' },
  host: env.HOST || '127.0.0.1',
  port,
  contentPort,
  dist: resolve(env.DIST_DIR || (existsSync(join(ROOT, '.datapack', 'current')) ? join(ROOT, '.datapack', 'current') : join(ROOT, 'dist'))),
  // The admin web app: static files served under /admin/, checked into this repo.
  admin: resolve(env.ADMIN_DIR || join(ROOT, 'admin')),
  dataDir: resolve(env.DATA_DIR || join(ROOT, '.data')),
  // Every work is served from its own origin: {token} must fill a whole host label.
  // Locally *.localhost resolves to this machine; production needs a wildcard domain
  // on a registrable domain separate from the site (see docs/ARCHITECTURE.md).
  contentTemplate: env.CONTENT_ORIGIN_TEMPLATE || `http://{token}.localhost:${contentPort}`,
  // Opt-in fixed-host transport. A trusted shell isolates each opaque work frame.
  contentPathOrigin: validateContentOrigin(env.CONTENT_PATH_ORIGIN || '', list(env.SITE_ORIGINS, `http://localhost:${port},http://127.0.0.1:${port}`)),
  // Trusted frontend origins: credentialed API access and work framing.
  siteOrigins: list(env.SITE_ORIGINS, `http://localhost:${port},http://127.0.0.1:${port}`),
  // Usernames that always hold the admin role; `npm run admin -- <name>` also promotes.
  admins: list(env.ADMIN_USERNAMES, '').map((name) => name.normalize('NFKC').toLowerCase()),
  // Public CDNs a work may load scripts, styles, fonts and data from. Everything else is blocked.
  cdn: list(env.CONTENT_CDN_ALLOWLIST, 'cdn.jsdelivr.net,unpkg.com,cdnjs.cloudflare.com,esm.sh,fonts.googleapis.com,fonts.gstatic.com,registry.npmmirror.com'),
  // Headless screenshots of submitted works (Playwright + a local Chrome); off with CAPTURE=0.
  capture: env.CAPTURE !== '0',
  captureChannel: env.CAPTURE_BROWSER ?? 'chrome',
  // A separate capture service publishes its loopback Playwright endpoint here.
  captureEndpointFile: env.CAPTURE_ENDPOINT_FILE || '',
  // Chromium's OS sandbox for captures; needs the service to run as a non-root user.
  captureSandbox: env.CAPTURE_SANDBOX === '1',
  // Per-step and per-job capture limits. See captureTimeoutConfig for names and defaults.
  captureTimeouts: captureTimeoutConfig(env),
  captureOptions: captureOptionsConfig(env),
  leaderboardWarmup: env.LEADERBOARD_WARMUP !== '0',
  // New uploads stay private until the automatic check passes, and off the public work host until a human review.
  moderation: {
    enabled: env.CONTENT_MODERATION === '1',
    // Only the review key: another provider's key in the environment is never sent to the review API.
    apiKey: env.MODERATION_API_KEY || '',
    baseUrl: env.MODERATION_BASE_URL || 'https://api.modelarts-maas.com/openai/v1',
    model: env.MODERATION_MODEL || 'deepseek-v4.1-flash-1214',
    reasoningEffort: env.MODERATION_REASONING_EFFORT || 'low',
    // Lifetime spending cap for the review API in yuan, counted at these prices (yuan per million
    // tokens, the provider's peak rate without cache discounts, so the real bill stays below it).
    budgetYuan: yuan(env.MODERATION_BUDGET_YUAN, 100),
    inputPrice: yuan(env.MODERATION_PRICE_INPUT, 2),
    outputPrice: yuan(env.MODERATION_PRICE_OUTPUT, 8),
    // Model reviews in flight at once; screenshots still run one at a time in the capture queue.
    concurrency: Math.max(1, int(env.MODERATION_CONCURRENCY, 2)),
    // Who decides new submissions: machine (default), dots, or dots-review-only.
    // An admin override stored in the database takes precedence (scripts/moderation-token.mjs mode).
    mode: env.MODERATION_MODE || 'machine',
    dotsTimeoutMs: Math.max(60_000, int(env.DOTS_REVIEW_TIMEOUT_MS, 30 * 60_000)),
    dotsRequestsPerMin: Math.max(1, int(env.DOTS_REQUESTS_PER_MIN, 120)),
    dotsWritesPerMin: Math.max(1, int(env.DOTS_WRITES_PER_MIN, 30)),
    // Emergency switches: DOTS_API=off closes every dots route; DOTS_DISABLED_SCOPES
    // (comma separated, e.g. cover:write) closes single abilities for all tokens.
    dotsApiOff: env.DOTS_API === 'off',
    dotsDisabledScopes: String(env.DOTS_DISABLED_SCOPES ?? '').split(',').map((scope) => scope.trim()).filter(Boolean),
  },
  secureCookies: env.COOKIE_SECURE === '1',
  cookieSameSite: env.COOKIE_SAME_SITE || 'Lax',
  trustProxy: parseTrustProxy(env.TRUST_PROXY),
  readLimits: {
    api: Math.max(1, int(env.READ_API_PER_MIN, 180)),
    catalog: Math.max(1, int(env.READ_CATALOG_PER_MIN, 30)),
    files: Math.max(1, int(env.READ_FILES_PER_MIN, 1200)),
    pages: Math.max(1, int(env.READ_PAGES_PER_MIN, 60)),
  },
  // Longest a cached signed-out bootstrap outlives changes no write counter sees.
  bootstrapCacheMs: Math.max(1000, int(env.BOOTSTRAP_CACHE_MS, 15_000)),
};

export const limits = {
  uploadBytes: 30 * 1024 * 1024,
  unpackedBytes: 150 * 1024 * 1024,
  fileBytes: 50 * 1024 * 1024,
  files: 2000,
  coverBytes: 3 * 1024 * 1024,
  referenceCount: 8,
  referenceBytes: 5 * 1024 * 1024,
  pendingPerUser: Math.max(1, int(env.PENDING_PER_USER, 8)),
  trustedPendingPerUser: Math.max(1, int(env.TRUSTED_PENDING_PER_USER, 20)),
  trustedMinVerified: Math.max(1, int(env.TRUSTED_MIN_VERIFIED, 3)),
  draftsPerUser: 3,
  draftTtl: 24 * 3600e3,
  matchTtl: 3 * 3600e3,
  sessionTtl: 30 * 24 * 3600e3,
  provisionalGames: 30,
  board: {
    scoring: Number(env.LEADERBOARD_SCORING ?? 2),
    minimumTasks: 3,
    maxTaskShare: 0.5,
    minimumEffectiveVoters: 10,
    taskSpread: 85,
    rankRange: { level: 0.95, draws: 2000 },
    composite: { 建模: 1, 静态网页: 1, 文学: 1 },
  },
};

// Pilot defaults for ordinary-moderator batch upload. BATCH_UPLOAD is off unless
// it is exactly "1". Callers may override any field via createPlatform({ config: { batch } }).
function nonNegative(source, name, fallback) {
  const raw = source[name];
  if (raw == null || raw === '') return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

export function batchConfig(source = env) {
  const ratio = Number(source.BATCH_DISK_FLOOR_RATIO);
  return {
    enabled: source.BATCH_UPLOAD === '1',
    maxWorks: nonNegative(source, 'BATCH_MAX_WORKS', 200),
    maxCompressed: nonNegative(source, 'BATCH_MAX_COMPRESSED', 100 * 1024 * 1024),
    maxExpanded: nonNegative(source, 'BATCH_MAX_EXPANDED', 300 * 1024 * 1024),
    screenshotReserve: nonNegative(source, 'BATCH_SCREENSHOT_RESERVE', 8 * 1024 * 1024),
    diskFloorBytes: nonNegative(source, 'BATCH_DISK_FLOOR_BYTES', 1 * 1024 * 1024 * 1024),
    diskFloorRatio: Number.isFinite(ratio) && ratio >= 0 && ratio <= 1 ? ratio : 0,
    inodeFloor: nonNegative(source, 'BATCH_INODE_FLOOR', 100_000),
    grantTtlMs: nonNegative(source, 'BATCH_GRANT_TTL_MS', 2 * 60 * 60 * 1000) || 2 * 60 * 60 * 1000,
    deviceTtlMs: nonNegative(source, 'BATCH_DEVICE_TTL_MS', 15 * 60 * 1000) || 15 * 60 * 1000,
    inflateBudgetMs: nonNegative(source, 'BATCH_INFLATE_BUDGET_MS', 10_000) || 10_000,
    worksPerWindow: nonNegative(source, 'BATCH_WORKS_PER_10MIN', 200) || 200,
    moderationQueueMax: nonNegative(source, 'BATCH_MODERATION_QUEUE_MAX', 64),
    captureQueueMax: nonNegative(source, 'BATCH_CAPTURE_QUEUE_MAX', 32),
    deviceBodyBytes: nonNegative(source, 'BATCH_DEVICE_BODY_BYTES', 1024 * 1024) || 1024 * 1024,
    keyTtlMs: nonNegative(source, 'BATCH_KEY_TTL_MS', 90 * 24 * 60 * 60 * 1000) || 90 * 24 * 60 * 60 * 1000,
    keyMaxPerUser: nonNegative(source, 'BATCH_KEY_MAX_PER_USER', 3) || 3,
  };
}

// Effort levels offered on the upload form; curated works keep their own labels.
export const EFFORTS = ['Low', 'Medium', 'High', 'XHigh', 'Max', 'Ultra', 'Ultracode', 'Persistent'];
// Gallery reaction sticker ids; each frontend ships the art. Show1's legacy 👍/👀/🤯 votes share
// the reactions table but are not in this list, so Gallery neither accepts nor counts them.
export const EMOJIS = ['lick', 'lol', 'press', 'luck', 'yes', 'drool', 'knock', 'stare', 'no'];
// Avatar ids; each frontend ships an image per id. Append new ones only: an account that has
// not picked one gets a default hashed over the first 16, so that set must never change.
export const AVATARS = ['teapot', 'bunny', 'cube', 'cursor', 'ghost', 'donut', 'brackets', 'frame',
  'seal', 'moon', 'robot', 'cat', 'plant', 'bulb', 'dice', 'planet'];
