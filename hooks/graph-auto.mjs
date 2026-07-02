#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import readline from 'node:readline/promises';

const args = process.argv.slice(2);
const action = args[0] || 'update';
const subaction = args.slice(1).find((arg) => !arg.startsWith('--')) || '';
const flags = new Set(args.filter((arg) => arg.startsWith('--')));
const runnerPath = fileURLToPath(import.meta.url);
const codexHome = process.env.CODEX_HOME || path.join(process.env.HOME, '.codex');
const envPath = path.join(codexHome, 'graph-auto.env');
const hookInput = ['dirty', 'update'].includes(action) ? readHookInput() : {};
const cwd = path.resolve(
  hookInput.cwd ||
    hookInput.workspace_cwd ||
    hookInput.workspaceRoot ||
    process.env.CODEX_WORKSPACE_DIR ||
    process.env.PWD ||
    process.cwd()
);

const configPath = path.join(cwd, '.codex', 'graph-auto.json');
const markerPath = path.join(cwd, '.omx', 'graph-auto', 'enabled');
const stateDir = path.join(cwd, '.codex', 'graph-auto');
const dirtyPath = path.join(stateDir, 'dirty');
const statusPath = path.join(stateDir, 'status.json');
const lastOkPath = path.join(stateDir, 'last-ok.json');
const lockPath = path.join(stateDir, 'update.lock');
const watchTriggerName = 'graph-auto-dirty';
const gitHookStart = '# graph-auto:start';
const gitHookEnd = '# graph-auto:end';
let graphAutoEnv = readEnvFile();
const config = loadConfig();

try {
  if (action === 'install') {
    installCodexHooks();
    await ensureDependenciesInteractive();
  } else if (action === 'setup') {
    await setupWorkspace();
  } else if (action === 'init') {
    ensureInitialized();
  } else if (action === 'uninstall') {
    uninstallCodexHooks();
  } else if (action === 'configure') {
    await configureInteractive();
  } else if (action === 'enable') {
    await ensureDependenciesInteractive();
    setEnabled(true);
    await maybeInstallWatch();
  } else if (action === 'disable') {
    setEnabled(false);
  } else if (action === 'status') {
    printStatus();
  } else if (action === 'watch') {
    await handleWatch();
  } else if (action === 'ignore') {
    handleIgnore();
  } else if (action === 'git-hooks') {
    handleGitHooks();
  } else if (action === 'git-hook-run') {
    if (isEnabled()) {
      markDirty();
      updateIfDirty();
    }
  } else if (!isEnabled()) {
    process.exit(0);
  } else if (action === 'dirty') {
    markDirty();
  } else if (action === 'update') {
    updateIfDirty();
  } else {
    writeStatus('failed', { action, error: `unknown action: ${action}` });
    process.exit(1);
  }
} catch (error) {
  writeStatus('failed', { action, error: String(error.message || error) });
  console.error(`graph-auto: ${error.message || error}`);
  process.exit(1);
}

function isEnabled() {
  return Boolean(config.enabled || fs.existsSync(markerPath));
}

