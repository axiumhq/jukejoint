import { setLocale } from '../../web/src/i18n/locale.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFrames } from './replay.ts';
import { describe, matchEnd, reviewDeaths, scoreboard } from './review.ts';

// Synthetic matches only. The scenarios follow the ones in deadlock-analytics.
const HZ = 64;
const T = 60 * HZ;
const FAR = 50_000;

/** Victim 1 at the origin, two enemies beside it, allies far away. */
function match(change = () => {}) {
  const m = {
    ticks: 120 * HZ,
    pos: Object.fromEntries(Array.from({ length: 12 }, (_, i) => [i + 1, [FAR + (i + 1) * 10_000, FAR, 0]])),
    moves: [],
    gaps: [],
    life: [],
    deaths: [[T, 1]],
    rows: [],
    buildings: [],
    markers: [],
    pauses: [],
    clock: true,
    world: true,
    state: true,
  };
  m.pos[1] = [0, 0, 0];
  m.pos[7] = [500, 0, 0];
  m.pos[8] = [0, 900, 0];
  m.site = (kind, team, x, end) => {
    m.rows.push([kind, 900, team, 0, x, 0]);
    m.buildings.push(['building', 16, 900, 1000, 1000, 0, 0]);
    if (end) m.rows.push(['down', end, 900]);
  };
  m.hurt = (tick) => m.buildings.push(['building', tick, 900, 700, 1000, 0, 0]);
  change(m);
  const rows = m.pauses.map(([a, b]) => ['pause', a, b]);
  for (let s = 1; s <= 12; s++) m.rows.push(['life', 16, s, s <= 6 ? 2 : 3, true]);
  rows.push(...m.rows.filter((r) => r[0] !== 'down'), ...m.rows.filter((r) => r[0] === 'down'));
  rows.push(...m.life, ...m.deaths.map(([t, s]) => ['death', t, s]));
  if (m.world) rows.push(...m.buildings);
  for (let t = 16; t < m.ticks; t += 16) {
    for (let s = 1; s <= 12; s++) {
      if (m.gaps.some(([slot, a, b]) => slot === s && a <= t && t < b)) continue;
      const at = m.moves.find(([slot, a, b]) => slot === s && a <= t && t < b)?.[3] ?? m.pos[s];
      rows.push(['xyz', t, s, 80 + s, ...at]);
      if (m.state) rows.push(['vital', t, s, 500, 1000, 100, 5000 + s, 5, -1]);
    }
    if (m.world && t % 32 === 0)
      rows.push(['world', t, 32, m.markers.filter(([a, b]) => a <= t && t < b).map((r) => r[2])]);
  }
  const game = { ticks: m.ticks, hz: HZ, heroes: Array.from({ length: 12 }, (_, i) => [i + 1, i + 1]) };
  const scene = parseFrames(rows.map((r) => JSON.stringify(r)).join('\n'), game);
  return { scene, game, last: reviewDeaths(scene, game, m.clock).at(-1) };
}
const verdict = (change) => match(change).last.verdict;

test('a lone death against two enemies is worth reviewing', () => {
  const { last } = match();
  assert.equal(last.verdict, 'review');
  assert.equal(last.signal, 'alone');
  assert.equal(last.confidence, 'medium');
  assert.deepEqual(last.enemies, [7, 8]);
  setLocale('en');
  assert.match(describe(last, (s) => 'H' + s).reason, /2 enemies \(H7 and H8\)/);
  setLocale('pt-BR');
  assert.match(describe(last, (s) => 'H' + s).reason, /Sem aliado por perto.*2 inimigos \(H7 e H8\)/);
});

test('company, duels and numbers', () => {
  assert.equal(verdict((m) => (m.pos[8] = [90_000, 0, 0])), 'unclear');
  assert.equal(verdict((m) => (m.pos[2] = [800, 0, 0])), 'unclear');
  const group = match((m) => {
    m.pos[2] = [800, 0, 0];
    m.pos[9] = m.pos[10] = [300, 300, 0];
  }).last;
  assert.deepEqual([group.verdict, group.signal, group.confidence], ['review', 'outnumbered', 'low']);
  // Height counts: an ally far above is not beside the victim.
  assert.equal(verdict((m) => (m.pos[2] = [0, 0, 5000])), 'review');
});

test('an ally who died just before still counts as company', () => {
  const near = (seconds) => (m) => {
    m.pos[2] = [800, 0, 0];
    m.deaths.unshift([T - seconds * HZ, 2]);
    m.life.push(['life', T - seconds * HZ, 2, 2, false]);
  };
  assert.equal(verdict(near(4)), 'unclear');
  assert.equal(verdict(near(15)), 'review');
});

