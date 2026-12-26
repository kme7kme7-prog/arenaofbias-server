// Blind comparisons and the leaderboard.
//
// The server draws every pair, so a voter never chooses what to vote on. A match carries two
// opaque content tokens; the frames load from those tokens, so neither the page nor the
// frame address reveals which work (or model) is on which side until the vote is in.
//
// Sampling follows arenaofbias: first two different entries (model + effort), then one work
// of each, so an entry with many works is not shown more often. Pairs are weighted towards
// entries with few comparisons, prefer entries of similar strength, and avoid the previous
// round's works, ordinary voters' own uploads and pairs the voter has already judged.
// A senior admin may pin a model: every pair then holds one of its works, on a random side, against
// an established entry of another model, and the ballot counts as usual.
import { randomBytes, createHash } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { effortKey, entityKey, modelKey, providerOf } from './catalog.mjs';
import { transaction } from './db.mjs';
import { fail, HttpError } from './http.mjs';
import { rankEntries, rankWorks } from './ranking.mjs';
import { createCurated } from './curated-boards.mjs';
import { createLeaderboardCache } from './leaderboard-cache.mjs';
import { createSharedRead } from './shared-read.mjs';
import { startLeaderboardWarmup } from './leaderboard-warmup.mjs';
import { generationOf } from './generation.mjs';
import { isTextTask, isAiJudgedTask, isTrialTask } from './categories.mjs';
import { isSenior, isStaff, levelOf } from './roles.mjs';
import { checkTiming, minimumViewingTimes, timing } from './arena-voter-state.mjs';
import { manualCorrections, resolveRetiredModel, voteAttribution, votesBeforeTaskMove } from './vote-attribution.mjs';
import { ALL_WORKS, createRestricted, seesRestricted } from './restricted.mjs';
import { ASPECTS, pickAspect, publicAspect, trialScores } from './aspects.mjs';

const MATCH = { tierWidth: 150, sameTierRate: 0.9, blowoutGap: 400, rerolls: 2, cooldownRounds: 6, cooldownMs: 15 * 60e3 };
const ANONYMOUS_MATCH_MAX = 10000;
// Keep the basis exemption bound to its account ID, not a mutable name or staff role.
const GUIDED_BASIS_USER_ID = '2b2170691c51c6c8';
// The dense solver grows roughly cubically with entry count: 40 entries took
// 112–128 ms locally, while 1000 blocked the main thread for 2.45 s. Use a
// 40-entry cutoff so ordinary multi-model boards cannot block session requests.
const RANK_WORKER_ENTRY_THRESHOLD = 40;
const LEADERBOARD_MINIMUM_GAMES = 21;
const TASK_MINIMUM_GAMES = 10;
const EXCLUDED_LEADERBOARD_MODEL = 'x:claude opus 5.5 + 9 个 deepseek v4.1 flash 1017 子智能体';
const publishedRows = (rows, minimumGames = LEADERBOARD_MINIMUM_GAMES) => rows.filter((row) => row.games >= minimumGames
  && row.key.split('|')[0] !== EXCLUDED_LEADERBOARD_MODEL).map((row, i) => ({ ...row, rank: i + 1 }));
export const pairKey = (taskId, a, b) => `${taskId}:${[a, b].sort().join('+')}`;
const token = () => `m${randomBytes(16).toString('hex')}`;
// `digest` pins the exact content: the packaged entry page or the uploaded file digest.
const identityOf = (work, digest = work.digest ?? null) => ({
  taskId: work.taskId, id: work.id, digest,
  title: work.title, modelId: work.modelId, modelName: work.modelName,
  vendor: work.vendor, effort: work.effort, effortKey: effortKey(work.effort),
  harnessId: work.harnessId ?? null, providerId: providerOf(work.providerId, work.providerOther),
  ...generationOf(work),
  modelKey: modelKey(work), configKey: entityKey(work), ownerId: work.ownerId,
});
// Guided blind voting trial. A staff member's match drawn with `guided` may ask one aspect question
// (测评点) alongside the overall one; its ballot goes to guided_trial_votes and no board reads it.
// An overall tie may say whether both works were good or both bad. Ordinary matches take neither.
function ballotOf(guided, choice, { tieKind = null, aspect = null } = {}) {
  if (!guided) {
    if (tieKind != null || aspect != null) fail(400, '选择无效');
    return { tieKind: null, aspect: null };
  }
  const kindOf = (kind, pick) => {
    if (kind == null) return null;
    if (pick !== 'tie' || !['good', 'bad'].includes(kind)) fail(400, '选择无效');
    return kind;
  };
  const overall = kindOf(tieKind, choice);
  // Leaving the aspect out skips only that question.
  if (aspect == null || choice === 'skip') return { tieKind: overall, aspect: null };
  if (typeof aspect !== 'object' || !guided.aspect_id || aspect.id !== guided.aspect_id || !['a', 'b', 'tie'].includes(aspect.choice))
    fail(400, '细项选择无效', 'invalid_aspect');
  return { tieKind: overall, aspect: { id: aspect.id, choice: aspect.choice, tieKind: kindOf(aspect.tieKind, aspect.choice) } };
}
const fromIdentity = (text) => {
  if (!text) return null;
  const { harnessVersion, modelVersion, generatedOn, evidenceUrl, providerOther, providerName, ...identity } = JSON.parse(text);
  return { ...identity, ...generationOf(identity), providerId: providerOf(identity.providerId, providerOther || providerName) };
};

