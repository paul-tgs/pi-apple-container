# pibox

[![CI](https://github.com/pkcpkc/pi-apple-container/actions/workflows/ci.yml/badge.svg)](https://github.com/pkcpkc/pi-apple-container/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**Run the [pi](https://pi.dev) coding agent in an Apple container. Your API keys stay on the Mac, and the network is
locked down.**

```mermaid
flowchart LR
  subgraph mac["Your Mac"]
    keys[("Keychain · env · pi config")]
    proxy["pibox proxy"]
    files["project folder · outputs"]
  end
  subgraph box["Apple container · read-only root · no DNS"]
    pi["pi"]
  end
  pi -->|"run token"| proxy
  keys -.->|"real key"| proxy
  proxy -->|"real key"| llm[("LLM provider · local model")]
  proxy -->|"allowlist only"| web[("allowed hosts")]
  files <-->|"mounted"| pi
```

- **No keys in the box:** pi gets a token made fresh for each run, and the proxy on the Mac swaps in the real key.
- **Allowlisted egress:** blocked requests say how to allow them; `egress: open` removes the limit.
- **Defaults first:** `pibox` with no config runs *your* pi, without its keys, on the current folder.
- **Artifacts:** pi writes to the project, or to an `outputs:` folder; each run ends with a list of what it wrote.
- **Works for apps:** RPC over stdin/stdout passes straight through; `pibox up` + `pibox attach` share one box.

## Quick start

Needs an Apple silicon Mac, Apple's [`container`](https://github.com/apple/container) CLI (tested with 0.11) and
Node.js 22 or later.

```sh
npm install -g pi-apple-container   # installs the `pibox` command
container system start
cd your-project && pibox            # pi, in a box
```

## Docs

| | |
|---|---|
| [Getting started](docs/getting-started.md) | Install, first run, keys, allowing hosts |
| [Usage](docs/usage.md) | Commands, `pibox.yaml` reference, keys, egress, apps |
| [How it works](docs/how-it-works.md) | A run step by step, threat model, limits |

## Examples

Each one has its own Dockerfile, built on pibox's base image.

| | |
|---|---|
| [minimal](examples/minimal) | Your pi, in a box |
| [review](examples/review) | The project read-only, results in `./out` |
| [multistage](examples/multistage) | A tool taken out of another image |
| [open](examples/open) | No egress limit |
| [host-app](examples/host-app) | An app embeds pi over RPC; runs without keys |

[Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Changelog](CHANGELOG.md) · [MIT license](LICENSE).
pibox is not affiliated with Apple or pi.
