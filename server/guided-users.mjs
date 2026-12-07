// Guided-trial unified user profile read endpoints.
// Enforces viewer-scoped visibility (public / self / moderator / senior admin)
// and strictly hides restricted (gray) works and their counts from non-seniors.
import { avatarOf } from './auth.mjs';
import { fail } from './http.mjs';
import { capabilitiesOf, isSenior, isStaff, levelOf, roleOf } from './roles.mjs';
import { seesRestricted } from './restricted.mjs';

const VIEWS = ['overview', 'works', 'questions'];
const STAFF_WORK_FILTERS = ['all', 'public', 'content', 'unverified', 'questioned', 'off', 'rejected'];
const PUBLIC_WORK_FILTERS = ['all', 'verified', 'unverified', 'questioned'];
const QUESTION_FILTERS = ['all', 'public', 'waiting', 'rejected'];

const invalid = () => fail(400, '用户主页参数无效', 'invalid_query');

function parseQuery(query, allowed) {
  for (const key of query.keys()) if (!allowed.includes(key) || query.getAll(key).length !== 1) invalid();
  const number = (key, fallback, max) => {
    if (!query.has(key)) return fallback;
    const text = query.get(key);
    if (!/^[1-9]\d*$/.test(text) || Number(text) > max) invalid();
    return Number(text);
  };
  const choice = (key, values, fallback = values[0]) => {
    const value = query.get(key) ?? fallback;
    if (!values.includes(value)) invalid();
    return value;
  };
  const q = query.get('q') ?? '';
  if (q.length > 200 || /[\x00-\x1f\x7f]/.test(q)) invalid();
  return {
    view: choice('view', VIEWS, 'overview'),
    page: number('page', 1, 100000),
    pageSize: number('pageSize', 30, 100),
    filter: query.get('filter') ?? 'all',
    q: q.trim().toLowerCase(),
  };
}

const slice = (rows, page, pageSize) => rows.slice((page - 1) * pageSize, page * pageSize);
const wordsIn = (query, value) => query.split(/\s+/).filter(Boolean).every((word) => value.toLowerCase().includes(word));
const questionShown = (q) => ['legacy', 'approved'].includes(q.moderation?.status ?? 'legacy');
const questionWaiting = (q) => ['pending', 'review'].includes(q.moderation?.status);

