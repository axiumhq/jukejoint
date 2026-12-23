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

import { advantage, inventoryAt, vitalsAt } from './replay.ts';

test('seek through upgrades without keeping future items or stale economy samples', () => {
  const { tracks } = parseFrames(
    text([
      ...data,
      ['vital', 16, 1, 300, 600, 100, 2300, 4, 19],
      ['vital', 16, 2, 450, 650, 250, 1900, 3, -1],
      ['buy', 20, 1, 45],
      ['buy', 32, 1, 52],
      ['remove', 32, 1, 45],
    ]),
    game,
  );
  tracks[1].team = 3;
  assert.equal(advantage(tracks, 16), 400);
  assert.equal(advantage(tracks, 32), null);
  assert.equal(vitalsAt(tracks[0], 20).ult, 19);
  assert.deepEqual(inventoryAt(tracks[0], 32), [52]);
  assert.deepEqual(inventoryAt(tracks[0], 31), [45]);
  assert.deepEqual(inventoryAt(tracks[0], 10), []);
  assert.throws(() => parseFrames(text([...data, ['vital', 16, 99, 300, 600, 100, 2200, 2, 3]]), game));
});
