#!/usr/bin/python3
"""VPS daily backup job. The website is read-only. Keep restic local; publish encrypted additions only."""
import datetime
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess as sp
import sys
import tempfile

# Keep the private remote and the initial trusted commit out of the public repository.
# On first use set ARCHIVE_BASE_COMMIT to the verified main tip. Subsequent runs
# use last-pushed. ARCHIVE_REMOTE can also be stored in STATE/remote (SSH URL).
APP = Path('/www/wwwroot/arenaofbias-server')
DATA = Path(os.environ.get('ARCHIVE_DATA_DIR', APP / '.data')).absolute()
DIST = Path(os.environ.get('ARCHIVE_DIST_DIR', APP / '.datapack/current')).absolute()
BASE = Path(os.environ.get('ARCHIVE_REPO_DIR', '/root/arenaofbias-archive')).absolute()
STAGING = Path(os.environ.get('ARCHIVE_STAGING_DIR', '/root/archive-staging')).absolute()
STATE = Path(os.environ.get('ARCHIVE_STATE_DIR', '/root/ops-guard/daily-archive')).absolute()
PASSWORD = Path(os.environ.get('RESTIC_PASSWORD_FILE', '/root/.archive-restic-password')).absolute()
ALLOWED = re.compile(r'restic/(?:config|(?:keys|index|snapshots)/[0-9a-f]{64}|data/([0-9a-f]{2})/[0-9a-f]{64})')


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


def run(*args, cwd=None, data=None, timeout=1800):
    return sp.check_output(args, cwd=cwd, input=data, timeout=timeout)


def restic(*args):
    return run('restic', '-r', BASE / 'restic', '--password-file', PASSWORD, *args)


def snapshot():
    data = DATA
    current = DIST
    pack = current.resolve(strict=True)
    if current.is_symlink():
        require(pack.parent == current.parent / 'versions', 'Unexpected active pack target')
    require((pack / 'data.json').is_file() and (pack / 'results').is_dir(), 'Invalid active pack')
    sources = [data / key for key in ('works', 'media', 'references')] + [pack]
    for path in sources:
        require(path.resolve(strict=True) == path and path.is_dir() and any(path.iterdir()),
                'Missing or empty source: ' + str(path))
    require((BASE / 'restic/config').is_file() and PASSWORD.is_file(), 'No existing archive or password')
    STAGING.mkdir(mode=0o700, parents=True, exist_ok=True)
    staged = STAGING / 'platform.db'
    with tempfile.TemporaryDirectory(prefix='db-', dir=STAGING) as t:
        new = Path(t) / 'snapshot.db'
        # Same consistent SQLite snapshot as the original job. Never copy a live WAL database as a plain file.
        run('node', '-e', """const {DatabaseSync}=require('node:sqlite');
const db=new DatabaseSync(process.argv[1],{readOnly:true});
db.exec('PRAGMA busy_timeout=15000'); db.prepare("VACUUM INTO ?").run(process.argv[2]); db.close();""", data / 'platform.db', new)
        db = sqlite3.connect(new.as_uri() + '?mode=ro&immutable=1', uri=True)
        try:
            require(db.execute('pragma quick_check').fetchall() == [('ok',)], 'Invalid database snapshot')
            db.execute('select id from works limit 1').fetchall()
        finally:
            db.close()
        new.replace(staged)
    log = restic('backup', '--json', '--tag', 'daily', *sources, staged)
    snap = next(x['snapshot_id'] for x in map(json.loads, log.splitlines()) if x.get('message_type') == 'summary')
    require(current.resolve(strict=True) == pack, 'Current pack switched during backup, rerun')
    files = {m['path'] for m in map(json.loads, restic('ls', '--json', snap).splitlines()) if m.get('type') == 'file'}
    require(str(staged) in files and str(pack / 'data.json') in files, 'Incomplete database or pack')
    for root in sources + [pack / 'results']:
        require(any(f.startswith(str(root) + '/') for f in files), 'Snapshot missing ' + str(root))
    restic('check', '--no-cache')
    print('Verified local snapshot', snap[:12], 'files', len(files), flush=True)


def inventory(base):
    paths = []
    for p in (base / 'restic').rglob('*'):
        name = p.relative_to(base).as_posix()
        require(not p.is_symlink(), 'Unexpected link in backup')
        if p.is_dir():
            continue
        if re.fullmatch('restic/locks/[0-9a-f]{64}', name):
            continue  # Runtime coordination only. Do not publish or break restic locks.
        match = ALLOWED.fullmatch(name)
        require(p.is_file() and match and (not match[1] or p.name.startswith(match[1])),
                'Unexpected file in restic repository')
        paths.append(name)
    return sorted(paths)