function readHookInput() {
  if (process.stdin.isTTY) return {};
  try {
    const raw = fs.readFileSync(0, 'utf8').trim();
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function loadConfig() {
  const defaults = {
    enabled: false,
    minUpdateIntervalSeconds: 300,
    maxFiles: 20000,
    commandTimeoutSeconds: 120,
    initCommandTimeoutSeconds: 900,
    resourceGuard: true,
    maxLoadPerCore: 0.75,
    minFreeMemoryMb: 2048,
    codegraph: 'codegraph',
    graphify: 'graphify',
    codegraphInitArgs: ['init', '.'],
    codegraphSyncArgs: ['sync', '.'],
    graphifyInitArgs: ['.', '--no-cluster'],
    graphifyUpdateArgs: ['.', '--update'],
  };
  try {
    return { ...defaults, ...JSON.parse(fs.readFileSync(configPath, 'utf8')) };
  } catch {
    return defaults;
  }
}

function installCodexHooks() {
  const hooksPath = path.join(codexHome, 'hooks.json');
  const doc = readJson(hooksPath);
  const runner = `node ${shellQuote(runnerPath)}`;
  doc.hooks ||= {};
  removeCodexGraphAutoHooks(doc);
  ensureHook(doc, 'PostToolUse', 'Write|Edit|MultiEdit|apply_patch', `${runner} dirty`, 5);
  fs.mkdirSync(path.dirname(hooksPath), { recursive: true });
  fs.writeFileSync(hooksPath, JSON.stringify(doc, null, 2) + '\n');
  console.log(`graph-auto hooks installed: ${hooksPath}`);
}

function uninstallCodexHooks() {
  const hooksPath = path.join(codexHome, 'hooks.json');
  const doc = readJson(hooksPath);
  removeCodexGraphAutoHooks(doc);
  fs.writeFileSync(hooksPath, JSON.stringify(doc, null, 2) + '\n');
  console.log(`graph-auto hooks removed: ${hooksPath}`);
}

function removeCodexGraphAutoHooks(doc) {
  for (const [event, entries] of Object.entries(doc.hooks || {})) {
    doc.hooks[event] = entries
      .map((entry) => ({
        ...entry,
        hooks: (entry.hooks || []).filter((hook) => !String(hook.command || '').includes('graph-auto')),
      }))
      .filter((entry) => (entry.hooks || []).length > 0);
    if (doc.hooks[event].length === 0) delete doc.hooks[event];
  }
}

function ensureHook(doc, event, matcher, command, timeout) {
  const entries = (doc.hooks[event] ||= []);
  if (entries.some((entry) => (entry.hooks || []).some((hook) => hook.command === command))) return;
  const entry = { hooks: [{ type: 'command', command, timeout }] };
  if (matcher) entry.matcher = matcher;
  entries.push(entry);
}

function setEnabled(enabled) {
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, JSON.stringify({ ...config, enabled }, null, 2) + '\n');
  if (!enabled) fs.rmSync(markerPath, { force: true });
  console.log(`graph-auto ${enabled ? 'enabled' : 'disabled'}: ${configPath}`);
}

async function ensureDependenciesInteractive() {
  const missing = [
    ['codegraph', 'npm install -g codegraph'],
    ['graphify', 'npm install -g graphifyy'],
  ].filter(([command]) => !commandExists(command));
  if (missing.length === 0) return;
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.error(`graph-auto: missing ${missing.map(([command]) => command).join(', ')}`);
    console.error(`Install: ${missing.map(([, install]) => install).join(' && ')}`);
    process.exit(1);
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    for (const [command, install] of missing) {
      const answer = await rl.question(`${command} not found. Run "${install}" now? [Y/n] `);
      if (!/^n(o)?$/i.test(answer.trim())) {
        runInteractive('npm', ['install', '-g', command === 'graphify' ? 'graphifyy' : command]);
      }
    }
  } finally {
    rl.close();
  }
}

async function setupWorkspace() {
  installCodexHooks();
  await ensureDependenciesInteractive();
  await maybeConfigureGraphifyEnv();
  setEnabled(true);
  handleIgnore();
  console.log('graph-auto initializing missing graph outputs...');
  ensureInitialized();
  console.log('graph-auto initialization check complete.');
  if (!flags.has('--no-git-hooks')) installGitHooksForWorkspaces();
  if (!flags.has('--no-watch')) await maybeInstallWatch();
  console.log('graph-auto setup complete.');
  if ((flags.has('--subprojects') || flags.has('--all-subprojects')) && !flags.has('--no-subprojects')) await setupSelectedSubprojects();
}

async function setupSelectedSubprojects() {
  const projects = detectSubprojects();
  if (projects.length === 0) return console.log('graph-auto subprojects: none detected.');
  if (flags.has('--all-subprojects')) return setupSubprojects(projects);
  if (!process.stdin.isTTY || !process.stdout.isTTY) return;
  console.log('Detected subprojects:');
  projects.forEach((project, index) => console.log(`  ${index + 1}) ${path.relative(cwd, project)}`));
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await rl.question('Select subprojects: numbers/ranges, a=all, n=none [n]: ');
    const selected = parseSelection(answer, projects.length).map((index) => projects[index]);
    if (selected.length === 0) return console.log('graph-auto subprojects: skipped.');
    setupSubprojects(selected);
  } finally {
    rl.close();
  }
}

function setupSubprojects(projects) {
  for (const project of projects) {
    console.log(`graph-auto subproject setup: ${path.relative(cwd, project)}`);
    runInteractive(process.execPath, [runnerPath, 'setup', '--no-subprojects', '--no-watch'], { cwd: project });
  }
}

function detectSubprojects() {
  const ignored = new Set(['.git', '.codegraph', 'graphify-out', 'node_modules', 'Pods', 'build', 'dist', 'DerivedData', '.worktrees', '.omx', '.cache', '.dart_tool', '.codex']);
  const markers = new Set(['package.json', 'pyproject.toml', 'Cargo.toml', 'go.mod', 'pubspec.yaml', 'Package.swift', 'pom.xml', 'build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts', 'mix.exs', 'composer.json', 'Gemfile']);
  const found = [];
  const walk = (dir, depth) => {
    if (depth > 3) return;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    if (dir !== cwd && entries.some((entry) => markers.has(entry.name) || entry.name.endsWith('.xcodeproj') || entry.name.endsWith('.xcworkspace'))) {
      found.push(dir);
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || ignored.has(entry.name)) continue;
      walk(path.join(dir, entry.name), depth + 1);
    }
  };
  walk(cwd, 0);
  return found.sort();
}

