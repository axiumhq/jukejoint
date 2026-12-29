import { replayError, replays } from '../../web/src/i18n/replays.ts';
import { setLocale } from '../../web/src/i18n/locale.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileSize, filterMatches, heroIds, periodDate } from './library.ts';

const DAY = 86_400;
const now = 1_000 * DAY;
const saved = (match, heroes, date, importedAt) => ({
  match,
  heroes: heroes.map((id, i) => [i + 1, id]),
  date,
  importedAt,
});
const items = [
  saved(1, [10, 11], null, now - DAY),
  saved(2, [11, 12], now - 60 * DAY, now - DAY),
  saved(3, [12], null, null),
];
const ids = (filter) => filterMatches(items, filter, now).matches.map((m) => m.match);

test('hero and period filters combine', () => {
  assert.deepEqual(ids({ hero: 0, days: 0 }), [1, 2, 3]);
  assert.deepEqual(ids({ hero: 11, days: 0 }), [1, 2]);
  assert.deepEqual(ids({ hero: 99, days: 0 }), []);
  assert.deepEqual(ids({ hero: 0, days: 7 }), [1]);
  assert.deepEqual(ids({ hero: 0, days: 90 }), [1, 2]);
  assert.deepEqual(ids({ hero: 12, days: 90 }), [2]);
});
test('the match date wins and the import date is reported as a fallback', () => {
  assert.deepEqual(periodDate(items[0]), { seconds: now - DAY, imported: true });
  assert.deepEqual(periodDate(items[1]), { seconds: now - 60 * DAY, imported: false });
  assert.equal(filterMatches(items, { hero: 0, days: 7 }, now).imported, true);
  assert.equal(filterMatches(items, { hero: 0, days: 0 }, now).imported, false);
  assert.equal(filterMatches([items[1]], { hero: 0, days: 7 }, now).imported, false);
});
test('matches without any date are counted, not guessed', () => {
  assert.equal(filterMatches(items, { hero: 0, days: 7 }, now).undated, 1);
  assert.equal(filterMatches(items, { hero: 10, days: 7 }, now).undated, 0);
  for (const bad of [0, -1, 1e15]) assert.equal(periodDate(saved(4, [], bad, bad)).seconds, null);
});
test('hero options and sizes', () => {
  assert.deepEqual(heroIds(items), [10, 11, 12]);
  setLocale('en');
  assert.equal(fileSize(18_340_000), '18.3 MB');
  setLocale('pt-BR');
  assert.deepEqual([0, 999, 1_500, 18_340_000, 2_000_000_000].map(fileSize), [
    '0 B',
    '999 B',
    '2 KB',
    '18,3 MB',
    '2 GB',
  ]);
});

test('replay errors follow language changes without exposing raw system errors', () => {
  try {
    setLocale('pt-BR');
    const keys = Object.keys(replays.errors).sort();
    const pt = replayError('open');
    assert.match(pt, /permissão/);
    assert.equal(replayError('private/path'), replays.errors.unexpected);
    setLocale('en');
    assert.deepEqual(Object.keys(replays.errors).sort(), keys);
    assert.match(replayError('open'), /permission/);
    assert.equal(replayError('private/path'), replays.errors.unexpected);
    assert.equal(replayError('constructor'), replays.errors.unexpected);
  } finally {
    setLocale('pt-BR');
  }
});
