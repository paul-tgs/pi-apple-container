import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'vitest';
import { snapshot, written, writtenSummary } from '../src/artifacts.ts';
import { tmp, write } from './helpers.ts';

test('new and changed files are found, unchanged ones are not', () => {
  const dir = tmp();
  write(path.join(dir, 'old.txt'), 'a');
  write(path.join(dir, 'kept.txt'), 'k');
  const before = snapshot(dir);
  write(path.join(dir, 'report.md'), '# hi');
  write(path.join(dir, 'sub', 'chart.svg'), '<svg/>');
  write(path.join(dir, 'old.txt'), 'longer now');
  assert.deepEqual(written(dir, before).map((w) => [w.file, w.isNew, w.bytes]), [
    ['old.txt', false, 10],
    ['report.md', true, 4],
    ['sub/chart.svg', true, 6],
  ]);
});

test('a missing folder is an empty snapshot; the limit caps it', () => {
  assert.equal(snapshot(path.join(tmp(), 'nope')).size, 0);
  const dir = tmp();
  for (let i = 0; i < 5; i++) fs.writeFileSync(path.join(dir, `f${i}`), 'x');
  assert.equal(snapshot(dir, 3).size, 3);
});

test('the summary lists files with sizes, and nothing for nothing', () => {
  assert.equal(writtenSummary('/out', []), '');
  const text = writtenSummary('/out', [
    { file: 'a.md', bytes: 12, isNew: true },
    { file: 'b.bin', bytes: 2048, isNew: false },
  ]);
  assert.match(text, /2 files written to \/out/);
  assert.match(text, /\+ a\.md {2}\(12 B\)/);
  assert.match(text, /~ b\.bin {2}\(2\.0 kB\)/);
  const many = writtenSummary('/out', Array.from({ length: 25 }, (_, i) => ({ file: `f${i}`, bytes: 1, isNew: true })));
  assert.match(many, /and 5 more/);
});
