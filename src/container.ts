import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { promisify } from 'node:util';
import type { Bind, Config } from './config.ts';

const run = promisify(execFile);

export const NETWORK = 'pibox';
/** For `egress: open`: a NAT network (internet and DNS, no proxy in between). */
export const OPEN_NETWORK = 'pibox-open';
export const IN = { agent: '/pibox/agent', sessions: '/pibox/sessions' } as const;

export class ContainerError extends Error {}

async function cli(args: string[], timeout = 30_000): Promise<string> {
  try {
    return (await run('container', args, { timeout, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })).stdout;
  } catch (err) {
    const e = err as NodeJS.ErrnoException & { stderr?: string };
    if (e.code === 'ENOENT') throw new ContainerError("Apple's container CLI is not installed: https://github.com/apple/container");
    const msg = (e.stderr || e.message || String(err)).trim();
    if (/apiserver|XPC connection|not running/i.test(msg)) throw new ContainerError("Apple's container service is not running: container system start");
    throw new ContainerError(msg);
  }
}

export async function version(): Promise<string> {
  return (await cli(['--version'])).trim();
}

export interface Network {
  gateway: string;
  subnet: string;
  hostOnly: boolean;
  nat: boolean;
}

export async function inspectNetwork(name: string): Promise<Network | null> {
  let out: string;
  try {
    out = await cli(['network', 'inspect', name]);
  } catch (err) {
    if (/not running|not installed/.test((err as Error).message)) throw err;
    return null;
  }
  const [net] = JSON.parse(out || '[]') as { config?: { mode?: string }; status?: { ipv4Gateway?: string; ipv4Subnet?: string } }[];
  if (!net?.status?.ipv4Gateway) return null;
  return { gateway: net.status.ipv4Gateway, subnet: net.status.ipv4Subnet ?? '', hostOnly: net.config?.mode === 'hostOnly', nat: net.config?.mode === 'nat' };
}

/**
 * pibox's network, made when missing: host-only (`pibox`), or NAT for `egress: open` (`pibox-open`). A host-only
 * network that is not host-only is refused: the container would bypass the proxy.
 */
export async function ensureNetwork(open = false): Promise<Network> {
  const name = open ? OPEN_NETWORK : NETWORK;
  let net = await inspectNetwork(name);
  if (!net) {
    await cli(['network', 'create', ...(open ? [] : ['--internal']), name]);
    net = await inspectNetwork(name);
  }
  if (!net) throw new ContainerError(`Could not make the container network "${name}"`);
  if (!open && !net.hostOnly) throw new ContainerError(`The network "${name}" is not host-only, so the container would bypass the proxy. Delete it (container network delete ${name}); pibox makes it again with --internal.`);
  if (open && !net.nat) throw new ContainerError(`The network "${name}" is not a NAT network, so the box would have no internet. Delete it (container network delete ${name}); pibox makes it again.`);
  return net;
}

export async function imageExists(tag: string): Promise<boolean> {
  try {
    await cli(['image', 'inspect', tag]);
    return true;
  } catch (err) {
    if (/not running|not installed/.test((err as Error).message)) throw err;
    return false;
  }
}

export function build(tag: string, dockerfile: string, context: string, noCache = false): Promise<void> {
  const args = ['build', '-t', tag, '-f', dockerfile, ...(noCache ? ['--no-cache'] : []), context];
  return new Promise((resolve, reject) => {
    // Build output goes to stderr: stdout belongs to pi (its RPC stream)
    const child = spawn('container', args, { stdio: ['ignore', 2, 2] });
    child.on('error', (err) => reject(new ContainerError(`container build: ${err.message}`)));
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new ContainerError(`container build failed (exit ${code})`))));
  });
}

/** The container's address on its network, once it has one. */
export async function containerAddress(name: string, timeoutMs = 30_000): Promise<string> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    try {
      const [c] = JSON.parse(await cli(['inspect', name])) as { networks?: { ipv4Address?: string }[] }[];
      const addr = c?.networks?.[0]?.ipv4Address?.split('/')[0];
      if (addr) return addr;
    } catch {
      // not there yet
    }
    if (Date.now() > end) throw new ContainerError(`The container ${name} got no address`);
    await new Promise((r) => setTimeout(r, 150));
  }
}

export async function stop(name: string): Promise<void> {
  await cli(['stop', name], 15_000).catch(() => undefined);
}

export interface RunSpec {
  name: string;
  image: string;
  network: string;
  tty: boolean;
  /** Every folder of the Mac the box sees: agent dir, sessions, workdir, outputs, mounts. */
  binds: Bind[];
  cwd: string;
  /** Shown in the container (the values are not secret); the token goes by name only. */
  env: Record<string, string>;
  /** Variable names whose values come from the `container` process's own environment, off its command line. */
  envFromParent: string[];
  command: string[];
}

/**
 * `container run` for a sandbox: root read-only, /tmp in memory, the binds and nothing else of the Mac. No -p:
 * published ports are forwarded by pibox itself.
 */
export function runArgs(cfg: Config, spec: RunSpec): string[] {
  const args = ['run', '--rm', '-i', ...(spec.tty ? ['-t'] : []), '--name', spec.name, '--network', spec.network];
  args.push('--read-only', '--tmpfs', '/tmp', '--memory', cfg.memory, '--cpus', String(cfg.cpus));
  for (const b of spec.binds) args.push('--mount', `type=bind,source=${b.host},target=${b.at}${b.mode === 'ro' ? ',readonly' : ''}`);
  args.push('-w', spec.cwd);
  for (const [k, v] of Object.entries(spec.env)) args.push('-e', `${k}=${v}`);
  for (const k of spec.envFromParent) args.push('-e', k);
  args.push(spec.image, ...spec.command);
  return args;
}

export function spawnRun(args: string[], env: NodeJS.ProcessEnv, stdio: 'inherit' | 'pipe' = 'inherit'): ChildProcess {
  return spawn('container', args, { stdio, env });
}
