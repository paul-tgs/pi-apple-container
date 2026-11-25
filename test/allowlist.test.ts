import assert from 'node:assert/strict';
import { test } from 'vitest';
import { isAllowed, isValidEntry, suggestEntry } from '../src/allowlist.ts';

test('a host allows itself on 443 and 80, case and trailing dot ignored', () => {
  assert.ok(isAllowed(['registry.npmjs.org'], 'registry.npmjs.org', 443));
  assert.ok(isAllowed(['registry.npmjs.org'], 'REGISTRY.npmjs.org.', 80));
  assert.ok(!isAllowed(['registry.npmjs.org'], 'registry.npmjs.org', 22));
  assert.ok(!isAllowed(['npmjs.org'], 'evil-npmjs.org', 443));
});

test('*.domain is its subdomains only', () => {
  assert.ok(isAllowed(['*.github.com'], 'api.github.com', 443));
  assert.ok(!isAllowed(['*.github.com'], 'github.com', 443));
  assert.ok(!isAllowed(['*.github.com'], 'evilgithub.com', 443));
});

test('host:port is that port only', () => {
  assert.ok(isAllowed(['example.com:8443'], 'example.com', 8443));
  assert.ok(!isAllowed(['example.com:8443'], 'example.com', 443));
  assert.ok(isAllowed(['192.168.1.5:8000'], '192.168.1.5', 8000));
});

test('* is every public name, never local ones or addresses', () => {
  assert.ok(isAllowed(['*'], 'pypi.org', 443));
  for (const local of ['localhost', 'x.localhost', '127.0.0.1', '192.168.1.5', 'nas.local', 'db.internal', '::1']) assert.ok(!isAllowed(['*'], local, 443), local);
  assert.ok(!isAllowed([], 'pypi.org', 443));
});

test('entries are validated; suggestions drop the default ports', () => {
  assert.ok(isValidEntry('*.github.com') && isValidEntry('a.b:8080') && isValidEntry('*') && isValidEntry('Example.COM'));
  assert.ok(!isValidEntry('http://x.com') && !isValidEntry('a b') && !isValidEntry('*.') && !isValidEntry('x.com/path'));
  assert.equal(suggestEntry('pypi.org', 443), 'pypi.org');
  assert.equal(suggestEntry('pypi.org', 80), 'pypi.org');
  assert.equal(suggestEntry('host', 8443), 'host:8443');
});
