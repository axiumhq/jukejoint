import { readFileSync } from 'node:fs';
import { rememberMe, savedMe } from './me.ts';
import { heroes } from './heroes.ts';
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

import { worldAt, buildingAt } from './replay.ts';
test('names, world snapshots and structure damage rewind independently', () => {
  const wave = ['wave', 56, 78, 45, 2, 10, 15, 0];
  const s = parseFrames(
    text([
      ...data,
      ['name', 0, 1, [65, 10, 66]],
      ['building', 10, 77, 95, 100, 4, 0],
      ['building', 16, 77, 30, 100, 4, 0],
      ['world', 32, 32, [wave]],
      ['world', 64, 32, []],
    ]),
    game,
  );
  assert.equal(s.tracks[0].name, 'AB');
  assert.deepEqual(worldAt(s, 64), []);
  assert.deepEqual(worldAt(s, 63), [wave]);
  assert.equal(worldAt(s, 96), undefined);
  assert.equal(buildingAt(s.sites[0], 17).hit, 16);
  assert.equal(buildingAt(s.sites[0], 14).hp, 95);
  assert.equal(buildingAt(s.sites[0], 9), undefined);
  for (const bad of [
    ['name', 0, 1, [1114112]],
    ['world', 32, 32, [[1]]],
    ['building', 14, 78, 20, 100, 4, 0],
  ])
    assert.throws(() => parseFrames(text([...data, bad]), game));
});

import { matchTick, shift } from './replay.ts';
test('the match clock stands still during pauses', () => {
  const { pauses } = parseFrames(text([...data, ['pause', 50, 80], ['pause', 100, 120]]), game);
  assert.deepEqual(
    [40, 50, 65, 80, 90, 110, 130].map((t) => matchTick(pauses, t)),
    [40, 50, 50, 50, 60, 70, 80],
  );
  assert.equal(shift(pauses, 45, 10), 85);
  assert.equal(shift(pauses, 85, -10), 45);
  assert.equal(shift(pauses, 45, 40), 135);
  assert.equal(shift(pauses, 65, 1), 81);
  assert.equal(shift(pauses, 10, -20), 0);
  assert.equal(shift(pauses, 190, 50, 200), 200);
  assert.equal(shift([], 45, 10), 55);
  assert.equal(reviewStart(90, 1, pauses), 82);
  assert.equal(reviewStart(85, 1, pauses), 47);
  assert.deepEqual(scene.pauses, []);
  for (const bad of [
    [['pause', 80, 50]],
    [['pause', 50, 201]],
    [
      ['pause', 50, 80],
      ['pause', 70, 90],
    ],
  ])
    assert.throws(() => parseFrames(text([...data, ...bad]), game));
});

test('urn delivery requires consecutive samples and an opposite endpoint', () => {
  const urn = (tick, x, slot) => ['world', tick, 32, [['urn', 77, x, 0, 2, 0, 0, slot]]];
  const events = (x, end) =>
    parseFrames(text([...data, urn(32, -6500, 0), urn(64, x, 1), ['world', end, 32, []]]), game).urns;
  assert.equal(events(6400, 96)[1].urn, 'delivery');
  assert.equal(events(6400, 128).length, 1);
  assert.equal(events(0, 96).length, 1);
  // The second urn was first seen while carried, so the spawn of the first one says nothing about it.
  const again = [urn(32, -6500, 0), urn(64, 6400, 1), ['world', 96, 32, []], urn(128, 6400, 2), ['world', 160, 32, []]];
  const { urns } = parseFrames(text([...data, ...again]), game);
  assert.equal(urns.filter((e) => e.urn === 'delivery').length, 1);
});

test('offline map and every known hero portrait ship with the replay viewer', () => {
  const media = (name) => readFileSync(new URL('./replay-media/' + name, import.meta.url));
  assert.equal(media('midtown.png').toString('ascii', 1, 4), 'PNG');
  for (const id of Object.keys(heroes)) {
    assert.equal(media('hero-' + id + '.webp').toString('ascii', 8, 12), 'WEBP', heroes[id]);
  }
});

