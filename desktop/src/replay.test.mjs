import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFrames, position, reviewStart } from './replay.ts';

const game = {
  ticks: 200,
  heroes: [
    [1, 10],
    [2, 11],
  ],
};
const data = [
  ['xyz', 16, 1, 3, 0, 100, 0],
  ['xyz', 16, 2, 4, 50, 100, 0],
  ['death', 25, 2],
  ['xyz', 32, 1, 3, 16, 84, 0],
  ['xyz', 48, 1, 3, 1800, 0, 0],
  ['xyz', 96, 1, 3, 1900, 0, 0],
  ['life', 16, 2, 3, true],
  ['life', 32, 2, 3, false],
  ['guardian', 77, 2, 0, 500, 400],
  ['down', 18, 77],
];
const text = (rows) => rows.map((r) => JSON.stringify(r)).join('\n');
const scene = parseFrames(text(data), game);

test('seek in both directions and avoid teleport interpolation', () => {
  const t = scene.tracks[0];
  assert.equal(position(t, 40).x, 16);
  assert.deepEqual(position(t, 24), { x: 8, y: 92, alive: true });
  assert.equal(position(t, 72), null);
  assert.equal(position(t, 96).x, 1900);
});
test('match life and objective events to ticks, even with separate streams', () => {
  assert.deepEqual(
    scene.events.map((e) => e.tick),
    [18, 25],
  );
  assert.equal(scene.events[0].site.end, 18);
  assert.equal(position(scene.tracks[1], 32).alive, false);
  assert.equal(position(scene.tracks[1], 16).alive, true);
  assert.equal(reviewStart(25, 64), 0);
  assert.equal(reviewStart(640, 64), 128);
});
test('support legacy positions and reject corrupt records', () => {
  assert.equal(parseFrames(text(data.slice(0, 3)), game).events.length, 1);
  assert.throws(() => parseFrames(text([...data, ['xyz', 120, 3, 3, 1, 1, 0]]), game));
  assert.throws(() => parseFrames(text([...data, ['xyz', 120, 1, 3, null, 0, 0]]), game));
});
