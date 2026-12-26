// SQLite through Node's built-in driver (Node ≥ 22.13). Schema changes are appended to
// MIGRATIONS and applied in order, tracked by PRAGMA user_version.
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { CURATED_BOARDS } from './curated-seed.mjs';

const MIGRATIONS = [
  `CREATE TABLE users (
     id TEXT PRIMARY KEY,
     name TEXT NOT NULL,
     name_key TEXT NOT NULL UNIQUE,
     role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('member', 'admin')),
     salt TEXT NOT NULL,
     hash TEXT NOT NULL,
     created_at INTEGER NOT NULL
   );
   CREATE TABLE sessions (
     token_hash TEXT PRIMARY KEY,
     user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
     created_at INTEGER NOT NULL,
     expires_at INTEGER NOT NULL
   );
   CREATE TABLE drafts (
     id TEXT PRIMARY KEY,
     owner_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
     task_id TEXT NOT NULL,
     token TEXT NOT NULL UNIQUE,
     source_name TEXT NOT NULL,
     root TEXT NOT NULL,
     entry TEXT NOT NULL,
     file_count INTEGER NOT NULL,
     bytes INTEGER NOT NULL,
     digest TEXT NOT NULL,
     checks TEXT NOT NULL,
     created_at INTEGER NOT NULL,
     expires_at INTEGER NOT NULL
   );
   CREATE TABLE works (
     id TEXT PRIMARY KEY,
     task_id TEXT NOT NULL,
     owner_id TEXT REFERENCES users (id) ON DELETE SET NULL,
     title TEXT NOT NULL,
     summary TEXT NOT NULL DEFAULT '',
     model_id TEXT,
     model_name TEXT NOT NULL,
     vendor TEXT NOT NULL DEFAULT '',
     effort TEXT NOT NULL DEFAULT '',
     tool TEXT NOT NULL DEFAULT '',
     note TEXT NOT NULL DEFAULT '',
     status TEXT NOT NULL DEFAULT 'unverified' CHECK (status IN ('unverified', 'verified', 'questioned')),
     status_reason TEXT NOT NULL DEFAULT '',
     reviewed_by TEXT,
     reviewed_at INTEGER,
     content_key TEXT NOT NULL UNIQUE,
     source_name TEXT NOT NULL,
     root TEXT NOT NULL,
     entry TEXT NOT NULL,
     file_count INTEGER NOT NULL,
     bytes INTEGER NOT NULL,
     digest TEXT NOT NULL,
     checks TEXT NOT NULL,
     trial TEXT NOT NULL DEFAULT '{}',
     captures TEXT NOT NULL DEFAULT '{}',
     cover TEXT,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL,
     deleted_at INTEGER,
     deleted_by TEXT
   );
   CREATE INDEX works_task ON works (task_id, status);
   CREATE INDEX works_owner ON works (owner_id);
   CREATE TABLE reactions (
     task_id TEXT NOT NULL,
     work_id TEXT NOT NULL,
     user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
     emoji TEXT NOT NULL,
     created_at INTEGER NOT NULL,
     PRIMARY KEY (task_id, work_id, user_id, emoji)
   );
   CREATE TABLE matches (
     id TEXT PRIMARY KEY,
     user_id TEXT REFERENCES users (id) ON DELETE CASCADE,
     task_id TEXT NOT NULL,
     a_work TEXT NOT NULL,
     b_work TEXT NOT NULL,
     a_token TEXT NOT NULL UNIQUE,
     b_token TEXT NOT NULL UNIQUE,
     created_at INTEGER NOT NULL,
     expires_at INTEGER NOT NULL,
     choice TEXT CHECK (choice IN ('a', 'b', 'tie', 'skip')),
     decided_at INTEGER
   );
   CREATE INDEX matches_user ON matches (user_id, created_at);
   CREATE TABLE votes (
     id TEXT PRIMARY KEY,
     match_id TEXT NOT NULL UNIQUE,
     user_id TEXT REFERENCES users (id) ON DELETE SET NULL,
     task_id TEXT NOT NULL,
     a_work TEXT NOT NULL,
     b_work TEXT NOT NULL,
     pair_key TEXT NOT NULL,
     choice TEXT NOT NULL CHECK (choice IN ('a', 'b', 'tie')),
     created_at INTEGER NOT NULL,
     UNIQUE (user_id, pair_key)
   );
   CREATE INDEX votes_task ON votes (task_id, created_at);
   CREATE TABLE audit (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     at INTEGER NOT NULL,
     actor_id TEXT,
     actor_name TEXT NOT NULL,
     action TEXT NOT NULL,
     task_id TEXT,
     work_id TEXT,
     detail TEXT NOT NULL DEFAULT ''
   );`,
  `CREATE TABLE questions (
     id TEXT PRIMARY KEY,
     owner_id TEXT NOT NULL REFERENCES users (id),
     title TEXT NOT NULL,
     summary TEXT NOT NULL,
     prompt TEXT NOT NULL,
     tags TEXT NOT NULL,
     templates TEXT NOT NULL,
     version INTEGER NOT NULL DEFAULT 1,
     created_at INTEGER NOT NULL
   );
   CREATE INDEX questions_owner ON questions (owner_id);`,
  `ALTER TABLE users ADD COLUMN nickname TEXT NOT NULL DEFAULT '';`,
  `ALTER TABLE matches ADD COLUMN datapack_root TEXT;
   ALTER TABLE matches ADD COLUMN datapack_version TEXT;
   ALTER TABLE matches ADD COLUMN a_identity TEXT;
   ALTER TABLE matches ADD COLUMN b_identity TEXT;
   ALTER TABLE votes ADD COLUMN a_identity TEXT;
   ALTER TABLE votes ADD COLUMN b_identity TEXT;
   ALTER TABLE votes ADD COLUMN identity_source TEXT NOT NULL DEFAULT 'legacy';
   CREATE INDEX matches_datapack_expiry ON matches (datapack_root, expires_at);`,
  `ALTER TABLE votes ADD COLUMN a_correction TEXT;
   ALTER TABLE votes ADD COLUMN b_correction TEXT;`,
  `ALTER TABLE users ADD COLUMN hash_params TEXT;
   CREATE TABLE comments (
     id TEXT PRIMARY KEY,
     task_id TEXT NOT NULL,
     work_id TEXT NOT NULL,
     user_id TEXT REFERENCES users (id) ON DELETE SET NULL,
     body TEXT NOT NULL,
     created_at INTEGER NOT NULL,
     deleted_at INTEGER
   );
   CREATE INDEX comments_visible_work ON comments (task_id, work_id, created_at, id) WHERE deleted_at IS NULL;`,
  `ALTER TABLE works ADD COLUMN audience TEXT NOT NULL DEFAULT 'show2'
     CHECK (audience IN ('hidden', 'show1', 'show2', 'both'));
   CREATE INDEX works_audience ON works (audience, status, task_id) WHERE deleted_at IS NULL;`,
  // Show1 compatibility (fusion/show1-adapter/DESIGN.md): votes carry a write origin
  // ('arena' = platform blind matches, 'legacy' = pre-v8 rows incl. migrated Show1 votes,
  // 'show1' = new compat-layer votes) so Bradley–Terry only scores arena votes; compat
  // votes remember their old mode. Comments gain the Show1 side the commenter backed.
  // Migrated legacy a_identity/b_identity values are bare model ids, not JSON snapshots.
  // page_views and guess_results serve the compat track and guess endpoints.
  `ALTER TABLE votes ADD COLUMN source TEXT NOT NULL DEFAULT 'legacy';
   UPDATE votes SET source = 'arena' WHERE identity_source = 'snapshot';
   ALTER TABLE votes ADD COLUMN compat_mode TEXT;
   ALTER TABLE comments ADD COLUMN side TEXT;
   CREATE TABLE page_views (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     day TEXT,
     path TEXT,
     ip_hash TEXT,
     created_at INTEGER
   );
   CREATE TABLE guess_results (
     id TEXT PRIMARY KEY,
     day_key TEXT,
     difficulty INTEGER,
     answer_id TEXT,
     won INTEGER,
     attempts INTEGER,
     ip_hash TEXT,
     user_id TEXT,
     created_at INTEGER
   );`,
  `ALTER TABLE works ADD COLUMN show_gallery INTEGER NOT NULL DEFAULT 1 CHECK (show_gallery IN (0, 1));
   ALTER TABLE works ADD COLUMN show_arena INTEGER NOT NULL DEFAULT 1 CHECK (show_arena IN (0, 1));
   ALTER TABLE works ADD COLUMN calibration_arena TEXT;
   UPDATE works SET show_gallery = CASE audience WHEN 'both' THEN 1 WHEN 'show2' THEN 1 ELSE 0 END,
                    show_arena = CASE audience WHEN 'both' THEN 1 WHEN 'show1' THEN 1 ELSE 0 END;
   CREATE TABLE work_overrides (
     task_id TEXT NOT NULL,
     work_id TEXT NOT NULL,
     show_gallery INTEGER NOT NULL DEFAULT 1 CHECK (show_gallery IN (0, 1)),
     show_arena INTEGER NOT NULL DEFAULT 1 CHECK (show_arena IN (0, 1)),
     calibration_gallery TEXT,
     calibration_arena TEXT,
     updated_by TEXT NOT NULL,
     updated_at INTEGER NOT NULL,
     PRIMARY KEY (task_id, work_id)
   );
   CREATE TABLE task_editorial (
     task_id TEXT NOT NULL,
     face TEXT NOT NULL CHECK (face IN ('arena', 'gallery')),
     commentary TEXT NOT NULL DEFAULT '',
     weights_json TEXT,
     updated_by TEXT NOT NULL,
     updated_at INTEGER NOT NULL,
     PRIMARY KEY (task_id, face)
   );`,
  // 存量作品（Show1 迁入）在展览馆面全部重置为待审：展览馆显示改为逐件审核通过，
  // 与分面审核的规则一致；竞技场面保持原状（娱乐面走快照，不受影响）。
  `UPDATE works SET show_gallery = 0, audience = CASE WHEN show_arena = 1 THEN 'show1' ELSE 'hidden' END WHERE deleted_at IS NULL;`,
  // 「收录为馆藏」的标记：收录中的投稿退出所有公开列表和配对池，由馆藏双胞胎接管。
  `ALTER TABLE works ADD COLUMN curated_as TEXT;`,
  // A partially prepared database may already have one of these nullable columns.
  (db) => {
    const columns = new Set(db.prepare('PRAGMA table_info(works)').all().map((column) => column.name));
    for (const [name, type] of Object.entries({ nominated_at: 'INTEGER', nominated_by: 'TEXT',
      export_token_hash: 'TEXT', export_expires_at: 'INTEGER' })) {
      if (!columns.has(name)) db.exec(`ALTER TABLE works ADD COLUMN ${name} ${type}`);
    }
  },
  (db) => {
    const columns = new Set(db.prepare('PRAGMA table_info(users)').all().map((column) => column.name));
    if (!columns.has('email')) db.exec('ALTER TABLE users ADD COLUMN email TEXT');
    if (!columns.has('email_verified_at')) db.exec('ALTER TABLE users ADD COLUMN email_verified_at INTEGER');
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS users_email_unique ON users(email COLLATE NOCASE) WHERE email IS NOT NULL;
      CREATE TABLE IF NOT EXISTS email_codes (
        purpose TEXT NOT NULL CHECK (purpose IN ('bind', 'reset')),
        email_hash TEXT NOT NULL,
        code_hash TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        last_sent_at INTEGER NOT NULL,
        PRIMARY KEY (purpose, email_hash)
      );
      CREATE INDEX IF NOT EXISTS email_codes_expiry ON email_codes(expires_at);`);
  },
  (db) => {
    const columns = new Set(db.prepare('PRAGMA table_info(votes)').all().map((column) => column.name));
    if (!columns.has('compat_weights_json')) db.exec('ALTER TABLE votes ADD COLUMN compat_weights_json TEXT');
    if (!columns.has('compat_weight_source')) db.exec('ALTER TABLE votes ADD COLUMN compat_weight_source TEXT');
    if (!['source', 'task_id', 'created_at'].every((column) => columns.has(column))) return;
    const snapshot = JSON.parse(readFileSync(new URL('./show1/compat-data.json', import.meta.url), 'utf8'));
    const defaults = new Map(snapshot.prompts.map((prompt) => [snapshot.taskByRound[prompt.id], prompt.weights ?? null]));
    const history = new Map();
    const audits = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'audit'").get()
      ? db.prepare("SELECT task_id, at, id, detail FROM audit WHERE action = 'editorial' ORDER BY at, id").all() : [];
    for (const row of audits) {
      let detail;
      try { detail = JSON.parse(row.detail); } catch { continue; }
      if (detail?.face !== 'arena' || !Array.isArray(detail.weights)) continue;
      if (!history.has(row.task_id)) history.set(row.task_id, []);
      history.get(row.task_id).push({ at: row.at, weights: detail.weights });
    }
    const save = db.prepare('UPDATE votes SET compat_weights_json = ?, compat_weight_source = ? WHERE id = ?');
    for (const vote of db.prepare("SELECT id, task_id, created_at FROM votes WHERE source = 'show1' AND compat_weights_json IS NULL").all()) {
      const audit = history.get(vote.task_id)?.filter((entry) => entry.at <= vote.created_at).at(-1);
      const weights = audit?.weights ?? defaults.get(vote.task_id);
      if (weights) save.run(JSON.stringify(weights), audit ? 'audit' : 'original', vote.id);
    }
  },
  (db) => {
    const columns = new Set(db.prepare('PRAGMA table_info(guess_results)').all().map((column) => column.name));
    if (!columns.has('superseded')) db.exec('ALTER TABLE guess_results ADD COLUMN superseded INTEGER NOT NULL DEFAULT 0');
    db.exec(`CREATE TABLE IF NOT EXISTS guess_day_salts (day_key TEXT PRIMARY KEY, salt TEXT NOT NULL);
      UPDATE guess_results AS result SET superseded = 1
      WHERE superseded = 0 AND EXISTS (
        SELECT 1 FROM guess_results AS earlier
        WHERE earlier.day_key = result.day_key
        AND ((result.ip_hash IS NOT NULL AND earlier.ip_hash = result.ip_hash)
          OR (result.user_id IS NOT NULL AND earlier.user_id = result.user_id))
        AND (COALESCE(earlier.created_at, -9223372036854775808) < COALESCE(result.created_at, -9223372036854775808)
          OR (COALESCE(earlier.created_at, -9223372036854775808) = COALESCE(result.created_at, -9223372036854775808)
            AND earlier.id < result.id))
      );
      CREATE UNIQUE INDEX IF NOT EXISTS guess_result_ip_day ON guess_results(day_key, ip_hash) WHERE superseded = 0;
      CREATE UNIQUE INDEX IF NOT EXISTS guess_result_user_day ON guess_results(day_key, user_id) WHERE superseded = 0 AND user_id IS NOT NULL;`);
  },
  (db) => {
    const columns = new Set(db.prepare('PRAGMA table_info(works)').all().map((column) => column.name));
    const idCheck = (column) => `CHECK (${column} IS NULL OR (length(${column}) BETWEEN 1 AND 40 AND ${column} NOT GLOB '*[^a-z0-9.-]*'))`;
    for (const [name, type] of Object.entries({
      harness_id: `TEXT ${idCheck('harness_id')}`,
      harness_other: "TEXT NOT NULL DEFAULT '' CHECK (length(harness_other) <= 40)",
      harness_version: "TEXT NOT NULL DEFAULT '' CHECK (length(harness_version) <= 40)",
      provider_id: `TEXT ${idCheck('provider_id')}`,
      provider_other: "TEXT NOT NULL DEFAULT '' CHECK (length(provider_other) <= 40)",
    })) if (!columns.has(name)) db.exec(`ALTER TABLE works ADD COLUMN ${name} ${type}`);
    db.exec(`CREATE INDEX IF NOT EXISTS works_harness ON works (harness_id) WHERE deleted_at IS NULL AND harness_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS works_provider ON works (provider_id) WHERE deleted_at IS NULL AND provider_id IS NOT NULL;`);
  },
  (db) => {
    const columns = new Set(db.prepare('PRAGMA table_info(works)').all().map((column) => column.name));
    for (const [name, check] of Object.entries({
      model_version: 'length(model_version) <= 60',
      generation_mode: "generation_mode IN ('', 'single-turn', 'multi-turn', 'agent')",
      human_intervention: "human_intervention IN ('', 'none', 'prompt-guided', 'code-edited')",
      generated_on: "generated_on = '' OR (length(generated_on) = 10 AND generated_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]')",
      evidence_url: 'length(evidence_url) <= 2000',
    })) if (!columns.has(name)) db.exec(`ALTER TABLE works ADD COLUMN ${name} TEXT NOT NULL DEFAULT '' CHECK (${check})`);
  },
  (db) => {
    const columns = new Set(db.prepare('PRAGMA table_info(works)').all().map((column) => column.name));
    if (columns.has('tool')) db.exec(`UPDATE works SET harness_other = tool
      WHERE tool <> '' AND harness_id IS NULL AND harness_other = '';`);
    if (columns.has('vendor')) db.exec(`UPDATE works SET note =
      CASE WHEN note = '' THEN '' ELSE note || char(10) END || '手填模型厂商：' || vendor
      WHERE model_id IS NULL AND vendor <> '';`);
    // Preserve actors from old rows that have no corresponding audit entry.
    for (const [actor, at, actions, fallback] of [
      ['reviewed_by', 'reviewed_at', "'verified', 'questioned', 'unverified'", 'status'],
      ['deleted_by', 'deleted_at', "'delete'", "'delete'"],
    ]) if (columns.has(actor)) db.exec(`INSERT INTO audit (at, actor_id, actor_name, action, task_id, work_id, detail)
      SELECT COALESCE(works.${at}, works.updated_at), works.${actor}, COALESCE(users.name, works.${actor}),
        ${fallback}, works.task_id, works.id, 'Migrated from works.${actor}'
      FROM works LEFT JOIN users ON users.id = works.${actor}
      WHERE works.${actor} IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM audit WHERE work_id = works.id AND action IN (${actions})
          AND actor_id = works.${actor} AND at >= COALESCE(works.${at}, works.updated_at)
      );`);
    if (columns.has('model_name')) db.exec('ALTER TABLE works RENAME COLUMN model_name TO model_other');
    if (columns.has('model_name') || columns.has('model_other')) db.exec("UPDATE works SET model_other = '' WHERE model_id IS NOT NULL");
    db.exec('DROP INDEX IF EXISTS works_audience');
    for (const name of ['audience', 'tool', 'vendor', 'reviewed_by', 'deleted_by']) {
      if (columns.has(name)) db.exec(`ALTER TABLE works DROP COLUMN ${name}`);
    }
    db.exec(`CREATE INDEX IF NOT EXISTS audit_work_review ON audit(work_id, id DESC)
      WHERE action IN ('verified', 'questioned', 'unverified');`);
    const voteColumns = new Set(db.prepare('PRAGMA table_info(votes)').all().map((column) => column.name));
    if (voteColumns.has('identity_source')) db.exec('ALTER TABLE votes DROP COLUMN identity_source');
  },
  (db) => {
    const columns = new Set(db.prepare('PRAGMA table_info(works)').all().map((column) => column.name));
    if (!columns.has('moderation')) db.exec(`ALTER TABLE works ADD COLUMN moderation TEXT NOT NULL DEFAULT '{"status":"legacy"}'`);
  },
  // An avatar picked from the library; '' keeps the default derived from the user id.
  (db) => {
    const columns = new Set(db.prepare('PRAGMA table_info(users)').all().map((column) => column.name));
    if (!columns.has('avatar')) db.exec("ALTER TABLE users ADD COLUMN avatar TEXT NOT NULL DEFAULT ''");
  },
  // Which prompt version of a task an upload answers; '' for tasks with a single prompt.
  (db) => {
    const columns = new Set(db.prepare('PRAGMA table_info(works)').all().map((column) => column.name));
    if (!columns.has('prompt_variant')) db.exec("ALTER TABLE works ADD COLUMN prompt_variant TEXT NOT NULL DEFAULT ''");
  },
  // Existing questions remain public; new submissions require human approval.
  (db) => {
    const columns = new Set(db.prepare('PRAGMA table_info(questions)').all().map((column) => column.name));
    if (!columns.has('moderation')) db.exec(`ALTER TABLE questions ADD COLUMN moderation TEXT NOT NULL DEFAULT '{"status":"legacy"}'`);
    if (!columns.has('deleted_at')) db.exec('ALTER TABLE questions ADD COLUMN deleted_at INTEGER');
  },
  // Classify old platform questions from their tags, then their text-only format.
  (db) => {
    const columns = new Set(db.prepare('PRAGMA table_info(questions)').all().map((column) => column.name));
    if (!columns.has('category')) db.exec('ALTER TABLE questions ADD COLUMN category TEXT');
    db.exec(`UPDATE questions SET category = COALESCE(
      (SELECT value FROM json_each(questions.tags) WHERE value IN ('文学', '静态网页', '建模') ORDER BY key LIMIT 1),
      CASE WHEN json_array_length(templates) = 1 AND json_extract(templates, '$[0]') = 'text' THEN '文学' END
    ) WHERE category IS NULL`);
  },
  // Registration codes use the same storage and limits as binding and reset codes.
  (db) => {
    const schema = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'email_codes'").get().sql;
    if (schema.includes("'register'")) return;
    db.exec(`CREATE TABLE email_codes_v24 (
      purpose TEXT NOT NULL CHECK (purpose IN ('bind', 'reset', 'register')),
      email_hash TEXT NOT NULL,
      code_hash TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      last_sent_at INTEGER NOT NULL,
      PRIMARY KEY (purpose, email_hash)
    );
    INSERT INTO email_codes_v24 (purpose, email_hash, code_hash, expires_at, attempts, last_sent_at)
      SELECT purpose, email_hash, code_hash, expires_at, attempts, last_sent_at FROM email_codes;
    DROP TABLE email_codes;
    ALTER TABLE email_codes_v24 RENAME TO email_codes;
    CREATE INDEX email_codes_expiry ON email_codes(expires_at);`);
  },
  // Collapse registered and free-text providers into the two supported categories.
  (db) => {
    db.exec(`UPDATE works SET provider_id = CASE
      WHEN provider_id = 'official' THEN 'official'
      WHEN COALESCE(provider_id, '') <> '' OR provider_other <> '' THEN 'unofficial'
      ELSE NULL END, provider_other = ''`);
  },
  // Entertainment pool decoupled from the formal switch (2026-10-01): the Show1
  // entertainment face used to reuse show_arena for live works. Existing eligible
  // works keep their place in the pool; everything else opts in manually.
  (db) => {
    const columns = new Set(db.prepare('PRAGMA table_info(works)').all().map((column) => column.name));
    if (!columns.has('show_entertainment')) db.exec('ALTER TABLE works ADD COLUMN show_entertainment INTEGER NOT NULL DEFAULT 0');
    const overrideColumns = new Set(db.prepare('PRAGMA table_info(work_overrides)').all().map((column) => column.name));
    if (!overrideColumns.has('show_entertainment')) db.exec('ALTER TABLE work_overrides ADD COLUMN show_entertainment INTEGER NOT NULL DEFAULT 0');
    db.exec(`UPDATE works SET show_entertainment = 1
      WHERE status = 'verified' AND show_arena = 1
      AND json_extract(moderation, '$.status') IN ('legacy', 'approved')
      AND curated_as IS NULL AND deleted_at IS NULL`);
  },
  // Curated works join the entertainment pool through their override row: the
  // entertainment switch flips only that column so the formal faces stay untouched.
  (db) => {
    db.exec(`UPDATE work_overrides SET show_entertainment = 1
      WHERE show_arena = 1 AND show_entertainment = 0
      AND EXISTS (SELECT 1 FROM works WHERE works.id = work_overrides.work_id AND works.curated_as = work_overrides.work_id)`);
  },
  // Persistent daily representatives; refreshes also remember days with no eligible picks.
  (db) => {
    db.exec(`CREATE TABLE IF NOT EXISTS featured_picks (
      task_id TEXT NOT NULL,
      scope TEXT NOT NULL CHECK (scope IN ('cover', 'model')),
      model_key TEXT NOT NULL DEFAULT '',
      work_id TEXT NOT NULL,
      conservative REAL NOT NULL,
      picked_at INTEGER NOT NULL,
      PRIMARY KEY (task_id, scope, model_key)
    );
    CREATE TABLE IF NOT EXISTS featured_refreshes (
      task_id TEXT PRIMARY KEY,
      day TEXT NOT NULL
    );`);
  },
  // Questions name one or two domains; older ones start empty until a reviewer adds them.
  (db) => {
    const columns = new Set(db.prepare('PRAGMA table_info(questions)').all().map((column) => column.name));
    if (!columns.has('domains')) db.exec(`ALTER TABLE questions ADD COLUMN domains TEXT NOT NULL DEFAULT '[]'`);
  },
  // Preserve existing decisions while tracking future review separately for each face.
  (db) => {
    const columns = new Set(db.prepare('PRAGMA table_info(works)').all().map((column) => column.name));
    for (const column of ['reviewed_gallery_at', 'reviewed_arena_at']) {
      if (!columns.has(column)) db.exec(`ALTER TABLE works ADD COLUMN ${column} INTEGER`);
    }
    db.exec(`UPDATE works SET
      reviewed_gallery_at = COALESCE(reviewed_gallery_at, reviewed_at, updated_at),
      reviewed_arena_at = COALESCE(reviewed_arena_at, reviewed_at, updated_at)
      WHERE status IN ('verified', 'questioned')`);
  },
  // Authors acknowledge work review and moderation updates from their own work list.
  (db) => {
    const columns = new Set(db.prepare('PRAGMA table_info(users)').all().map((column) => column.name));
    if (!columns.has('works_seen_at')) db.exec('ALTER TABLE users ADD COLUMN works_seen_at INTEGER');
  },
  // Idle expiry supplements the existing absolute expiry. Old sessions use their
  // creation time until authenticated again; no expired session gets a new lease.
  (db) => {
    const columns = new Set(db.prepare('PRAGMA table_info(sessions)').all().map((column) => column.name));
    if (!columns.has('last_seen_at')) db.exec('ALTER TABLE sessions ADD COLUMN last_seen_at INTEGER');
    db.exec('UPDATE sessions SET last_seen_at = created_at WHERE last_seen_at IS NULL');
  },
  // Inbox routing for entertainment works, and display overrides for curated works.
  // 0 = ordinary, 1 = waiting in the arena inbox, 2 = assigned. No backfill.
  (db) => {
    const works = new Set(db.prepare('PRAGMA table_info(works)').all().map((column) => column.name));
    if (!works.has('entertainment_route')) db.exec('ALTER TABLE works ADD COLUMN entertainment_route INTEGER NOT NULL DEFAULT 0');
    const overrides = new Set(db.prepare('PRAGMA table_info(work_overrides)').all().map((column) => column.name));
    if (!overrides.has('display_json')) db.exec('ALTER TABLE work_overrides ADD COLUMN display_json TEXT');
  },
  // One verification stamps both faces. Fill stamps that an earlier per-face review left empty.
  (db) => {
    db.exec(`UPDATE works SET reviewed_arena_at = COALESCE(reviewed_arena_at, COALESCE(reviewed_gallery_at, updated_at))
      WHERE status = 'verified' AND reviewed_arena_at IS NULL AND deleted_at IS NULL`);
    db.exec(`UPDATE works SET reviewed_gallery_at = COALESCE(reviewed_gallery_at, updated_at)
      WHERE status = 'verified' AND reviewed_gallery_at IS NULL AND deleted_at IS NULL`);
  },
  // Gallery reactions moved from emoji to sticker ids; every earlier reaction, Show1 votes
  // included, is cleared once.
  (db) => {
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'reactions'").get()) db.exec('DELETE FROM reactions');
  },
  // Custom model vendors remain separate from author notes and registered identities.
  (db) => {
    const columns = new Set(db.prepare('PRAGMA table_info(works)').all().map((column) => column.name));
    if (!columns.has('model_vendor')) db.exec("ALTER TABLE works ADD COLUMN model_vendor TEXT NOT NULL DEFAULT ''");
  },
  // Stable public datapack addresses are indexes, never preview capabilities.
  (db) => {
    db.exec(`CREATE TABLE IF NOT EXISTS curated_content_keys (
      task_id TEXT NOT NULL,
      work_id TEXT NOT NULL,
      content_key TEXT NOT NULL UNIQUE CHECK (length(content_key) = 33 AND substr(content_key, 1, 1) = 'c'),
      PRIMARY KEY (task_id, work_id)
    );`);
  },
  // Creation-time authorship and persistent decisions over immutable package entries.
  Object.assign((db) => {
    // Foreign keys are disabled around this migration's transaction by openDatabase
    // so rebuilding users preserves dependent rows. member stays readable for legacy imports.
    const schema = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'").get().sql;
    if (!schema.includes("'moderator'")) {
      const next = schema.replace(/^CREATE TABLE ["`\[]?users["`\]]?/i, 'CREATE TABLE users_v38').replace("DEFAULT 'member'", "DEFAULT 'user'")
        .replace("role IN ('member', 'admin')", "role IN ('member', 'admin', 'moderator', 'user')");
      const indexes = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'users' AND sql IS NOT NULL").all();
      const columns = db.prepare('PRAGMA table_info(users)').all().map((column) => `"${column.name}"`).join(', ');
      db.exec(next);
      db.exec(`INSERT INTO users_v38 (${columns}) SELECT ${columns} FROM users; DROP TABLE users; ALTER TABLE users_v38 RENAME TO users;`);
      for (const { sql } of indexes) db.exec(sql);
    }
    db.exec("UPDATE users SET role = 'user' WHERE role = 'member'");
    for (const table of ['questions', 'works']) {
      const columns = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((column) => column.name));
      if (!columns.has('author_role')) db.exec(`ALTER TABLE ${table} ADD COLUMN author_role TEXT`);
    }
    const questions = new Set(db.prepare('PRAGMA table_info(questions)').all().map((column) => column.name));
    if (!questions.has('accepts_uploads')) db.exec('ALTER TABLE questions ADD COLUMN accepts_uploads INTEGER NOT NULL DEFAULT 1');
    if (!questions.has('cover_work')) db.exec('ALTER TABLE questions ADD COLUMN cover_work TEXT');
    const overrides = new Set(db.prepare('PRAGMA table_info(work_overrides)').all().map((column) => column.name));
    for (const [name, type] of Object.entries({ status: 'TEXT', reason: "TEXT NOT NULL DEFAULT ''", reviewer_id: 'TEXT', reviewed_at: 'INTEGER', deleted_at: 'INTEGER' })) {
      if (!overrides.has(name)) db.exec(`ALTER TABLE work_overrides ADD COLUMN ${name} ${type}`);
    }
    db.exec(`CREATE TABLE IF NOT EXISTS question_overrides (
      task_id TEXT PRIMARY KEY, display_json TEXT, moderation TEXT,
      accepts_uploads INTEGER, cover_work TEXT, deleted_at INTEGER,
      updated_by TEXT, updated_at INTEGER
    );
    UPDATE questions SET author_role = CASE
      WHEN json_extract(moderation, '$.reason') = '管理员创建' THEN 'admin'
      WHEN EXISTS (SELECT 1 FROM audit WHERE audit.task_id = questions.id AND audit.action = 'question-create-admin') THEN 'admin'
      ELSE COALESCE((SELECT CASE WHEN role IN ('admin', 'moderator') THEN role ELSE 'user' END FROM users WHERE users.id = questions.owner_id), 'user') END
      WHERE author_role IS NULL;
    UPDATE works SET author_role = CASE
      WHEN json_extract(moderation, '$.reason') = '管理员上传' THEN 'admin'
      WHEN EXISTS (SELECT 1 FROM audit WHERE audit.work_id = works.id AND (audit.action IN ('inbox-register', 'inbox-upload', 'admin-upload')
        OR (audit.action = 'content-review' AND json_valid(audit.detail) AND json_extract(audit.detail, '$.reason') = '管理员上传'))) THEN 'admin'
      ELSE COALESCE((SELECT CASE WHEN role IN ('admin', 'moderator') THEN role ELSE 'user' END FROM users WHERE users.id = works.owner_id), 'user') END
      WHERE author_role IS NULL;`);
  }, { foreignKeysOff: true }),
  // Question reference images keep upload ownership and their ordered association.
  (db) => {
    const columns = new Set(db.prepare('PRAGMA table_info(questions)').all().map((column) => column.name));
    if (!columns.has('reference_credit')) db.exec("ALTER TABLE questions ADD COLUMN reference_credit TEXT NOT NULL DEFAULT ''");
    db.exec(`CREATE TABLE IF NOT EXISTS reference_uploads (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL REFERENCES users(id),
      task_id TEXT,
      original_name TEXT NOT NULL,
      name TEXT NOT NULL,
      caption TEXT NOT NULL DEFAULT '',
      position INTEGER NOT NULL DEFAULT 0,
      ext TEXT NOT NULL,
      width INTEGER NOT NULL,
      height INTEGER NOT NULL,
      bytes INTEGER NOT NULL,
      sha256 TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS reference_uploads_task_position ON reference_uploads(task_id, position);
    CREATE INDEX IF NOT EXISTS reference_uploads_owner_created ON reference_uploads(owner_id, created_at);`);
  },
  // Last activity per account survives logout and session cleanup; sessions keep their own idle clock.
  (db) => {
    const columns = new Set(db.prepare('PRAGMA table_info(users)').all().map((column) => column.name));
    if (!columns.has('last_seen_at')) db.exec('ALTER TABLE users ADD COLUMN last_seen_at INTEGER');
    db.exec('UPDATE users SET last_seen_at = (SELECT MAX(last_seen_at) FROM sessions WHERE user_id = users.id) WHERE last_seen_at IS NULL');
  },
  // A senior admin's pinned rounds keep the model they fixed, so those ballots can be told apart later.
  (db) => {
    const columns = new Set(db.prepare('PRAGMA table_info(matches)').all().map((column) => column.name));
    if (columns.size && !columns.has('pin')) db.exec('ALTER TABLE matches ADD COLUMN pin TEXT');
  },
  // Community questions carry the same prompt version list packaged tasks use.
  (db) => {
    const columns = new Set(db.prepare('PRAGMA table_info(questions)').all().map((column) => column.name));
    if (!columns.has('prompt_variants')) db.exec("ALTER TABLE questions ADD COLUMN prompt_variants TEXT NOT NULL DEFAULT '[]'");
  },
  // Private, server-authoritative Guess friend matches. No single-player scores are changed.
  (db) => db.exec(`CREATE TABLE IF NOT EXISTS guess_friend_rooms (
    code TEXT PRIMARY KEY,
    host_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    guest_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    status TEXT NOT NULL,
    state TEXT NOT NULL CHECK(json_valid(state)),
    expires_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS guess_friend_host ON guess_friend_rooms(host_id, status);
  CREATE INDEX IF NOT EXISTS guess_friend_guest ON guess_friend_rooms(guest_id, status);
  CREATE INDEX IF NOT EXISTS guess_friend_expiry ON guess_friend_rooms(expires_at);`),
  // Levels, independent curated ballots and private standard-pair examinations.
  (db) => {
    const add = (table, columns) => {
      const existing = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name));
      for (const [name, type] of Object.entries(columns)) if (!existing.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
    };
    add('users', { member_level: 'INTEGER NOT NULL DEFAULT 0 CHECK(member_level IN (0,1))',
      level_since: 'INTEGER', level_source: "TEXT CHECK(level_source IN ('exam','admin'))" });
    add('matches', { visitor_hash: 'TEXT', ready_at: 'INTEGER', choice_received_at: 'INTEGER' });
    add('votes', { voter_level: 'INTEGER CHECK(voter_level BETWEEN 0 AND 3)', visitor_hash: 'TEXT' });
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS votes_visitor_pair ON votes(visitor_hash,pair_key) WHERE visitor_hash IS NOT NULL;
      CREATE INDEX IF NOT EXISTS matches_visitor ON matches(visitor_hash,created_at);
      CREATE TABLE IF NOT EXISTS arena_voter_state (
        actor_key TEXT PRIMARY KEY, guest_votes_remaining INTEGER NOT NULL DEFAULT 0,
        fast_streak INTEGER NOT NULL DEFAULT 0, challenge_required INTEGER NOT NULL DEFAULT 0,
        verified_at INTEGER, updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS curated_settings (
        id INTEGER PRIMARY KEY CHECK(id=1), counting_started_at INTEGER NOT NULL,
        revision INTEGER NOT NULL DEFAULT 1, updated_by TEXT, updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS curated_sections (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, sort_order INTEGER NOT NULL,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, updated_by TEXT);
      CREATE TABLE IF NOT EXISTS curated_questions (
        task_id TEXT PRIMARY KEY, section_id TEXT NOT NULL REFERENCES curated_sections(id) ON DELETE RESTRICT,
        selected_by TEXT, selected_at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS curated_question_section ON curated_questions(section_id);
      CREATE TABLE IF NOT EXISTS qualification_settings (
        id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL DEFAULT 1,
        question_count INTEGER NOT NULL DEFAULT 20, pass_percent INTEGER NOT NULL DEFAULT 80,
        updated_by TEXT, updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS qualification_pairs (
        id TEXT PRIMARY KEY, task_id TEXT NOT NULL, a_work TEXT NOT NULL, b_work TEXT NOT NULL,
        a_snapshot_json TEXT NOT NULL, b_snapshot_json TEXT NOT NULL,
        correct_answer TEXT NOT NULL CHECK(correct_answer IN ('a','b')), explanation TEXT NOT NULL DEFAULT '',
        enabled INTEGER NOT NULL DEFAULT 1, version INTEGER NOT NULL DEFAULT 1,
        created_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_by TEXT NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS qualification_attempts (
        id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        settings_version INTEGER NOT NULL, question_count INTEGER NOT NULL, pass_percent INTEGER NOT NULL,
        correct_required INTEGER NOT NULL, status TEXT NOT NULL CHECK(status IN ('active','completed','abandoned')),
        started_at INTEGER NOT NULL, finished_at INTEGER, correct_count INTEGER, passed INTEGER);
      CREATE INDEX IF NOT EXISTS qualification_user ON qualification_attempts(user_id,started_at);
      CREATE UNIQUE INDEX IF NOT EXISTS qualification_active ON qualification_attempts(user_id) WHERE status='active';
      CREATE TABLE IF NOT EXISTS qualification_attempt_items (
        id TEXT PRIMARY KEY, attempt_id TEXT NOT NULL REFERENCES qualification_attempts(id) ON DELETE CASCADE,
        position INTEGER NOT NULL, pair_id TEXT NOT NULL, pair_version INTEGER NOT NULL,
        question_json TEXT NOT NULL, a_snapshot_json TEXT NOT NULL, b_snapshot_json TEXT NOT NULL,
        correct_answer TEXT NOT NULL CHECK(correct_answer IN ('a','b')),
        a_token TEXT NOT NULL UNIQUE, b_token TEXT NOT NULL UNIQUE, token_expires_at INTEGER NOT NULL,
        ready_at INTEGER, answer TEXT CHECK(answer IN ('a','b')), answered_at INTEGER,
        UNIQUE(attempt_id,position));`);
    const now = Date.now();
    if (db.prepare('INSERT OR IGNORE INTO curated_settings(id,counting_started_at,updated_at) VALUES (1,?,?)').run(now, now).changes) {
      const section = db.prepare('INSERT OR IGNORE INTO curated_sections(id,name,sort_order,created_at,updated_at) VALUES (?,?,?,?,?)');
      section.run('web-design', '网页设计', 0, now, now);
      section.run('three-dimensional', '三维建模', 1, now, now);
      const question = db.prepare('INSERT OR IGNORE INTO curated_questions(task_id,section_id,selected_at) VALUES (?,?,?)');
      CURATED_BOARDS.frontend.taskIds.forEach((id, i) => question.run(id, i < 10 ? 'web-design' : 'three-dimensional', now));
    }
    db.prepare('INSERT OR IGNORE INTO qualification_settings(id,updated_at) VALUES (1,?)').run(now);
  },
  // Submission evidence and reversible ballot exclusions; old ballots have no invented IP.
  (db) => {
    const add = (table, columns) => {
      const existing = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name));
      for (const [name, type] of Object.entries(columns)) if (!existing.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
    };
    add('matches', { draw_ip: 'TEXT', draw_subnet: 'TEXT' });
    add('votes', { voided_at: 'INTEGER', voided_by: 'TEXT', void_reason: 'TEXT' });
    db.exec(`CREATE TABLE IF NOT EXISTS vote_risk_settings (
      id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL DEFAULT 1, recording_started_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS arena_choice_evidence (
        id INTEGER PRIMARY KEY, match_id TEXT NOT NULL, vote_id TEXT,
        submitted_at INTEGER NOT NULL, draw_created_at INTEGER NOT NULL,
        user_id TEXT, visitor_hash TEXT, task_id TEXT NOT NULL, choice TEXT NOT NULL,
        ip TEXT, subnet TEXT, draw_ip TEXT, draw_subnet TEXT, user_agent TEXT NOT NULL,
        ready_elapsed_ms INTEGER, turnstile_passed INTEGER NOT NULL DEFAULT 0, last_verified_at INTEGER,
        outcome TEXT NOT NULL, error_code TEXT, a_model TEXT, b_model TEXT);
      CREATE INDEX IF NOT EXISTS choice_evidence_time ON arena_choice_evidence(submitted_at);
      CREATE INDEX IF NOT EXISTS choice_evidence_ip ON arena_choice_evidence(ip,submitted_at);
      CREATE INDEX IF NOT EXISTS choice_evidence_subnet ON arena_choice_evidence(subnet,submitted_at);
      CREATE INDEX IF NOT EXISTS choice_evidence_user ON arena_choice_evidence(user_id,submitted_at);
      CREATE INDEX IF NOT EXISTS choice_evidence_visitor ON arena_choice_evidence(visitor_hash,submitted_at);
      CREATE INDEX IF NOT EXISTS choice_evidence_vote ON arena_choice_evidence(vote_id);`);
    db.prepare('INSERT OR IGNORE INTO vote_risk_settings(id,recording_started_at) VALUES (1,?)').run(Date.now());
  },
  // Website changelog: drafts stay private until explicitly published.
  (db) => db.exec(`CREATE TABLE IF NOT EXISTS changelog_entries (
    id INTEGER PRIMARY KEY,
    kind TEXT NOT NULL CHECK(kind IN ('feature','improve','fix','rule')),
    title TEXT NOT NULL, body TEXT NOT NULL,
    title_en TEXT NOT NULL DEFAULT '', body_en TEXT NOT NULL DEFAULT '',
    link TEXT NOT NULL DEFAULT '', published_on TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('draft','published')),
    created_by TEXT, updated_by TEXT,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS changelog_published ON changelog_entries(status,published_on DESC,id DESC);`),
  // Published announcements are pushed to visitors and stay available in the history.
  (db) => db.exec(`CREATE TABLE IF NOT EXISTS announcements (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    published_at INTEGER NOT NULL,
    created_by TEXT NOT NULL
  );`),
  // External moderation (dots): bearer tokens stored as SHA-256 only, an audit trail
  // of every token request, and an optional runtime override of MODERATION_MODE.
  // New tables only; existing works and their moderation JSON are not touched.
  (db) => db.exec(`CREATE TABLE IF NOT EXISTS moderation_tokens (
    id TEXT PRIMARY KEY,
    label TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL,
    created_by TEXT NOT NULL,
    revoked_at INTEGER,
    last_used_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS moderation_token_audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at INTEGER NOT NULL,
    token_id TEXT NOT NULL,
    token_label TEXT NOT NULL,
    action TEXT NOT NULL,
    task_id TEXT,
    work_id TEXT,
    reason TEXT,
    ip TEXT,
    outcome TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS moderation_token_audit_time ON moderation_token_audit(at);
  CREATE TABLE IF NOT EXISTS moderation_settings (
    id INTEGER PRIMARY KEY CHECK(id = 1),
    mode TEXT,
    updated_at INTEGER NOT NULL,
    updated_by TEXT NOT NULL
  );`),
  // Per-token scopes (existing tokens keep moderation only) and the cover history
  // behind dots cover uploads and their rollback. Old cover files are never removed.
  (db) => {
    if (!db.prepare('PRAGMA table_info(moderation_tokens)').all().some((column) => column.name === 'scopes')) {
      db.exec("ALTER TABLE moderation_tokens ADD COLUMN scopes TEXT NOT NULL DEFAULT 'moderation'");
    }
    db.exec(`CREATE TABLE IF NOT EXISTS cover_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      at INTEGER NOT NULL,
      work_id TEXT NOT NULL,
      task_id TEXT NOT NULL,
      action TEXT NOT NULL,
      previous TEXT,
      next TEXT,
      snapshot TEXT,
      actor_id TEXT NOT NULL,
      actor_name TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT '{}'
    );
    CREATE INDEX IF NOT EXISTS cover_history_work ON cover_history(work_id, id);`);
  },
  // Explicit dots administrator bindings; existing tokens and scopes are unchanged.
  (db) => {
    db.exec(`CREATE TABLE IF NOT EXISTS moderation_token_admins (
      token_id TEXT PRIMARY KEY REFERENCES moderation_tokens(id) ON DELETE CASCADE,
      actor_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      revision TEXT NOT NULL,
      bound_at INTEGER NOT NULL,
      bound_by TEXT NOT NULL
    );`);
    if (!db.prepare('PRAGMA table_info(moderation_token_audit)').all().some(column => column.name === 'actor_id')) {
      db.exec('ALTER TABLE moderation_token_audit ADD COLUMN actor_id TEXT');
    }
  },
  (db) => db.exec(`CREATE TABLE IF NOT EXISTS recapture_jobs (
    id TEXT PRIMARY KEY, token_id TEXT NOT NULL, actor_id TEXT NOT NULL, binding_revision TEXT NOT NULL,
    task_id TEXT NOT NULL, work_id TEXT NOT NULL, source_version TEXT NOT NULL, spec TEXT NOT NULL,
    state TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
    error_code TEXT, error_stage TEXT, outputs TEXT NOT NULL DEFAULT '{}'
  );
  CREATE INDEX IF NOT EXISTS recapture_jobs_expiry ON recapture_jobs(expires_at);
  CREATE INDEX IF NOT EXISTS recapture_jobs_owner ON recapture_jobs(token_id,created_at);`),
  // Restricted (gray) models: works whose model key is listed stay visible to senior admins only.
  (db) => db.exec(`CREATE TABLE IF NOT EXISTS restricted_models (
    model_key TEXT PRIMARY KEY, label TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, created_by TEXT NOT NULL DEFAULT ''
  );`),
  // Keep cold ballot reads in chronological order without sorting their identity JSON;
  // target the same user/task, disposable-round and attribution-audit predicates as readers.
  (db) => db.exec(`CREATE INDEX IF NOT EXISTS votes_arena_created ON votes(created_at)
    WHERE source = 'arena' AND voided_at IS NULL;
  CREATE INDEX IF NOT EXISTS votes_user_task ON votes(user_id, task_id);
  CREATE INDEX IF NOT EXISTS matches_disposable_expiry ON matches(expires_at)
    WHERE choice IS NULL OR user_id IS NULL;
  CREATE INDEX IF NOT EXISTS audit_action ON audit(action, id);`),
  // Guided blind voting trial, staff only: the matches drawn for it with the aspect each asked,
  // and its ballots, kept apart from votes so no board reads them. Ballot tables stay as they are.
  (db) => db.exec(`CREATE TABLE IF NOT EXISTS guided_matches (
    match_id TEXT PRIMARY KEY REFERENCES matches (id) ON DELETE CASCADE,
    aspect_id TEXT
  );
  CREATE TABLE IF NOT EXISTS guided_trial_votes (
    id TEXT PRIMARY KEY,
    match_id TEXT NOT NULL UNIQUE,
    user_id TEXT REFERENCES users (id) ON DELETE SET NULL,
    task_id TEXT NOT NULL,
    a_work TEXT NOT NULL,
    b_work TEXT NOT NULL,
    choice TEXT NOT NULL CHECK (choice IN ('a', 'b', 'tie')),
    tie_kind TEXT CHECK (tie_kind IN ('good', 'bad')),
    aspect_id TEXT,
    aspect_choice TEXT CHECK (aspect_choice IN ('a', 'b', 'tie')),
    aspect_tie_kind TEXT CHECK (aspect_tie_kind IN ('good', 'bad')),
    a_identity TEXT,
    b_identity TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS guided_trial_votes_task ON guided_trial_votes (task_id);`),
  // Recovered roles are separate from original vote snapshots and curated eligibility.
  (db) => db.exec(`CREATE TABLE IF NOT EXISTS legacy_vote_levels (
    vote_id TEXT PRIMARY KEY REFERENCES votes(id) ON DELETE CASCADE,
    level INTEGER NOT NULL CHECK(level IN (2, 3))
  );`),
  // v56: legacy trial rows retain their original before order.
  (db) => {
    for (const table of ['guided_matches', 'guided_trial_votes']) {
      if (!db.prepare(`PRAGMA table_info(${table})`).all().some(column => column.name === 'aspect_order'))
        db.exec(`ALTER TABLE ${table} ADD COLUMN aspect_order TEXT NOT NULL DEFAULT 'before' CHECK (aspect_order IN ('before', 'after'))`);
    }
    db.exec(`CREATE TABLE IF NOT EXISTS task_aspects_off (
      task_id TEXT NOT NULL, aspect_id TEXT NOT NULL,
      user_id TEXT REFERENCES users(id) ON DELETE SET NULL, created_at INTEGER NOT NULL,
      PRIMARY KEY(task_id, aspect_id));
    CREATE TABLE IF NOT EXISTS skip_reasons (
      match_id TEXT PRIMARY KEY, task_id TEXT NOT NULL,
      reason TEXT NOT NULL CHECK (reason IN ('recognized', 'broken', 'unsure')),
      a_identity TEXT, b_identity TEXT,
      user_id TEXT REFERENCES users(id) ON DELETE SET NULL, visitor_hash TEXT, created_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS skip_reasons_task ON skip_reasons(task_id);`);
  },
  // v57: raw measurements and administrator-maintained official prices; no seeded rates.
  (db) => db.exec(`CREATE TABLE IF NOT EXISTS work_usage (
    task_id TEXT NOT NULL, work_id TEXT NOT NULL,
    input INTEGER, cache_read INTEGER, cache_write INTEGER, output INTEGER, reasoning INTEGER, requests INTEGER, duration_sec REAL,
    created_name TEXT, updated_name TEXT, paid TEXT, source TEXT NOT NULL CHECK(source IN ('api','harness','bill','log')),
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL, updated_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY(task_id,work_id));
  CREATE TABLE IF NOT EXISTS model_prices (
    model_id TEXT NOT NULL, since TEXT NOT NULL, currency TEXT NOT NULL, input REAL NOT NULL, output REAL NOT NULL,
    cache_read REAL, cache_write REAL, url TEXT NOT NULL,
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL, updated_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY(model_id,since));
  CREATE TABLE IF NOT EXISTS pricing_meta (
    id INTEGER PRIMARY KEY CHECK(id=1), as_of TEXT, fx_as_of TEXT, fx TEXT NOT NULL DEFAULT '{}',
    updated_by TEXT REFERENCES users(id) ON DELETE SET NULL, updated_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS work_artifacts (
    task_id TEXT NOT NULL, work_id TEXT NOT NULL, artifact TEXT NOT NULL, updated_at INTEGER NOT NULL,
    PRIMARY KEY(task_id,work_id));`),
  // Batch grants for ordinary moderators. role_security_version invalidates a grant
  // when the role changes, including a later promotion back to moderator.
  (db) => {
    const columns = new Set(db.prepare('PRAGMA table_info(users)').all().map((column) => column.name));
    if (!columns.has('role_security_version')) {
      db.exec('ALTER TABLE users ADD COLUMN role_security_version INTEGER NOT NULL DEFAULT 0');
    }
    db.exec(`CREATE TABLE IF NOT EXISTS batch_devices (
      id TEXT PRIMARY KEY,
      device_code_hash TEXT NOT NULL UNIQUE,
      user_code TEXT NOT NULL UNIQUE,
      batch_id TEXT NOT NULL,
      client_name TEXT NOT NULL,
      payload_digest TEXT NOT NULL,
      plan_json TEXT NOT NULL,
      declared_compressed INTEGER NOT NULL,
      declared_expanded INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      status TEXT NOT NULL,
      user_id TEXT,
      approved_at INTEGER,
      role_security_version INTEGER,
      consumed_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS batch_devices_batch ON batch_devices(batch_id, status);
    CREATE TABLE IF NOT EXISTS batch_grants (
      id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      user_id TEXT NOT NULL,
      batch_id TEXT NOT NULL,
      device_id TEXT NOT NULL,
      payload_digest TEXT NOT NULL,
      allowed_tasks TEXT NOT NULL,
      role_security_version INTEGER NOT NULL,
      quotas_json TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      revoked_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS batch_grants_user ON batch_grants(user_id, batch_id);
    CREATE TABLE IF NOT EXISTS batch_works (
      user_id TEXT NOT NULL,
      batch_id TEXT NOT NULL,
      work_key TEXT NOT NULL,
      payload_digest TEXT NOT NULL,
      status TEXT NOT NULL,
      work_id TEXT,
      task_id TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, batch_id, work_key)
    );
    CREATE TABLE IF NOT EXISTS batch_reservations (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      batch_id TEXT NOT NULL,
      work_key TEXT NOT NULL,
      compressed_bytes INTEGER NOT NULL,
      expanded_bytes INTEGER NOT NULL,
      staging_bytes INTEGER NOT NULL,
      screenshot_bytes INTEGER NOT NULL,
      inodes INTEGER NOT NULL,
      state TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS batch_reservations_state ON batch_reservations(state);`);
  },
  (db) => {
    db.exec(`CREATE TABLE IF NOT EXISTS task_solve_status (
      task_id TEXT PRIMARY KEY,
      status TEXT NOT NULL,
      updated_by TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );`);
  },
  (db) => {
    db.exec(`CREATE TABLE IF NOT EXISTS task_subcategories (
      task_id TEXT PRIMARY KEY,
      subcategory TEXT NOT NULL,
      updated_by TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );`);
  },
  (db) => {
    const now = Date.now();
    const insert = db.prepare('INSERT OR IGNORE INTO curated_sections (id,name,sort_order,created_at,updated_at,updated_by) VALUES (?,?,(SELECT COALESCE(MAX(sort_order),-1)+1 FROM curated_sections),?,?,NULL)');
    const added = insert.run('language', '语言', now, now).changes + insert.run('music', '音乐', now, now).changes;
    if (added) db.prepare('UPDATE curated_settings SET revision=revision+1,updated_at=? WHERE id=1').run(now);
  },
  (db) => {
    db.exec("UPDATE task_subcategories SET subcategory = 'PDF' WHERE subcategory IN ('Word', 'PPT', 'Excel');");
  },
  // v63: the game category gets its curated section, after the existing ones.
  (db) => {
    const now = Date.now();
    const added = db.prepare('INSERT OR IGNORE INTO curated_sections (id,name,sort_order,created_at,updated_at,updated_by) VALUES (?,?,(SELECT COALESCE(MAX(sort_order),-1)+1 FROM curated_sections),?,?,NULL)')
      .run('game', '游戏', now, now).changes;
    if (added) db.prepare('UPDATE curated_settings SET revision=revision+1,updated_at=? WHERE id=1').run(now);
  },
  // v64: Lv2+, a moderator who may also review questions.
  (db) => {
    if (db.prepare('PRAGMA table_info(users)').all().some((column) => column.name === 'question_review')) return;
    db.exec('ALTER TABLE users ADD COLUMN question_review INTEGER NOT NULL DEFAULT 0 CHECK(question_review IN (0,1))');
  },
  // v65: batch upload keys let an admin register batches without website confirmation.
  // Only the SHA-256 of the key is stored; revoking a key also revokes its live grants.
  (db) => {
    db.exec(`CREATE TABLE IF NOT EXISTS batch_keys (
      id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      user_id TEXT NOT NULL,
      role_security_version INTEGER NOT NULL,
      label TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      revoked_at INTEGER,
      last_used_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS batch_keys_user ON batch_keys(user_id);
    CREATE INDEX IF NOT EXISTS batch_keys_expires ON batch_keys(expires_at);`);
    if (!db.prepare('PRAGMA table_info(batch_grants)').all().some((column) => column.name === 'key_id')) {
      db.exec('ALTER TABLE batch_grants ADD COLUMN key_id TEXT');
    }
  },
  // What automatic review has cost so far, per provider address (see createModerationBudget).
  (db) => db.exec(`CREATE TABLE IF NOT EXISTS moderation_spend (
    provider TEXT PRIMARY KEY,
    micro_yuan INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );`),
];

// Exported so tests can build databases at an intermediate schema version.
export { MIGRATIONS };

export function openDatabase(file) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;');
  const { user_version: version } = db.prepare('PRAGMA user_version').get();
  for (let step = version; step < MIGRATIONS.length; step++) {
    if (MIGRATIONS[step].foreignKeysOff) db.exec('PRAGMA foreign_keys = OFF');
    try {
      transaction(db, () => {
        if (typeof MIGRATIONS[step] === 'function') MIGRATIONS[step](db);
        else db.exec(MIGRATIONS[step]);
        db.exec(`PRAGMA user_version = ${step + 1}`);
      });
    } finally {
      if (MIGRATIONS[step].foreignKeysOff) db.exec('PRAGMA foreign_keys = ON');
    }
  }
  return db;
}

export function transaction(db, run) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = run();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