export function createGuidedUsers({ db, catalog, auth, library, questions, arena, profile, adminService, qualification, readSubcategories, validSubcategory }) {
  const userBallots = db.prepare('SELECT a_work, b_work FROM votes WHERE user_id = ?');
  const roleAuditRows = db.prepare("SELECT * FROM audit WHERE action = 'role' AND detail LIKE ? ORDER BY id DESC LIMIT 50");

  function visibleVotesFor(targetId, viewer) {
    const total = arena.votesBy(targetId);
    const restricted = library.restricted;
    if (!restricted || seesRestricted(viewer) || !restricted.keys().size || total === 0) return total;
    const hiddenIds = library.restrictedIds();
    if (!hiddenIds.size) return total;
    let hiddenVotes = 0;
    for (const row of userBallots.all(targetId)) {
      if (hiddenIds.has(row.a_work) || hiddenIds.has(row.b_work)) hiddenVotes++;
    }
    return Math.max(0, total - hiddenVotes);
  }

  function staffBucket(work, publicIds, questionById, isSeniorViewer) {
    if (isSeniorViewer && questionById.get(work.taskId)?.moderation?.status === 'rejected') return 'rejected';
    if (work.moderation?.status === 'review') return 'content';
    if (work.moderation?.status === 'pending') return 'auto';
    if (work.moderation?.status === 'rejected') return 'rejected';
    if (!publicIds.has(work.taskId)) return questionById.has(work.taskId) || !isSeniorViewer ? 'sample' : 'rejected';
    if (work.status === 'questioned') return 'questioned';
    if (work.curated ? work.status === 'unverified' : !work.reviewedGalleryAt) return 'unverified';
    if (work.status === 'verified' && (work.showGallery || work.showArena)) return 'verified';
    return 'off';
  }

  const staffBucketMatch = (bucket, filter) => ({
    all: true,
    public: bucket === 'verified',
    content: ['content', 'auto'].includes(bucket),
    unverified: ['unverified', 'sample'].includes(bucket),
    questioned: bucket === 'questioned',
    off: bucket === 'off',
    rejected: bucket === 'rejected',
  })[filter];

  function attachSubcategory(question, subcats) {
    const sub = validSubcategory(question.category, subcats.get(question.id));
    return sub ? { ...question, subcategory: sub } : question;
  }

  function adminMemberBundle(target, viewer) {
    const base = auth.memberInfo(target);
    const [enriched] = adminService.members([base], viewer);
    const exams = qualification.summaries();
    const exam = exams.get(target.id) ?? { passedAt: null, attempts: 0, bestCorrect: null, questionCount: null };
    const roleAudit = roleAuditRows.all(`${target.name} → %`).map((row) => ({
      at: new Date(row.at).toISOString(),
      actor: row.actor_name,
      action: row.action,
      detail: row.detail ?? '',
    }));
    return { adminMember: { ...enriched, exam }, roleAudit };
  }

  return {
    get(userId, query, viewer = null) {
      const id = String(userId ?? '').trim();
      if (!id || id.length > 64 || !/^[a-zA-Z0-9_-]+$/.test(id)) fail(404, '用户不存在', 'not_found');
      const target = auth.byId(id);
      if (!target) fail(404, '用户不存在', 'not_found');

      const params = parseQuery(query, ['view', 'page', 'pageSize', 'filter', 'q']);
      const isSelf = Boolean(viewer && viewer.id === target.id);
      const isStaffViewer = isStaff(viewer);
      const isSeniorViewer = isSenior(viewer);

      if (params.view === 'works') {
        if (isStaffViewer) {
          if (!STAFF_WORK_FILTERS.includes(params.filter)) invalid();
        } else if (!isSelf && !PUBLIC_WORK_FILTERS.includes(params.filter)) {
          invalid();
        }
      } else if (params.view === 'questions') {
        if (!QUESTION_FILTERS.includes(params.filter)) invalid();
        if (!isSeniorViewer && !isSelf && params.filter !== 'all') invalid();
      }

      const subcats = readSubcategories();
      const allOwnedWorks = library.uploadsOf(target.id, viewer);
      const visibleWorks = (isSelf || isStaffViewer)
        ? allOwnedWorks
        : allOwnedWorks.filter((work) => library.visibleTo(work, 'show2'));

      const visibleQuestions = isSeniorViewer
        ? questions.adminByOwner(target.id, viewer, { includeAuthorId: true }).map((q) => attachSubcategory(q, subcats))
        : isSelf
          ? questions.byOwner(target.id, viewer, { includeAuthorId: true }).map((q) => attachSubcategory(q, subcats))
          : questions.publicByOwner(target.id, viewer, { includeAuthorId: true }).map((q) => attachSubcategory(q, subcats));

      const role = roleOf(target.role);
      const level = levelOf(target);
      const user = {
        id: target.id,
        nickname: target.nickname || target.name,
        avatar: avatarOf(target),
        role,
        level,
        levelSince: target.level_since ? new Date(target.level_since).toISOString() : null,
        levelSource: target.level_source ?? null,
        trusted: library.trusted(target),
        joinedAt: new Date(target.created_at).toISOString(),
        ...(isSelf ? { name: target.name, emailBound: Boolean(target.email), capabilities: capabilitiesOf(target) } : {}),
      };

      const base = {
        user,
        viewer: {
          isSelf,
          isStaff: isStaffViewer,
          isSenior: isSeniorViewer,
          canManageWorks: isStaffViewer,
          canManageQuestions: isSeniorViewer,
          canManageRole: isSeniorViewer,
        },
        counts: {
          questions: visibleQuestions.length,
          works: visibleWorks.length,
        },
        votes: visibleVotesFor(target.id, viewer),
        ...(isSeniorViewer ? adminMemberBundle(target, viewer) : {}),
      };

      if (params.view === 'overview') {
        const summary = profile.summary(target);
        return {
          ...base,
          joinedAt: summary.joinedAt,
          activity: summary.activity,
          receivedReactions: summary.receivedReactions,
          ...(isSelf ? { email: target.email ?? null } : {}),
        };
      }

      if (params.view === 'questions') {
        let rows = visibleQuestions;
        if (params.q) {
          rows = rows.filter((q) => wordsIn(params.q, `${q.title} ${q.summary ?? ''} ${q.category ?? ''} ${q.subcategory ?? ''} ${(q.domains ?? []).join(' ')}`));
        }
        const scopeTotal = rows.length;
        const inFilter = (q, f) => f === 'all' ? true : f === 'public' ? questionShown(q) : f === 'waiting' ? questionWaiting(q) : q.moderation?.status === 'rejected';
        const filterCounts = (isSeniorViewer || isSelf)
          ? Object.fromEntries(QUESTION_FILTERS.map((f) => [f, rows.filter((q) => inFilter(q, f)).length]))
          : { all: scopeTotal };
        if (isSeniorViewer || isSelf) rows = rows.filter((q) => inFilter(q, params.filter));
        const total = rows.length;
        const paged = slice(rows, params.page, params.pageSize);
        if (isSeniorViewer) {
          const ownerWorks = allOwnedWorks;
          const hydrated = paged.map(({ ownerId, ...q }) => ({
            ...q,
            samples: ownerWorks.filter((w) => w.taskId === q.id).map((w) => {
              const { id: wid, task, title, modelName, effort, status, moderation, scene } = library.adminWork(w, viewer, { preview: false, includeAuthorId: true });
              return { id: wid, task, title, modelName, effort, status, moderation, scene };
            }),
          }));
          return { ...base, questions: hydrated, total, scopeTotal, page: params.page, pageSize: params.pageSize, filterCounts };
        }
        return { ...base, questions: paged, total, scopeTotal, page: params.page, pageSize: params.pageSize, filterCounts };
      }

      // view === 'works'
      const publicTasks = catalog.tasks();
      const publicTaskMap = new Map(publicTasks.map((t) => [t.id, t]));
      const publicIds = new Set(publicTasks.filter((t) => !t.tags?.includes('arena-only')).map((t) => t.id));
      const ownerQuestionMap = new Map(visibleQuestions.map((q) => [q.id, q]));

      const taskTitleOf = (taskId) => publicTaskMap.get(taskId)?.title ?? ownerQuestionMap.get(taskId)?.title ?? taskId;

      if (isStaffViewer) {
        const questionIndex = isSeniorViewer ? new Map(questions.adminIndex(viewer).map((q) => [q.id, q])) : publicTaskMap;
        const bucketMap = new Map(visibleWorks.map((w) => [w, staffBucket(w, publicIds, questionIndex, isSeniorViewer)]));
        let rows = visibleWorks;
        if (params.q) {
          rows = rows.filter((w) => wordsIn(params.q, `${w.title} ${w.modelName} ${w.vendor ?? ''} ${w.effort ?? ''} ${taskTitleOf(w.taskId)}`));
        }
        const scopeTotal = rows.length;
        const filterCounts = Object.fromEntries(STAFF_WORK_FILTERS.map((f) => [f, rows.filter((w) => staffBucketMatch(bucketMap.get(w), f)).length]));
        rows = rows.filter((w) => staffBucketMatch(bucketMap.get(w), params.filter));
        const total = rows.length;
        const pageWorks = slice(rows, params.page, params.pageSize);
        const worksDto = pageWorks.map((w) => ({
          ...library.adminWork(w, viewer, { preview: true, includeAuthorId: true }),
          bucket: bucketMap.get(w),
        }));
        const relatedIds = new Set(pageWorks.map((w) => w.taskId));
        const relatedQuestions = isSeniorViewer
          ? [...relatedIds].map((tid) => questionIndex.get(tid)).filter(Boolean).map((q) => attachSubcategory(q, subcats))
          : [...relatedIds].map((tid) => publicTaskMap.get(tid)).filter(Boolean).map((q) => ({ id: q.id, title: q.title, moderation: q.moderation }));
        return {
          ...base,
          works: worksDto,
          questions: isSelf ? visibleQuestions : relatedQuestions,
          ...(isSelf ? { reviewStats: library.reviewStats(), pendingCount: library.pendingCount(target.id), pendingLimit: library.pendingLimit(target) } : {}),
          total,
          scopeTotal,
          page: params.page,
          pageSize: params.pageSize,
          filterCounts,
        };
      }

      if (isSelf) {
        const authorWorks = library.authorWorks(target, { includeAuthorId: true });
        return {
          ...base,
          works: authorWorks,
          questions: visibleQuestions,
          reviewStats: library.reviewStats(),
          pendingCount: library.pendingCount(target.id),
          pendingLimit: library.pendingLimit(target),
          total: authorWorks.length,
          scopeTotal: authorWorks.length,
          page: 1,
          pageSize: Math.max(authorWorks.length, 30),
          filterCounts: { all: authorWorks.length },
        };
      }

      // Public / non-staff viewer seeing another user's works
      let rows = visibleWorks;
      if (params.q) {
        rows = rows.filter((w) => wordsIn(params.q, `${w.title} ${w.modelName} ${w.vendor ?? ''} ${w.effort ?? ''} ${taskTitleOf(w.taskId)}`));
      }
      const scopeTotal = rows.length;
      const filterCounts = Object.fromEntries(PUBLIC_WORK_FILTERS.map((f) => [f, f === 'all' ? scopeTotal : rows.filter((w) => w.status === f).length]));
      if (params.filter !== 'all') rows = rows.filter((w) => w.status === params.filter);
      const total = rows.length;
      const pageWorks = slice(rows, params.page, params.pageSize);
      const worksDto = pageWorks.map((w) => library.toPublic(w, viewer, { preview: true, includeAuthorId: true }));
      return {
        ...base,
        works: worksDto,
        questions: [],
        total,
        scopeTotal,
        page: params.page,
        pageSize: params.pageSize,
        filterCounts,
      };
    },
  };
}
