import { indexAt, matchTick, vitalsAt, type Landmark, type Pause, type Point, type Scene, type Track } from './replay.ts';

/**
 * Which deaths are worth watching again. Ported from deadlock-analytics.
 * No threshold was validated with players. Distances are in Source units, times in match seconds.
 */
const WINDOW = 10;
const NEAR = 2000;
const ALONE = 3000; // between NEAR and ALONE the replay is ambiguous
const MIN_ENEMIES = 2;
const OUTNUMBERED = 2;
const OBJECTIVE = 3000;
const BEFORE = 10;
const AFTER = 20;
const CONTESTED = 0.05;
const COVERAGE = 0.9;
const STEP = 16;
const STRUCTURES = new Set(['guardian', 'walker', 'base', 'patron', 'shrine']);

export type Verdict = 'review' | 'trade' | 'unclear';
export type Objective = {
  kind: string;
  side: 'own' | 'enemy' | 'neutral';
  distance: number;
  /** Match seconds between the death and the fall. Null when it did not fall around it. */
  fell: number | null;
  /** Share of maximum health lost before the death. Null when unknown. */
  damage: number | null;
};
export type Signal =
  'ended' | 'unknown' | 'respawned' | 'missing' | 'ambiguous' | 'alone' | 'duel' | 'outnumbered' | 'even';
export type Doubt = 'clock' | 'respawned' | 'samples' | 'cut' | 'coincidence' | 'far' | 'presence' | 'objectives';
export type DeathReview = {
  tick: number;
  slot: number;
  verdict: Verdict;
  signal: Signal;
  confidence: 'low' | 'medium' | null;
  allies: number[];
  enemies: number[];
  /** Closest an ally got during the window. Null when none was alive or observed. */
  closest: number | null;
  objectives: Objective[];
  doubts: Doubt[];
};

type Context = { scene: Scene; ticks: number; hz: number; clock: boolean; end?: number };
type Seen = { slot: number; min: number | null; coverage: number };

const recordAt = (track: Track, tick: number) => track.life[indexAt(track.life, tick)];
const isPaused = (pauses: Pause[], tick: number) => pauses.some(([a, b]) => a < tick && tick <= b);

/** The match ends when a Patron falls. The recording goes on for a while. */
export function matchEnd(scene: Scene) {
  const fallen = scene.sites.filter((s) => s.kind === 'patron' && s.end < Infinity);
  const patron = fallen.sort((a, b) => a.end - b.end)[0];
  return patron && { tick: patron.end, winner: patron.team === 2 ? 3 : 2 };
}

/** True, false, or undefined when the replay does not say. */
function aliveAt(scene: Scene, track: Track, tick: number) {
  const r = recordAt(track, tick);
  if (!r) return undefined;
  // Life has the resolution of a sample. The death event is exact.
  return r.alive && !scene.events.some((e) => !e.site && e.slot === track.slot && r.tick <= e.tick && e.tick <= tick);
}

function respawn(track: Track, tick: number) {
  let i = indexAt(track.life, tick);
  while (i >= 0 && !track.life[i]!.alive) i--;
  return track.life[i]?.tick ?? 0;
}

function damage(site: Landmark, from: number, to: number) {
  if (!site.changes.some((c) => c.tick <= from)) return null;
  let lost = 0;
  let last: Landmark['changes'][number] | undefined;
  for (const c of site.changes) {
    if (c.tick > to) break;
    // The maximum changes between Patron phases. That is not damage.
    if (c.tick > from && last && last.max === c.max && c.hp < last.hp) lost += (last.hp - c.hp) / c.max;
    last = c;
  }
  return Math.round(lost * 100) / 100;
}

