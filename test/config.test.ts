import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'vitest';
import { ConfigError, expandHome, findConfig, hostAgentDir, interpolate, loadConfig, parseConfig, readAllowlist, sanitizeName } from '../src/config.ts';
import { cleanEnv, tmp, write } from './helpers.ts';

test('defaults first: no pibox.yaml at all', () => {
  const dir = tmp();
  const env = cleanEnv();
  const cfg = loadConfig(dir, undefined, env);
  assert.equal(cfg.configExists, false);
  assert.equal(cfg.configPath, path.join(dir, 'pibox.yaml'));
  assert.deepEqual(cfg.workdir, { host: dir, at: dir, mode: 'rw' });
  assert.deepEqual(cfg.pi, [{ kind: 'host', dir: env.PI_CODING_AGENT_DIR }]);
  assert.deepEqual(cfg.sessions, { kind: 'project' });
  assert.deepEqual([cfg.allow, cfg.ports, cfg.mounts, cfg.services, cfg.passEnv], [[], [], [], [], []]);
  assert.deepEqual([cfg.outputs, cfg.dockerfile, cfg.memory, cfg.cpus, cfg.notice], [null, null, '4g', 4, true]);
  assert.equal(cfg.stateDir, path.join(env.PIBOX_HOME!, cfg.name));
});

test('the nearest pibox.yaml counts, and its paths resolve from its folder', () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'agent'));
  fs.mkdirSync(path.join(dir, 'sub', 'deeper'), { recursive: true });
  write(path.join(dir, 'pibox.yaml'), 'name: demo\npi: [host, ./agent]\nports: ["5173:5173", "0.0.0.0:8080:80"]\nworkdir: false\n');
  const env = cleanEnv();
  const cfg = loadConfig(path.join(dir, 'sub', 'deeper'), undefined, env);
  assert.equal(findConfig(path.join(dir, 'sub', 'deeper')), path.join(dir, 'pibox.yaml'));
  assert.equal(cfg.name, 'demo');
  assert.deepEqual(cfg.pi, [{ kind: 'host', dir: env.PI_CODING_AGENT_DIR }, { kind: 'dir', dir: path.join(dir, 'agent') }]);
  assert.equal(cfg.workdir, null);
  assert.deepEqual(cfg.ports, [
    { hostAddress: '127.0.0.1', hostPort: 5173, containerPort: 5173 },
    { hostAddress: '0.0.0.0', hostPort: 8080, containerPort: 80 },
  ]);
});

test('defaults.yaml and extends merge: later wins, lists add up, pi is replaced', () => {
  const env = cleanEnv({ APP_PORT: '7000' });
  const proj = tmp();
  write(path.join(env.PIBOX_HOME!, 'defaults.yaml'), 'egress: { allow: [pypi.org] }\nresources: { memory: 2g }\npi: [host]\n');
  write(path.join(proj, 'shared.yaml'), 'egress: { allow: [registry.npmjs.org, pypi.org] }\nports: ["${APP_PORT}:${APP_PORT}"]\nresources: { cpus: 2 }\n');
  fs.mkdirSync(path.join(proj, 'pi'));
  write(path.join(proj, 'pibox.yaml'), 'extends: [./shared.yaml]\npi: ./pi\noutputs: ./out\nworkdir: { at: /work, mode: ro }\n');
  const cfg = loadConfig(proj, undefined, env);
  assert.deepEqual(cfg.allow, ['pypi.org', 'registry.npmjs.org']);
  assert.deepEqual(cfg.ports, [{ hostAddress: '127.0.0.1', hostPort: 7000, containerPort: 7000 }]);
  assert.deepEqual([cfg.memory, cfg.cpus], ['2g', 2]);
  assert.deepEqual(cfg.pi, [{ kind: 'dir', dir: path.join(proj, 'pi') }]);
  assert.deepEqual(cfg.workdir, { host: proj, at: '/work', mode: 'ro' });
  assert.deepEqual(cfg.outputs, { host: path.join(proj, 'out'), at: path.join(proj, 'out'), mode: 'rw' });
  assert.equal(cfg.sources.length, 3);
});

test('sessions, mounts, services and pi: none', () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'refs'));
  write(path.join(dir, 'pibox.yaml'), 'pi: none\nsessions: ./chats/one\nmounts: [{ src: ./refs }, { src: ./refs, dst: /refs, mode: rw }]\nservices:\n  api: { url: "http://127.0.0.1:3000", secret: env:T, export: { url: API_URL } }\n');
  const cfg = loadConfig(dir, undefined, cleanEnv());
  assert.deepEqual(cfg.pi, []);
  assert.deepEqual(cfg.sessions, { kind: 'path', host: path.join(dir, 'chats', 'one') });
  assert.deepEqual(cfg.mounts, [
    { host: path.join(dir, 'refs'), at: path.join(dir, 'refs'), mode: 'ro' },
    { host: path.join(dir, 'refs'), at: '/refs', mode: 'rw' },
  ]);
  assert.deepEqual(cfg.services, [{ name: 'api', url: 'http://127.0.0.1:3000', secret: 'env:T', export: { url: 'API_URL' } }]);
  for (const kind of ['project', 'isolated', 'ephemeral']) {
    write(path.join(dir, 'pibox.yaml'), `sessions: ${kind}\n`);
    assert.deepEqual(loadConfig(dir, undefined, cleanEnv()).sessions, { kind });
  }
});

