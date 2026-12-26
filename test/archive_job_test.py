"""Run against disposable local repositories only, with no production credentials."""
import hashlib
import json
import os
from pathlib import Path
import secrets
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import archive_job as job


class ArchiveTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix='archive test ')
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.base = self.root / 'archive'
        self.state = self.root / 'state'
        self.remote = self.root / 'remote.git'
        self.base.mkdir()
        self.state.mkdir()
        settings = patch.dict(os.environ, GIT_ALLOW_PROTOCOL='file', GIT_CONFIG_NOSYSTEM='1',
                              GIT_CONFIG_GLOBAL=os.devnull, GIT_TERMINAL_PROMPT='0')
        settings.start()
        self.addCleanup(settings.stop)

    def git(self, *args):
        return job.run('git', *args, cwd=self.base).decode().strip()

    def add(self, folder, value):
        name = hashlib.sha256(value).hexdigest()
        directory = self.base / 'restic' / folder
        if folder == 'data':
            directory /= name[:2]
        directory.mkdir(parents=True, exist_ok=True)
        file = directory / name
        file.write_bytes(value)
        return file

    def test_append_retry_and_refuse_loss(self):
        self.add('snapshots', b'A')
        pack = self.add('data', b'first')
        self.add('keys', b'initial key metadata')
        (self.base / 'restic/config').write_bytes(b'sample config')
        self.git('init', '-q', '-b', 'main')
        self.git('add', 'restic')
        self.git('-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Initial')
        first = self.git('rev-parse', 'HEAD')
        self.git('clone', '-q', '--bare', '.', str(self.remote))
        remote = '--git-dir=' + str(self.remote)
        self.git(remote, 'config', 'uploadpack.allowFilter', 'true')
        pin = self.state / 'last-pushed'

        def publish():
            job.publish(self.base, self.remote.as_uri(), self.state, first)

        self.add('locks', b'transient')
        publish()
        self.assertEqual(pin.read_text().strip(), first)
        previous = self.add('snapshots', b'B')
        self.add('data', b'second')
        hook = self.remote / 'hooks/pre-receive'
        hook.write_bytes(b'#!/bin/sh\nexit 1\n')
        hook.chmod(0o700)
        with self.assertRaises(subprocess.CalledProcessError):
            publish()
        self.assertEqual(pin.read_text().strip(), first)
        self.assertEqual(self.git(remote, 'rev-parse', 'main'), first)
        hook.unlink()

        self.add('snapshots', b'C')
        self.add('index', b'C')
        publish()
        tip = self.git(remote, 'rev-parse', 'main')
        publish()
        self.assertEqual(self.git(remote, 'rev-parse', 'main^'), first)
        self.assertEqual(self.git(remote, 'rev-parse', 'main'), tip)
        self.assertEqual(pin.read_text().strip(), tip)
        paths = self.git(remote, 'ls-tree', '-r', '--name-only', 'main').splitlines()
        self.assertIn(previous.relative_to(self.base).as_posix(), paths)
        self.assertEqual(paths, job.inventory(self.base))
        self.assertFalse(any('/locks/' in path for path in paths))
        self.git(remote, 'fsck', '--full', '--no-reflogs')

        pack.unlink()
        with self.assertRaisesRegex(RuntimeError, 'Missing local'):
            publish()
        pack.write_bytes(b'changed')
        with self.assertRaisesRegex(RuntimeError, 'existing encrypted object changed'):
            publish()
        pack.write_bytes(b'first')
        unexpected = self.base / 'restic/unexpected'
        unexpected.write_bytes(b'not archive data')
        with self.assertRaisesRegex(RuntimeError, 'Unexpected file'):
            publish()
        unexpected.unlink()
        self.assertEqual(self.git(remote, 'rev-parse', 'main'), tip)
        self.assertFalse(any(self.state.glob('publish-*')))

    @unittest.skipUnless(sys.platform == 'linux', 'Linux job uses symlinks and POSIX file locks')
    def test_live_wal_references_and_real_pack(self):
        data, staging = self.root / 'data', self.root / 'staging'
        password = self.root / 'test-password'
        password.write_text(secrets.token_hex(32))
        current = self.root / 'current'
        version = self.root / 'versions/example'
        (version / 'results').mkdir(parents=True)
        (version / 'data.json').write_text('{}')
        (version / 'results/demo').write_text('pack')
        current.symlink_to(version, target_is_directory=True)
        for folder in ('works', 'media', 'references'):
            (data / folder).mkdir(parents=True)
            (data / folder / 'sample').write_text(folder)
        db = sqlite3.connect(data / 'platform.db')
        self.addCleanup(db.close)
        db.execute('pragma journal_mode=WAL')
        db.execute('create table works(id text)')
        db.execute("insert into works values('one')")
        db.commit()

        with patch.multiple(job, DATA=data, DIST=current, BASE=self.base, STAGING=staging, PASSWORD=password):
            # CI may lack restic. Still check the real SQLite snapshot and every input path.
            if shutil.which('restic'):
                job.restic('init')
                job.snapshot()
                out = self.root / 'restored'
                job.restic('restore', 'latest', '--verify', '--target', out)
                for file in [version / 'data.json', version / 'results/demo', data / 'references/sample']:
                    self.assertEqual((out / file.relative_to('/')).read_bytes(), file.read_bytes())
                snapshot = out / staging.relative_to('/') / 'platform.db'
            else:
                (self.base / 'restic').mkdir()
                (self.base / 'restic/config').touch()
                snapshot = staging / 'platform.db'
                paths = [data / key for key in ('works', 'media', 'references')] + [version]
                files = [p for root in paths for p in root.rglob('*') if p.is_file()] + [snapshot]
                listing = '\n'.join(json.dumps(dict(type='file', path=str(p))) for p in files)
                with patch.object(job, 'restic', side_effect=[
                    '{"message_type":"summary","snapshot_id":"local"}', listing, ''
                ]) as restic:
                    job.snapshot()
                    self.assertEqual(restic.call_args_list[0].args[4:], (*paths, snapshot))
            saved = sqlite3.connect(snapshot.as_uri() + '?mode=ro&immutable=1', uri=True)
            self.addCleanup(saved.close)
            self.assertEqual(saved.execute('select id from works').fetchall(), [('one',)])
            current.unlink()
            with self.assertRaises(FileNotFoundError):
                job.snapshot()


if __name__ == '__main__':
    unittest.main()