function objectivesNear(ctx: Context, team: number, pos: Point, tick: number, window: number[], victim: Track) {
  const { scene, hz, end } = ctx;
  const time = (t: number) => matchTick(scene.pauses, t) / hz;
  const found: Objective[] = [];
  const known = scene.world.size > 0;
  for (const site of scene.sites) {
    if (!STRUCTURES.has(site.kind)) continue;
    const distance = Math.hypot(pos.x - site.x, pos.y - site.y);
    let fell: number | null = null;
    if (site.end < Infinity && (end === undefined || site.end <= end)) {
      const s = time(site.end) - time(tick);
      if (s >= -BEFORE && s <= AFTER) fell = s;
    }
    const lost = known ? damage(site, window[0]!, tick) : null;
    if (fell !== null || (lost && distance <= OBJECTIVE))
      found.push({ kind: site.kind, side: site.team === team ? 'own' : 'enemy', distance, fell, damage: lost });
  }
  const neutral = new Map<string, Objective & { top?: number }>();
  for (const t of window) {
    const at = samplesOf(victim).get(t);
    for (const [kind, , x, y, , hp, max] of (at && scene.world.get(t)) || []) {
      if (kind !== 'boss' && kind !== 'urn' && kind !== 'rejuv') continue;
      const distance = Math.hypot(at!.x - x, at!.y - y);
      if (distance > OBJECTIVE) continue;
      const o = neutral.get(kind) ?? { kind, side: 'neutral', distance, fell: null, damage: null };
      o.distance = Math.min(o.distance, distance);
      if (kind === 'boss' && max > 0) {
        o.top ??= hp;
        o.damage = Math.round((100 * Math.max(0, o.top - hp)) / max) / 100;
      }
      neutral.set(kind, o);
    }
  }
  return [...found, ...neutral.values()];
}

const cache = new WeakMap<Track, Map<number, Track['samples'][number]>>();
function samplesOf(track: Track) {
  let map = cache.get(track);
  if (!map) cache.set(track, (map = new Map(track.samples.map((s) => [s.tick, s]))));
  return map;
}

/** Light wear from troopers, or a Mid Boss nobody touched, is not a dispute. */
const contested = (o: Objective) =>
  (o.side === 'neutral' && o.kind !== 'boss') || o.fell !== null || (o.damage ?? 0) >= CONTESTED;

