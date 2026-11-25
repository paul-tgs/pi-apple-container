import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'vitest';
import { loadConfig } from '../src/config.ts';
import * as container from '../src/container.ts';
import { cleanEnv, fakeContainer, tmp, withEnv } from './helpers.ts';

const onPath = (dir: string) => ({ PATH: `${dir}:${process.env.PATH}` });

test('ensureNetwork makes a host-only network when there is none, then reuses it', async () => {
  const fake = fakeContainer();
  await withEnv(onPath(fake.dir), async () => {
    assert.deepEqual(await container.ensureNetwork(), { gateway: '192.168.99.1', subnet: '192.168.99.0/24', hostOnly: true, nat: false });
    await container.ensureNetwork();
  });
  const calls = fake.calls();
  assert.deepEqual(calls.filter((c) => c.startsWith('network create')), ['network create --internal pibox']);
});

test('a network that is not host-only is refused', async () => {
  const fake = fakeContainer();
  fake.set('net');
  fake.set('nat');
  await withEnv(onPath(fake.dir), () => assert.rejects(container.ensureNetwork(), /not host-only/));
});

test('version, imageExists, containerAddress, stop', async () => {
  const fake = fakeContainer();
  fake.set('image-pibox/x:1');
  await withEnv(onPath(fake.dir), async () => {
    assert.match(await container.version(), /0\.11\.0/);
    assert.equal(await container.imageExists('pibox/x:1'), true);
    assert.equal(await container.imageExists('pibox/x:2'), false);
    assert.equal(await container.containerAddress('box'), '192.168.99.7');
    await container.stop('box');
    await container.build('pibox/x:3', '/tmp/Dockerfile', '/tmp', true);
  });
  assert.ok(fake.calls().includes('build -t pibox/x:3 -f /tmp/Dockerfile --no-cache /tmp'));
});

test('a stopped service and a missing CLI give errors that say what to do', async () => {
  const fake = fakeContainer();
  fake.set('down');
  await withEnv(onPath(fake.dir), async () => {
    await assert.rejects(container.inspectNetwork('pibox'), /container system start/);
    await assert.rejects(container.imageExists('x'), /container system start/);
  });
  await withEnv({ PATH: tmp() }, () => assert.rejects(container.version(), /not installed/));
});

test('runArgs: read-only root, binds by --mount, env by name or value, tty only when asked', () => {
  const cfg = loadConfig(tmp(), undefined, cleanEnv());
  const spec: container.RunSpec = {
    name: 'pibox-x',
    image: 'pibox/base:1',
    network: 'pibox',
    tty: false,
    binds: [
      { host: '/a', at: '/pibox/agent', mode: 'rw' },
      { host: '/p q', at: '/p q', mode: 'ro' },
    ],
    cwd: '/p q',
    env: { A: '1' },
    envFromParent: ['PIBOX_TOKEN'],
    command: ['pi', '-p', 'hi'],
  };
  const args = container.runArgs(cfg, spec);
  assert.deepEqual(args.slice(0, 6), ['run', '--rm', '-i', '--name', 'pibox-x', '--network']);
  for (const s of ['--read-only', '--tmpfs', 'type=bind,source=/a,target=/pibox/agent', 'type=bind,source=/p q,target=/p q,readonly', 'A=1', 'PIBOX_TOKEN']) assert.ok(args.includes(s), s);
  assert.deepEqual(args.slice(-4), ['pibox/base:1', 'pi', '-p', 'hi']);
  assert.ok(!args.includes('-t'));
  assert.ok(container.runArgs(cfg, { ...spec, tty: true }).includes('-t'));
  assert.equal(args[args.indexOf('-w') + 1], '/p q');
  assert.equal(path.basename(container.IN.agent), 'agent');
});

test('egress: open uses a NAT network, made without --internal; a host-only one is refused for it', async () => {
  const fake = fakeContainer();
  await withEnv(onPath(fake.dir), async () => {
    const net = await container.ensureNetwork(true);
    assert.deepEqual([net.nat, net.hostOnly], [true, false]);
  });
  assert.ok(fake.calls().includes(`network create ${container.OPEN_NETWORK}`));
  const hostOnly = fakeContainer();
  hostOnly.set('net');
  await withEnv(onPath(hostOnly.dir), () => assert.rejects(container.ensureNetwork(true), /not a NAT network/));
});
