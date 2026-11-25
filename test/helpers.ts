import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const tmp = (): string => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pibox-test-')));

/** An environment without the developer's own pi, keys, Keychain or pibox defaults. */
export function cleanEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const home = tmp();
  return {
    PIBOX_HOME: path.join(home, 'pibox'),
    PI_CODING_AGENT_DIR: path.join(home, 'agent'),
    PIBOX_KEYCHAIN: 'off',
    HOME: home,
    PATH: process.env.PATH,
    ...extra,
  };
}

export function write(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

/**
 * A stand-in for Apple's `container` CLI on PATH: it logs each call to `log` and answers from `state` (a folder of
 * flags), so the container functions can be tested without the container service.
 */
export function fakeContainer(): { dir: string; log: string; state: string; calls: () => string[]; set: (flag: string, value?: string) => void } {
  const dir = tmp();
  const log = path.join(dir, 'calls.log');
  const state = path.join(dir, 'state');
  fs.mkdirSync(state);
  write(
    path.join(dir, 'container'),
    `#!/bin/bash
echo "$*" >> "${log}"
S="${state}"
[ -f "$S/down" ] && { echo 'Error: interrupted: "XPC connection error: Connection invalid"' >&2; exit 1; }
case "$1 $2" in
  "--version "*) echo "container CLI version 0.11.0 (fake)" ;;
  "network inspect")
    [ -f "$S/net" ] || { echo "Error: network $3 not found" >&2; exit 1; }
    mode=hostOnly; [ -f "$S/nat" ] && mode=nat
    echo "[{\\"config\\":{\\"mode\\":\\"$mode\\"},\\"status\\":{\\"ipv4Gateway\\":\\"192.168.99.1\\",\\"ipv4Subnet\\":\\"192.168.99.0/24\\"}}]" ;;
  "network create") touch "$S/net"; [[ "$*" == *--internal* ]] || touch "$S/nat" ;;
  "image inspect") t="\${3//[\\/:]/_}"; [ -f "$S/image-$t" ] || { echo "Error: image $3 not found" >&2; exit 1; } ; echo "[{}]" ;;
  "inspect "*) echo "[{\\"networks\\":[{\\"ipv4Address\\":\\"192.168.99.7/24\\"}]}]" ;;
  "stop "*) ;;
  "build "*) echo "built" ;;
  *) echo "fake container: unexpected $*" >&2; exit 2 ;;
esac
`,
  );
  fs.chmodSync(path.join(dir, 'container'), 0o755);
  return {
    dir,
    log,
    state,
    calls: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : []),
    // An image tag's / and : become _ (as the script does)
    set: (flag, value = '') => fs.writeFileSync(path.join(state, flag.replace(/[/:]/g, '_')), value),
  };
}

/** Runs `fn` with `vars` set in process.env (the container functions read PATH from it), then restores them. */
export async function withEnv<T>(vars: Record<string, string | undefined>, fn: () => Promise<T> | T): Promise<T> {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  Object.assign(process.env, vars);
  for (const [k, v] of Object.entries(vars)) if (v === undefined) delete process.env[k];
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}