function reviewDeath(ctx: Context, tick: number, slot: number): DeathReview {
  const { scene, hz, end } = ctx;
  const time = (t: number) => matchTick(scene.pauses, t) / hz;
  const result: DeathReview = {
    tick,
    slot,
    verdict: 'unclear',
    signal: 'unknown',
    confidence: null,
    allies: [],
    enemies: [],
    closest: null,
    objectives: [],
    doubts: [],
  };
  if (end !== undefined && tick > end) return { ...result, signal: 'ended' };
  const victim = scene.tracks[slot - 1];
  if (!victim?.life.length) return result;

  // Samples before the death, without pauses or the victim's previous life.
  const back = respawn(victim, tick);
  const window: number[] = [];
  let respawned = false;
  for (let t = tick - (tick % STEP); t >= 0 && time(tick) - time(t) <= WINDOW; t -= STEP) {
    if (t < back) {
      respawned = true;
      break;
    }
    if (!isPaused(scene.pauses, t)) window.unshift(t);
  }
  const mine = samplesOf(victim);
  const pos = mine.get(window.at(-1) ?? -1);
  if (!pos) return result;

  const watch = (track: Track): Seen => {
    let seen = 0;
    let min: number | null = null;
    for (const t of window) {
      const alive = aliveAt(scene, track, t);
      const a = mine.get(t);
      const b = samplesOf(track).get(t);
      if (alive === false) seen++;
      else if (alive && a && b) {
        seen++;
        min = Math.min(min ?? Infinity, Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z));
      }
    }
    return { slot: track.slot, min, coverage: seen / window.length };
  };
  const others = scene.tracks.filter((t) => t !== victim);
  const seen = others.map(watch);
  const teamless = others.some((t) => !recordAt(t, tick));
  const group = (own: boolean) =>
    seen
      .filter((_, i) => recordAt(others[i]!, tick) && (others[i]!.team === victim.team) === own)
      .sort((a, b) => (a.min ?? Infinity) - (b.min ?? Infinity));
  const allies = group(true);
  const enemies = group(false);
  const near = (list: Seen[]) => list.filter((s) => s.min !== null && Math.round(s.min) <= NEAR).map((s) => s.slot);
  const gaps = (list: Seen[]) => teamless || list.some((s) => s.coverage < COVERAGE);
  result.allies = near(allies);
  result.enemies = near(enemies);
  result.closest = allies[0]?.min ?? null;
  result.objectives = objectivesNear(ctx, victim.team, pos, tick, window, victim);

  const together = result.allies.length;
  const against = result.enemies.length;
  let notable = false;
  if (respawned) result.signal = 'respawned';
  else if (gaps(allies) && !together) result.signal = 'missing';
  else if (!together) {
    if (result.closest !== null && Math.round(result.closest) <= ALONE) result.signal = 'ambiguous';
    else {
      notable = against >= MIN_ENEMIES;
      result.signal = notable ? 'alone' : 'duel';
    }
  } else {
    notable = !gaps(allies) && against - (1 + together) >= OUTNUMBERED;
    result.signal = notable ? 'outnumbered' : 'even';
  }

  if (!ctx.clock) result.doubts.push('clock');
  if (respawned) result.doubts.push('respawned');
  if (gaps(allies) || gaps(enemies)) result.doubts.push('samples');
  if (end === undefined && time(ctx.ticks) - time(tick) < AFTER) result.doubts.push('cut');

  const decide = (verdict: Verdict, ...doubts: Doubt[]): DeathReview => {
    result.doubts.push(...doubts);
    // What the player could see is always unknown, so confidence never starts at high.
    const confidence = verdict === 'unclear' ? null : result.doubts.length ? 'low' : 'medium';
    return { ...result, verdict, confidence };
  };
  const close = result.objectives.filter((o) => Math.round(o.distance) <= OBJECTIVE);
  // A structure that fell after the death must already have been losing health before it.
  if (close.some((o) => o.side === 'enemy' && o.fell !== null && (o.fell <= 0 || (o.damage !== null && o.damage > 0))))
    return decide('trade', 'coincidence');
  if (close.some(contested) || !notable) return decide('unclear');
  const expected = window.filter((t) => t % 32 === 0);
  const watched = expected.filter((t) => scene.world.has(t)).length;
  if (!expected.length || watched / expected.length < COVERAGE) return decide('unclear', 'objectives');
  const far = result.objectives.some((o) => Math.round(o.distance) > OBJECTIVE && o.side === 'enemy');
  return decide('review', ...(far ? (['far'] as const) : []), ...(result.signal === 'outnumbered' ? (['presence'] as const) : []));
}

/** `clock` tells whether the reader recorded the pauses, even when there were none. */
export function reviewDeaths(scene: Scene, game: { ticks: number; hz: number }, clock: boolean) {
  const end = matchEnd(scene)?.tick;
  const ctx = { scene, ticks: game.ticks, hz: game.hz, clock, ...(end !== undefined && { end }) };
  return scene.events.filter((e) => !e.site).map((e) => reviewDeath(ctx, e.tick, e.slot));
}

const structure: Record<string, string> = {
  guardian: 'Guardião',
  walker: 'Walker',
  base: 'Guardião da base',
  patron: 'Patrono',
  shrine: 'Santuário',
  boss: 'Mid Boss',
  urn: 'Urna',
  rejuv: 'Rejuvenescedor',
};
const doubtText: Record<Doubt, string> = {
  clock: 'O leitor antigo não registrou as pausas. O trecho avaliado pode estar errado.',
  respawned: 'A volta à vida foi há menos de 10 s.',
  samples: 'Faltam posições de parte dos jogadores.',
  cut: 'A gravação termina logo depois da morte.',
  coincidence: 'Tempo e lugar próximos não provam que foi uma troca.',
  far: 'Um objetivo inimigo caiu longe dali. A morte pode ter aberto espaço para ele.',
  presence: 'Estar por perto não prova que todos participaram da luta.',
  objectives: 'Sem dados de objetivos, não dá para descartar uma disputa.',
};
const list = new Intl.ListFormat('pt-BR');

