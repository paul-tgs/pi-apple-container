# Usage

## Commands

| Command | What it does |
|---|---|
| `pibox [pi args]` | Runs pi in a box (the same as `pibox run`) |
| `pibox shell [cmd…]` | Opens bash (or runs a command) in a box; `pi` typed there works the same |
| `pibox up` | Keeps a box up; Ctrl-C stops it |
| `pibox attach [pi args]` | Runs pi in the box that is up; `attach shell` gives bash |
| `pibox print` | Shows what a run would do |
| `pibox doctor` | Checks the service, the network, providers and keys |
| `pibox allow <host…>` / `disallow` | Edits the allowlist; a running box picks the change up at once |
| `pibox allow --pending` | Goes through what was blocked, asking about each host |
| `pibox denied` | Lists what was blocked in the last 24 hours (`--all` for everything) |
| `pibox secret set\|rm <name>` | Stores or deletes a key in the Keychain |
| `pibox build [--no-cache]` | Builds the image now |
| `pibox init` | Writes a starter `pibox.yaml` |
| `pibox shim install\|remove` | Installs or removes `~/.pibox/bin/pi`, which runs `pibox`, for apps and scripts that start `pi` |

`-c <file>` picks a config instead of the nearest `pibox.yaml`.

```mermaid
flowchart LR
  t1["terminal 1: pibox up"] -->|starts| box["box + proxy"]
  t2["terminal 2: pibox attach"] -->|container exec| box
  t3["terminal 3: pibox attach shell"] -->|container exec| box
```

## pibox.yaml

Everything is optional. Files merge in this order: `~/.pibox/defaults.yaml`, then the files it `extends`, then the
nearest `pibox.yaml`. Later files win, and lists add up. `${VAR}` and `${VAR:-default}` read the environment.

| Key | Default | |
|---|---|---|
| `dockerfile` | none | A normal Dockerfile. Start it with `ARG PIBOX_BASE` / `FROM ${PIBOX_BASE}` |
| `pi` | `host` | pi dirs, layered: `host` (your pi, without its keys), paths, or `none` |
| `workdir` | `.`, `rw`, at its own path | `{ path, at, mode }`, or `false` for none |
| `outputs` | none | A read-write folder for results, listed when the run ends |
| `mounts` | none | `{ src, dst?, mode: ro\|rw }` |
| `sessions` | `project` | `project` (next to your pi's sessions), `isolated`, `ephemeral`, or a path |
| `llm` | your pi's providers | `<provider>: { secret, upstream }` |
| `services` | none | `<name>: { url, secret, export: { url, token } }`: a service on the Mac, its key swapped in |
| `egress` | `{ allow: [] }` | Allowlist entries, or `open` |
| `ports` | none | `"[addr:]hostPort:boxPort"` |
| `env` / `pass_env` | none | Variables set in the box / passed in by name (globs work) |
| `resources` | `{ memory: 4g, cpus: 4 }` | |
| `notice` | `true` | Tells pi about the box: its paths, `outputs`, how to get a host allowed |

## Keys

The box only ever sees `$PIBOX_TOKEN`. For each provider, the proxy takes the first key it finds:

1. `secret:` in the config: `keychain:<name>`, `env:NAME` or `cmd:<command>`
2. the Keychain item `pibox` / `<provider>`
3. `apiKey` in `models.json`
4. your pi's `auth.json`
5. `<PROVIDER>_API_KEY`

## Egress

| | `allow: [hosts]` (default `[]`) | `allow: ["*"]` | `egress: open` |
|---|---|---|---|
| HTTP(S) | listed hosts | any public name | everything |
| ssh, `git@`, DNS, raw TCP | no | no | yes |
| LAN, the Mac's services | only listed | no | yes |
| Logged, denials explained | yes | yes | no |
| Keys stay on the Mac | yes | yes | yes |

Allowlist entries can be `host`, `*.domain` (its subdomains only), `host:port` or `*`.

## Files

- **Project:** mounted read-write at its own path. `workdir: { mode: ro }` makes it read-only; then use `outputs`.
- **Outputs:** pi is told the folder's path, `$PIBOX_OUTPUTS` holds it, and the run ends with a list of new files.
- **Sessions:** with `project`, sessions land where your pi on the Mac looks, so `pi --resume` on the Mac sees them.
- **Git worktrees:** the main repository's `.git` is mounted too, so git works inside the box.

## Apps that embed pi

- **RPC:** `pibox run -- --mode rpc` passes stdin and stdout straight through.
- **Services:** `services:` gives pi your app's API through the proxy, with the app's token swapped in.
  `export` sets the URL and token variables in the box.
- **Per-run settings:** `${VAR}` in `pibox.yaml` takes values that change per run, e.g. `sessions: ${CHAT_DIR}`.
- **Example:** [examples/host-app](../examples/host-app).
