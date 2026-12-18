// Package snapshots are bound to the real directory behind DIST_DIR.
// Deployments keep each published directory immutable while matches use it.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fail } from './http.mjs';
import { generationOf } from './generation.mjs';
import { templatesOf } from './categories.mjs';

export const effortKey = (effort) => String(effort ?? '').normalize('NFKC').trim().toLowerCase();
export const modelKey = (work) => work.modelId ?? `x:${work.modelName.normalize('NFKC').trim().toLowerCase()}`;
export const entityKey = (work, by = 'config') => (by === 'model' ? modelKey(work) : `${modelKey(work)}|${effortKey(work.effort)}`);
// Matches the Gallery compact form: keep only letters and digits in registry names and aliases.
export const modelNameKey = (name) => String(name ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\d]+/gu, '');
export const providerOf = (id, other = '') => id === 'official' ? 'official' : id || other ? 'unofficial' : null;

function readSnapshot(root) {
  const file = join(root, 'data.json');
  if (!existsSync(file)) throw new Error(`找不到 ${file}。请先部署数据包。`);
  const raw = readFileSync(file);
  const data = JSON.parse(raw.toString('utf8'));
  const catalogDigest = createHash('sha256').update(raw).digest('hex');
  const sourceFile = join(root, '.datapack-source.json');
  const source = existsSync(sourceFile) ? JSON.parse(readFileSync(sourceFile, 'utf8')) : null;
  if ((data.schemaVersion ?? 1) !== 1) throw new Error(`${file} 的 schemaVersion 不受支持`);
  if (data.sourceCommit != null && !/^[0-9a-f]{40}$/i.test(data.sourceCommit)) throw new Error(`${file} 的 sourceCommit 无效`);
  if (source?.source === 'github' && (typeof source.repo !== 'string' || !/^[0-9a-f]{40}$/i.test(source.commit))) {
    throw new Error(`${sourceFile} 的来源信息无效`);
  }
  const commit = source?.source === 'github' ? source.commit : null;
  const version = commit ? `${root}|${commit}` : `${root}|dev:${catalogDigest}`;
  const models = new Map([...(data.modelPool ?? []), ...data.models].map((model) => [model.id, model]));
  const modelsByName = new Map([...models.values()].flatMap((model) => [...(model.aliases ?? []), model.name].map((name) => [modelNameKey(name), model])));
  const harnesses = new Map((data.harnesses ?? []).map((item) => [item.id, item]));
  const providers = new Map([
    { id: 'official', name: '官方', listed: true },
    { id: 'unofficial', name: '非官方', listed: true },
  ].map((item) => [item.id, item]));
  const tasks = new Map(data.tasks.map((task) => [task.id, {
    id: task.id, title: task.title, summary: task.summary, prompt: task.prompt,
    version: task.version ?? 1, date: task.date ?? null, createdAt: task.createdAt ?? null, tags: task.tags ?? [],
    arenaId: task.arenaId ?? null, kind: task.kind ?? 'web', category: task.category ?? '', domains: task.domains ?? [],
    templates: templatesOf(task),
    references: (task.references ?? []).map((ref) => Object.fromEntries(['name', 'src', 'caption', 'width', 'height']
      .filter((key) => ref[key] !== undefined).map((key) => [key, ref[key]]))),
    referenceCredit: task.referenceCredit ?? '',
    promptVariants: (task.promptVariants ?? []).map(({ id, label, prompt }) => ({ id, label, prompt })),
    acceptsUploads: !task.promptPending,
    works: new Map(task.results.map((result) => {
      const model = models.get(result.model);
      return [result.id, {
        taskId: task.id, id: result.id, curated: true, status: 'verified', addedAt: result.addedAt ?? null,
        title: result.title, summary: result.summary ?? '', modelId: result.model,
        modelName: model?.name ?? result.model, vendor: model?.vendor ?? '',
        effort: result.effort ?? '', tool: result.sourceLabel ?? '', ownerId: null,
        ...(result.promptVariant ? { promptVariant: result.promptVariant } : {}),
        harnessId: result.harness ?? null, harnessOther: '',
        providerId: providerOf(result.provider, result.providerName), providerOther: '',
        ...generationOf(result),
        scene: result.scene, dir: result.scene ? join(root, result.scene) : null,
        cover: Object.values(result.captures ?? {})[0] ?? result.gallery?.[0]?.src ?? null,
      }];
    })),
  }]));
  // Entry-page digests identify the exact package content a vote saw; computed once per work.
  const entryDigests = new Map();
  const entryDigest = (work) => {
    const key = `${work.taskId}/${work.id}`;
    if (!entryDigests.has(key)) {
      const entry = work.dir && join(work.dir, 'index.html');
      entryDigests.set(key, entry && existsSync(entry) ? createHash('sha256').update(readFileSync(entry)).digest('hex') : null);
    }
    return entryDigests.get(key);
  };
  let digests;
  return {
    root, version, commit, catalogDigest, schemaVersion: data.schemaVersion ?? 1,
    title: data.title,
    task(id) { return tasks.get(id) ?? null; },
    tasks() { return [...tasks.values()]; },
    tags() { return [...new Set(data.tasks.flatMap((task) => task.tags ?? []))]; },
    model(id) { return models.get(id) ?? null; },
    modelNamed(name) {
      // A pasted legacy ID can compact to a different model's public name.
      const exact = models.get(String(name ?? '').normalize('NFKC').trim().toLowerCase());
      if (exact?.replacedBy) return models.get(exact.replacedBy) ?? null;
      return modelsByName.get(modelNameKey(name)) ?? null;
    },
    models() { return data.models; },
    harness(id) { return harnesses.get(id) ?? null; },
    harnesses() { return [...harnesses.values()]; },
    provider(id) { return providers.get(id) ?? null; },
    providers() { return [...providers.values()]; },
    work(taskId, id) { return tasks.get(taskId)?.works.get(id) ?? null; },
    works(taskId) { return [...(tasks.get(taskId)?.works.values() ?? [])]; },
    entryDigest,
    duplicateOf(digest) {
      if (!digests) {
        digests = new Map();
        for (const task of tasks.values()) for (const work of task.works.values()) {
          const value = entryDigest(work);
          if (value) digests.set(value, work);
        }
      }
      return digests.get(digest) ?? null;
    },
  };
}