function parseSelection(answer, count) {
  const value = answer.trim().toLowerCase();
  if (!value || value === 'n' || value === 'none') return [];
  if (value === 'a' || value === 'all') return Array.from({ length: count }, (_, index) => index);
  const selected = new Set();
  for (const part of value.split(/[,\s]+/).filter(Boolean)) {
    const match = part.match(/^(\d+)(?:-(\d+))?$/);
    if (!match) continue;
    const start = Number(match[1]);
    const end = Number(match[2] || match[1]);
    for (let item = Math.min(start, end); item <= Math.max(start, end); item += 1) {
      if (item >= 1 && item <= count) selected.add(item - 1);
    }
  }
  return [...selected].sort((a, b) => a - b);
}

async function maybeConfigureGraphifyEnv() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return;
  if (hasGraphifyAuthEnv()) return;
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await rl.question('Configure graphify API key/env now? [Y/n] ');
    if (!/^n(o)?$/i.test(answer.trim())) await configureGraphifyEnv(rl);
  } finally {
    rl.close();
  }
}

function hasGraphifyAuthEnv() {
  return [
    'GEMINI_API_KEY',
    'GOOGLE_API_KEY',
    'OPENAI_API_KEY',
    'DEEPSEEK_API_KEY',
    'ANTHROPIC_API_KEY',
    'MOONSHOT_API_KEY',
  ].some((key) => graphAutoEnv[key]);
}

async function maybeInstallGitHooks() {
  if (flags.has('--no-git-hooks')) return;
  if (flags.has('--git-hooks')) {
    installGitHooks();
    return;
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) return;
  if (!gitDirPath({ allowMissing: true })) return;
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await rl.question('Install git post-commit/post-checkout hooks for this repo? [y/N] ');
    if (/^y(es)?$/i.test(answer.trim())) installGitHooks();
  } finally {
    rl.close();
  }
}

async function configureInteractive() {
  if (!process.stdin.isTTY) {
    const answers = fs.readFileSync(0, 'utf8').split(/\r?\n/);
    let index = 0;
    await configureGraphifyEnv({ question: async () => answers[index++] || '' });
    return;
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    await configureGraphifyEnv(rl);
  } finally {
    rl.close();
  }
}

async function configureGraphifyEnv(rl) {
  fs.mkdirSync(codexHome, { recursive: true });
  console.log('Configure graphify provider:');
  console.log('  1) Gemini');
  console.log('  2) OpenAI / OpenAI-compatible');
  console.log('  3) DeepSeek');
  console.log('  4) Anthropic');
  console.log('  5) Kimi');
  console.log('  6) Custom OpenAI-compatible');
  const choice = (await rl.question('Provider [1]: ')).trim() || '1';
  const preset = providerPreset(choice);
  if (preset.customOpenAI) {
    await configureOpenAICompatibleEnv(rl, preset);
    return;
  }
  const envVar = preset.apiKeyEnv;
  const apiKey = (await rl.question(`${envVar} value (blank to skip): `)).trim();
  const backend = await askDefault(rl, 'GRAPHIFY_BACKEND', preset.backend);
  const model = await askDefault(rl, 'GRAPHIFY_MODEL', preset.model);
  const baseUrl = await askDefault(rl, preset.baseUrlEnv || 'OPENAI_BASE_URL/ANTHROPIC_BASE_URL/etc.', preset.baseUrl);
  const baseUrlVar = baseUrl
    ? await askDefault(rl, 'Base URL env var name', preset.baseUrlEnv || 'OPENAI_BASE_URL')
    : '';
  const env = readEnvFile();
  if (apiKey) env[envVar] = apiKey;
  if (backend) env.GRAPHIFY_BACKEND = backend;
  if (model) env.GRAPHIFY_MODEL = model;
  if (baseUrl && baseUrlVar) env[baseUrlVar] = baseUrl;
  writeEnvFile(env);
  graphAutoEnv = env;
  console.log(`graph-auto graphify env saved: ${envPath}`);
}

async function configureOpenAICompatibleEnv(rl, preset) {
  const baseUrl = await askDefault(rl, 'OPENAI_BASE_URL', preset.baseUrl);
  const apiKey = (await rl.question(`${preset.apiKeyEnv} value (blank to skip): `)).trim();
  const model = await askDefault(rl, 'GRAPHIFY_MODEL', preset.model);
  const env = readEnvFile();
  if (baseUrl) env[preset.baseUrlEnv] = baseUrl;
  if (apiKey) env[preset.apiKeyEnv] = apiKey;
  env.GRAPHIFY_BACKEND = preset.backend;
  if (model) env.GRAPHIFY_MODEL = model;
  writeEnvFile(env);
  graphAutoEnv = env;
  console.log(`graph-auto graphify env saved: ${envPath}`);
}

