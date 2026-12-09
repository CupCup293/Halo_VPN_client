const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');

const workflow = fs.readFileSync(path.join(__dirname, '../.github/workflows/release.yml'), 'utf8');
const body = workflow.split('      - name: Publish release\n').at(-1).split('        run: |\n').at(-1);
const script = body.split('\n').map((line) => line.replace(/^ {10}/, '')).join('\n');
const sha = 'abcdefabcdefabcdefabcdefabcdefabcdefabcd';
const skip = process.platform === 'win32' && 'publish Bash runs on Linux';

function simulate(t, refs = '') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'halo-release-validation-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const dir of ['bin', 'dist-release', 'runner']) fs.mkdirSync(path.join(root, dir));
  fs.writeFileSync(path.join(root, 'CHANGELOG.md'), '## 2.0.10\n\nA different version\n\n## 2.0.1\n\nThe correct version\n\n## 2.0.0\n\nOlder version\n');
  const data = 'packaged files';
  fs.writeFileSync(path.join(root, 'dist-release/Halo-Setup.exe'), data);
  fs.writeFileSync(path.join(root, 'dist-release/Halo-Setup.exe.sha256'), `${createHash('sha256').update(data).digest('hex')}  Halo-Setup.exe\n`);
  const notes = path.join(root, 'runner/notes.md');
  const writes = path.join(root, 'release-writes.log');
  fs.writeFileSync(path.join(root, 'bin/git'), '#!/bin/sh\nprintf "%s" "$TEST_REFS"\n', { mode: 0o755 });
  fs.writeFileSync(path.join(root, 'bin/gh'), '#!/bin/sh\n[ "$1 $2" != "release view" ] || exit 1\nprintf "%s\\n" "$1 $2" >> "$TEST_RELEASE_WRITES"\n', { mode: 0o755 });
  const result = spawnSync('bash', ['-e', '-c', script], {
    cwd: root, encoding: 'utf8',
    env: { ...process.env, PATH: `${root}/bin:${process.env.PATH}`, VERSION: '2.0.1',
      GITHUB_SHA: sha, RUNNER_TEMP: path.join(root, 'runner'), TEST_REFS: refs, TEST_RELEASE_WRITES: writes },
  });
  return {
    result, notes: fs.existsSync(notes) ? fs.readFileSync(notes, 'utf8') : '',
    writes: fs.existsSync(writes) ? fs.readFileSync(writes, 'utf8') : '',
  };
}

test('a tag for another commit stops publishing before creating or editing release assets', { skip }, (t) => {
  const { result, writes } = simulate(t, `${'f'.repeat(40)}\trefs/tags/v2.0.1\n`);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /::error::/);
  assert.equal(writes, '');
});

test('an annotated tag resolves to its commit, not the tag object', { skip }, (t) => {
  const { result, writes } = simulate(t, `${'f'.repeat(40)}\trefs/tags/v2.0.1\n${sha}\trefs/tags/v2.0.1^{}\n`);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(writes, 'release create\nrelease edit\n');
});

test('release notes select the exact version rather than longer version prefixes', { skip }, (t) => {
  const { result, notes } = simulate(t);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(notes.trim(), 'The correct version');
});