test('the offline catalog includes the item icons used in the scoreboard', async () => {
  const { items } = await import('./items.ts');
  for (const id of Object.keys(items)) {
    const data = readFileSync(new URL('./replay-media/item-' + id + '.webp', import.meta.url));
    assert.equal(data.toString('ascii', 8, 12), 'WEBP', id);
  }
});

test('only a unique participant matching the active account is identified', () => {
  const local = ['localPlayer', 0, 2, 123];
  const active = ['activeAccount', 0, 123];
  const identify = (...rows) => parseFrames(text([...data, ...rows]), game).localSlot;
  assert.equal(identify(local, active), 2);
  assert.equal(identify(local), null);
  assert.equal(identify(active), null);
  assert.equal(identify(local, ['activeAccount', 0, 456]), null);
  assert.equal(identify(local, ['localPlayer', 0, 1, 123], active), null);
  assert.equal(identify(['localPlayer', 0, 99, 123], active), null);
});

test('manual selection is scoped to account and match, independent of names', () => {
  const store = new Map([['replays.me', 'old nickname']]);
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => store.set(k, v),
      removeItem: (k) => store.delete(k),
    },
  });
  try {
    assert.equal(savedMe(1, 123), null);
    rememberMe(1, 123, 2);
    assert.equal(savedMe(1, 123), 2);
    assert.equal(savedMe(2, 123), null);
    assert.equal(savedMe(1, 456), null);
    assert.equal(savedMe(1, 0), null);
    rememberMe(1, 123, null);
    assert.equal(savedMe(1, 123), null);
  } finally {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else delete globalThis.localStorage;
  }
});

import { adjacentEvents } from './replay.ts';

test('previous and next walk simultaneous deaths and objectives in both directions', () => {
  const { events } = parseFrames(text([...data, ['death', 18, 1], ['death', 18, 2]]), game);
  assert.equal(adjacentEvents(events, 17).next, events[0]);
  for (const [i, e] of events.entries()) {
    assert.equal(adjacentEvents(events, e.tick, e).previous, events[i - 1]);
    assert.equal(adjacentEvents(events, e.tick, e).next, events[i + 1]);
  }
  assert.equal(adjacentEvents(events, 18.5).previous, events[2]);
  assert.equal(adjacentEvents(events.slice(2), 18, events[0]).next, events[3]);
});

test('a life transition prevents interpolation across death or respawn', () => {
  const { tracks } = parseFrames(text([...data, ['life', 16, 1, 2, true], ['life', 32, 1, 2, false]]), game);
  assert.equal(position(tracks[0], 24).x, 0);
  assert.equal(position(tracks[0], 32).alive, false);
});

test('eight seconds of match time survive consecutive pauses and speed changes', () => {
  const pauses = [[100, 300], [301, 490]];
  const target = 1000;
  const start = reviewStart(target, 64, pauses);
  assert.equal(start, 99);
  let t = start;
  for (const speed of [0.25, 0.5, 1, 2, 4, 8, 0.25]) t = shift(pauses, t, speed * 32, target);
  assert.equal(t, target);
  assert.equal(shift(pauses, t, -512), start);
  assert.equal(shift(pauses, 0, matchTick(pauses, 490)), 490);
});

test('kills retain the victim and attacker separately and reject invalid attacker slots', () => {
  const withKill = (slot) => parseFrames(text([...data, ['kill', 25, 2, slot, [], 0]]), game);
  const death = withKill(1).events.find((event) => event.tick === 25);
  assert.equal(death.slot, 2);
  assert.equal(death.kill.killer, 1);
  assert.equal(withKill(0).events.find((event) => event.tick === 25).kill.killer, 0);
  for (const slot of [null, '1', 1.5, -1, 3]) assert.throws(() => withKill(slot));
});