export function describe(r: DeathReview, name: (slot: number) => string) {
  const enemies = r.enemies.length;
  const who = enemies ? ` (${list.format(r.enemies.map(name))})` : '';
  const foes = enemies === 1 ? '1 inimigo' : `${enemies} inimigos`;
  const reason: Record<Signal, string> = {
    ended: 'A partida já tinha acabado.',
    unknown: 'O replay não informa a posição ou a equipe.',
    respawned: 'Tinha acabado de voltar à vida. Há pouco trecho para avaliar.',
    missing: 'Faltam posições de aliados neste trecho.',
    ambiguous: `Aliado a meia distância, com ${foes} por perto${who}.`,
    alone:
      r.closest === null
        ? `Nenhum aliado vivo no mapa, com ${foes} por perto${who}.`
        : `Sem aliado por perto nos 10 s antes, com ${foes}${who}.`,
    duel: enemies ? `Sem aliado por perto, contra ${foes}${who}. Pode ser um duelo comum.` : 'Ninguém por perto.',
    outnumbered: `${r.allies.length + 1} contra ${enemies} por perto.`,
    even: `${r.allies.length + 1} contra ${enemies} por perto, sem desvantagem clara.`,
  };
  const near = r.objectives
    .filter((o) => Math.round(o.distance) <= OBJECTIVE && contested(o))
    .map((o) => {
      const side = o.side === 'own' ? ' da própria equipe' : o.side === 'enemy' ? ' inimigo' : '';
      const seconds = Math.round(Math.abs(o.fell ?? 0));
      const fell =
        o.fell === null
          ? ''
          : seconds < 1
            ? ' caiu junto com a morte'
            : ` caiu ${seconds} s ${o.fell < 0 ? 'antes' : 'depois'}`;
      const lost = !fell && o.damage ? ` perdeu ${Math.round(o.damage * 100)}% da vida` : '';
      return structure[o.kind] + side + (fell || lost || ' por perto') + '.';
    });
  return { reason: reason[r.signal], objectives: near, doubts: r.doubts.map((d) => doubtText[d]) };
}

export type Line = {
  slot: number;
  team: number;
  hero: number;
  worth: number | null;
  perMinute: number | null;
  dead: number;
  /** Null when the reader or the patch did not record the scoreboard. */
  score: Score | null;
};
export type Score = {
  kills: number;
  deaths: number;
  assists: number;
  lastHits: number;
  denies: number;
  damage: number;
  healing: number;
  objective: number;
};

/** The reader samples the scoreboard at this interval, so the sample that has the final blow may come after it. */
const SCORE_STEP = 320;

/** Scoreboard at the end of the match, not of the recording. */
export function scoreboard(scene: Scene, game: { ticks: number; hz: number }): Line[] {
  const end = matchEnd(scene)?.tick ?? game.ticks;
  const minutes = matchTick(scene.pauses, end) / game.hz / 60;
  return scene.tracks.map((track) => {
    // The very last tick may have no sample.
    const worth = (vitalsAt(track, end) ?? vitalsAt(track, end - STEP))?.worth ?? null;
    let dead = 0;
    track.life.forEach((r, i) => {
      const until = Math.min(end, track.life[i + 1]?.tick ?? end);
      if (!r.alive && r.tick < until) dead += matchTick(scene.pauses, until) - matchTick(scene.pauses, r.tick);
    });
    return {
      slot: track.slot,
      team: track.team,
      hero: track.hero,
      worth,
      perMinute: worth !== null && minutes > 0 ? Math.round(worth / minutes) : null,
      dead: dead / game.hz,
      score: track.scores.filter((s) => s.tick < end + SCORE_STEP).at(-1) ?? null,
    };
  });
}
