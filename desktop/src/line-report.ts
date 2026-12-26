import { indexAt, matchTick, shift, type Scene, type Track } from './replay.ts';
import { matchEnd, type Line } from './review.ts';

/** Everything here compares a player with the other eleven of the same match. No outside data. */
type Game = { ticks: number; hz: number };
export type Tone = 'good' | 'even' | 'bad';
export type Stat = 'worth' | 'kills' | 'deaths' | 'assists' | 'damage' | 'objective' | 'healing';
export const EARLY = 600;

const endOf = (scene: Scene, game: Game) => matchEnd(scene)?.tick ?? game.ticks;

/** The last souls reading up to a second old. */
function worthAt(track: Track, tick: number, hz: number) {
  const v = track.vitals[indexAt(track.vitals, tick)];
  return v && tick - v.tick <= hz ? v.worth : null;
}

export function valueOf(line: Line, stat: Stat) {
  return stat === 'worth' ? line.worth : (line.score?.[stat] ?? null);
}

/** Souls of a player minus the average of the match, every ten seconds of match time. */
export function soulsCurve(scene: Scene, game: Game, slot: number) {
  const end = endOf(scene, game);
  const points: { seconds: number; delta: number }[] = [];
  const total = matchTick(scene.pauses, end) / game.hz;
  for (let s = 0; ; s += 10) {
    const seconds = Math.min(s, total);
    const tick = Math.min(end, shift(scene.pauses, 0, seconds * game.hz));
    const all = scene.tracks.map((t) => worthAt(t, tick, game.hz));
    const own = all[slot - 1];
    // A gap in anybody's reading would change the average, so that instant is left out.
    if (own != null && all.every((n) => n !== null))
      points.push({ seconds, delta: own - all.reduce<number>((a, n) => a + n!, 0) / all.length });
    if (s >= total) break;
  }
  return { points, total };
}

/** Place in souls at a moment of the match, and the enemy with the closest total. */
export function soulsPlace(scene: Scene, game: Game, slot: number, seconds = EARLY) {
  const tick = shift(scene.pauses, 0, seconds * game.hz);
  if (tick > endOf(scene, game)) return null;
  const rows = scene.tracks.map((t) => ({ slot: t.slot, team: t.team, worth: worthAt(t, tick, game.hz) }));
  if (rows.some((r) => r.worth === null)) return null;
  const me = rows[slot - 1]!;
  const gap = (r: (typeof rows)[number]) => me.worth! - r.worth!;
  const [rival] = rows.filter((r) => r.team !== me.team).sort((a, b) => Math.abs(gap(a)) - Math.abs(gap(b)));
  return {
    place: 1 + rows.filter((r) => r.worth! > me.worth!).length,
    rows: rows.map((r) => ({ slot: r.slot, value: r.worth! })),
    rival: rival ? { slot: rival.slot, gap: gap(rival) } : null,
  };
}

/** Final blows for and against each enemy, best first. Null when the reader did not record who killed. */
export function duels(scene: Scene, game: Game, slot: number) {
  const end = endOf(scene, game);
  const kills = scene.events.filter((e) => e.kill && e.tick <= end);
  const team = scene.tracks[slot - 1]?.team;
  if (!kills.length) return null;
  return scene.tracks
    .filter((t) => t.team !== team)
    .map((t) => ({
      slot: t.slot,
      won: kills.filter((e) => e.slot === t.slot && e.kill!.killer === slot).length,
      lost: kills.filter((e) => e.slot === slot && e.kill!.killer === t.slot).length,
    }))
    .sort((a, b) => b.won - b.lost - (a.won - a.lost) || b.won - a.won);
}

/** A stat against the average of the match. Fewer deaths is better. Null when somebody has no reading. */
export function standing(lines: Line[], slot: number, stat: Stat) {
  const values = lines.map((l) => valueOf(l, stat));
  const value = values[slot - 1];
  if (value == null || values.some((v) => v === null)) return null;
  const average = values.reduce<number>((a, v) => a + v!, 0) / values.length;
  const sign = stat === 'deaths' ? -1 : 1;
  const place = 1 + values.filter((v) => sign * (v! - value) > 0).length;
  const small = stat === 'kills' || stat === 'deaths' || stat === 'assists';
  const near = Math.max(average * 0.1, small ? 1 : 0);
  const lead = sign * (value - average);
  const tone: Tone = Math.abs(lead) <= near ? 'even' : lead > 0 ? 'good' : 'bad';
  return { value, average, place, tone };
}

/** Pushes labels apart without changing their order. */
export function spread(xs: number[], gap: number, min: number, max: number) {
  const out = xs.map((x) => Math.max(min, Math.min(max, x)));
  for (let i = 1; i < out.length; i++) out[i] = Math.max(out[i]!, out[i - 1]! + gap);
  if (out.length && out.at(-1)! > max) {
    out[out.length - 1] = max;
    for (let i = out.length - 2; i >= 0; i--) out[i] = Math.min(out[i]!, out[i + 1]! - gap);
  }
  return out;
}
