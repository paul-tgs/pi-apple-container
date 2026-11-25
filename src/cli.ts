import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { isAllowed } from './allowlist.ts';
import { CONFIG_FILE, ConfigError, loadConfig, piboxHome, type Config } from './config.ts';
import * as container from './container.ts';
import { readDenials } from './denials.ts';
import { addAllowEntries, removeAllowEntries } from './edit.ts';
import { DockerfileError } from './image.ts';
import { BUILTIN, planProviders } from './providers.ts';
import { deleteSecret, SecretError, storeSecret } from './secrets.ts';
import { spawn } from 'node:child_process';
import { attachArgs, ensureImage, isAlive, makePlan, readUpState, runSandbox, type Command } from './session.ts';

const HELP = `pibox: run pi in an Apple container. Keys stay on the Mac, egress only to allowlisted hosts.

Usage: pibox [-c pibox.yaml] <command>

  run [pi args]        Run pi (the default command: \`pibox\`, \`pibox -p "hi"\`, \`pibox -- --continue\`)
  shell [cmd...]       A shell (or a command) in the same sandbox
  up                   Start a box and keep it up (Ctrl-C stops it); attach terminals to it
  attach [pi args]     pi in the box that is up for this config; attach shell [cmd...] for a shell
  build [--no-cache]   Build the image now (run builds it when it changed)
  print                Show what run would do: image, providers, allowlist, the container command
  init                 Write a starter pibox.yaml here
  allow <host...>      Add hosts to the egress allowlist (a running sandbox picks it up at once)
  allow --pending      Go through what was blocked and allow it, one by one
  disallow <host...>   Remove hosts from the allowlist
  denied [--all]       What the proxy blocked (this config's sandboxes; last 24 h unless --all)
  secret set <name>    Store a key in the Keychain (service "pibox"), e.g. secret set openai
  secret rm <name>     Delete it
  doctor               Check the container service, the network, providers and keys
  shim install|remove  A \`pi\` command in ~/.pibox/bin that runs pi in pibox (for apps and scripts that start pi)

Without a pibox.yaml: this folder (read-write, at its own path), this Mac's pi without its keys, no egress.`;

const COMMANDS = new Set(['run', 'shell', 'up', 'attach', 'build', 'print', 'init', 'allow', 'disallow', 'denied', 'secret', 'doctor', 'shim', 'help']);

const bold = (s: string) => (process.stdout.isTTY ? `\x1b[1m${s}\x1b[0m` : s);
const dim = (s: string) => (process.stdout.isTTY ? `\x1b[2m${s}\x1b[0m` : s);

export async function main(argv: string[]): Promise<number> {
  let configFlag: string | undefined;
  const args = [...argv];
  while (args[0] === '-c' || args[0] === '--config') {
    args.shift();
    configFlag = args.shift();
    if (!configFlag) throw new ConfigError('-c needs a path');
  }
  if (args[0] === '-h' || args[0] === '--help') args[0] = 'help';
  // `pibox`, `pibox -p "…"`, `pibox -- --continue`: all run pi
  const cmd = args[0] && COMMANDS.has(args[0]) ? args.shift()! : 'run';
  if (args[0] === '--' && (cmd === 'run' || cmd === 'shell' || cmd === 'attach')) args.shift();
  const cwd = process.cwd();
  const cfg = (): Config => loadConfig(cwd, configFlag);

  switch (cmd) {
    case 'help':
      console.log(HELP);
      return 0;
    case 'run':
      return runSandbox(cfg(), { kind: 'pi', args });
    case 'shell':
      return runSandbox(cfg(), { kind: 'shell', args });
    case 'up':
      return runSandbox(cfg(), { kind: 'up' });
    case 'attach':
      return attach(cfg(), args[0] === 'shell' ? { kind: 'shell', args: args.slice(args[1] === '--' ? 2 : 1) } : { kind: 'pi', args });
    case 'build': {
      const c = cfg();
      const plan = makePlan(c, { kind: 'pi', args: [] }, '0.0.0.0', 0, false);
      await ensureImage(c, plan.image, { force: true, noCache: args.includes('--no-cache') });
      console.log(plan.image.tag);
      return 0;
    }
    case 'print':
      return print(cfg());
    case 'init':
      return init(cwd);
    case 'allow':
    case 'disallow': {
      if (cmd === 'allow' && args[0] === '--pending') return allowPending(cfg());
      if (!args.length) throw new ConfigError(`pibox ${cmd} <host...>`);
      const c = cfg();
      const changed = cmd === 'allow' ? addAllowEntries(c.configPath, args) : removeAllowEntries(c.configPath, args);
      console.log(changed.length ? `${cmd === 'allow' ? 'Allowed' : 'Removed'}: ${changed.join(', ')}  ${dim(`(${c.configPath})`)}` : 'Nothing to change');
      return 0;
    }
    case 'denied': {
      const c = cfg();
      const rows = readDenials(c.stateDir, args.includes('--all') ? 0 : Date.now() - 86_400_000);
      if (!rows.length) {
        console.log('Nothing blocked.');
        return 0;
      }
      for (const r of rows) console.log(`${r.entry.padEnd(40)} ${String(r.count).padStart(4)}×  ${dim(new Date(r.last).toLocaleString())}`);
      console.log(`\nAllow: pibox allow ${rows.map((r) => r.entry).join(' ')}`);
      return 0;
    }
    case 'secret': {
      const [sub, name] = args;
      if (!name || (sub !== 'set' && sub !== 'rm')) throw new ConfigError('pibox secret set|rm <name>');
      if (sub === 'set') {
        console.log(`Enter the key for "${name}" (hidden; it goes straight into the Keychain):`);
        return storeSecret(name) ? (console.log(`Stored as keychain:${name}`), 0) : 1;
      }
      return deleteSecret(name) ? (console.log('Deleted'), 0) : (console.log('No such item'), 1);
    }
    case 'doctor':
      return doctor(cfg);
    case 'shim':
      return shim(args[0]);
  }
  return 2;
}

