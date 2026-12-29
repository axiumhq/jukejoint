import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { verifyReader } from '../scripts/verify-reader.mjs';

test('release rejects missing, outdated and runtime-less readers', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'jj-package-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.throws(() => verifyReader(root), { code: 'ENOENT' });
  mkdirSync(join(root, 'lib'));
  const world = join(root, 'lib', 'World.class');
  writeFileSync(world, 'legacy');
  assert.throws(() => verifyReader(root), /Steam/);
  writeFileSync(world, 'JJ_REPLAY_ACCOUNT');
  assert.throws(() => verifyReader(root), { code: 'ENOENT' });
});