def publish(base, remote, state, anchor):
    # The small clone is disposable. Never pull, checkout, reset or prune the authoritative restic tree.
    require((base / 'restic').resolve(strict=True) == base / 'restic', 'Bad archive path')
    require(remote and not remote.startswith('-'), 'Configure the private archive remote')
    os.environ['GIT_NO_LAZY_FETCH'] = '1'
    pin = state / 'last-pushed'
    previous = pin.read_text().strip() if pin.exists() else anchor
    require(re.fullmatch('[0-9a-f]{40}', previous), 'Invalid checkpoint')
    with tempfile.TemporaryDirectory(dir=state, prefix='publish-') as temp:
        run('git', 'clone', '--quiet', '--filter=blob:none', '--no-checkout', '--single-branch',
            '--no-tags', '--branch', 'main', '--', remote, temp, timeout=180)

        def git(*args, data=None):
            return run('git', '-c', 'gc.auto=0', *args, data=data, cwd=temp)

        parent = git('rev-parse', 'HEAD').decode().strip()
        git('merge-base', '--is-ancestor', previous, parent)
        old = {}
        for row in git('ls-tree', '-r', parent).decode().splitlines():
            mode, kind, oid, name = row.split()
            require(mode == '100644' and kind == 'blob' and ALLOWED.fullmatch(name), 'Unexpected remote file')
            old[name] = oid
        paths = inventory(base)
        require(len(old) > 0 and any(p.startswith('restic/keys/') for p in old), 'Missing remote key metadata')
        require('restic/config' in old and old.keys() <= set(paths), 'Missing local archive files; refusing to delete')
        # Compare content even for previously uploaded files. No -w: old blobs never enter the clone.
        known = sorted(old)
        hashed = git('hash-object', '--no-filters', '--stdin-paths',
                     data=''.join(str(base / f) + '\n' for f in known).encode()).decode().splitlines()
        require(hashed == [old[f] for f in known], 'An existing encrypted object changed; refusing to publish')
        fresh = [p for p in paths if p not in old]
        head = parent
        if fresh:
            require(all(not p.startswith('restic/keys/') for p in fresh), 'Review key changes separately')
            require(any(p.startswith('restic/snapshots/') for p in fresh), 'No complete new snapshot')
            git('read-tree', parent)
            additions = []
            for name in fresh:
                oid = git('hash-object', '-w', '--no-filters', str(base / name)).decode().strip()
                additions.append('100644 ' + oid + '\t' + name + '\n')
            git('update-index', '--index-info', data=''.join(additions).encode())
            # Only the old, already verified blobs are absent from the temporary metadata clone.
            tree = git('write-tree', '--missing-ok').decode().strip()
            changes = git('diff-tree', '--no-renames', '-r', '--name-status', parent, tree).decode().splitlines()
            require(sorted(changes) == ['A\t' + p for p in fresh], 'Refusing a non-additive change')
            message = datetime.datetime.now(datetime.timezone.utc).strftime('archive %Y-%m-%d %H:%M UTC · encrypted snapshot')
            head = git('-c', 'user.name=arenaofbias-archive', '-c', 'user.email=archive@arenaofbias.icu',
                       'commit-tree', tree, '-p', parent, '-m', message).decode().strip()
            git('-c', 'pack.window=0', 'push', '--quiet', '--no-thin', 'origin', head + ':refs/heads/main')
        require(git('ls-remote', 'origin', 'refs/heads/main').decode().split()[0] == head, 'Push not confirmed')
        checkpoint = state / 'last-pushed.new'
        checkpoint.write_text(head + '\n')
        checkpoint.replace(pin)
        print('Verified remote main', head, 'additions', len(fresh), flush=True)


if __name__ == '__main__':
    import fcntl

    os.umask(0o077)
    os.environ['GIT_TERMINAL_PROMPT'] = '0'
    require(sys.argv[1:] in ([], ['--publish-only']), 'Invalid parameters')
    STATE.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (STATE / 'job.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        print(datetime.datetime.now().astimezone().isoformat(), 'archive start', flush=True)
        if not sys.argv[1:]:
            snapshot()
        remote = os.environ.get('ARCHIVE_REMOTE') or (STATE / 'remote').read_text().strip()
        publish(BASE, remote, STATE, os.environ.get('ARCHIVE_BASE_COMMIT', ''))
