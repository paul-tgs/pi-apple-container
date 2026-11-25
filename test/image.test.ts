import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { baseStage, composeDockerfile, contextFingerprint, copySources, DockerfileError, ENTRY_SCRIPT, planImage } from '../src/image.ts';
import { cleanEnv, tmp, write } from './helpers.ts';

test('the base stage: node, pi at its version, the entry script, a non-root user', () => {
  const base = baseStage('1.6.0');
  assert.match(base, /^FROM docker\.io\/library\/node:24-bookworm-slim AS pibox$/m);
  assert.match(base, /pi-coding-agent@1\.6\.0/);
  assert.ok(base.includes(Buffer.from(ENTRY_SCRIPT).toString('base64')));
  assert.match(base, /^USER node$/m);
  assert.match(ENTRY_SCRIPT, /PIBOX_PROXY_ADDR[\s\S]*exec "\$@"/);
});

test('a user Dockerfile goes on top of the base stage', () => {
  const out = composeDockerfile('1.6.0', 'ARG PIBOX_BASE\nFROM ${PIBOX_BASE}\nRUN apt-get install -y jq\n');
  assert.match(out, /^FROM pibox$/m);
  assert.doesNotMatch(out, /ARG PIBOX_BASE/);
  assert.ok(out.indexOf('AS pibox') < out.indexOf('FROM pibox\n'));
  assert.ok(composeDockerfile('1.6.0', 'FROM python:3.12 AS py\nRUN x\nFROM $PIBOX_BASE\nCOPY --from=py /x /x\n').includes('FROM pibox\nCOPY'));
  assert.equal(composeDockerfile('1.6.0', null), baseStage('1.6.0'));
});

test('a Dockerfile whose last stage is not on the base, or with no FROM, is refused', () => {
  assert.throws(() => composeDockerfile('1.6.0', 'FROM ubuntu\n'), DockerfileError);
  assert.throws(() => composeDockerfile('1.6.0', 'RUN x\n'), /no FROM/);
});

test('copySources: what COPY/ADD take from the context', () => {
  assert.deepEqual(copySources('FROM x\nRUN echo\n'), []);
  assert.deepEqual(copySources('FROM x\nCOPY --chown=node tools/ /opt/tools/\nCOPY --from=py /a /b\nADD ["a b.txt", "/x"]\nCOPY a.sh \\\n  b.sh /bin/\n'), ['tools/', 'a b.txt', 'a.sh', 'b.sh']);
  assert.equal(copySources('FROM x\nCOPY . /app\n'), null);
  assert.equal(copySources('FROM x\nCOPY *.sh /bin/\n'), null);
  assert.equal(copySources('FROM x\nADD https://x/y.tgz /y\n'), null);
});

test('contextFingerprint: changes with the files it covers only', () => {
  const dir = tmp();
  write(path.join(dir, 'tools', 'a.sh'), 'a');
  write(path.join(dir, 'other.txt'), 'o');
  const f1 = contextFingerprint(dir, ['tools/']);
  write(path.join(dir, 'other.txt'), 'changed');
  assert.equal(contextFingerprint(dir, ['tools/']), f1);
  write(path.join(dir, 'tools', 'b.sh'), 'b');
  assert.notEqual(contextFingerprint(dir, ['tools/']), f1);
  assert.notEqual(contextFingerprint(dir, ['missing']), contextFingerprint(dir, []));
});

test('planImage: a base tag without a Dockerfile, a project tag that moves only with its inputs', () => {
  const env = cleanEnv();
  const plain = planImage(loadConfig(tmp(), undefined, env));
  assert.match(plain.tag, /^pibox\/base:1\.6\.0-[0-9a-f]{12}$/);
  assert.equal(plain.dockerfile, baseStage('1.6.0'));

  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'tools'));
  write(path.join(dir, 'Dockerfile'), 'ARG PIBOX_BASE\nFROM ${PIBOX_BASE}\nCOPY tools/ /opt/tools/\n');
  write(path.join(dir, 'pibox.yaml'), 'name: shop\ndockerfile: ./Dockerfile\n');
  const tag = () => planImage(loadConfig(dir, undefined, env)).tag;
  const t1 = tag();
  assert.match(t1, /^pibox\/shop:[0-9a-f]{12}$/);
  assert.equal(planImage(loadConfig(dir, undefined, env)).context, dir);
  write(path.join(dir, 'pibox.yaml'), 'name: shop\ndockerfile: ./Dockerfile\negress: { allow: [x.com] }\n');
  write(path.join(dir, 'notes.txt'), 'unrelated');
  assert.equal(tag(), t1);
  write(path.join(dir, 'tools', 'new.sh'), 'echo');
  assert.notEqual(tag(), t1);
});