export function createCatalog(dist, questions = null) {
  let current = null;
  let reading = null;
  let onChange = null;
  const handledRevisions = new Set();
  const queuedRevisions = new Set();
  const snapshots = new Map();
  let devStat = '', devRevision = '';
  function scheduleTakeover(snapshot) {
    if (!onChange || handledRevisions.has(snapshot.revision) || queuedRevisions.has(snapshot.revision)) return;
    queuedRevisions.add(snapshot.revision);
    setImmediate(() => {
      try {
        onChange(snapshot);
        handledRevisions.add(snapshot.revision);
      } catch (error) {
        console.error(`Catalog takeover failed for ${snapshot.revision}; will retry on refresh`, error);
      } finally {
        queuedRevisions.delete(snapshot.revision);
      }
    });
  }
  function refresh() {
    const root = realpathSync(dist);
    const sourceFile = join(root, '.datapack-source.json');
    const source = existsSync(sourceFile) ? JSON.parse(readFileSync(sourceFile, 'utf8')) : null;
    // A versioned directory is immutable. Unversioned development data is hashed so edits
    // are observed even when data.json's mtime is unchanged; ctime changes on every write,
    // so the hash is only recomputed when the file's stat changes.
    let revision;
    if (source?.source === 'github') revision = `${source.repo}|${source.commit}`;
    else {
      const file = join(root, 'data.json');
      const stat = statSync(file);
      const key = `${file}|${stat.ino}|${stat.size}|${stat.mtimeMs}|${stat.ctimeMs}`;
      if (key !== devStat) {
        devStat = key;
        devRevision = `dev:${createHash('sha256').update(readFileSync(file)).digest('hex')}`;
      }
      revision = devRevision;
    }
    if (!current || current.root !== root || current.revision !== revision) {
      const snapshot = readSnapshot(root);
      snapshot.revision = revision;
      current = snapshot;
      snapshots.set(root, snapshot);
      // Pruned release directories no longer serve anything; drop their snapshots.
      for (const key of snapshots.keys()) if (key !== root && !existsSync(join(key, 'data.json'))) snapshots.delete(key);
    }
    scheduleTakeover(current);
    return current;
  }
  // Reuse package and question lookups only within a synchronous read batch.
  // Never carry this context across await: the next batch observes moderation and package changes.
  const snapshotOfRead = () => reading?.snapshot ?? refresh();
  function withSnapshot(read) {
    if (reading) return read();
    reading = { snapshot: refresh(), tasks: new Map(), allTasks: null };
    try { return read(); } finally { reading = null; }
  }
  const catalog = {
    withSnapshot,
    onChange(callback) { onChange = callback; scheduleTakeover(refresh()); },
    refresh, snapshot: snapshotOfRead,
    // The package a match was created with. A match without one, or whose release has been
    // pruned, can no longer be served or scored.
    at(root) {
      if (!root || !existsSync(join(root, 'data.json'))) {
        if (root) snapshots.delete(root);
        fail(410, '这一组已经失效，请开始新的一组');
      }
      if (!snapshots.has(root)) snapshots.set(root, readSnapshot(root));
      return snapshots.get(root);
    },
    get version() { return snapshotOfRead().version; },
    get datapack() { return snapshotOfRead().commit; },
    get catalogDigest() { return snapshotOfRead().catalogDigest; },
    get title() { return snapshotOfRead().title; },
    task(id, viewer = null) {
      return withSnapshot(() => {
        const key = JSON.stringify([id, viewer?.id ?? null, viewer?.role ?? null]);
        if (!reading.tasks.has(key)) {
          const packaged = reading.snapshot.task(id);
          const question = questions?.get(id, viewer);
          reading.tasks.set(key, questions ? question ? { ...packaged, ...question, works: packaged?.works ?? new Map() } : null : packaged);
        }
        return reading.tasks.get(key);
      });
    },
    tasks() {
      return withSnapshot(() => reading.allTasks ??= questions ? questions.all().map((question) => {
        const packaged = reading.snapshot.task(question.id);
        return { ...packaged, ...question, works: packaged?.works ?? new Map() };
      }) : reading.snapshot.tasks());
    },
    tags() { return withSnapshot(() => [...new Set([...reading.snapshot.tags(), ...(questions?.all() ?? []).flatMap((task) => task.tags ?? [])])]); },
    model(id) { return snapshotOfRead().model(id); },
    modelNamed(name) { return snapshotOfRead().modelNamed(name); },
    models() { return snapshotOfRead().models(); },
    harness(id) { return snapshotOfRead().harness(id); },
    harnesses() { return snapshotOfRead().harnesses(); },
    provider(id) { return snapshotOfRead().provider(id); },
    providers() { return snapshotOfRead().providers(); },
    work(taskId, id) { return snapshotOfRead().work(taskId, id); },
    works(taskId) { return snapshotOfRead().works(taskId); },
    duplicateOf(digest) { return snapshotOfRead().duplicateOf(digest); },
  };
  questions?.bindCatalog(catalog);
  return catalog;
}