function providerPreset(choice) {
  const presets = {
    '1': { apiKeyEnv: 'GEMINI_API_KEY', backend: 'gemini', model: '', baseUrl: '', baseUrlEnv: '' },
    gemini: { apiKeyEnv: 'GEMINI_API_KEY', backend: 'gemini', model: '', baseUrl: '', baseUrlEnv: '' },
    '2': { apiKeyEnv: 'OPENAI_API_KEY', backend: 'openai', model: '', baseUrl: '', baseUrlEnv: 'OPENAI_BASE_URL' },
    openai: { apiKeyEnv: 'OPENAI_API_KEY', backend: 'openai', model: '', baseUrl: '', baseUrlEnv: 'OPENAI_BASE_URL' },
    '3': { apiKeyEnv: 'DEEPSEEK_API_KEY', backend: 'deepseek', model: 'deepseek-chat', baseUrl: '', baseUrlEnv: '' },
    deepseek: { apiKeyEnv: 'DEEPSEEK_API_KEY', backend: 'deepseek', model: 'deepseek-chat', baseUrl: '', baseUrlEnv: '' },
    '4': { apiKeyEnv: 'ANTHROPIC_API_KEY', backend: 'claude', model: '', baseUrl: '', baseUrlEnv: 'ANTHROPIC_BASE_URL' },
    anthropic: { apiKeyEnv: 'ANTHROPIC_API_KEY', backend: 'claude', model: '', baseUrl: '', baseUrlEnv: 'ANTHROPIC_BASE_URL' },
    claude: { apiKeyEnv: 'ANTHROPIC_API_KEY', backend: 'claude', model: '', baseUrl: '', baseUrlEnv: 'ANTHROPIC_BASE_URL' },
    '5': { apiKeyEnv: 'MOONSHOT_API_KEY', backend: 'kimi', model: '', baseUrl: '', baseUrlEnv: '' },
    kimi: { apiKeyEnv: 'MOONSHOT_API_KEY', backend: 'kimi', model: '', baseUrl: '', baseUrlEnv: '' },
    '6': { customOpenAI: true, apiKeyEnv: 'OPENAI_API_KEY', backend: 'openai', model: '', baseUrl: '', baseUrlEnv: 'OPENAI_BASE_URL' },
    custom: { customOpenAI: true, apiKeyEnv: 'OPENAI_API_KEY', backend: 'openai', model: '', baseUrl: '', baseUrlEnv: 'OPENAI_BASE_URL' },
  };
  return presets[choice.toLowerCase()] || presets['1'];
}

async function askDefault(rl, label, defaultValue) {
  const suffix = defaultValue ? ` [${defaultValue}]` : ' (blank to skip)';
  return (await rl.question(`${label}${suffix}: `)).trim() || defaultValue;
}

async function maybeInstallWatch() {
  if (flags.has('--no-watch')) return;
  if (flags.has('--watch')) {
    await installWatch();
    return;
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) return;
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await rl.question('Install Watchman dirty trigger for this workspace? [y/N] ');
    if (/^y(es)?$/i.test(answer.trim())) await installWatch();
  } finally {
    rl.close();
  }
}

async function handleWatch() {
  if (subaction === 'install') return installWatch();
  if (subaction === 'uninstall') return uninstallWatch();
  if (!subaction || subaction === 'status') return printWatchStatus();
  throw new Error(`unknown watch action: ${subaction}`);
}

async function installWatch() {
  if (!commandExists('watchman')) await offerWatchmanInstall();
  if (!commandExists('watchman')) throw new Error('watchman is not installed');
  runRaw('watchman', ['watch-project', cwd]);
  const trigger = [
    'trigger',
    cwd,
    {
      name: watchTriggerName,
      expression: [
        'allof',
        ['type', 'f'],
        ['not', ['dirname', '.git']],
        ['not', ['dirname', '.codex/graph-auto']],
        ['not', ['dirname', '.codegraph']],
        ['not', ['dirname', 'graphify-out']],
        ['not', ['dirname', 'node_modules']],
        ['not', ['dirname', 'Pods']],
        ['not', ['dirname', 'build']],
        ['not', ['dirname', 'dist']],
        ['not', ['dirname', 'DerivedData']],
      ],
      command: [process.execPath, runnerPath, 'dirty'],
      append_files: false,
      stdin: '/dev/null',
    },
  ];
  const result = spawnSync('watchman', ['-j'], { input: JSON.stringify(trigger), cwd, encoding: 'utf8' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr || result.stdout || 'watchman trigger failed');
  writeStatus('ok', { action: 'watch-install' });
  console.log(`graph-auto watch installed: ${cwd}`);
}

async function offerWatchmanInstall() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return;
  if (process.platform !== 'darwin' || !commandExists('brew')) {
    console.error('Install Watchman first: https://facebook.github.io/watchman/docs/install');
    return;
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await rl.question('watchman not found. Run "brew install watchman" now? [Y/n] ');
    if (!/^n(o)?$/i.test(answer.trim())) runInteractive('brew', ['install', 'watchman']);
  } finally {
    rl.close();
  }
}

function uninstallWatch() {
  if (!commandExists('watchman')) return console.log('watchman not installed; nothing to remove.');
  runRaw('watchman', ['trigger-del', cwd, watchTriggerName], { allowFailure: true });
  console.log(`graph-auto watch removed: ${cwd}`);
}

