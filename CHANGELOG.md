# Changelog

All notable changes to this project are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/),
and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.0] - 2026-11-25

First release.

- `pibox run|shell|build|print|init|doctor`: run pi in an Apple container. The root filesystem is read-only, the box
  sits on a host-only network, and the image is rebuilt only when its inputs change.
- Host proxy: LLM provider keys and `services:` keys are swapped in on the Mac. The box only gets a per-run token.
- Egress allowlist, reloaded while a box runs. Readable denials: live, in a summary at the end of a run,
  `pibox denied`, `pibox allow --pending`.
- Defaults first: your pi without its keys, this folder read-write at its own path, sessions next to your pi's own.
- Config layering: `~/.pibox/defaults.yaml`, `extends:`, `${VAR}`.
- `outputs:` for artifacts, listed when a run ends; read-only workdirs.
- `services:` with `export:`, and `pass_env`, for apps that embed pi (see `examples/host-app`).
- `pibox shim install`: a `pi` command for apps and scripts that start pi.
- `pibox up` / `pibox attach`: keep a box up and attach terminals to it (pi, or `attach shell`).
- The box notice goes into the agent dir's `APPEND_SYSTEM.md`, so any `pi` started in the box gets it. pibox no longer
  adds `--no-mcp` or `--append-system-prompt` to pi's command line.
- `egress: open`: no limit, on a NAT network with DNS. Keys still go through the proxy.
- Examples, each with its own Dockerfile: minimal, review (artifacts), multi-stage, open egress, host app.
- Port forwarding done by pibox itself (Apple's `-p` reset connections in container 0.11).