test('objectives turn a death into a probable trade only when they fit', () => {
  const walker = (team, x, seconds, hurt) => (m) => {
    m.site('walker', team, x, T + seconds * HZ);
    if (hurt) m.hurt(T - 160);
  };
  assert.equal(verdict(walker(3, 1500, 8, true)), 'trade');
  assert.equal(verdict(walker(3, 1500, 8, false)), 'unclear');
  assert.equal(verdict(walker(2, 1500, 8, true)), 'unclear');
  const boss = match((m) => m.markers.push([T - 200, T + 200, ['boss', 5, 0, 0, 0, 900, 900, 0]])).last;
  assert.deepEqual([boss.verdict, describe(boss, String).objectives], ['review', []]);
  assert.equal(verdict(walker(3, 1500, 25, false)), 'review');
  const far = match(walker(3, 12_000, 8, false)).last;
  assert.deepEqual([far.verdict, far.confidence, far.doubts], ['review', 'low', ['far']]);
  assert.equal(verdict((m) => m.markers.push([T - 200, T + 200, ['urn', 5, 0, 0, 0, 0, 0, 1]])), 'unclear');
});

test('pauses do not count as match time', () => {
  const near = match((m) => {
    m.pauses = [[T - 35 * HZ, T - 5 * HZ]];
    m.moves.push([2, T - 39 * HZ, T - 37 * HZ, [500, 500, 0]]);
  }).last;
  assert.deepEqual([near.verdict, near.allies], ['unclear', [2]]);
  const trade = match((m) => {
    m.pauses = [[T + 2 * HZ, T + 42 * HZ]];
    m.site('walker', 3, 1500, T + 47 * HZ);
    m.hurt(T - 160);
  }).last;
  assert.deepEqual([trade.verdict, trade.objectives[0].fell], ['trade', 7]);
});

test('missing data never becomes a conclusion', () => {
  assert.equal(match((m) => (m.clock = false)).last.confidence, 'low');
  assert.equal(verdict((m) => (m.world = false)), 'unclear');
  assert.equal(match((m) => m.gaps.push([2, T - 8 * HZ, T + 1])).last.signal, 'missing');
  assert.equal(match((m) => (m.deaths = [[T, 0]])).last.signal, 'unknown');
  const back = match((m) => {
    m.deaths.unshift([T - 30 * HZ, 1]);
    m.life.push(['life', T - 30 * HZ, 1, 2, false], ['life', T - 4 * HZ, 1, 2, true]);
  }).last;
  assert.equal(back.signal, 'respawned');
});

test('the match ends with the Patron, and so does the scoreboard', () => {
  const { scene, game, last } = match((m) => {
    m.site('patron', 3, 90_000, T - 5 * HZ);
    m.life.push(['life', T - 15 * HZ, 4, 2, false]);
    m.rows.push(['score', 320, 1, 1, 0, 2, 30, 1, 900, 50, 0], ['score', 640, 1, 2, 1, 2, 40, 1, 1900, 60, 10]);
    m.rows.push(['kill', T, 1, 7, [8], 5]);
  });
  assert.equal(last.signal, 'ended');
  assert.equal(matchEnd(scene).winner, 2);
  const lines = scoreboard(scene, game);
  assert.equal(lines[0].score.damage, 1900);
  assert.equal(lines[1].score, null);
  assert.equal(lines[3].dead, 10);
  assert.equal(lines[0].worth, 5001);
  assert.equal(lines[0].perMinute, Math.round((5001 * 60) / 55));
  assert.deepEqual(scene.events.find((e) => e.slot === 1).kill, { killer: 7, helpers: [8], ability: 5 });
});

test('what happens after the match does not change the scoreboard', () => {
  const { scene, game } = match((m) => {
    m.site('patron', 3, 90_000, T);
    const row = (tick, kills) => ['score', tick, 1, kills, 0, 2, 30, 1, 900, 50, 0];
    // The Patron falls at 3840. Its sample may land one interval later.
    m.rows.push(row(3520, 3), row(T + 300, 4), row(T + 640, 9));
  });
  assert.equal(scoreboard(scene, game)[0].score.kills, 4);
});

test('a structure with unknown damage does not prove a trade', () => {
  const { last } = match((m) => {
    m.site('walker', 3, 1500, T + 7 * HZ);
    m.buildings = [];
  });
  assert.equal(last.objectives[0].damage, null);
  assert.notEqual(last.verdict, 'trade');
});

test('a damaged scoreboard is refused', () => {
  for (const row of [
    ['score', 320, 1, 1, 0],
    ['score', 320, 13, 1, 0, 2, 30, 1, 900, 50, 0],
    ['kill', 320, 1, 13, [], 5],
    ['kill', 320, 0, 1, [], 5],
    ['kill', 320, 1, 2, [99], 5],
    ['kill', 320, 1, 2, null, 5],
  ])
    assert.throws(() => match((m) => m.rows.push(row)), /Dados de reprodução inválidos/, JSON.stringify(row));
});