export function createArena({ db, catalog, library, limits, random = Math.random, revision = () => '', curated: curation = null, maintenance = true }) {
  curation ??= createCurated({ db, catalog, library });
  const readBatch = (read) => catalog.withSnapshot ? catalog.withSnapshot(read) : read();
  // Restricted (gray) works: public boards drop every ballot that touches one, so public
  // scores and counts never move because of them; senior boards are cached separately.
  const restricted = library.restricted ?? createRestricted(db);
  const roleOf = db.prepare('SELECT role FROM users WHERE id = ?');
  const q = {
    insertMatch: db.prepare('INSERT INTO matches (id, user_id, task_id, a_work, b_work, a_token, b_token, created_at, expires_at, datapack_root, datapack_version, a_identity, b_identity, pin, visitor_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'),
    match: db.prepare('SELECT * FROM matches WHERE id = ?'),
    lastMatch: db.prepare('SELECT * FROM matches WHERE user_id = ? AND task_id = ? ORDER BY created_at DESC LIMIT 1'),
    recentReveals: db.prepare("SELECT task_id, a_work, b_work, decided_at FROM matches WHERE user_id = ? AND choice IN ('a', 'b', 'tie') ORDER BY created_at DESC LIMIT ?"),
    matchByToken: db.prepare('SELECT * FROM matches WHERE (a_token = ? OR b_token = ?) AND expires_at > ?'),
    decide: db.prepare('UPDATE matches SET choice = ?, decided_at = ? WHERE id = ? AND choice IS NULL'),
    purge: db.prepare('DELETE FROM matches WHERE expires_at <= ? AND (choice IS NULL OR user_id IS NULL) AND id NOT IN (SELECT match_id FROM votes)'),
    anonymousMatches: db.prepare('SELECT COUNT(*) AS n FROM matches WHERE user_id IS NULL AND id NOT IN (SELECT match_id FROM votes)'),
    insertVote: db.prepare("INSERT INTO votes (id, match_id, user_id, task_id, a_work, b_work, pair_key, choice, created_at, a_identity, b_identity, source, voter_level, visitor_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'arena', ?, ?)"),
    visitorPair: db.prepare('SELECT 1 FROM votes WHERE visitor_hash=? AND pair_key=?'),
    visitorPairs: db.prepare('SELECT pair_key,a_work,b_work FROM votes WHERE visitor_hash=? AND task_id=?'),
    votedPair: db.prepare('SELECT 1 FROM votes WHERE user_id = ? AND pair_key = ?'),
    votedPairs: db.prepare('SELECT pair_key, a_work, b_work FROM votes WHERE user_id = ? AND task_id = ?'),
    votes: db.prepare("SELECT id, user_id, task_id, a_work, b_work, choice, created_at, a_identity, b_identity, a_correction, b_correction, voter_level, visitor_hash FROM votes WHERE source = 'arena' AND voided_at IS NULL ORDER BY created_at"),
    votesOfTask: db.prepare("SELECT id, user_id, task_id, a_work, b_work, choice, created_at, a_identity, b_identity, a_correction, b_correction, voter_level, visitor_hash FROM votes WHERE task_id = ? AND source = 'arena' AND voided_at IS NULL ORDER BY created_at"),
    riskRevision: db.prepare('SELECT revision FROM vote_risk_settings WHERE id=1'),
    staffVoters: db.prepare("SELECT id FROM users WHERE role IN ('admin', 'moderator') ORDER BY id"),
    userVotes: db.prepare('SELECT COUNT(*) AS n FROM votes WHERE user_id = ?'),
    correctA: db.prepare('UPDATE votes SET a_correction = ? WHERE id = ?'),
    correctB: db.prepare('UPDATE votes SET b_correction = ? WHERE id = ?'),
    vote: db.prepare('SELECT * FROM votes WHERE id = ?'),
    guided: db.prepare('SELECT aspect_id, aspect_order FROM guided_matches WHERE match_id = ?'),
    insertGuided: db.prepare('INSERT INTO guided_matches (match_id, aspect_id, aspect_order) VALUES (?, ?, ?)'),
    insertTrial: db.prepare('INSERT INTO guided_trial_votes (id, match_id, user_id, task_id, a_work, b_work, choice, tie_kind, aspect_id, aspect_choice, aspect_tie_kind, a_identity, b_identity, created_at, aspect_order) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'),
    trialAspects: db.prepare('SELECT aspect_id, COUNT(*) AS n FROM guided_trial_votes WHERE task_id = ? AND aspect_choice IS NOT NULL GROUP BY aspect_id'),
    trialRevision: db.prepare('SELECT COUNT(*) AS n, MAX(rowid) AS latest FROM guided_trial_votes'),
    trialVotes: db.prepare('SELECT user_id, choice, aspect_id, aspect_choice, a_identity, b_identity, created_at, aspect_order FROM guided_trial_votes WHERE aspect_id IS NOT NULL ORDER BY created_at, rowid'),
    audit: db.prepare('INSERT INTO audit (at, actor_id, actor_name, action, task_id, work_id, detail) VALUES (?, ?, ?, ?, ?, ?, ?)'),
  };

  let lastCleanup = 0;
  const cleanupExpiredMatches = (now = Date.now()) => {
    const result = q.purge.run(now);
    lastCleanup = now;
    return result.changes;
  };
  if (maintenance) cleanupExpiredMatches();

  // Match sampling and totals stay live; public boards publish on a ten-minute cadence.
  let cache = new Map();
  const matchRatings = new Map();
  const publishedBoards = createLeaderboardCache();
  const publishedV3Families = createLeaderboardCache();
  const seniorV3Families = createLeaderboardCache();
  const guidedCache = new Map();
  let readRevision = null;
  let totalsRevision = 0;
  let warmup = null;
  const invalidate = ({ votesOnly = false, task = null } = {}) => {
    cache = new Map();
    guidedCache.clear();
    if (votesOnly && task) matchRatings.delete(task);
    else matchRatings.clear();
    seniorV3Families.clear();
    if (!votesOnly) {
      totalsRevision++;
      publishedBoards.clear();
      publishedV3Families.clear();
    }
  };
  const currentRevision = (snapshot) => {
    const staffRevision = JSON.stringify(q.staffVoters.all().map(user => user.id));
    const next = `${snapshot.version}|${revision()}|${curation.revision()}|${q.riskRevision.get().revision}|${staffRevision}|${restricted.revision()}`;
    if (readRevision !== next) {
      invalidate();
      readRevision = next;
    }
    return next;
  };

  // Moderation controls which ballots count, including withdrawn / arena-off works.
  // Content is pinned by ID + digest; attribution and provenance follow current works
  // unless explicitly corrected by an admin. Missing digests retain saved identities.
  // Both resolved sides must match provenance filters.
  const provenanceMatch = (filters, item) => ['harness', 'provider'].every((field) => {
    const want = filters[field];
    const id = field === 'provider' ? providerOf(item.providerId, item.providerOther || item.providerName) : item.harnessId ?? null;
    return !want || (want === 'unset' ? !id : id === want);
  });

  async function validVotes(taskId, snapshot) {
    const staffVoters = new Set(q.staffVoters.all().map(user => user.id));
    const legacyLevels = new Map(db.prepare('SELECT vote_id, level FROM legacy_vote_levels').all().map(row => [row.vote_id, row.level]));
    const identities = new Map();
    const savedIdentity = (text) => {
      if (!identities.has(text)) identities.set(text, fromIdentity(text));
      return identities.get(text);
    };
    const works = new Map();
    const tasks = new Map();
    const aiJudged = (id) => {
      if (!tasks.has(id)) {
        const t = catalog.task(id);
        tasks.set(id, isAiJudgedTask(t) || isTrialTask(t));
      }
      return tasks.get(id);
    };
    const lookup = (task, id) => {
      const key = `${task}/${id}`;
      if (!works.has(key)) {
        const work = library.ballotWork(task, id, snapshot, ALL_WORKS);
        works.set(key, library.countsVotes(work) ? work : null);
      }
      return works.get(key);
    };
    const manual = manualCorrections(db);
    const moved = votesBeforeTaskMove(db);
    const attributed = new Map();
    const resolveSide = (row, side, identity, work) => {
      const correction = row[`${side}_correction`];
      // A normal ballot's identity and current work can be reused for every vote with
      // the same content. Corrections are ballot-specific and moved votes may use another task.
      if (correction || row.task_id !== work.taskId) {
        return { ...voteAttribution(row, side, identity, fromIdentity(correction), work, snapshot, manual), taskId: row.task_id };
      }
      if (!attributed.has(work)) attributed.set(work, new Map());
      const byIdentity = attributed.get(work);
      if (!byIdentity.has(identity)) {
        byIdentity.set(identity, { ...voteAttribution(row, side, identity, null, work, snapshot, manual), taskId: row.task_id });
      }
      return byIdentity.get(identity);
    };
    const votes = [];
    const rows = taskId ? q.votesOfTask.all(taskId) : q.votes.all();
    for (let i = 0; i < rows.length; i += 100) {
      await new Promise((resolve) => setImmediate(resolve));
      readBatch(() => {
        for (const row of rows.slice(i, i + 100)) {
          if (aiJudged(row.task_id)) continue;
          if (moved(row)) continue;
          if (!row.a_identity || !row.b_identity) continue;
          const aIdentity = savedIdentity(row.a_identity), bIdentity = savedIdentity(row.b_identity);
          // A moved upload changes the ballot task; its opponent can remain in the old task.
          const a = lookup(row.task_id, row.a_work) ?? lookup(aIdentity.taskId, row.a_work);
          const b = lookup(row.task_id, row.b_work) ?? lookup(bIdentity.taskId, row.b_work);
          if (a && b) {
            const left = resolveSide(row, 'a', aIdentity, a);
            const right = resolveSide(row, 'b', bIdentity, b);
            const vote = {
              a: left, b: right,
              restricted: [a, b, aIdentity, bIdentity, left, right].some((item) => restricted.isRestrictedWork(item)),
              choice: row.choice, userId: row.user_id ?? row.visitor_hash ?? `vote:${row.id}`,
              voterLevel: row.voter_level, createdAt: row.created_at, staffVoter: staffVoters.has(row.user_id),
              publicWeight: row.user_id == null && row.visitor_hash != null ? 0.5
                : (row.voter_level ?? legacyLevels.get(row.id) ?? 0) >= 1 ? 1.25 : 1,
            };
            votes.push(vote);
          }
        }
      });
    }
    return votes;
  }

  async function countedVotes(taskId, snapshot, keyOf, filters = null, taskIds = null, curatedScope = null, senior = false) {
    const cacheKey = `${snapshot.version}|ballots|${taskId ?? '*'}`;
    const activeCache = cache;
    if (!activeCache.has(cacheKey)) {
      const pending = validVotes(taskId, snapshot);
      activeCache.set(cacheKey, pending);
      void pending.catch(() => { if (activeCache.get(cacheKey) === pending) activeCache.delete(cacheKey); });
    }
    const all = await activeCache.get(cacheKey);
    const votes = [], rankedKeys = new Set();
    for (let i = 0; i < all.length; i += 100) {
      await new Promise((resolve) => setImmediate(resolve));
      for (const vote of all.slice(i, i + 100)) {
        if (taskIds && !taskIds.has(vote.a.taskId)) continue;
        if (vote.restricted && !senior) continue;
        // Current admins and moderators also contribute their valid historical ballots.
        if (curatedScope && !vote.staffVoter && (!(vote.voterLevel >= 1) || vote.createdAt < curatedScope.startedAt)) continue;
        if (filters && !(provenanceMatch(filters, vote.a) && provenanceMatch(filters, vote.b))) continue;
        votes.push(vote);
        const left = keyOf(vote.a), right = keyOf(vote.b);
        if (left !== right && rankedKeys.size <= RANK_WORKER_ENTRY_THRESHOLD) {
          rankedKeys.add(left);
          rankedKeys.add(right);
        }
      }
    }
    return { votes, rankedEntryCount: rankedKeys.size };
  }

  const describe = (work, by) => ({
    model: work.modelId,
    modelName: work.modelName,
    vendor: work.vendor,
    effort: by === 'model' ? '' : work.effort,
  });

  function voteTotals(votes, keyOf) {
    const voters = new Set(), entries = new Set(), tasks = new Set();
    let count = 0;
    for (const vote of votes) {
      const a = keyOf(vote.a), b = keyOf(vote.b);
      if (a === b) continue;
      count++;
      voters.add(vote.userId);
      entries.add(a); entries.add(b);
      tasks.add(vote.a.taskId);
    }
    return { votes: count, voters: voters.size, entries: entries.size, tasks: tasks.size };
  }

  // Bootstrap needs counts, not a fit or every category's standings. Keep the
  // exact same ballot validation and invalidation as the leaderboard.
  function totals(snapshot = catalog.snapshot()) {
    currentRevision(snapshot);
    const cacheKey = `${snapshot.version}|totals`;
    if (cache.has(cacheKey)) return cache.get(cacheKey);
    const activeCache = cache;
    const keyOf = (work) => work.configKey ?? entityKey(work);
    const pending = Promise.resolve().then(async () => {
      const { votes } = await countedVotes(null, snapshot, keyOf);
      return voteTotals(votes, keyOf);
    });
    activeCache.set(cacheKey, pending);
    void pending.catch(() => { if (activeCache.get(cacheKey) === pending) activeCache.delete(cacheKey); });
    return pending;
  }

  // Only the activity display may lag new ballots. Retractions, corrections and
  // changes to the visible catalog must also supersede any in-flight count.
  const activityTotals = createSharedRead({
    revision: () => {
      currentRevision(catalog.snapshot());
      return totalsRevision;
    },
    ttl: 30_000,
    read: () => totals(),
  });

  function rankOffThread(votes, by, rankedEntryCount, diminishVoterWeight = false, scoring = 2) {
    if (by === 'work' && rankedEntryCount <= RANK_WORKER_ENTRY_THRESHOLD)
      return Promise.resolve(rankWorks(votes, (work) => work.configKey ?? entityKey(work)));
    if (scoring < 3 && rankedEntryCount <= RANK_WORKER_ENTRY_THRESHOLD) {
      const modelOf = (work) => work.modelKey ?? modelKey(work);
      const keyOf = by === 'model' ? modelOf : (work) => work.configKey ?? entityKey(work);
      return Promise.resolve(rankEntries(votes, keyOf, { ...limits, voterModelKey: diminishVoterWeight ? modelOf : null }));
    }
    return new Promise((resolve, reject) => {
      const worker = new Worker(new URL('./ranking-worker.mjs', import.meta.url), { workerData: { votes, by, limits, diminishVoterWeight, scoring } });
      worker.once('message', resolve);
      worker.once('error', reject);
      worker.once('exit', (code) => { if (code !== 0) reject(new Error(`Ranking worker exited with ${code}`)); });
    });
  }

  function ratingsForMatch(taskId, snapshot, senior) {
    currentRevision(snapshot);
    if (!matchRatings.has(taskId)) matchRatings.set(taskId, new Map());
    const ratings = matchRatings.get(taskId);
    if (ratings.has(senior)) return ratings.get(senior);
    const keyOf = (work) => work.configKey ?? entityKey(work);
    const pending = countedVotes(taskId, snapshot, keyOf, null, null, null, senior)
      .then(({ votes, rankedEntryCount }) => rankOffThread(votes, 'config', rankedEntryCount))
      .then((rows) => rows.map(({ key, score, games }) => ({ key, score, games })));
    ratings.set(senior, pending);
    void pending.catch(() => { if (ratings.get(senior) === pending) ratings.delete(senior); });
    return pending;
  }

  function workScores(taskId, snapshot = catalog.snapshot()) {
    currentRevision(snapshot);
    if (isAiJudgedTask(catalog.task(taskId)) || isTextTask(catalog.task(taskId)) || isTrialTask(catalog.task(taskId))) return Promise.resolve([]);
    const cacheKey = `${snapshot.version}|${taskId}|work`;
    if (cache.has(cacheKey)) return cache.get(cacheKey);
    const activeCache = cache;
    const pending = Promise.resolve().then(async () => {
      const { votes, rankedEntryCount } = await countedVotes(taskId, snapshot, (work) => work.id);
      return rankOffThread(votes, 'work', rankedEntryCount);
    });
    activeCache.set(cacheKey, pending);
    void pending.catch(() => { if (activeCache.get(cacheKey) === pending) activeCache.delete(cacheKey); });
    return pending;
  }

  // Reuse the v3 published category family, including its qualification and refresh policy.
  async function guidedPriors(by, senior, category = null) {
    const board = await leaderboardSnapshot({ category, audience: 'public', by, senior, scoring: 3 });
    return new Map(board.rows.filter(row => Number.isFinite(row.score)).map(row => [row.key, row.score]));
  }

  // `category` (the datapack's task category, e.g. 建模) scores only that category's tasks;
  // `domain` (e.g. 化学) only tasks naming it, and the two combine. A task with two domains
  // counts fully in both. The unscoped board also reports each entry's rank inside every category.
  // Totals count only comparisons the fit used: votes between works of one entry drop out.
  function leaderboard({ task = null, category = null, domain = null, board = null, audience = null, sectionId = null, by = 'config', snapshot = null, harness = null, provider = null, senior = false, weightedTrial = false, scoring = 2, categorySnapshots = null } = {}) {
    if (board && (board !== 'frontend' || audience === 'public' || sectionId)) fail(400, '精选榜筛选无效', 'invalid_query');
    audience ??= board ? 'curated' : 'public';
    if (!['public','curated'].includes(audience) || (sectionId && audience !== 'curated')) fail(400, '榜单筛选无效', 'invalid_query');
    if (audience === 'curated') scoring = 2;
    const v3 = scoring >= 3;
    const curated = audience === 'curated' ? curation.scope(sectionId) : null;
    if (curated && (task || category || domain)) fail(400, '精选榜筛选无效', 'invalid_query');
    const archive = snapshot ?? catalog.snapshot();
    currentRevision(archive);
    const filters = harness || provider ? { harness, provider } : null;
    const cacheKey = `${archive.version}|${task ?? '*'}|${category ?? '*'}|${domain ?? '*'}|${audience}|${sectionId ?? '*'}|${curated?.revision ?? ''}|${by}${filters ? `|${harness ?? ''}|${provider ?? ''}` : ''}${senior ? '|senior' : ''}${weightedTrial ? '|weighted-trial' : ''}${v3 ? '|v3' : ''}`;
    const publishedComposite = v3 && categorySnapshots;
    if (!publishedComposite && cache.has(cacheKey)) return cache.get(cacheKey);
    const activeCache = cache;
    const pending = Promise.resolve().then(async () => {
      const keyOf = (work) => by === 'model' ? (work.modelKey ?? modelKey(work)) : (work.configKey ?? entityKey(work));
      const rankedTasks = readBatch(() => (task ? [catalog.task(task)].filter(Boolean) : catalog.tasks()).filter((t) => !isAiJudgedTask(t) && !isTrialTask(t)));
      const selected = curated && new Set(curated.taskIds);
      const scoped = curated || category || domain ? rankedTasks.filter((t) => (!selected || selected.has(t.id)) && (!category || t.category === category) && (!domain || t.domains?.includes(domain))) : null;
      const { votes, rankedEntryCount } = await countedVotes(task, archive, keyOf, filters, scoped && new Set(scoped.map((t) => t.id)), curated, senior);
      const ranked = await rankOffThread(votes, by, rankedEntryCount, (weightedTrial || v3) && audience === 'public', scoring);
      // Qualification always uses the same scoped model fit, including in configuration view.
      // Keep all valid opponents in the fit; qualification changes membership, not ballot history.
      let qualifiedModels, provisionalModels;
      if (curated) {
        const modelBoard = by === 'model' ? null : await leaderboard({ audience: 'curated', sectionId, by: 'model', snapshot: archive, harness, provider, senior });
        const modelRows = modelBoard ? modelBoard.rows : ranked;
        // Match Gallery's visible registry (modelPool also contains guessing-game-only entries).
        const registered = archive.models();
        const nameKey = (name) => String(name ?? '').normalize('NFKC').toLowerCase().replace(/[\s_-]+/g, '');
        const ids = new Set(registered.map((model) => model.id));
        const names = new Set(registered.flatMap((model) => [model.name, ...(model.aliases ?? [])].map(nameKey)));
        const registeredRow = (row) => ids.has(row.sample?.modelId ?? row.model) || names.has(nameKey(row.sample?.modelName ?? row.modelName));
        qualifiedModels = new Set(modelRows.filter((row) => row.games >= LEADERBOARD_MINIMUM_GAMES && registeredRow(row))
          .map((row) => row.key));
        provisionalModels = modelBoard ? modelBoard.scope.provisionalModels : modelRows.filter(row => row.provisional && registeredRow(row)).length;
      }
      const qualifies = (work) => !qualifiedModels || qualifiedModels.has(work.modelKey ?? modelKey(work));
      const pool = [];
      for (const selectedTask of scoped ?? rankedTasks) {
        pool.push(...readBatch(() => library.eligible(selectedTask.id, archive, senior ? ALL_WORKS : null)
          .filter((work) => !filters || provenanceMatch(filters, work))));
        await new Promise((resolve) => setImmediate(resolve));
      }
      let standings;
      const categoryBoards = {};
      if (!task && !category && !domain && !curated) {
        standings = {};
        for (const name of publishedComposite ? Object.keys(categorySnapshots) : new Set(rankedTasks.map((t) => t.category).filter(Boolean))) {
          const board = publishedComposite ? categorySnapshots[name] : await leaderboard({ category: name, by, snapshot: v3 ? archive : snapshot, harness, provider, senior, weightedTrial, scoring });
          categoryBoards[name] = board.rows;
          if (board.rows.length) standings[name] = Object.fromEntries(board.rows.map((row) => [row.key, row.rank]));
        }
      }
      const works = new Map();
      for (const work of pool) {
        const key = keyOf(work);
        if (!works.has(key)) works.set(key, { sample: work, count: 0 });
        works.get(key).count++;
      }
      const latest = new Map();
      for (const vote of votes) for (const work of [vote.a, vote.b]) latest.set(keyOf(work), work);
      const describeRanked = (row) => {
        const sample = works.get(row.key)?.sample ?? latest.get(row.key) ?? row.sample;
        const model = archive.model(sample.modelId);
        return describe(model ? { ...sample, modelName: model.name, vendor: model.vendor } : sample, by);
      };
      const rankedKeys = new Set(ranked.map((row) => row.key));
      const result = readBatch(() => ({
        task,
        category,
        domain,
        audience, sectionId,
        ...(curated ? { board: 'frontend', scope: { taskIds: scoped.map(t => t.id), countingStartedAt: new Date(curated.startedAt).toISOString(), revision: curated.revision, minimumVoterLevel: 1, includesStaffHistory: true, qualifiedModels: qualifiedModels.size, provisionalModels, qualification: 'registered-minimum-comparisons-model', minimumGames: LEADERBOARD_MINIMUM_GAMES, provisionalGames: limits.provisionalGames } } : {}),
        by,
        ...(standings ? { standings } : {}),
        ...(filters ? { filters } : {}),
        totals: voteTotals(votes, keyOf),
        rows: ranked.filter((row) => qualifies(row.sample)).map((row, i) => ({
          rank: i + 1,
          key: row.key,
          ...describeRanked(row),
          ...(senior && restricted.isRestrictedWork(works.get(row.key)?.sample ?? latest.get(row.key) ?? row.sample) ? { restricted: true } : {}),
          score: row.score,
          interval: row.interval,
          ...(v3 ? { intervalVotes: row.intervalVotes, effectiveTasks: row.effectiveTasks,
            taskShare: row.taskShare, effectiveVoters: row.effectiveVoters } : {}),
          games: row.games,
          wins: row.wins,
          draws: row.draws,
          losses: row.losses,
          winRate: row.winRate,
          voters: row.voters,
          tasks: row.tasks,
          works: works.get(row.key)?.count ?? 0,
          provisional: row.provisional,
        })),
        unranked: [...works].filter(([key, { sample }]) => !rankedKeys.has(key) && qualifies(sample)).map(([key, { sample, count }]) => ({ key, ...describe(sample, by), works: count,
          ...(senior && restricted.isRestrictedWork(sample) ? { restricted: true } : {}) }))
          .sort((a, b) => a.modelName.localeCompare(b.modelName, 'en', { numeric: true }) || a.effort.localeCompare(b.effort)),
        provisionalGames: limits.provisionalGames,
        updatedAt: new Date().toISOString(),
      }));
      if (v3) {
        const rule = limits.board;
        const groups = await new Promise((resolve, reject) => {
          const worker = new Worker(new URL('./ranking-worker.mjs', import.meta.url), { workerData: {
            rows: result.rows, groupV3: { rule, singleTask: Boolean(task), boards: standings ? categoryBoards : null,
              minimumGames: LEADERBOARD_MINIMUM_GAMES, excludedModel: EXCLUDED_LEADERBOARD_MODEL,
              seed: createHash('sha256').update(cacheKey).digest().readUInt32BE(0) },
          } });
          worker.once('message', resolve);
          worker.once('error', reject);
          worker.once('exit', (code) => { if (code !== 0) reject(new Error(`Ranking worker exited with ${code}`)); });
        });
        return { ...result, ...groups, unranked: [], minimumGames: LEADERBOARD_MINIMUM_GAMES,
          scoring: { version: 3, weighted: true, minimumGames: LEADERBOARD_MINIMUM_GAMES,
            minimumTasks: task ? 0 : rule.minimumTasks, maxTaskShare: rule.maxTaskShare,
            minimumEffectiveVoters: rule.minimumEffectiveVoters, taskSpread: task ? 0 : rule.taskSpread,
            rankRange: rule.rankRange.level, composite: rule.composite } };
      }
      return result;
    });
    if (!publishedComposite) {
      activeCache.set(cacheKey, pending);
      void pending.catch(() => { if (activeCache.get(cacheKey) === pending) activeCache.delete(cacheKey); });
    }
    return pending;
  }

  function candidatesFor(groups, votedRows, avoid, pin = null) {
    const entries = [...groups].map(([key, works]) => [key, works.filter((work) => !avoid.has(work.id))]);
    const groupOf = new Map();
    for (let i = 0; i < entries.length; i++) for (const work of entries[i][1]) groupOf.set(work.id, i);
    const unavailable = new Map();
    for (const row of votedRows) {
      const a = groupOf.get(row.a_work), b = groupOf.get(row.b_work);
      if (a === undefined || b === undefined || a === b) continue;
      const key = `${Math.min(a, b)}:${Math.max(a, b)}`;
      unavailable.set(key, (unavailable.get(key) ?? 0) + 1);
    }
    const candidates = [];
    for (let i = 0; i < entries.length; i++) {
      for (let j = i + 1; j < entries.length; j++) {
        if (!entries[i][1].length || !entries[j][1].length ||
          (entries[i][1][0].promptVariant ?? '') !== (entries[j][1][0].promptVariant ?? '')) continue;
        if (pin && (modelKey(entries[i][1][0]) === pin) === (modelKey(entries[j][1][0]) === pin)) continue;
        const available = entries[i][1].length * entries[j][1].length - (unavailable.get(`${i}:${j}`) ?? 0);
        if (available > 0) candidates.push({ keys: [entityKey(entries[i][1][0]), entityKey(entries[j][1][0])], left: entries[i][1], right: entries[j][1], available });
      }
    }
    return candidates;
  }

  function pickWorks(taskId, chosen, voted, random) {
    let index = Math.floor(random() * chosen.available);
    if (!voted.size) return [chosen.left[Math.floor(index / chosen.right.length)], chosen.right[index % chosen.right.length]];
    for (const a of chosen.left) for (const b of chosen.right) {
      if (voted.has(pairKey(taskId, a.id, b.id))) continue;
      if (index-- === 0) return [a, b];
    }
    throw new Error('Candidate count changed while sampling');
  }

  function pick(candidates, rows, pin = null) {
    const rating = new Map(rows.map((row) => [row.key, row.score]));
    const games = new Map(rows.map((row) => [row.key, row.games]));
    const score = (key) => rating.get(key) ?? 1000;
    const tier = (key) => Math.floor(score(key) / MATCH.tierWidth);
    // Cold start first (arenaofbias 109): the fewer comparisons the rarer entry has, the likelier.
    // A pinned model is the newcomer; its opponent should be the settled one, so the weight turns over.
    const opponent = ({ keys, left }) => modelKey(left[0]) === pin ? keys[1] : keys[0];
    const weight = pin ? (candidate) => 1 + Math.min(games.get(opponent(candidate)) ?? 0, 20)
      : ({ keys }) => 1 / (1 + Math.min(games.get(keys[0]) ?? 0, games.get(keys[1]) ?? 0));
    const roulette = (list) => {
      let ticket = random() * list.reduce((sum, candidate) => sum + weight(candidate), 0);
      for (const candidate of list) if ((ticket -= weight(candidate)) <= 0) return candidate;
      return list[list.length - 1];
    };
    // Soft matching (arenaofbias 046): mostly entries in the same strength band, never forced.
    const sameTier = candidates.filter(({ keys }) => tier(keys[0]) === tier(keys[1]));
    const list = sameTier.length && random() < MATCH.sameTierRate ? sameTier : candidates;
    let chosen = roulette(list);
    const gap = ({ keys }) => Math.abs(score(keys[0]) - score(keys[1]));
    for (let i = 0; i < MATCH.rerolls && gap(chosen) > MATCH.blowoutGap; i++) chosen = roulette(list);
    return chosen;
  }

  function poolStats(taskId, pool = null) {
    const works = isAiJudgedTask(catalog.task(taskId)) ? [] : pool ?? library.eligible(taskId);
    return { works: works.length, entries: new Set(works.map((work) => entityKey(work))).size };
  }

  // Models in the blind pool and the tasks holding their works, for a senior admin to pin.
  function poolModels(pools = null, viewer = null, includeTrial = false) {
    const archive = catalog.snapshot();
    const models = new Map();
    for (const task of catalog.tasks()) {
      if (isAiJudgedTask(task) || (!includeTrial && isTrialTask(task))) continue;
      for (const work of pools?.get(task.id) ?? library.eligible(task.id, null, viewer)) {
        const key = modelKey(work);
        if (!models.has(key)) models.set(key, { key, name: (work.modelId && archive.model(work.modelId)?.name) || work.modelName, tasks: [] });
        const { tasks } = models.get(key);
        if (tasks.at(-1) !== task.id) tasks.push(task.id);
      }
    }
    return [...models.values()].sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
  }

  async function leaderboardSnapshot(options = {}) {
    // Warmup and HTTP reads must address the same published snapshot.
    options = { ...options, weightedTrial: options.weightedTrial ?? false,
      scoring: options.board || options.audience === 'curated' ? 2 : options.scoring ?? limits.board.scoring };
    for (;;) {
      const snapshot = options.snapshot ?? catalog.snapshot();
      const before = currentRevision(snapshot);
      const family = options.scoring >= 3 && (!options.audience || options.audience === 'public') && !options.board && !options.sectionId && !options.task && !options.domain
        && (!options.category || Object.hasOwn(limits.board.composite, options.category));
      if (family) {
        const familyOptions = { ...options, category: null, by: options.by ?? 'config', audience: 'public' };
        const key = JSON.stringify([snapshot.version, familyOptions.by, options.harness ?? null,
          options.provider ?? null, Boolean(options.senior), options.weightedTrial]);
        const readFamily = async () => {
          for (;;) {
            const archive = options.snapshot ?? catalog.snapshot(), activeCache = cache;
            const categories = {};
            for (const category of Object.keys(limits.board.composite)) {
              categories[category] = await leaderboard({ ...familyOptions, category, snapshot: archive });
            }
            const overall = await leaderboard({ ...familyOptions, snapshot: archive, categorySnapshots: categories });
            if (activeCache === cache) return { categories, overall, generation: randomBytes(12).toString('hex') };
          }
        };
        const published = await (options.senior ? seniorV3Families : publishedV3Families).get(key, readFamily);
        if (before !== currentRevision(options.snapshot ?? catalog.snapshot())) continue;
        // Memoize the public DTOs so all family members share one generation and expiry.
        published.boards ??= Object.fromEntries(Object.entries({ ...published.categories, overall: published.overall })
          .map(([category, data]) => [category, { ...data, generation: published.generation,
            ...(category === 'overall' ? { categoryGenerations: Object.fromEntries(Object.keys(published.categories)
              .map(name => [name, published.generation])) } : {}),
            refreshIntervalSeconds: published.refreshIntervalSeconds, nextUpdateAt: published.nextUpdateAt }]));
        return published.boards[options.category || 'overall'];
      }
      const key = JSON.stringify([snapshot.version, ...['task', 'category', 'domain', 'board', 'audience', 'sectionId', 'by', 'harness', 'provider', 'senior', 'weightedTrial', 'scoring']
        .map((field) => options[field] ?? null)]);
      // Senior boards never enter the shared ten-minute cache; they read the live calculation.
      const read = async () => {
        const archive = options.snapshot ?? catalog.snapshot();
        const data = await leaderboard({ ...options, snapshot: archive });
        if (data.scoring?.version >= 3) return data;
        // Display eligibility never removes ballots or changes matchmaking's live fit.
        const minimumGames = data.task && !options.weightedTrial ? TASK_MINIMUM_GAMES : LEADERBOARD_MINIMUM_GAMES;
        const result = { ...data, minimumGames, rows: publishedRows(data.rows, minimumGames), unranked: [] };
        if (data.standings) {
          result.standings = {};
          for (const category of Object.keys(data.standings)) {
            const board = await leaderboard({ ...options, category, snapshot: archive });
            result.standings[category] = Object.fromEntries(publishedRows(board.rows).map((row) => [row.key, row.rank]));
          }
        }
        return result;
      };
      const result = await (options.senior ? read() : publishedBoards.get(key, read));
      // A withdrawal or external database write while fitting cannot publish an old board.
      if (before === currentRevision(options.snapshot ?? catalog.snapshot())) return result;
    }
  }

  return {
    invalidate,
    cleanupExpiredMatches,
    leaderboard,
    leaderboardSnapshot,
    startWarmup() {
      warmup ??= startLeaderboardWarmup({ read: leaderboardSnapshot });
    },
    async close() { await warmup?.close(); },
    totals,
    activityTotals,
    workScores,
    poolStats,
    poolModels,

    async createMatch(user, taskId, previousId, snapshot = catalog.snapshot(), avoidCooling = false, pin = null, visitorHash = null, guided = false) {
      if (pin && !isSenior(user)) fail(403, '仅高级管理员可以固定模型');
      if (guided && !isStaff(user)) fail(403, '引导式盲评测试版只对管理员开放', 'guided-staff-only');
      const matchTask = catalog.task(taskId) ?? snapshot.task(taskId);
      if (!matchTask) fail(404, '题目不存在');
      if (isAiJudgedTask(matchTask)) fail(409, '这道题由 AI 评分，暂不开放盲评', 'ai-judged');
      if (!guided && isTrialTask(matchTask)) fail(409, '音乐分区暂未开放盲评', 'arena-closed');
      if (Date.now() - lastCleanup >= 60e3) cleanupExpiredMatches();
      const groups = new Map();
      for (const work of library.eligible(taskId, snapshot, user)) {
        if (user && !isStaff(user) && work.ownerId === user.id) continue;
        const key = JSON.stringify([work.promptVariant ?? '', entityKey(work)]);
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(work);
      }
      if (new Set([...groups.values()].map((works) => entityKey(works[0]))).size < 2)
        fail(409, '这道题还没有两个不同模型配置的已验证作品', 'insufficient');
      // The pinned model's works appear in every pair, so neither the last round nor cooling avoids them.
      const pinned = new Set();
      if (pin) {
        for (const works of groups.values()) if (modelKey(works[0]) === pin) for (const work of works) pinned.add(work.id);
        if (!pinned.size || [...groups.values()].every((works) => modelKey(works[0]) === pin))
          fail(409, '这道题没有该模型可配对的作品', 'pinned-absent');
      }
      const votedRows = (user ? q.votedPairs.all(user.id, taskId) : visitorHash ? q.visitorPairs.all(visitorHash, taskId) : []).filter(row => row.pair_key.startsWith(`${taskId}:`));
      const voted = new Set(votedRows.map((row) => row.pair_key));
      const previous = previousId ? q.match.get(String(previousId)) : user ? q.lastMatch.get(user.id, taskId) : null;
      const previousWorks = new Set((previous?.task_id === taskId ? [previous.a_work, previous.b_work] : []).filter((id) => !pinned.has(id)));
      const cooling = new Set();
      const cutoff = Date.now() - MATCH.cooldownMs;
      for (const row of user ? q.recentReveals.all(user.id, MATCH.cooldownRounds) : []) {
        if (row.task_id === taskId && row.decided_at > cutoff) {
          for (const id of [row.a_work, row.b_work]) if (!pinned.has(id)) cooling.add(id);
        }
      }
      let candidates = candidatesFor(groups, votedRows, new Set([...previousWorks, ...cooling]), pin);
      if (!candidates.length && previousWorks.size) candidates = candidatesFor(groups, votedRows, cooling, pin);
      if (!candidates.length && avoidCooling && candidatesFor(groups, votedRows, new Set(), pin).length)
        fail(409, '这道题剩下的组合都有刚揭晓过的作品', 'cooling');
      if (!candidates.length && !avoidCooling) {
        if (previousWorks.size) candidates = candidatesFor(groups, votedRows, previousWorks, pin);
        if (!candidates.length) candidates = candidatesFor(groups, votedRows, new Set(), pin);
      }
      if (!candidates.length) fail(409, '这道题的组合你都已经评过了，换一道题试试', 'exhausted');

      const chosen = pick(candidates, await ratingsForMatch(taskId, snapshot, seesRestricted(user)), pin);
      const [first, second] = pickWorks(taskId, chosen, voted, random);
      const [a, b] = random() < 0.5 ? [first, second] : [second, first];
      // Balance active dimensions, then their aspects; none outside the pilot categories.
      const aspect = guided ? pickAspect(catalog.task(taskId) ?? snapshot.task(taskId), q.trialAspects.all(taskId), random, new Set(db.prepare('SELECT aspect_id FROM task_aspects_off WHERE task_id=?').all(taskId).map(row => row.aspect_id))) : null;
      const id = randomBytes(12).toString('hex');
      const now = Date.now();
      const tokens = [token(), token()];
      // Check immediately before inserting: concurrent draws can await the leaderboard.
      // Count only disposable anonymous rounds, preserving every recorded ballot.
      if (!user && q.anonymousMatches.get().n >= ANONYMOUS_MATCH_MAX) {
        const error = new HttpError(429, '当前体验人数较多，请稍后再试', 'anonymous-capacity');
        error.retryAfter = 60;
        throw error;
      }
      q.insertMatch.run(id, user?.id ?? null, taskId, a.id, b.id, tokens[0], tokens[1], now, now + limits.matchTtl,
        snapshot.root, snapshot.version, JSON.stringify(identityOf(a, a.curated ? snapshot.entryDigest(a) : a.digest)),
        JSON.stringify(identityOf(b, b.curated ? snapshot.entryDigest(b) : b.digest)), pin, visitorHash);
      const order = process.env.GUIDED_ASPECT_ORDER ?? 'after';
      const aspectOrder = order === 'before' || (guided && order === 'random' && random() < 0.5) ? 'before' : 'after';
      if (guided) q.insertGuided.run(id, aspect?.id ?? null, aspectOrder);
      return {
        id,
        task: taskId,
        // Both sides were drawn from the same prompt version. Do not expose either work's ID.
        ...(a.promptVariant ? { promptVariant: a.promptVariant } : {}),
        a: `${library.originOf(tokens[0])}/`,
        b: `${library.originOf(tokens[1])}/`,
        // Canvas framing per side so the parent can crop the iframe; the saved camera
        // itself is embedded by the content server, never exposed here.
        calibration: {
          a: library.calibrationOf?.(a, 'arena')?.framing ?? null,
          b: library.calibrationOf?.(b, 'arena')?.framing ?? null,
        },
        counted: !guided, createdAt: new Date(now).toISOString(), expiresAt: new Date(now + limits.matchTtl).toISOString(),
        ...minimumViewingTimes(user), countableFor: { public: !guided, curated: !guided && levelOf(user) >= 1 && curation.contains(taskId) },
        ...(guided ? { guided: true, aspect: publicAspect(aspect), aspectOrder } : {}),
      };
    },

    taskAspects(user, taskId, body = null) {
      if (!isSenior(user)) fail(403, '需要高级管理员权限');
      const task = catalog.task(taskId);
      if (!task) fail(404, '题目不存在', 'not_found');
      const aspects = ASPECTS[task.category] ?? [];
      if (body !== null) {
        if (!Array.isArray(body.off) || body.off.some(id => !aspects.some(aspect => aspect.id === id))) fail(400, '测评点无效', 'invalid_aspects');
        transaction(db, () => {
          db.prepare('DELETE FROM task_aspects_off WHERE task_id=?').run(taskId);
          const insert = db.prepare('INSERT INTO task_aspects_off (task_id,aspect_id,user_id,created_at) VALUES (?,?,?,?)');
          for (const id of new Set(body.off)) insert.run(taskId, id, user.id, Date.now());
        });
      }
      return { task: taskId, aspects: aspects.map(publicAspect), off: db.prepare('SELECT aspect_id FROM task_aspects_off WHERE task_id=? ORDER BY aspect_id').all(taskId).map(row => row.aspect_id) };
    },
    skipReason(user, id, reason, visitorHash = null) {
      const match = this.ownedMatch(user, id, visitorHash);
      if (!['recognized', 'broken', 'unsure'].includes(reason)) fail(400, '跳过原因无效', 'invalid_skip_reason');
      if (match.choice !== 'skip') fail(409, '请先跳过这一组', 'match_not_skipped');
      if (db.prepare('SELECT 1 FROM skip_reasons WHERE match_id=?').get(match.id)) fail(409, '这一组已填写原因', 'skip_reason_exists');
      db.prepare('INSERT INTO skip_reasons (match_id,task_id,reason,a_identity,b_identity,user_id,visitor_hash,created_at) VALUES (?,?,?,?,?,?,?,?)')
        .run(match.id, match.task_id, reason, match.a_identity, match.b_identity, user?.id ?? null, visitorHash, Date.now());
      return { ok: true };
    },
    skipReasonStats(user) {
      if (!isSenior(user)) fail(403, '需要高级管理员权限');
      const models = new Map(), tasks = new Map(), broken = new Map();
      for (const row of db.prepare('SELECT * FROM skip_reasons').all()) {
        const sides = [fromIdentity(row.a_identity), fromIdentity(row.b_identity)].filter(Boolean);
        for (const key of new Set(sides.map(side => side.modelKey ?? modelKey(side)))) {
          if (!models.has(key)) models.set(key, { key, modelName: sides.find(side => (side.modelKey ?? modelKey(side)) === key)?.modelName ?? key, n: 0, recognized: 0 });
          const cell = models.get(key); cell.n++; if (row.reason === 'recognized') cell.recognized++;
        }
        if (!tasks.has(row.task_id)) tasks.set(row.task_id, { task: row.task_id, taskTitle: catalog.task(row.task_id)?.title ?? row.task_id, n: 0, unsure: 0 });
        const cell = tasks.get(row.task_id); cell.n++; if (row.reason === 'unsure') cell.unsure++;
        if (row.reason === 'broken') for (const side of sides) {
          const key = JSON.stringify([row.task_id, side.id]);
          if (!broken.has(key)) broken.set(key, { task: row.task_id, taskTitle: catalog.task(row.task_id)?.title ?? row.task_id, work: side.id, title: side.title ?? side.id, n: 0 });
          broken.get(key).n++;
        }
      }
      return { models: [...models.values()].map(row => ({ ...row, recognizedRate: row.recognized / row.n })),
        tasks: [...tasks.values()].map(row => ({ ...row, unsureRate: row.unsure / row.n })), broken: [...broken.values()] };
    },

    checkVote(user, matchId, choice, visitorHash = null, ballot = {}) {
      const match = this.ownedMatch(user, matchId, visitorHash);
      if (match.choice) fail(409, '这一组已经提交过了', 'match_decided');
      if (!['a','b','tie','skip'].includes(choice)) fail(400, '选择无效');
      ballotOf(q.guided.get(match.id), choice, ballot);
      if (isAiJudgedTask(catalog.task(match.task_id))) fail(409, '这道题由 AI 评分', 'ai-judged');
      checkTiming(match, choice, Date.now(), user);
      return match;
    },
    ownedMatch(user, id, visitorHash = null) {
      const match = q.match.get(String(id ?? ''));
      if (!match || match.expires_at <= Date.now() || !match.a_identity || !match.b_identity ||
        (match.user_id ? match.user_id !== user?.id : Boolean(user) || !visitorHash || match.visitor_hash !== visitorHash)) fail(404, '这一组已经失效，请开始新的一组');
      return match;
    },
    ready(user, id, visitorHash = null) {
      const match = this.ownedMatch(user, id, visitorHash);
      if (match.choice) fail(409, '这一组已经提交过了', 'match_decided');
      db.prepare('UPDATE matches SET ready_at=COALESCE(ready_at,?) WHERE id=?').run(Date.now(), match.id);
      return timing(q.match.get(match.id), user);
    },
    vote(user, matchId, choice, { visitorHash = null, accept = () => {}, recordDecision = () => {}, tieKind = null, aspect = null } = {}) {
      const match = this.checkVote(user, matchId, choice, visitorHash, { tieKind, aspect });
      const guided = q.guided.get(match.id);
      const ballot = ballotOf(guided, choice, { tieKind, aspect });
      if (choice === 'skip') {
        transaction(db, () => {
          if (!q.decide.run(choice, Date.now(), match.id).changes) fail(409, '这一组已经提交过了', 'match_decided');
          recordDecision();
        });
        return { choice, counted: false, reason: 'skipped', a: null, b: null, countedFor: { public: false, curated: false }, curatedEligible: false, voterLevel: levelOf(user) };
      }
      const snapshot = catalog.at(match.datapack_root);
      const a = library.work(match.task_id, match.a_work, snapshot, user);
      const b = library.work(match.task_id, match.b_work, snapshot, user);
      const aIdentity = fromIdentity(match.a_identity);
      const bIdentity = fromIdentity(match.b_identity);
      let counted = false;
      let reason = '';
      transaction(db, () => {
        if (!q.decide.run(choice, Date.now(), match.id).changes) fail(409, '这一组已经提交过了', 'match_decided');
        accept(match);
        const saveBallot = () => {
          if (!library.isEligible(library.work(match.task_id, match.a_work, null, user)) || !library.isEligible(library.work(match.task_id, match.b_work, null, user))) { reason = 'changed'; return; }
          if (user && !isStaff(user) && (aIdentity.ownerId === user.id || bIdentity.ownerId === user.id)) { reason = 'own'; return; }
          const key = pairKey(match.task_id, match.a_work, match.b_work);
          if (user ? q.votedPair.get(user.id, key) : q.visitorPair.get(visitorHash, key)) { reason = 'duplicate'; return; }
          const voteId = randomBytes(12).toString('hex');
          q.insertVote.run(voteId, match.id, user?.id ?? null, match.task_id, match.a_work, match.b_work, key, choice, Date.now(),
            match.a_identity, match.b_identity, levelOf(user), visitorHash);
          counted = true;
        };
        // A trial ballot is kept apart and never counted.
        if (guided) {
          q.insertTrial.run(randomBytes(12).toString('hex'), match.id, user?.id ?? null, match.task_id, match.a_work, match.b_work, choice, ballot.tieKind,
            guided.aspect_id, ballot.aspect?.choice ?? null, ballot.aspect?.tieKind ?? null, match.a_identity, match.b_identity, Date.now(), guided.aspect_order);
          reason = 'trial';
        } else saveBallot();
        recordDecision();
      });
      // A ballot changes this task's live fit and aggregate reads; other tasks keep their fits.
      if (counted) invalidate({ votesOnly: true, task: match.task_id });
      const reveal = (work, identity) => work ? {
        ...library.toPublic(work, user),
        title: identity.title, model: identity.modelId, modelName: identity.modelName, vendor: identity.vendor, effort: identity.effort,
      } : null;
      // A pinned round says which side held the pinned model, for the admin's running tally.
      const pinned = match.pin ? (aIdentity.modelKey === match.pin ? 'a' : bIdentity.modelKey === match.pin ? 'b' : null) : undefined;
      const curatedEligible = counted && levelOf(user) >= 1 && Date.now() >= curation.startedAt();
      return { choice, ...(guided ? { guided: true, tieKind: ballot.tieKind, aspect: ballot.aspect } : {}), counted, reason, countedFor: { public: counted, curated: curatedEligible && curation.contains(match.task_id) }, curatedEligible, voterLevel: levelOf(user), a: reveal(a, aIdentity), b: reveal(b, bIdentity), ...(pinned !== undefined ? { pinned } : {}) };
    },

    // The work behind a match token, for the content server.
    workForToken(key) {
      const match = q.matchByToken.get(key, key, Date.now());
      if (!match?.datapack_root) return null;
      let snapshot;
      try { snapshot = catalog.at(match.datapack_root); } catch { return null; } // Release already pruned.
      // Restricted sides only resolve for a match drawn by a current senior admin.
      const owner = match.user_id ? roleOf.get(match.user_id) : null;
      return library.work(match.task_id, match.a_token === key ? match.a_work : match.b_work, snapshot, owner);
    },

    // Explicit correction of a saved vote. The caller supplies an authenticated admin
    // and a reason; the before/after identities are kept in the existing audit table.
    correctVote(admin, voteId, side, replacement, reason) {
      if (admin?.role !== 'admin') fail(403, '仅管理员可以操作');
      if (!['a', 'b'].includes(side) || !String(reason ?? '').trim()) fail(400, '更正侧与原因必填');
      if (!replacement || typeof replacement !== 'object' || Array.isArray(replacement)
        || Object.keys(replacement).some((key) => !['modelId', 'modelName', 'vendor', 'effort', 'harnessId', 'providerId'].includes(key))) fail(400, '仅可更正模型、厂商、档位、Harness 和服务商');
      for (const [field, lookup, label] of [['harnessId', 'harness', 'Harness'], ['providerId', 'provider', '服务商']]) {
        if (Object.hasOwn(replacement, field) && replacement[field] !== null && !(field === 'providerId' && replacement[field] === '') &&
          (typeof replacement[field] !== 'string' || !catalog[lookup](replacement[field]))) fail(400, `所选${label}不存在`);
      }
      const row = q.vote.get(voteId);
      if (!row) fail(404, '投票不存在');
      const original = fromIdentity(row[`${side}_identity`]);
      if (!original || !row.a_identity || !row.b_identity) fail(409, '旧票没有完整的当时身份快照，不能推断更正');
      const archive = catalog.snapshot();
      const work = library.ballotWork(row.task_id, row[`${side}_work`], archive, ALL_WORKS)
        ?? library.ballotWork(original.taskId, row[`${side}_work`], archive, ALL_WORKS);
      const previous = voteAttribution(row, side, original, fromIdentity(row[`${side}_correction`]), work, archive, manualCorrections(db));
      const next = { ...identityOf({ ...previous, ...replacement, taskId: previous.taskId, id: previous.id, ownerId: previous.ownerId }), manual: true };
      transaction(db, () => {
        (side === 'a' ? q.correctA : q.correctB).run(JSON.stringify(next), voteId);
        q.audit.run(Date.now(), admin.id, admin.name, 'vote-identity-correction', row.task_id, row[`${side}_work`],
          JSON.stringify({ voteId, side, previous, next, reason: String(reason).trim() }));
      });
      invalidate();
      return next;
    },

    votesBy: (userId) => q.userVotes.get(userId).n,

    // Guided trial dimension chart (staff only): trial ballots per model or configuration, from the
    // identities captured when each pair was drawn. Restricted works stay hidden from non-senior staff.
    async guidedDimensions(user, by = 'model', rawCategory = null) {
      if (!isStaff(user)) fail(403, '引导式盲评测试版只对管理员开放', 'guided-staff-only');
      const category = rawCategory && Object.hasOwn(ASPECTS, rawCategory) ? rawCategory : null;
      const snapshot = catalog.snapshot();
      const senior = seesRestricted(user);
      const priors = await guidedPriors(by, senior, category);
      const stamp = JSON.stringify([currentRevision(snapshot), q.trialRevision.get(), category, [...priors]]);
      const scope = `${by}|${senior}|${category ?? '*'}`;
      const cached = guidedCache.get(scope);
      if (cached?.stamp === stamp) return cached.result;
      const keyOf = by === 'config' ? (work) => work.configKey ?? entityKey(work) : (work) => work.modelKey ?? modelKey(work);
      const hidden = (work) => !seesRestricted(user) && restricted.isRestrictedWork(work);
      const ballots = [];
      for (const row of q.trialVotes.all()) {
        const left = fromIdentity(row.a_identity), right = fromIdentity(row.b_identity);
        if (!left || !right || hidden(left) || hidden(right)) continue;
        const a = resolveRetiredModel(left, snapshot), b = resolveRetiredModel(right, snapshot);
        if (hidden(a) || hidden(b)) continue;
        ballots.push({ a, b, choice: row.choice, aspectId: row.aspect_id, aspectChoice: row.aspect_choice, userId: row.user_id, createdAt: row.created_at, aspectOrder: row.aspect_order });
      }
      const result = { by, ...trialScores(ballots, keyOf, (work) => {
        const model = work.modelId ? snapshot.model?.(work.modelId) : null;
        return { model: work.modelId ?? null, modelName: model?.name ?? work.modelName, vendor: model?.vendor ?? work.vendor, effort: by === 'config' ? work.effort ?? '' : '' };
      }, priors, { category, seedKey: JSON.stringify([by, senior, category, stamp]), rankRange: limits.board.rankRange,
        voterModelKey: (work) => work.modelKey ?? modelKey(work), fullWeightUserId: GUIDED_BASIS_USER_ID }) };
      guidedCache.set(scope, { stamp, result });
      return result;
    },
  };
}