function printWatchStatus() {
  console.log(JSON.stringify(watchStatus(), null, 2));
}

function watchStatus() {
  if (!commandExists('watchman')) return { installed: false, reason: 'watchman_missing' };
  const payload = parseJson(runRaw('watchman', ['trigger-list', cwd], { allowFailure: true }).stdout);
  return {
    installed: Boolean((payload.triggers || []).some((trigger) => trigger.name === watchTriggerName)),
    trigger: watchTriggerName,
    root: cwd,
  };
}

function handleIgnore() {
  if (subaction && subaction !== 'init') throw new Error(`unknown ignore action: ${subaction}`);
  const file = path.join(cwd, '.graphifyignore');
  const lines = [
    'node_modules/',
    'dist/',
    'build/',
    '.pnpm-store/',
    'coverage/',
    '*.min.js',
    '*.min.css',
    '*.map',
    '*.lock',
    '*.log',
    '.env*',
    '.worktrees/',
    '.omx/',
    '.cache/',
    '.dart_tool/',
    '.codex/',
    'graphify-out/',
    '.codegraph/',
  ];
  appendUniqueLines(file, lines);
  console.log(`graph-auto ignore initialized: ${file}`);
}

function handleGitHooks() {
  if (subaction === 'install') return installGitHooksForWorkspaces();
  if (subaction === 'uninstall') return uninstallGitHooksForWorkspace();
  if (!subaction || subaction === 'status') return printGitHookWorkspaceStatus();
  throw new Error(`unknown git-hooks action: ${subaction}`);
}

function installGitHooks() {
  const gitDir = gitDirPath();
  fs.mkdirSync(path.join(gitDir, 'hooks'), { recursive: true });
  for (const hookName of ['post-commit', 'post-checkout']) {
    const hookPath = path.join(gitDir, 'hooks', hookName);
    const existing = fs.existsSync(hookPath) ? fs.readFileSync(hookPath, 'utf8') : '#!/bin/sh\n';
    const cleaned = stripBlock(existing, gitHookStart, gitHookEnd);
    const block = `${gitHookStart}\nif command -v node >/dev/null 2>&1 && [ -f ${shellQuote(runnerPath)} ]; then\n  nohup node ${shellQuote(runnerPath)} git-hook-run >/dev/null 2>&1 &\nfi\n${gitHookEnd}\n`;
    fs.writeFileSync(hookPath, `${cleaned.trimEnd()}\n${block}`, { mode: 0o755 });
    try {
      fs.chmodSync(hookPath, 0o755);
    } catch {}
  }
  console.log(`graph-auto git hooks installed: ${gitDir}/hooks`);
}

function uninstallGitHooks() {
  const gitDir = gitDirPath();
  for (const hookName of ['post-commit', 'post-checkout']) {
    const hookPath = path.join(gitDir, 'hooks', hookName);
    if (!fs.existsSync(hookPath)) continue;
    fs.writeFileSync(hookPath, stripBlock(fs.readFileSync(hookPath, 'utf8'), gitHookStart, gitHookEnd));
  }
  console.log(`graph-auto git hooks removed: ${gitDir}/hooks`);
}

function printGitHookStatus() {
  const gitDir = gitDirPath({ allowMissing: true });
  if (!gitDir) return console.log(JSON.stringify({ installed: false, reason: 'not_git_repo' }, null, 2));
  const hooks = ['post-commit', 'post-checkout'].map((hookName) => {
    const hookPath = path.join(gitDir, 'hooks', hookName);
    return { hook: hookName, installed: fs.existsSync(hookPath) && fs.readFileSync(hookPath, 'utf8').includes(gitHookStart) };
  });
  console.log(JSON.stringify({ gitDir, hooks }, null, 2));
}

function installGitHooksForWorkspaces() {
  const gitDir = gitDirPath();
  fs.mkdirSync(path.join(gitDir, 'hooks'), { recursive: true });
  writeGitWorkspaces(gitDir, [...new Set([...readGitWorkspaces(gitDir), cwd])]);
  writeGitHookWorkspaceBlock(gitDir);
  console.log(`graph-auto git hooks installed: ${gitDir}/hooks`);
}

function uninstallGitHooksForWorkspace() {
  const gitDir = gitDirPath();
  const remaining = readGitWorkspaces(gitDir).filter((workspace) => workspace !== cwd);
  writeGitWorkspaces(gitDir, remaining);
  if (remaining.length > 0) {
    writeGitHookWorkspaceBlock(gitDir);
  } else {
    for (const hookName of ['post-commit', 'post-checkout']) {
      const hookPath = path.join(gitDir, 'hooks', hookName);
      if (!fs.existsSync(hookPath)) continue;
      fs.writeFileSync(hookPath, stripBlock(fs.readFileSync(hookPath, 'utf8'), gitHookStart, gitHookEnd));
    }
    fs.rmSync(gitWorkspacesPath(gitDir), { force: true });
  }
  console.log(`graph-auto git hooks removed for workspace: ${cwd}`);
}

