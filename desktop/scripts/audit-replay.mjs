// Offline consistency check against reader output. Never print names or account IDs.
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { parseFrames, matchTick, shift, position, reviewStart, adjacentEvents } from '../src/replay.ts';
import { matchEnd } from '../src/review.ts';

function audit(dir) {
  const read = (name) => readFileSync(join(dir, name), 'utf8');
  const game = JSON.parse(read('summary.json'));
  const files = ['frames', 'tactics', 'state', 'world-v1', 'clock-v1', 'score-v1'];
  const rows = files.map((f) => existsSync(join(dir, f + '.jsonl')) ? read(f + '.jsonl') : '');
  assert.ok(rows[0] && rows[1], 'Expected positions and tactical events');
  const scene = parseFrames(rows.join('\n'), game);
  const { tracks, pauses, events } = scene;
  const end = matchEnd(scene)?.tick ?? game.ticks;
  const deaths = events.filter((e) => !e.site);
  assert.deepEqual(deaths.map((e) => e.tick), game.deaths);
  const counts = game.deathCounts.map(() => 0);
  for (const e of deaths) counts[e.slot]++;
  assert.deepEqual(counts, game.deathCounts);
  let positions = 0;
  for (const line of rows[0].split('\n')) {
    if (!line) continue;
    const [kind, tick, slot, , x, y] = JSON.parse(line);
    if (kind !== 'xyz' || tick > end) continue;
    const p = position(tracks[slot - 1], tick);
    assert.ok(p && p.x === x && p.y === y);
    positions++;
  }
  const objectives = events.filter((e) => e.site).map((e) => [e.tick, e.site.id]);
  const down = rows.join('\n').split('\n').filter((line) => line.startsWith('["down",')).map((line) => JSON.parse(line).slice(1, 3));
  assert.deepEqual(objectives, down.sort((a, b) => a[0] - b[0]));
  const kills = new Map(rows[5].split('\n').filter((line) => line.startsWith('["kill",')).map((line) => {
    const [, tick, victim, killer] = JSON.parse(line);
    return [tick + ':' + victim, killer];
  }));
  for (const e of deaths) assert.equal(e.kill?.killer, kills.get(e.tick + ':' + e.slot));
  const visible = events.filter((e) => e.tick <= end);
  for (const [i, e] of visible.entries()) {
    const { previous, next } = adjacentEvents(visible, e.tick, e);
    assert.equal(previous, visible[i - 1]);
    assert.equal(next, visible[i + 1]);
    const start = reviewStart(e.tick, game.hz, pauses);
    const elapsed = matchTick(pauses, e.tick);
    assert.equal(matchTick(pauses, start), Math.max(0, elapsed - game.hz * 8));
    for (const speed of [0.25, 0.5, 1, 2, 4, 8]) {
      let t = start;
      const step = speed * game.hz / 4;
      for (let delta = elapsed - matchTick(pauses, start); delta > 0; delta -= step) {
        t = shift(pauses, t, Math.min(step, delta), end);
      }
      assert.equal(matchTick(pauses, t), elapsed);
    }
  }
  console.log({ build: game.build, positions, pauses: pauses.length, deaths: deaths.length,
    attributed: deaths.filter((e) => e.kill).length, objectives: visible.filter((e) => e.site).length,
    ties: visible.filter((e, i) => visible[i - 1]?.tick === e.tick).length,
    postGameSeconds: (game.ticks - end) / game.hz });
}

if (process.argv.length < 3) throw Error('Pass one or more directories containing summary.json');
for (const dir of process.argv.slice(2)) audit(dir);
