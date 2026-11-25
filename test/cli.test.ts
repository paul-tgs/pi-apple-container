import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, test, vi } from 'vitest';
import { main, reportError } from '../src/cli.ts';
import { ConfigError, loadConfig } from '../src/config.ts';
import { DenialReporter } from '../src/denials.ts';
import { cleanEnv, fakeContainer, tmp, withEnv, write } from './helpers.ts';

let out: string[];
let err: string[];
let cwd: string;
let env: NodeJS.ProcessEnv;
const startDir = process.cwd();

beforeEach(() => {
  out = [];
  err = [];
  vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void out.push(a.join(' ')));
  vi.spyOn(process.stderr, 'write').mockImplementation((s: string | Uint8Array) => (err.push(String(s)), true));
  cwd = tmp();
  process.chdir(cwd);
  env = cleanEnv();
});

afterEach(() => {
  process.chdir(startDir);
  vi.restoreAllMocks();
});

/** Runs the CLI in `cwd` with the clean environment (and a fake container CLI on PATH). */
const run = (...argv: string[]) => {
  const fake = fakeContainer();
  return withEnv({ PIBOX_HOME: env.PIBOX_HOME, PI_CODING_AGENT_DIR: env.PI_CODING_AGENT_DIR, PIBOX_KEYCHAIN: 'off', PATH: `${fake.dir}:${process.env.PATH}` }, () => main(argv));
};
const text = () => out.join('\n');

test('help lists the commands', async () => {
  assert.equal(await run('--help'), 0);
  for (const c of ['run', 'shell', 'up', 'attach', 'build', 'print', 'init', 'allow', 'denied', 'secret', 'doctor', 'shim']) assert.match(text(), new RegExp(`^  ${c}`, 'm'));
});

test('init writes a starter pibox.yaml that loads, and refuses to overwrite it', async () => {
  assert.equal(await run('init'), 0);
  const file = path.join(cwd, 'pibox.yaml');
  assert.ok(fs.existsSync(file));
  loadConfig(cwd, undefined, env);
  assert.equal(await run('init'), 1);
  assert.match(text(), /exists/);
});

test('allow, disallow, denied and allow --pending', async () => {
  assert.equal(await run('denied'), 0);
  assert.match(text(), /Nothing blocked/);
  const r = new DenialReporter(path.join(env.PIBOX_HOME!, path.basename(cwd).toLowerCase().replace(/[^a-z0-9_.-]+/g, '-')), 'off');
  r.record({ time: new Date().toISOString(), action: 'deny', method: 'CONNECT', host: 'example.com', port: 443 });
  r.record({ time: new Date().toISOString(), action: 'deny', method: 'CONNECT', host: 'pypi.org', port: 443 });
  out = [];
  await run('denied');
  assert.match(text(), /example\.com[\s\S]*pibox allow/);

  assert.equal(await run('allow', 'pypi.org'), 0);
  assert.match(text(), /Allowed: pypi\.org/);
  out = [];
  await run('allow', '--pending');
  assert.match(text(), /example\.com/);
  assert.doesNotMatch(text(), /^pypi\.org$/m);
  out = [];
  assert.equal(await run('disallow', 'pypi.org'), 0);
  assert.match(text(), /Removed: pypi\.org/);
  await assert.rejects(run('allow'), ConfigError);
  await assert.rejects(run('allow', 'http://bad'), /Not an allowlist entry/);
});

test('print shows the folders, the routes and the container command', async () => {
  write(path.join(cwd, 'pibox.yaml'), 'llm:\n  local: { upstream: "http://127.0.0.1:1234/v1" }\negress: { allow: [pypi.org] }\nports: ["5173:5173"]\n');
  assert.equal(await run('print'), 0);
  const t = text();
  for (const s of ['Folders the box sees', cwd, '/llm/local', 'pypi.org', '127.0.0.1:5173 → box :5173', 'container run --rm -i -t']) assert.ok(t.includes(s), s);
});

test('doctor checks the service, the network, the config and the image', async () => {
  assert.equal(await run('doctor'), 0);
  const t = text();
  assert.match(t, /ok {4}container CLI version 0\.11\.0/);
  assert.match(t, /ok {4}network "pibox" is host-only/);
  assert.match(t, /warn {2}image .* not built yet/);
});

test('shim install writes an executable pi that runs pibox; remove deletes it', async () => {
  assert.equal(await run('shim', 'install'), 0);
  const shim = path.join(env.PIBOX_HOME!, 'bin', 'pi');
  const body = fs.readFileSync(shim, 'utf8');
  assert.ok(fs.statSync(shim).mode & 0o100);
  assert.ok(body.includes(process.execPath) && body.includes('bin/pibox.js') && body.includes('run -- "$@"') && body.includes('PIBOX_DISABLE'));
  assert.equal(await run('shim', 'remove'), 0);
  assert.ok(!fs.existsSync(shim));
  await assert.rejects(run('shim'), /shim install\|remove/);
});

test('usage errors, and how errors are reported', async () => {
  await assert.rejects(run('secret', 'get', 'x'), /secret set\|rm/);
  await assert.rejects(run('-c'), /-c needs a path/);
  await assert.rejects(run('-c', 'missing.yaml', 'print'), /No such config/);
  assert.equal(reportError(new ConfigError('bad config')), 1);
  assert.ok(err.some((e) => e === 'pibox: bad config\n'));
  assert.equal(reportError(new Error('boom')), 1);
  assert.ok(err.some((e) => /pibox: Error: boom[\s\S]*at /.test(e)));
});

test('print and doctor with egress: open', async () => {
  write(path.join(cwd, 'pibox.yaml'), 'egress: open\n');
  assert.equal(await run('print'), 0);
  assert.match(text(), /Egress open: internet and DNS, not through the proxy/);
  assert.match(text(), /--network pibox-open/);
  out = [];
  assert.equal(await run('doctor'), 0);
  assert.match(text(), /network "pibox-open" is NAT/);
});

test('attach without a box that is up says how to start one', async () => {
  await assert.rejects(run('attach'), /No box is up for .*: start one with pibox up/);
});