test('${VAR}: defaults, $$, and a clear error when unset', () => {
  assert.equal(interpolate('a ${X:-b} $$ ${Y}', { Y: 'y' }, 'f'), 'a b $ y');
  assert.deepEqual(interpolate({ a: ['${Y}'], n: 3 }, { Y: 'y' }, 'f'), { a: ['y'], n: 3 });
  assert.throws(() => interpolate('${NOPE}', {}, 'f.yaml'), /f\.yaml: \$\{NOPE\} is not set/);
});

test('errors name the file and the field', () => {
  const dir = tmp();
  const bad = (yaml: string, re: RegExp) => {
    write(path.join(dir, 'pibox.yaml'), yaml);
    assert.throws(() => loadConfig(dir, undefined, cleanEnv()), (e: Error) => e instanceof ConfigError && re.test(e.message));
  };
  bad('mcp: {}\n', /pibox\.yaml is not valid[\s\S]*Unrecognized key/);
  bad('pi: ./missing\n', /pi: no such dir/);
  bad('extends: [./nope.yaml]\n', /extends \.\/nope\.yaml: no such file/);
  bad('extends: [./pibox.yaml]\n', /extends itself/);
  bad('ports: ["80"]\n', /ports\.0: expected/);
  bad('name: Bad Name\n', /name: lowercase/);
  bad('{ unclosed\n', /pibox\.yaml/);
  fs.mkdirSync(path.join(dir, 'a,b'));
  bad('mounts: [{ src: "./a,b" }]\n', /comma/);
  assert.throws(() => loadConfig(dir, 'missing.yaml', cleanEnv()), /No such config/);
});

test('empty sections count as unset', () => {
  assert.deepEqual(parseConfig('egress:\nports:\n', 'f'), {});
});

test('readAllowlist loads the config again', () => {
  const dir = tmp();
  write(path.join(dir, 'pibox.yaml'), 'egress: { allow: [a.com] }\n');
  const cfg = loadConfig(dir, undefined, cleanEnv());
  write(path.join(dir, 'pibox.yaml'), 'egress: { allow: [a.com, b.com] }\n');
  assert.deepEqual(readAllowlist(cfg), ['a.com', 'b.com']);
  write(path.join(dir, 'pibox.yaml'), 'egress: [broken\n');
  assert.equal(readAllowlist(cfg), null);
});

test('small helpers', () => {
  assert.equal(expandHome('~/x'), path.join(os.homedir(), 'x'));
  assert.equal(expandHome('/abs'), '/abs');
  assert.equal(sanitizeName('My Project!'), 'my-project-');
  assert.equal(sanitizeName('***'), 'pibox');
  assert.equal(hostAgentDir({ PI_CODING_AGENT_DIR: '/x/agent' }), '/x/agent');
  assert.equal(hostAgentDir({}), path.join(os.homedir(), '.pi', 'agent'));
  assert.equal(findConfig(tmp()), null);
});

test('egress: open, and how it merges with an allowlist', () => {
  const env = cleanEnv();
  const dir = tmp();
  write(path.join(dir, 'pibox.yaml'), 'egress: open\n');
  const open = loadConfig(dir, undefined, env);
  assert.deepEqual([open.egressOpen, open.allow], [true, []]);
  write(path.join(env.PIBOX_HOME!, 'defaults.yaml'), 'egress: { allow: [pypi.org] }\n');
  assert.equal(loadConfig(dir, undefined, env).egressOpen, true);
  write(path.join(env.PIBOX_HOME!, 'defaults.yaml'), 'egress: open\n');
  write(path.join(dir, 'pibox.yaml'), 'egress: { allow: [pypi.org] }\n');
  assert.deepEqual([loadConfig(dir, undefined, env).egressOpen, loadConfig(dir, undefined, env).allow], [false, ['pypi.org']]);
  write(path.join(dir, 'pibox.yaml'), 'egress: wide\n');
  assert.throws(() => loadConfig(dir, undefined, env), /egress/);
});

test('resources from ${VAR}: cpus may come as a string', () => {
  const dir = tmp();
  write(path.join(dir, 'pibox.yaml'), 'resources: { memory: "${MEM:-1G}", cpus: "${CPUS:-2}" }\n');
  const cfg = loadConfig(dir, undefined, cleanEnv({ CPUS: '3' }));
  assert.deepEqual([cfg.memory, cfg.cpus], ['1G', 3]);
  write(path.join(dir, 'pibox.yaml'), 'resources: { cpus: "many" }\n');
  assert.throws(() => loadConfig(dir, undefined, cleanEnv()), /cpus/);
});