function printGitHookWorkspaceStatus() {
  const gitDir = gitDirPath({ allowMissing: true });
  if (!gitDir) return console.log(JSON.stringify({ installed: false, reason: 'not_git_repo' }, null, 2));
  const hooks = ['post-commit', 'post-checkout'].map((hookName) => {
    const hookPath = path.join(gitDir, 'hooks', hookName);
    return { hook: hookName, installed: fs.existsSync(hookPath) && fs.readFileSync(hookPath, 'utf8').includes(gitHookStart) };
  });
  console.log(JSON.stringify({ gitDir, hooks, workspaces: readGitWorkspaces(gitDir) }, null, 2));
}

function writeGitHookWorkspaceBlock(gitDir) {
  const workspaceFile = gitWorkspacesPath(gitDir);
  for (const hookName of ['post-commit', 'post-checkout']) {
    const hookPath = path.join(gitDir, 'hooks', hookName);
    const existing = fs.existsSync(hookPath) ? fs.readFileSync(hookPath, 'utf8') : '#!/bin/sh\n';
    const cleaned = stripBlock(existing, gitHookStart, gitHookEnd);
    const block = `${gitHookStart}\nif command -v node >/dev/null 2>&1 && [ -f ${shellQuote(runnerPath)} ] && [ -f ${shellQuote(workspaceFile)} ]; then\n while IFS= read -r workspace; do\n  [ -d "$workspace" ] || continue\n  (cd "$workspace" && nohup node ${shellQuote(runnerPath)} git-hook-run >/dev/null 2>&1 &)\n done < ${shellQuote(workspaceFile)}\nfi\n${gitHookEnd}\n`;
    fs.writeFileSync(hookPath, `${cleaned.trimEnd()}\n${block}`, { mode: 0o755 });
    try {
      fs.chmodSync(hookPath, 0o755);
    } catch {}
  }
}

function gitWorkspacesPath(gitDir) {
  return path.join(gitDir, 'graph-auto-workspaces');
}

function readGitWorkspaces(gitDir) {
  try {
    return fs.readFileSync(gitWorkspacesPath(gitDir), 'utf8').split(/\r?\n/).filter(Boolean);
  } catch {
    return [];
  }
}

function writeGitWorkspaces(gitDir, workspaces) {
  const file = gitWorkspacesPath(gitDir);
  const lines = [...new Set(workspaces)].sort();
  if (lines.length === 0) return fs.rmSync(file, { force: true });
  fs.writeFileSync(file, `${lines.join('\n')}\n`);
}

function gitDirPath(options = {}) {
  const result = spawnSync('git', ['rev-parse', '--git-dir'], { cwd, encoding: 'utf8' });
  if (result.status !== 0) {
    if (options.allowMissing) return null;
    throw new Error('not inside a git repository');
  }
  const gitDir = result.stdout.trim();
  return path.isAbsolute(gitDir) ? gitDir : path.join(cwd, gitDir);
}

function printStatus() {
  console.log(
    JSON.stringify(
      {
        enabled: isEnabled(),
        config: fs.existsSync(configPath) ? configPath : null,
        watch: watchStatus(),
        status: readStatus(),
      },
      null,
      2
    )
  );
}

function ensureInitialized() {
  ensureStateDir();
  const lockFd = acquireLock();
  if (lockFd === null) {
    writeStatus('skipped', { action: 'init', reason: 'init_running', lock: lockPath });
    if (process.stdout.isTTY) console.log(`graph-auto skipped init: lock exists ${lockPath}`);
    return;
  }
  try {
    if (skipMissingDependencies()) return;
    const commands = [];
    if (!fs.existsSync(path.join(cwd, '.codegraph'))) {
      commands.push(run(config.codegraph, config.codegraphInitArgs, config.initCommandTimeoutSeconds));
    }
    if (!fs.existsSync(path.join(cwd, 'graphify-out', 'graph.json'))) {
      commands.push(run(config.graphify, config.graphifyInitArgs, config.initCommandTimeoutSeconds));
    }
    writeStatus('ok', { action: 'init', commands });
  } finally {
    fs.closeSync(lockFd);
    fs.rmSync(lockPath, { force: true });
  }
}

function markDirty() {
  ensureStateDir();
  fs.writeFileSync(dirtyPath, new Date().toISOString());
  if (readStatus().status === 'running') return;
  writeStatus('dirty', { action: 'dirty' });
}

