import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { isAllowed } from './allowlist.ts';
import { snapshot, written, writtenSummary } from './artifacts.ts';
import { hostAgentDir, readAllowlist, type Bind, type Config } from './config.ts';
import * as container from './container.ts';
import { DenialReporter, type LiveMode } from './denials.ts';
import { planImage, type ImagePlan } from './image.ts';
import { planProviders, TOKEN_ENV, writeAgentDir, type ProviderPlan } from './providers.ts';
import { forwardPort, PiboxProxy } from './proxy.ts';

/** What pi is told about its box: where it is, what it can write, how the network works. */
export function notice(cfg: Config): string {
  const lines = ["You run inside pibox: an isolated Linux container on the user's Mac."];
  if (cfg.workdir) lines.push(`The project folder ${cfg.workdir.at} is the user's own folder (${cfg.workdir.mode === 'rw' ? 'read-write: changes are live on their Mac' : 'read-only'}).`);
  if (cfg.outputs) lines.push(`Save files the user should get (reports, exports, generated assets) in ${cfg.outputs.at}: it is a folder on their Mac.`);
  if (cfg.egressOpen) {
    lines.push('Nothing else of the Mac is visible. The network is open: internet and DNS work as usual.');
  } else {
    lines.push('Nothing else of the Mac is visible. There is no direct internet access and no DNS: HTTP(S) goes through a proxy that only lets allowlisted hosts through.');
    lines.push('If a request fails with "403 Blocked by pibox", "CONNECT tunnel failed, response 403" or a pibox message, the host is not allowlisted:');
    lines.push('tell the user to run `pibox allow <host>` on the Mac (it applies at once), then retry. Do not try to get around the proxy.');
  }
  return lines.join(' ');
}

/** pi, a shell, or `up`: a box that stays up for `pibox attach` (its own process only keeps it running). */
export type Command = { kind: 'pi'; args: string[] } | { kind: 'shell'; args: string[] } | { kind: 'up' };

/** Stands for the run token in Plan.parentEnv until the run makes one. */
export const TOKEN_VALUE = '<run token>';

export interface Plan {
  image: ImagePlan;
  providers: ProviderPlan;
  gateway: string;
  port: number;
  runId: string;
  name: string;
  runDir: string;
  agentDir: string;
  /** Folders to make on the Mac before the run (mount points of the binds). */
  mkdirs: string[];
  spec: container.RunSpec;
  args: string[];
  /** Values the `container` process gets in its environment, passed on by name (-e NAME). */
  parentEnv: Record<string, string>;
  warnings: string[];
  /** For `pibox print` only: things worth a second look. */
  hints: string[];
}

export async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => resolve(port));
    });
  });
}

/** pi's folder name for a working directory's sessions (`/Users/a/x` → `--Users-a-x--`). */
export const sessionFolder = (cwd: string): string => `--${cwd.replace(/^[/\\]+/, '').replace(/[/\\:]/g, '-')}--`;

export function containerCommand(cmd: Command): string[] {
  if (cmd.kind === 'up') return ['sleep', 'infinity'];
  if (cmd.kind === 'shell') return cmd.args.length ? cmd.args : ['bash'];
  return ['pi', ...cmd.args];
}

/**
 * The box notice goes into the agent dir's APPEND_SYSTEM.md, after the pi layers' own, so every pi in the box gets it:
 * `pibox`, a `pi` typed in `pibox shell`, `pibox attach`. (A trusted project's .pi/APPEND_SYSTEM.md replaces it.)
 */
export function writeNotice(agentDir: string, cfg: Config): void {
  if (!cfg.notice) return;
  const file = path.join(agentDir, 'APPEND_SYSTEM.md');
  const own = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trimEnd() + '\n\n' : '';
  fs.writeFileSync(file, `${own}${notice(cfg)}\n`);
}

/** What `pibox up` leaves for `pibox attach`: the running box of a config. */
export interface UpState {
  container: string;
  cwd: string;
  pid: number;
}

export const upStatePath = (cfg: Config): string => path.join(cfg.stateDir, 'up.json');

