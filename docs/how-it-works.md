# How it works

## A run

```mermaid
sequenceDiagram
  participant H as pibox (Mac)
  participant P as proxy (Mac)
  participant B as box: pi
  participant L as LLM provider
  H->>H: merge config, build the image if its hash is new
  H->>H: copy pi dirs (no keys), point models.json at the proxy
  H->>B: container run: host-only network, read-only root, token by name
  B->>B: entry script waits for the proxy
  H->>P: bind on the network's gateway, serve this box only
  B->>P: /llm/openai + run token
  P->>L: same request + real key
  L-->>B: streamed answer
  B->>P: CONNECT pypi.org:443
  P-->>B: 200 if allowed, else 403 "pibox allow pypi.org"
  B-->>H: exit
  H->>H: list new outputs, summarize blocked hosts
```

- **Image:** pibox generates a base stage (node, pi, git, rg, fd, curl, the entry script) in front of your
  Dockerfile; `FROM ${PIBOX_BASE}` refers to it. The tag hashes the Dockerfile, the pi version and the files it
  COPYs. The combined file is in `~/.pibox/<name>/Dockerfile`.
- **Network:** `pibox` is host-only (`--internal`); `egress: open` uses the NAT network `pibox-open`. Either way the
  LLM and service routes go through the proxy.
- **Ports:** pibox forwards `ports:` itself, because Apple's `-p` reset connections in container 0.11.
- **`pibox up`:** runs the box with `sleep infinity` and records it in `~/.pibox/<name>/up.json`; `attach` runs
  `container exec` into it.

## Threat model

The agent may be wrong or manipulated, by a prompt injection or a malicious package. It should damage only what you
handed it, and never get your keys.

| Asset | Protection |
|---|---|
| Keys | Never in the box. The proxy swaps the run token for the real key, only on that key's own route. |
| Mac files | Only what's mounted is visible. The root filesystem is read-only; `/tmp` is in memory. |
| pi credentials | `auth.json`, keys in `models.json`, `mcp.json` and other sessions are never copied. |
| Network | No DNS, and the proxy is the only way out: allowlisted hosts only. `*` never matches localhost, `*.local` or IP addresses. |
| The Mac's services | Reachable only when named: `allow: [localhost:8080]` or `services:`. |

### Not covered

- **`egress: open`:** the box reaches the internet, your LAN and the Mac's services on all interfaces. Only the keys stay protected.
- **Data sent to allowed hosts:** there is no TLS decryption, so keep the list short.
- **Rules per binary, method or path:** there is no supervisor inside the box.
- **`env` and `pass_env`:** these are visible in the box. For keys, use `services:` with `secret:`.
- **Read-write mounts:** pi can change or delete files there.
- **Escaping the VM:** that rests on Apple's container runtime.

## Why not …

| | |
|---|---|
| Docker Desktop | A second VM stack on a Mac that already has Apple's |
| [NVIDIA OpenShell](https://docs.nvidia.com/openshell/) | Per-binary and per-path rules and central policy, but it needs Docker Desktop or its own microVM driver and discourages read-write host folders |
| Docker Sandboxes | Similar key handling, but tied to Docker |