function updateIfDirty() {
  ensureStateDir();
  if (!fs.existsSync(dirtyPath)) return;
  if (skipMissingDependencies()) return;
  if (tooSoon()) return;
  if (tooLarge()) return;
  if (!resourcesOk()) return;
  const lockFd = acquireLock();
  if (lockFd === null) {
    writeStatus('skipped', { action: 'update', reason: 'locked', lock: lockPath });
    if (process.stdout.isTTY) console.log(`graph-auto skipped update: lock exists ${lockPath}`);
    return;
  }
  try {
    writeStatus('running', { action: 'update' });
    const commands = [run(config.codegraph, config.codegraphSyncArgs), run(config.graphify, config.graphifyUpdateArgs)];
    fs.rmSync(dirtyPath, { force: true });
    writeStatus('ok', { action: 'update', commands });
  } finally {
    fs.closeSync(lockFd);
    fs.rmSync(lockPath, { force: true });
  }
}

function resourcesOk() {
  if (!config.resourceGuard) return true;
  const loadPerCore = os.loadavg()[0] / Math.max(os.cpus().length, 1);
  const freeMb = os.freemem() / 1024 / 1024;
  if (loadPerCore > Number(config.maxLoadPerCore)) {
    writeStatus('skipped', { action: 'update', reason: 'resource_guard_load', loadPerCore });
    return false;
  }
  if (freeMb < Number(config.minFreeMemoryMb)) {
    writeStatus('skipped', { action: 'update', reason: 'resource_guard_memory', freeMemoryMb: Math.round(freeMb) });
    return false;
  }
  return true;
}

function tooSoon() {
  const last = readJson(lastOkPath);
  if (!last.at) return false;
  const elapsedMs = Date.now() - Date.parse(last.at);
  const minMs = Number(config.minUpdateIntervalSeconds) * 1000;
  if (Number.isFinite(elapsedMs) && elapsedMs >= 0 && elapsedMs < minMs) {
    writeStatus('skipped', { action: 'update', reason: 'debounced', elapsedSeconds: Math.round(elapsedMs / 1000) });
    return true;
  }
  return false;
}

function tooLarge() {
  const maxFiles = Number(config.maxFiles);
  if (!Number.isFinite(maxFiles) || maxFiles <= 0) return false;
  const count = countFiles(cwd, maxFiles + 1);
  if (count > maxFiles) {
    writeStatus('skipped', { action, reason: 'too_many_files', files: count, maxFiles });
    if (process.stdout.isTTY) console.log(`graph-auto skipped: too many files (${count} > ${maxFiles})`);
    return true;
  }
  return false;
}

function countFiles(root, stopAfter) {
  const ignored = new Set([
    '.git',
    '.codegraph',
    'graphify-out',
    'node_modules',
    'Pods',
    'build',
    'dist',
    'DerivedData',
    '.worktrees',
    '.omx',
    '.cache',
    '.dart_tool',
    '.codex',
  ]);
  let count = 0;
  const walk = (dir) => {
    if (count >= stopAfter) return;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (count >= stopAfter) return;
      if (entry.isDirectory()) {
        if (ignored.has(entry.name)) continue;
        if (dir === path.join(root, '.codex') && entry.name === 'graph-auto') continue;
        walk(path.join(dir, entry.name));
      } else if (entry.isFile()) {
        count += 1;
      }
    }
  };
  walk(root);
  return count;
}

function run(command, commandArgs, timeoutSeconds = config.commandTimeoutSeconds) {
  const startedAt = Date.now();
  const finalArgs = graphifyArgs(command, commandArgs);
  const result = runWithProgress(command, finalArgs, timeoutSeconds);
  const durationMs = Date.now() - startedAt;
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} ${finalArgs.join(' ')} failed with ${result.status}`);
  return { command, args: finalArgs, durationMs };
}

function runWithProgress(command, commandArgs, timeoutSeconds) {
  if (!process.stdout.isTTY) {
    return spawnSync(command, commandArgs, {
      cwd,
      env: { ...process.env, ...graphAutoEnv },
      stdio: 'inherit',
      timeout: Number(timeoutSeconds) * 1000,
    });
  }

  const label = `${command} ${commandArgs.join(' ')}`.trim();
  const script = `
label=$1
timeout=$2
shift 2
"$@" &
pid=$!
start=$(date +%s)
i=0
spin='-\\|/'
while kill -0 "$pid" 2>/dev/null; do
  now=$(date +%s)
  elapsed=$((now - start))
  if [ "$elapsed" -ge "$timeout" ]; then
    kill "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
    printf '\\rgraph-auto timeout %s (%ss)\\n' "$label" "$elapsed"
    exit 124
  fi
  idx=$((i % 4))
  ch=$(printf '%s' "$spin" | cut -c $((idx + 1)))
  printf '\\rgraph-auto %s %s (%ss)' "$ch" "$label" "$elapsed"
  i=$((i + 1))
  sleep 1
done
wait "$pid"
status=$?
elapsed=$(($(date +%s) - start))
if [ "$status" -eq 0 ]; then
  printf '\\rgraph-auto done %s (%ss)\\n' "$label" "$elapsed"
else
  printf '\\rgraph-auto failed %s (%ss)\\n' "$label" "$elapsed"
