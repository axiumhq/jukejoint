import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFrames } from './replay.ts';
import { duels, soulsCurve, soulsPlace, spread, standing } from './line-report.ts';

// Synthetic matches only.
const HZ = 64;

/** Each player earns `slot` souls per second. Player 12 ends with the most. */
function match({ minutes = 12, pauses = [], kills = [], gap, end } = {}) {
  const ticks = minutes * 60 * HZ;
  const rows = pauses.map(([a, b]) => ['pause', a, b]);
  rows.push(['patron', 900, 3, 0, 0, 0]);
  for (let s = 1; s <= 12; s++) rows.push(['life', 0, s, s <= 6 ? 2 : 3, true], ['xyz', 16, s, s, 0, 0, 0]);
  for (let t = 0; t <= ticks; t += 16)
    for (let s = 1; s <= 12; s++) {
      if (gap?.(s, t)) continue;
      const paused = pauses.reduce((n, [a, b]) => n + Math.max(0, Math.min(t, b) - a), 0);
      rows.push(['vital', t, s, 1, 1, 0, Math.round((s * (t - paused)) / HZ), 1, -1]);
    }
  for (const [t, victim, killer] of kills) rows.push(['death', t, victim], ['kill', t, victim, killer, [], 0]);
  if (end) rows.push(['down', end, 900]);
  const game = { ticks, hz: HZ, heroes: Array.from({ length: 12 }, (_, i) => [i + 1, i + 1]) };
  return { game, scene: parseFrames(rows.map((r) => JSON.stringify(r)).join('\n'), game) };
}

test('the curve is the distance to the average of the match', () => {
  const { scene, game } = match();
  const { points, total } = soulsCurve(scene, game, 12);
  assert.equal(total, 720);
  assert.deepEqual(points[0], { seconds: 0, delta: 0 });
  assert.equal(points.at(-1).seconds, 720);
  assert.equal(points.at(-1).delta, 720 * (12 - 6.5));
  assert.equal(soulsCurve(scene, game, 1).points.at(-1).delta, 720 * (1 - 6.5));
});

test('the curve skips missing readings and stops when the Patron falls', () => {
  const { scene, game } = match({ gap: (s, t) => s === 3 && t > 60 * HZ && t < 120 * HZ, end: 300 * HZ });
  const { points, total } = soulsCurve(scene, game, 12);
  assert.equal(total, 300);
  assert.equal(points.at(-1).seconds, 300);
  assert.ok(!points.some((p) => p.seconds > 61 && p.seconds < 120));
});

test('ten minutes is match time, not recording time', () => {
  const { scene, game } = match({ minutes: 14, pauses: [[60 * HZ, 120 * HZ]] });
  const middle = soulsPlace(scene, game, 6);
  assert.equal(middle.place, 7);
  assert.deepEqual(middle.rival, { slot: 7, gap: -600 });
  assert.deepEqual(middle.rows[0], { slot: 1, value: 600 });
  assert.deepEqual(soulsPlace(scene, game, 12).rival, { slot: 6, gap: 3600 });
  const short = match({ minutes: 9 });
  assert.equal(soulsPlace(short.scene, short.game, 6), null);
});

test('duels count final blows between the two players only', () => {
  const kills = [[100, 7, 1], [200, 7, 1], [300, 1, 7], [400, 1, 8], [500, 9, 2], [600, 1, 0], [30_000, 8, 1]];
  const { scene, game } = match({ kills, end: 20_000 });
  const rows = duels(scene, game, 1);
  assert.equal(rows.length, 6);
  assert.deepEqual(rows[0], { slot: 7, won: 2, lost: 1 });
  assert.deepEqual(rows.at(-1), { slot: 8, won: 0, lost: 1 });
  const none = match();
  assert.equal(duels(none.scene, none.game, 1), null);
});

test('a stat is compared with the average, and fewer deaths is better', () => {
  const lines = Array.from({ length: 12 }, (_, i) => ({
    worth: 1000 * (i + 1),
    score: { kills: i, deaths: i, assists: 5, damage: 0, healing: 0, objective: 0, lastHits: 0, denies: 0 },
  }));
  assert.deepEqual(standing(lines, 12, 'worth'), { value: 12000, average: 6500, place: 1, tone: 'good' });
  assert.equal(standing(lines, 1, 'deaths').tone, 'good');
  assert.equal(standing(lines, 1, 'deaths').place, 1);
  assert.equal(standing(lines, 12, 'deaths').tone, 'bad');
  assert.deepEqual(standing(lines, 3, 'assists'), { value: 5, average: 5, place: 1, tone: 'even' });
  assert.equal(standing(lines, 3, 'healing').tone, 'even');
  lines[4].score = null;
  assert.equal(standing(lines, 1, 'kills'), null);
});

test('labels keep their order and stay inside', () => {
  assert.deepEqual(spread([10, 12, 14], 10, 0, 100), [10, 20, 30]);
  assert.deepEqual(spread([90, 95, 99], 10, 0, 100), [80, 90, 100]);
  assert.deepEqual(spread([], 10, 0, 100), []);
});
