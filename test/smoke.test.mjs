import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const runner = path.join(repoRoot, 'hooks', 'graph-auto.mjs');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'graph-auto-test-'));
}

function writeExecutable(file, body) {
  fs.writeFileSync(file, body);
  fs.chmodSync(file, 0o755);
}

function installFakeTools(root, logPath) {
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  writeExecutable(
    path.join(bin, 'codegraph'),
    `#!/bin/sh
echo codegraph "$@" >> "${logPath}"
if [ "$1" = init ]; then mkdir -p .codegraph; fi
exit 0
`
  );
  writeExecutable(
    path.join(bin, 'graphify'),
    `#!/bin/sh
echo graphify "$@" >> "${logPath}"
if [ "$1" = install ]; then exit 0; fi
mkdir -p graphify-out
printf '{}\\n' > graphify-out/graph.json
exit 0
`
  );
  return bin;
}

function runGraphAuto(cwd, args, env = {}) {
  const result = spawnSync(process.execPath, [runner, ...args], {
    cwd,
    env: { ...process.env, PWD: cwd, ...env },
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  return result;
}

function gitInit(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const result = spawnSync('git', ['init', '-q'], { cwd: dir, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
}

test('non-git parent configures selected git child without enabling parent', () => {
  const root = tempDir();
  const codeHome = path.join(root, 'codex');
  const workspace = path.join(root, 'workspace');
  const child = path.join(workspace, 'app');
  const sibling = path.join(root, 'sibling');
  const log = path.join(root, 'tools.log');
  const bin = installFakeTools(root, log);
  gitInit(child);
  gitInit(sibling);

  runGraphAuto(workspace, ['setup', '--all-subprojects', '--no-watch', '--no-git-hooks', '--no-tool-sync'], {
    CODEX_HOME: codeHome,
    PATH: `${bin}:${process.env.PATH}`,
  });

  assert.equal(fs.existsSync(path.join(workspace, '.codex', 'graph-auto.json')), false);
  assert.equal(fs.existsSync(path.join(child, '.codex', 'graph-auto.json')), true);
  assert.equal(fs.existsSync(path.join(sibling, '.codex', 'graph-auto.json')), false);
  assert.match(fs.readFileSync(log, 'utf8'), /codegraph init \./);
});

test('scan root can include sibling repositories from a nested directory', () => {
  const root = tempDir();
  const codeHome = path.join(root, 'codex');
  const workspace = path.join(root, 'ios');
  const pods = path.join(workspace, 'pods');
  const sibling = path.join(workspace, 'EEOClient');
  const log = path.join(root, 'tools.log');
  const bin = installFakeTools(root, log);
  fs.mkdirSync(pods, { recursive: true });
  gitInit(sibling);

  runGraphAuto(pods, ['setup', '--all-subprojects', '--scan-root', '..', '--no-watch', '--no-git-hooks', '--no-tool-sync'], {
    CODEX_HOME: codeHome,
    PATH: `${bin}:${process.env.PATH}`,
  });

  assert.equal(fs.existsSync(path.join(pods, '.codex', 'graph-auto.json')), false);
  assert.equal(fs.existsSync(path.join(sibling, '.codex', 'graph-auto.json')), true);
});

test('setup update tools runs package updates and integration sync', () => {
  const root = tempDir();
  const codeHome = path.join(root, 'codex');
  const workspace = path.join(root, 'workspace');
  const log = path.join(root, 'tools.log');
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  gitInit(workspace);
  for (const command of ['uv', 'npm', 'graphify', 'codegraph']) {
    writeExecutable(
      path.join(bin, command),
      `#!/bin/sh
echo ${command} "$@" >> "${log}"
exit 0
`
    );
  }

  runGraphAuto(workspace, ['setup', '--update-tools', '--no-init', '--no-watch', '--no-git-hooks', '--no-subprojects'], {
    CODEX_HOME: codeHome,
    PATH: `${bin}:${process.env.PATH}`,
  });

  const output = fs.readFileSync(log, 'utf8');
  assert.match(output, /uv tool install graphifyy\[openai\] --force/);
  assert.match(output, /npm install -g @colbymchenry\/codegraph/);
  assert.match(output, /graphify install --platform codex/);
  assert.match(output, /codegraph install --target codex --location global --yes/);
});

test('graphify update runs without codegraph when only graphify is available', () => {
  const root = tempDir();
  const workspace = path.join(root, 'workspace');
  const log = path.join(root, 'tools.log');
  const bin = path.join(root, 'bin');
  fs.mkdirSync(path.join(workspace, '.codex', 'graph-auto'), { recursive: true });
  fs.mkdirSync(bin, { recursive: true });
  writeExecutable(
    path.join(bin, 'fake-graphify'),
    `#!/bin/sh
echo graphify "$@" >> "${log}"
exit 0
`
  );
  fs.writeFileSync(
    path.join(workspace, '.codex', 'graph-auto.json'),
    JSON.stringify({ enabled: true, codegraph: 'missing-codegraph', graphify: 'fake-graphify', minUpdateIntervalSeconds: 0, resourceGuard: false })
  );
  fs.writeFileSync(path.join(workspace, '.codex', 'graph-auto', 'dirty'), new Date().toISOString());

  runGraphAuto(workspace, ['update'], { PATH: `${bin}:${process.env.PATH}` });

  assert.match(fs.readFileSync(log, 'utf8'), /graphify \. --update/);
  assert.equal(fs.existsSync(path.join(workspace, '.codex', 'graph-auto', 'dirty')), false);
});

test('codegraph update runs without graphify when only codegraph is available', () => {
  const root = tempDir();
  const workspace = path.join(root, 'workspace');
  const log = path.join(root, 'tools.log');
  const bin = path.join(root, 'bin');
  fs.mkdirSync(path.join(workspace, '.codex', 'graph-auto'), { recursive: true });
  fs.mkdirSync(bin, { recursive: true });
  writeExecutable(
    path.join(bin, 'fake-codegraph'),
    `#!/bin/sh
echo codegraph "$@" >> "${log}"
exit 0
`
  );
  fs.writeFileSync(
    path.join(workspace, '.codex', 'graph-auto.json'),
    JSON.stringify({ enabled: true, codegraph: 'fake-codegraph', graphify: 'missing-graphify', minUpdateIntervalSeconds: 0, resourceGuard: false })
  );
  fs.writeFileSync(path.join(workspace, '.codex', 'graph-auto', 'dirty'), new Date().toISOString());

  runGraphAuto(workspace, ['update'], { PATH: `${bin}:${process.env.PATH}` });

  assert.match(fs.readFileSync(log, 'utf8'), /codegraph sync \./);
  assert.equal(fs.existsSync(path.join(workspace, '.codex', 'graph-auto', 'dirty')), false);
});

test('update skips cleanly when both graph tools are missing', () => {
  const root = tempDir();
  const workspace = path.join(root, 'workspace');
  fs.mkdirSync(path.join(workspace, '.codex', 'graph-auto'), { recursive: true });
  fs.writeFileSync(
    path.join(workspace, '.codex', 'graph-auto.json'),
    JSON.stringify({ enabled: true, codegraph: 'missing-codegraph', graphify: 'missing-graphify', minUpdateIntervalSeconds: 0, resourceGuard: false })
  );
  fs.writeFileSync(path.join(workspace, '.codex', 'graph-auto', 'dirty'), new Date().toISOString());

  runGraphAuto(workspace, ['update']);

  const status = JSON.parse(fs.readFileSync(path.join(workspace, '.codex', 'graph-auto', 'status.json'), 'utf8'));
  assert.equal(status.status, 'skipped');
  assert.equal(status.reason, 'missing_deps');
  assert.equal(fs.existsSync(path.join(workspace, '.codex', 'graph-auto', 'dirty')), true);
});

test('macOS resource guard uses memory pressure instead of raw free memory', () => {
  if (process.platform !== 'darwin') return;
  const root = tempDir();
  const workspace = path.join(root, 'workspace');
  const log = path.join(root, 'tools.log');
  const bin = installFakeTools(root, log);
  fs.mkdirSync(path.join(workspace, '.codex', 'graph-auto'), { recursive: true });
  writeExecutable(
    path.join(bin, 'memory_pressure'),
    `#!/bin/sh
echo 'The system has 17179869184 (1048576 pages with a page size of 16384).'
echo 'System-wide memory free percentage: 32%'
exit 0
`
  );
  fs.writeFileSync(
    path.join(workspace, '.codex', 'graph-auto.json'),
    JSON.stringify({
      enabled: true,
      codegraph: 'codegraph',
      graphify: 'graphify',
      minUpdateIntervalSeconds: 0,
      resourceGuard: true,
      maxLoadPerCore: 999,
      minFreeMemoryMb: 2048,
    })
  );
  fs.writeFileSync(path.join(workspace, '.codex', 'graph-auto', 'dirty'), new Date().toISOString());

  runGraphAuto(workspace, ['update'], { PATH: `${bin}:${process.env.PATH}` });

  assert.match(fs.readFileSync(log, 'utf8'), /codegraph sync \./);
  assert.match(fs.readFileSync(log, 'utf8'), /graphify \. --update/);
  assert.equal(fs.existsSync(path.join(workspace, '.codex', 'graph-auto', 'dirty')), false);
});

test('git hook run bypasses debounce and resource guard', () => {
  const root = tempDir();
  const workspace = path.join(root, 'workspace');
  const log = path.join(root, 'tools.log');
  const bin = installFakeTools(root, log);
  fs.mkdirSync(path.join(workspace, '.codex', 'graph-auto'), { recursive: true });
  fs.writeFileSync(
    path.join(workspace, '.codex', 'graph-auto.json'),
    JSON.stringify({
      enabled: true,
      codegraph: 'codegraph',
      graphify: 'graphify',
      minUpdateIntervalSeconds: 999,
      resourceGuard: true,
      maxLoadPerCore: 0,
      minFreeMemoryMb: 999999,
    })
  );
  fs.writeFileSync(path.join(workspace, '.codex', 'graph-auto', 'last-ok.json'), JSON.stringify({ at: new Date().toISOString() }));

  runGraphAuto(workspace, ['git-hook-run'], { PATH: `${bin}:${process.env.PATH}` });

  assert.match(fs.readFileSync(log, 'utf8'), /codegraph sync \./);
  assert.match(fs.readFileSync(log, 'utf8'), /graphify \. --update/);
  assert.equal(fs.existsSync(path.join(workspace, '.codex', 'graph-auto', 'dirty')), false);
});

test('init guard skips large workspace unless --yes-init is passed', () => {
  const root = tempDir();
  const workspace = path.join(root, 'workspace');
  const log = path.join(root, 'tools.log');
  const bin = installFakeTools(root, log);
  fs.mkdirSync(path.join(workspace, '.codex'), { recursive: true });
  fs.writeFileSync(path.join(workspace, '.codex', 'graph-auto.json'), JSON.stringify({ codegraph: 'codegraph', graphify: 'graphify', initMaxFiles: 1 }));
  fs.writeFileSync(path.join(workspace, 'a.txt'), 'a');
  fs.writeFileSync(path.join(workspace, 'b.txt'), 'b');

  runGraphAuto(workspace, ['init'], { PATH: `${bin}:${process.env.PATH}` });
  assert.equal(fs.existsSync(path.join(workspace, '.codegraph')), false);

  runGraphAuto(workspace, ['init', '--yes-init'], { PATH: `${bin}:${process.env.PATH}` });
  assert.equal(fs.existsSync(path.join(workspace, '.codegraph')), true);
});

test('help command is read-only and exits successfully', () => {
  const root = tempDir();
  const workspace = path.join(root, 'workspace');
  fs.mkdirSync(workspace, { recursive: true });

  const result = spawnSync(process.execPath, [runner, '--help'], {
    cwd: workspace,
    env: { ...process.env, PWD: workspace },
    encoding: 'utf8',
  });

  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /Usage: graph-auto/);
  assert.equal(fs.existsSync(path.join(workspace, '.codex', 'graph-auto', 'status.json')), false);
});
