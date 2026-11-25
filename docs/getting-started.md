# Getting started

## 1. Install

You need an Apple silicon Mac, Apple's [`container`](https://github.com/apple/container) CLI and Node.js 22 or
later.

```sh
npm install -g pi-apple-container   # the `pibox` command
container system start              # once per boot
pibox doctor                        # checks the service, the network, providers and keys
```

## 2. Give pi a key

pibox uses the providers your pi on the Mac already has. If it has none, store a key in the Keychain:

```sh
pibox secret set openai             # hidden input, straight into the Keychain
```

The key never enters the box. pibox also finds keys in the standard variables (`OPENAI_API_KEY` and so on) and in
your pi's `auth.json`.

## 3. Run pi

```sh
cd your-project
pibox                               # pi's TUI; the first run builds the image
pibox -p "list the TODOs"           # any pi arguments
```

The project is mounted read-write at its own path. pi has your skills, extensions and settings.

## 4. Allow what pi needs

The box can't reach anything outside by default. When pi tries, you see this, and so does pi:

```
pibox: Blocked registry.npmjs.org:443. Allow it: pibox allow registry.npmjs.org
```

```sh
pibox allow registry.npmjs.org      # takes effect at once, even in a running box
pibox allow --pending               # go through everything that was blocked
```

## 5. See what the box gets

```sh
pibox print                         # folders, routes, where each key comes from, the container command
```

## Next

- [Usage](usage.md): commands and the `pibox.yaml` reference
- [Examples](../examples): a Dockerfile with extra tools, read-only review, open egress, an app that embeds pi