export function readUpState(cfg: Config): UpState | null {
  try {
    return JSON.parse(fs.readFileSync(upStatePath(cfg), 'utf8')) as UpState;
  } catch {
    return null;
  }
}

/** Whether the process that wrote the state still runs (a crashed `pibox up` leaves a stale file). */
export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** `container exec` into a box that is up: pi (or a shell) in the box's working directory. */
export function attachArgs(up: UpState, cmd: Command, tty: boolean): string[] {
  return ['exec', '-i', ...(tty ? ['-t'] : []), '-w', up.cwd, up.container, ...containerCommand(cmd)];
}

/** The main repository's .git of a worktree, when it is outside the workdir (git there needs it at the same path). */
function gitCommonDir(dir: string): string | null {
  try {
    const out = execFileSync('git', ['-C', dir, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const rel = path.relative(dir, out);
    return out && (rel.startsWith('..') || path.isAbsolute(rel)) ? out : null;
  } catch {
    return null;
  }
}

const SECRETISH = /(API_?KEY|ACCESS_KEY|SECRET|PASSWORD|CREDENTIAL|AUTH_?TOKEN|_TOKEN$)/i;

/** Everything a run needs, without starting anything (print shows it as is). */
export function makePlan(cfg: Config, cmd: Command, gateway: string, port: number, tty: boolean): Plan {
  const runId = `${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
  const proxy = `http://${gateway}:${port}`;
  const providers = planProviders(cfg, proxy);
  const image = planImage(cfg);
  const runDir = path.join(cfg.stateDir, 'runs', runId);
  const agentDir = path.join(runDir, 'agent');
  const name = `pibox-${cfg.name}-${runId}`.replace(/[^a-zA-Z0-9_.-]/g, '-');
  const warnings = [...providers.warnings];
  const hints: string[] = [];
  const cwd = cfg.workdir?.at ?? '/tmp';

  const binds: Bind[] = [{ host: agentDir, at: container.IN.agent, mode: 'rw' }];
  const mkdirs: string[] = [];
  const env: Record<string, string> = {
    PIBOX: '1',
    PI_CODING_AGENT_DIR: container.IN.agent,
    PI_SKIP_VERSION_CHECK: '1',
    PI_TELEMETRY: '0',
    PIBOX_PROXY_ADDR: `${gateway}:${port}`,
    // With an allowlist, every HTTP(S) request goes through the proxy (Node's own fetch too: pi extensions, npx);
    // with `egress: open` only the LLM and service routes do, at their proxy URLs
    ...(cfg.egressOpen
      ? {}
      : {
          HTTPS_PROXY: proxy,
          HTTP_PROXY: proxy,
          https_proxy: proxy,
          http_proxy: proxy,
          NO_PROXY: `${gateway},127.0.0.1,localhost`,
          no_proxy: `${gateway},127.0.0.1,localhost`,
          NODE_USE_ENV_PROXY: '1',
        }),
    LANG: process.env.LANG ?? 'C.UTF-8',
    ...(process.env.TERM ? { TERM: process.env.TERM } : {}),
    ...(process.env.COLORTERM ? { COLORTERM: process.env.COLORTERM } : {}),
  };

  // Sessions: pi groups them by working directory under <agent dir>/sessions
  const s = cfg.sessions.kind === 'project' && !cfg.workdir ? { kind: 'isolated' as const } : cfg.sessions;
  if (s.kind === 'project' || s.kind === 'isolated') {
    const root = s.kind === 'project' ? path.join(hostAgentDir(cfg.vars), 'sessions') : path.join(cfg.stateDir, 'sessions');
    const host = path.join(root, sessionFolder(cfg.workdir?.host ?? cwd));
    const at = `${container.IN.agent}/sessions/${sessionFolder(cwd)}`;
    binds.push({ host, at, mode: 'rw' });
    mkdirs.push(host, path.join(agentDir, 'sessions', sessionFolder(cwd)));
  } else if (s.kind === 'path') {
    binds.push({ host: s.host, at: container.IN.sessions, mode: 'rw' });
    mkdirs.push(s.host);
    env.PI_CODING_AGENT_SESSION_DIR = container.IN.sessions;
  }

  if (cfg.workdir) {
    binds.push({ host: cfg.workdir.host, at: cfg.workdir.at, mode: cfg.workdir.mode });
    const common = cfg.workdir.at === cfg.workdir.host ? gitCommonDir(cfg.workdir.host) : null;
    if (common) binds.push({ host: common, at: common, mode: cfg.workdir.mode });
  }
  if (cfg.outputs) {
    binds.push(cfg.outputs);
    mkdirs.push(cfg.outputs.host);
    env.PIBOX_OUTPUTS = cfg.outputs.at;
  }
  binds.push(...cfg.mounts);

  // Services: reached through the proxy, their key swapped in
  const parentEnv: Record<string, string> = { [TOKEN_ENV]: TOKEN_VALUE };
  for (const svc of cfg.services) {
    if (svc.export.url) env[svc.export.url] = `${proxy}/svc/${svc.name}`;
    if (svc.export.token) parentEnv[svc.export.token] = TOKEN_VALUE;
  }

  // Launcher variables handed through by name, so their values stay off the command line
  for (const pattern of cfg.passEnv) {
    const re = new RegExp(`^${pattern.replace('*', '.*')}$`);
    for (const [k, v] of Object.entries(cfg.vars)) {
      if (!re.test(k) || v === undefined || k in parentEnv) continue;
      parentEnv[k] = v;
      if (SECRETISH.test(k)) hints.push(`pass_env hands ${k} into the box as is; if it is a key, a service with secret: keeps it on the Mac`);
    }
  }
  Object.assign(env, cfg.env);
  if (cfg.egressOpen) hints.push('egress: open: the box reaches the internet, your LAN and services listening on all interfaces of this Mac; only the keys stay protected');
  for (const k of Object.keys(parentEnv)) delete env[k];

  const spec: container.RunSpec = {
    name,
    image: image.tag,
    network: cfg.egressOpen ? container.OPEN_NETWORK : container.NETWORK,
    tty,
    binds,
    cwd,
    env,
    envFromParent: Object.keys(parentEnv),
    command: containerCommand(cmd),
  };
  return { image, providers, gateway, port, runId, name, runDir, agentDir, mkdirs, spec, args: container.runArgs(cfg, spec), parentEnv, warnings, hints };
}

export async function ensureImage(cfg: Config, image: ImagePlan, opts: { force?: boolean; noCache?: boolean } = {}): Promise<boolean> {
  if (!opts.force && (await container.imageExists(image.tag))) return false;
  const file = path.join(cfg.stateDir, 'Dockerfile');
  fs.mkdirSync(image.context, { recursive: true });
  fs.mkdirSync(cfg.stateDir, { recursive: true });
  fs.writeFileSync(file, image.dockerfile);
  process.stderr.write(`pibox: building ${image.tag}${cfg.dockerfile ? ` from ${cfg.dockerfile}` : ''}\n`);
  await container.build(image.tag, file, image.context, opts.noCache);
  return true;
}

const say = (msg: string) => process.stderr.write(`pibox: ${msg}\n`);

/** Builds if needed, starts the proxy, runs the container, and cleans up; resolves with the command's exit code. */
export async function runSandbox(cfg: Config, cmd: Command): Promise<number> {
  const up = cmd.kind === 'up';
  if (up) {
    const existing = readUpState(cfg);
    if (existing && isAlive(existing.pid)) throw new container.ContainerError(`A box is up for ${cfg.name} already (${existing.container}): pibox attach`);
  }
  // `up` keeps the box running in the background of its terminal: no TTY for it, Ctrl-C stops it
  const tty = !up && !!(process.stdin.isTTY && process.stdout.isTTY);
  const network = await container.ensureNetwork(cfg.egressOpen);
  const port = await freePort();
  const plan = makePlan(cfg, cmd, network.gateway, port, tty);
  for (const w of plan.warnings) say(`warning: ${w}`);
  await ensureImage(cfg, plan.image);

  writeAgentDir(plan.agentDir, plan.providers);
  writeNotice(plan.agentDir, cfg);
  for (const d of plan.mkdirs) fs.mkdirSync(d, { recursive: true });
  const before = cfg.outputs ? snapshot(cfg.outputs.host) : null;

  let allow = cfg.allow;
  const reload = () => {
    const next = readAllowlist(cfg);
    if (next && next.join('\n') !== allow.join('\n')) {
      allow = next;
      if (!tty || cmd.kind === 'shell') say(`allowlist reloaded (${allow.length} entr${allow.length === 1 ? 'y' : 'ies'})`);
    }
  };
  const watched = [...new Set([cfg.configPath, ...cfg.sources])];
  for (const f of watched) fs.watchFile(f, { interval: 750 }, reload);

  const live: LiveMode = tty && cmd.kind === 'pi' ? 'notify' : 'stderr';
  const reporter = new DenialReporter(cfg.stateDir, live);
  let setClient!: (ip: string) => void;
  const client = new Promise<string>((r) => (setClient = r));
  const token = crypto.randomBytes(32).toString('hex');
  const parentEnv = Object.fromEntries(Object.entries(plan.parentEnv).map(([k, v]) => [k, v === TOKEN_VALUE ? token : v]));
  const proxy = new PiboxProxy({ host: network.gateway, port, token, upstreams: plan.providers.upstreams, allow: () => allow, client, onEvent: reporter.record });

  const child = container.spawnRun(plan.args, { ...process.env, ...parentEnv });
  let address: string | null = null;
  const forwarders: net.Server[] = [];
  const started = (async () => {
    address = await container.containerAddress(plan.name);
    setClient(address);
    await proxy.listen();
    for (const p of cfg.ports) {
      forwarders.push(await forwardPort(p.hostAddress, p.hostPort, () => address, p.containerPort));
      if (!tty || cmd.kind === 'shell') say(`forwarding ${p.hostAddress}:${p.hostPort} → container :${p.containerPort}`);
    }
    if (up) {
      fs.writeFileSync(upStatePath(cfg), JSON.stringify({ container: plan.name, cwd: plan.spec.cwd, pid: process.pid } satisfies UpState));
      say(`box ${plan.name} is up. In another terminal here: pibox attach (pi), pibox attach shell. Ctrl-C stops it.`);
    }
  })();
  started.catch((err: Error) => {
    say(`could not start the proxy: ${err.message}`);
    void container.stop(plan.name);
  });

  // With a TTY, Ctrl-C belongs to pi inside the container
  const onInt = () => (tty ? undefined : void container.stop(plan.name));
  const onTerm = () => void container.stop(plan.name);
  process.on('SIGINT', onInt);
  process.on('SIGTERM', onTerm);
  process.on('SIGHUP', onTerm);

  const code = await new Promise<number>((resolve) => {
    child.on('error', (err) => {
      say(err.message);
      resolve(127);
    });
    child.on('exit', (c, sig) => resolve(c ?? (sig ? 128 : 1)));
  });

  if (up && readUpState(cfg)?.container === plan.name) fs.rmSync(upStatePath(cfg), { force: true });
  process.off('SIGINT', onInt);
  process.off('SIGTERM', onTerm);
  process.off('SIGHUP', onTerm);
  for (const f of watched) fs.unwatchFile(f, reload);
  await Promise.allSettled([started]);
  await Promise.allSettled([proxy.close(), ...forwarders.map((f) => new Promise((r) => f.close(r)))]);
  fs.rmSync(plan.runDir, { recursive: true, force: true });
  const out: string[] = [];
  if (cfg.outputs && before) out.push(writtenSummary(cfg.outputs.host, written(cfg.outputs.host, before)));
  out.push(
    reporter.summary((entry) => {
      const i = entry.lastIndexOf(':');
      return i > 0 ? isAllowed(allow, entry.slice(0, i), Number(entry.slice(i + 1))) : isAllowed(allow, entry, 443);
    }),
  );
  const text = out.filter(Boolean).join('\n');
  if (text) process.stderr.write(`\n${text}`);
  return code;
}