fi
exit "$status"
`;
  return spawnSync('/bin/sh', ['-c', script, 'graph-auto-progress', label, String(timeoutSeconds), command, ...commandArgs], {
    cwd,
    env: { ...process.env, ...graphAutoEnv },
    encoding: 'utf8',
    stdio: 'inherit',
  });
}

function graphifyArgs(command, commandArgs) {
  if (path.basename(command) !== path.basename(config.graphify)) return commandArgs;
  const next = [...commandArgs];
  if (graphAutoEnv.GRAPHIFY_BACKEND && !next.some((arg) => arg === '--backend' || arg.startsWith('--backend='))) {
    next.push('--backend', graphAutoEnv.GRAPHIFY_BACKEND);
  }
  if (graphAutoEnv.GRAPHIFY_MODEL && !next.some((arg) => arg === '--model' || arg.startsWith('--model='))) {
    next.push('--model', graphAutoEnv.GRAPHIFY_MODEL);
  }
  return next;
}

function skipMissingDependencies() {
  const missing = [config.codegraph, config.graphify].filter((command) => !commandExists(command));
  if (missing.length === 0) return false;
  writeStatus('skipped', { action, reason: 'missing_deps', missing });
  return true;
}

function commandExists(command) {
  return spawnSync('sh', ['-lc', `command -v ${shellQuote(command)} >/dev/null 2>&1`], { encoding: 'utf8' }).status === 0;
}

function runInteractive(command, commandArgs, options = {}) {
  const nextCwd = options.cwd || process.cwd();
  const result = spawnSync(command, commandArgs, { stdio: 'inherit', cwd: nextCwd, env: { ...process.env, PWD: nextCwd } });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} ${commandArgs.join(' ')} failed with ${result.status}`);
}

function runRaw(command, commandArgs, options = {}) {
  const result = spawnSync(command, commandArgs, { cwd, encoding: 'utf8', maxBuffer: 1024 * 1024 });
  if (result.error && !options.allowFailure) throw result.error;
  if (result.status !== 0 && !options.allowFailure) {
    throw new Error(result.stderr || `${command} ${commandArgs.join(' ')} failed with ${result.status}`);
  }
  return result;
}

function readEnvFile() {
  const env = {};
  try {
    for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
      if (!line || line.trimStart().startsWith('#')) continue;
      const index = line.indexOf('=');
      if (index > 0) env[line.slice(0, index)] = line.slice(index + 1);
    }
  } catch {}
  return env;
}

function writeEnvFile(env) {
  const body =
    Object.entries(env)
      .filter(([, value]) => value)
      .map(([key, value]) => `${key}=${value}`)
      .join('\n') + '\n';
  fs.writeFileSync(envPath, body, { mode: 0o600 });
  try {
    fs.chmodSync(envPath, 0o600);
  } catch {}
}

function appendUniqueLines(file, lines) {
  const existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split(/\r?\n/) : [];
  const set = new Set(existing.filter(Boolean));
  for (const line of lines) set.add(line);
  fs.writeFileSync(file, `${[...set].join('\n')}\n`);
}

function stripBlock(text, start, end) {
  const pattern = new RegExp(`${escapeRegExp(start)}[\\s\\S]*?${escapeRegExp(end)}\\n?`, 'g');
  return text.replace(pattern, '');
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function acquireLock() {
  try {
    const fd = fs.openSync(lockPath, 'wx');
    fs.writeSync(fd, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }) + '\n');
    return fd;
  } catch {
    if (!removeStaleLock()) return null;
    try {
      const fd = fs.openSync(lockPath, 'wx');
      fs.writeSync(fd, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }) + '\n');
      return fd;
    } catch {
      return null;
    }
  }
}

function removeStaleLock() {
  try {
    const ageMs = Date.now() - fs.statSync(lockPath).mtimeMs;
    const maxAgeMs = Math.max(Number(config.initCommandTimeoutSeconds), Number(config.commandTimeoutSeconds), 60) * 1000;
    if (ageMs < maxAgeMs) return false;
    fs.rmSync(lockPath, { force: true });
    if (process.stdout.isTTY) console.log(`graph-auto removed stale lock: ${lockPath}`);
    return true;
  } catch {
    return false;
  }
}

function ensureStateDir() {
  fs.mkdirSync(stateDir, { recursive: true });
}

function readStatus() {
  return readJson(statusPath);
}

function readJson(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return {};
  }
}

function parseJson(raw) {
  try {
    return JSON.parse(raw || '{}');
  } catch {
    return {};
  }
}

function writeStatus(status, extra = {}) {
  ensureStateDir();
  const payload = { status, at: new Date().toISOString(), cwd, ...extra };
  fs.writeFileSync(statusPath, JSON.stringify(payload, null, 2));
  if (status === 'ok' && extra.action === 'update') {
    fs.writeFileSync(lastOkPath, JSON.stringify(payload, null, 2));
  }
}

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}