async function print(c: Config): Promise<number> {
  const network = await container.inspectNetwork(c.egressOpen ? container.OPEN_NETWORK : container.NETWORK).catch(() => null);
  const gateway = network?.gateway ?? '<gateway>';
  const plan = makePlan(c, { kind: 'pi', args: [] }, gateway, 0, true);
  const built = await container.imageExists(plan.image.tag).catch(() => false);
  console.log(bold('Config '), c.sources.length ? c.sources.join(dim(' + ')) : dim('none: defaults'));
  console.log(bold('Name   '), c.name, dim(`(state ${c.stateDir})`));
  console.log(bold('Image  '), plan.image.tag, built ? dim('(built)') : dim('(built on first run)'));
  console.log(bold('pi     '), c.pi.length ? c.pi.map((l) => (l.kind === 'host' ? `host ${dim(`(${l.dir}, without its keys)`)}` : l.dir)).join(' + ') : dim('none'));
  console.log(bold('\nFolders the box sees'));
  for (const b of plan.spec.binds) console.log(`  ${b.host}${b.at === b.host ? '' : ` → ${b.at}`}  ${dim(b.mode)}`);
  console.log(dim(`  working directory ${plan.spec.cwd}`));
  console.log(bold('\nRoutes'), dim('(the box gets proxy URLs and a per-run token, never these keys)'));
  for (const u of plan.providers.upstreams) console.log(`  /${u.kind}/${u.id}`.padEnd(22) + ` ${u.url.padEnd(44)} key: ${u.secret ? u.secret.source : dim('none')}`);
  for (const sv of c.services) {
    const parts = [sv.export.url ? `$${sv.export.url}` : '', sv.export.token ? `$${sv.export.token}=token` : ''].filter(Boolean);
    if (parts.length) console.log(dim(`    ${sv.name}: ${parts.join(', ')}`));
  }
  for (const w of plan.warnings) console.log(`  warning: ${w}`);
  for (const h of plan.hints) console.log(`  note: ${h}`);
  if (c.egressOpen) console.log(bold('\nEgress'), 'open: internet and DNS, not through the proxy', dim(`(network ${container.OPEN_NETWORK})`));
  else {
    console.log(bold('\nEgress allowlist'), c.allow.length ? '' : dim('empty: nothing outside reachable'));
    for (const a of c.allow) console.log(`  ${a}`);
  }
  if (c.ports.length) console.log(bold('\nPorts'));
  for (const p of c.ports) console.log(`  ${p.hostAddress}:${p.hostPort} → box :${p.containerPort}`);
  const passed = Object.keys(plan.parentEnv).filter((k) => k !== 'PIBOX_TOKEN');
  if (passed.length) console.log(bold('\nPassed by name'), passed.join(', '));
  console.log(bold('\nContainer command'), dim('(names-only -e values come from the environment, never the command line)'));
  console.log('  container ' + plan.args.map((a) => (/^[\w./:=,@%+-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`)).join(' '));
  return 0;
}

const TEMPLATE = (providers: string[]) => `# pibox: pi in an Apple container. Every key is optional; defaults in the comments.
# extends: [../shared.yaml]   # other files first; ~/.pibox/defaults.yaml applies to every project
# name: my-agent              # default: this folder's name
# pi_version: 1.6.0

# A normal Dockerfile for extra tools. Start it with:
#   ARG PIBOX_BASE
#   FROM \${PIBOX_BASE}
# dockerfile: ./Dockerfile

# pi agent dirs, layered: host = this Mac's pi (skills, extensions, settings; never its keys)
# pi: [host]                  # or ./pi, or [host, ./pi], or none

# workdir: .                  # read-write at its own path; { path: ., at: /work, mode: ro } or false
# outputs: ./pibox-out        # a folder for results; listed when the run ends
mounts: []
#  - { src: ~/refs, mode: ro }          # at the same path; dst: /refs to move it
# sessions: project           # next to this Mac's pi sessions; isolated | ephemeral | <path>

# The proxy adds the real key; the box only gets a per-run token.
# A key is looked up in: secret below, Keychain "pibox"/<provider>, models.json apiKey, pi's auth.json, <PROVIDER>_API_KEY.
llm:${providers.length ? '' : ' {}'}
${providers.map((p) => `  ${p}: {}                  # secret: keychain:${p} | env:NAME | cmd:<command>`).join('\n')}
#  omlx: { upstream: http://192.168.1.20:8000/v1, secret: keychain:omlx }

# services:                   # services on this Mac the box may call, key swapped in like the LLM keys
#   api: { url: http://127.0.0.1:3000, secret: env:API_TOKEN, export: { url: API_URL, token: API_TOKEN } }

egress:
  allow: []                   # e.g. registry.npmjs.org, pypi.org, files.pythonhosted.org, "*.github.com"
# egress: open                # no limit: internet and DNS (keys still stay on the Mac)

ports: []                     # "[hostAddress:]hostPort:containerPort", e.g. "5173:5173"
# env: { NODE_ENV: development }
# pass_env: [MY_VAR, "MYAPP_*"]
# resources: { memory: 4g, cpus: 4 }
`;

/** pi (or a shell) in the box `pibox up` keeps running for this config. */
async function attach(c: Config, cmd: Command): Promise<number> {
  const up = readUpState(c);
  if (!up || !isAlive(up.pid)) throw new ConfigError(`No box is up for ${c.name}: start one with pibox up (in another terminal)`);
  const tty = !!(process.stdin.isTTY && process.stdout.isTTY);
  const child = spawn('container', attachArgs(up, cmd, tty), { stdio: 'inherit' });
  return new Promise((resolve) => {
    child.on('error', (err) => {
      process.stderr.write(`pibox: ${err.message}\n`);
      resolve(127);
    });
    child.on('exit', (code, sig) => resolve(code ?? (sig ? 128 : 1)));
  });
}

async function allowPending(c: Config): Promise<number> {
  const pending = readDenials(c.stateDir, Date.now() - 7 * 86_400_000).filter((r) => {
    const i = r.entry.lastIndexOf(':');
    return !(i > 0 ? isAllowed(c.allow, r.entry.slice(0, i), Number(r.entry.slice(i + 1))) : isAllowed(c.allow, r.entry, 443));
  });
  if (!pending.length) {
    console.log('Nothing blocked that is not allowed by now.');
    return 0;
  }
  if (!process.stdin.isTTY) {
    for (const r of pending) console.log(r.entry);
    console.log(`\nAllow: pibox allow ${pending.map((r) => r.entry).join(' ')}`);
    return 0;
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const yes: string[] = [];
  for (const r of pending) {
    const a = (await rl.question(`Allow ${bold(r.entry)}? ${dim(`blocked ${r.count}×, last ${new Date(r.last).toLocaleString()}`)} [y/N/q] `)).trim().toLowerCase();
    if (a === 'q') break;
    if (a === 'y' || a === 'yes') yes.push(r.entry);
  }
  rl.close();
  if (yes.length) console.log(`Allowed: ${addAllowEntries(c.configPath, yes).join(', ')}  ${dim(`(${c.configPath})`)}`);
  return 0;
}

const SHIM = (node: string, bin: string) => `#!/bin/bash
# pibox shim: \`pi\` runs in a pibox sandbox. PIBOX_DISABLE=1 runs the real pi instead.
if [ -n "\${PIBOX_DISABLE:-}" ]; then
  self="$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd)"
  IFS=: read -ra dirs <<< "$PATH"
  for d in "\${dirs[@]}"; do [ "$d" != "$self" ] && [ -x "$d/pi" ] && exec "$d/pi" "$@"; done
  echo "pibox shim: no other pi on PATH" >&2; exit 127
fi
exec "${node}" "${bin}" run -- "$@"
`;

function shim(sub: string | undefined): number {
  const dir = path.join(piboxHome(), 'bin');
  const file = path.join(dir, 'pi');
  if (sub === 'remove') {
    fs.rmSync(file, { force: true });
    console.log(`Removed ${file}`);
    return 0;
  }
  if (sub !== 'install') throw new ConfigError('pibox shim install|remove');
  fs.mkdirSync(dir, { recursive: true });
  const bin = fs.realpathSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'pibox.js'));
  fs.writeFileSync(file, SHIM(process.execPath, bin), { mode: 0o755 });
  console.log(`Wrote ${file}\nPoint an app that starts pi at it, or put ${dir} first on PATH to box every pi.`);
  return 0;
}

function init(cwd: string): number {
  const file = path.join(cwd, CONFIG_FILE);
  if (fs.existsSync(file)) {
    console.log(`${file} exists`);
    return 1;
  }
  const detected = Object.entries(BUILTIN).filter(([, b]) => b.env && process.env[b.env]).map(([id]) => id);
  fs.writeFileSync(file, TEMPLATE(detected));
  console.log(`Wrote ${file}${detected.length ? ` (providers from your environment: ${detected.join(', ')})` : ''}\nNext: pibox print, then pibox`);
  return 0;
}

async function doctor(cfg: () => Config): Promise<number> {
  let bad = 0;
  const ok = (m: string) => console.log(`  ok    ${m}`);
  const fail = (m: string) => (bad++, console.log(`  FAIL  ${m}`));
  const warn = (m: string) => console.log(`  warn  ${m}`);
  try {
    ok(await container.version());
  } catch (e) {
    fail((e as Error).message);
    return 1;
  }
  let c: Config;
  try {
    c = cfg();
    ok(c.configExists ? `config ${c.configPath}` : 'no pibox.yaml: defaults');
  } catch (e) {
    fail((e as Error).message);
    return 1;
  }
  try {
    const n = await container.ensureNetwork(c.egressOpen);
    ok(c.egressOpen ? `network "${container.OPEN_NETWORK}" is NAT, for egress: open (host ${n.gateway}, ${n.subnet})` : `network "${container.NETWORK}" is host-only (host ${n.gateway}, ${n.subnet})`);
  } catch (e) {
    fail((e as Error).message);
  }
  try {
    const p = planProviders(c, 'http://proxy');
    for (const u of p.upstreams) (u.secret ? ok : warn)(`${u.id}: ${u.url} key ${u.secret ? `from ${u.secret.source}` : 'none (fine for a local server)'}`);
    for (const w of p.warnings) warn(w);
  } catch (e) {
    fail((e as Error).message);
  }
  try {
    const plan = makePlan(c, { kind: 'pi', args: [] }, '0.0.0.0', 0, false);
    (await container.imageExists(plan.image.tag)) ? ok(`image ${plan.image.tag}`) : warn(`image ${plan.image.tag} not built yet (run builds it)`);
  } catch (e) {
    fail((e as Error).message);
  }
  return bad ? 1 : 0;
}

export function reportError(err: unknown): number {
  if (err instanceof ConfigError || err instanceof SecretError || err instanceof DockerfileError || err instanceof container.ContainerError) {
    process.stderr.write(`pibox: ${err.message}\n`);
    return 1;
  }
  process.stderr.write(`pibox: ${(err as Error)?.stack ?? String(err)}\n`);
  return 1;
}
