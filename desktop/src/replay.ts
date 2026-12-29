import type { Score } from './review.ts';

export type Replay = {
  match: number;
  ticks: number;
  hz: number;
  heroes: [number, number][];
  deaths: number[];
  deathCounts: number[];
  build: number;
};

/** Recording ticks between which the match clock stood still. */
export type Pause = [start: number, end: number];

export type Point = { x: number; y: number };
type Sample = Point & { z: number; tick: number; entity: number };
type Building = { tick: number; hp: number; max: number; lane: number; phase: number; hit: number };
export type Marker = [
  kind: string,
  id: number,
  x: number,
  y: number,
  team: number,
  hp: number,
  max: number,
  carrier: number,
];
type Tally = [number, number, number, number, number, number, number, number];
const markerKinds = new Set(['wave', 'camp', 'power', 'urn', 'rejuv', 'boss']);
export type Landmark = Point & { id: number; kind: string; team: number; end: number; changes: Building[] };
export type Trade = { id: number; removed: boolean };
/** Killer zero is anything but a player. */
export type Kill = { killer: number; helpers: number[]; ability: number };
export type Moment = { tick: number; slot: number; site?: Landmark; trade?: Trade; urn?: 'carry' | 'delivery'; kill?: Kill };
export type Vital = {
  tick: number;
  hp: number;
  max: number;
  cash: number;
  worth: number;
  level: number;
  ult: number;
};
export type Track = {
  slot: number;
  team: number;
  hero: number;
  name?: string;
  vitals: Vital[];
  trades: (Trade & { tick: number })[];
  samples: Sample[];
  life: { tick: number; alive: boolean }[];
  scores: ({ tick: number } & Score)[];
};

export function clock(seconds: number) {
  return Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');
}

/** Match time, in ticks, at a recording tick. */
export function matchTick(pauses: Pause[], tick: number) {
  let paused = 0;
  for (const [start, end] of pauses) if (tick > start) paused += Math.min(tick, end) - start;
  return tick - paused;
}

/** Move by an amount of match time, so a pause is never replayed or counted. */
export function shift(pauses: Pause[], tick: number, delta: number, ticks = Infinity) {
  let target = Math.max(0, matchTick(pauses, tick) + delta);
  for (const [start, end] of pauses) if (target >= start) target += end - start;
  return Math.min(ticks, target);
}

export function parseFrames(text: string, game: Replay) {
  const tracks: Track[] = game.heroes.map(([slot, hero]) => ({
    hero,
    vitals: [],
    trades: [],
    slot,
    team: slot <= 6 ? 2 : 3,
    samples: [],
    life: [],
    scores: [],
  }));
  let activeAccount = 0;
  const localPlayers = new Set<number>();
  let recordedAccount = 0;
  const world = new Map<number, Marker[]>();
  const sites = new Map<number, Landmark>();
  const routes = new Map<number, Landmark[]>();
  const events: Moment[] = [];
  const transfers: Moment[] = [];
  const kills = new Map<string, Kill>();
  const locations: (Point & { kind: string })[] = [];
  const pauses: Pause[] = [];
  const camps = new Map<string, Point & { kind: string }>();
  const invalid = new Error('frames');
  for (const line of text.split('\n')) {
    if (!line) continue;
    const row = JSON.parse(line);
    const [kind, a, b, c, x, y, z, level, ult] = row;
    if (![a, b].every(Number.isSafeInteger) || a < 0) throw invalid;
    if (
      [
        'xyz',
        'life',
        'death',
        'down',
        'vital',
        'buy',
        'remove',
        'mid',
        'neutral',
        'pickup',
        'building',
        'world',
        'kill',
        'score',
      ].includes(kind) &&
      a > game.ticks
    )
      throw invalid;
    if (kind === 'activeAccount') {
      activeAccount = b > 0 && b <= 0xffffffff ? b : 0;
    } else if (kind === 'localPlayer') {
      if (tracks[b - 1] && Number.isInteger(c) && c > 0 && c <= 0xffffffff) {
        localPlayers.add(b);
        recordedAccount = c;
      }
    } else if (kind === 'pause') {
      if (b <= a || b > game.ticks || a < (pauses.at(-1)?.[1] ?? 0)) throw invalid;
      pauses.push([a, b]);
    } else if (kind === 'name') {
      const track = tracks[b - 1];
      if (
        !track ||
        !Array.isArray(c) ||
        c.length > 64 ||
        !c.every((v) => Number.isInteger(v) && v >= 0 && v <= 0x10ffff)
      )
        throw invalid;
      track.name = String.fromCodePoint(...c)
        .replace(/[\p{Cc}\p{Cf}]/gu, '')
        .trim();
    } else if (kind === 'world') {
      if (
        b !== 32 ||
        a % 32 ||
        world.has(a) ||
        !Array.isArray(c) ||
        c.some(
          (row) =>
            !Array.isArray(row) ||
            row.length !== 8 ||
            row[7] < 0 ||
            row[7] > tracks.length ||
            !markerKinds.has(row[0]) ||
            !row.every((n, i) => i === 0 || Number.isSafeInteger(n)),
        )
      )
        throw invalid;
      world.set(a, c);
    } else if (kind === 'building') {
      const site = sites.get(b);
      const prev = site?.changes.at(-1);
      if (!site || ![c, x, y, z].every(Number.isSafeInteger) || x <= 0 || (prev && prev.tick >= a))
        throw invalid;
      site.changes.push({
        tick: a,
        hp: c,
        max: x,
        lane: y,
        phase: z,
        hit: prev && c < prev.hp ? a : (prev?.hit ?? -Infinity),
      });
    } else if (kind === 'vital') {
      const player = tracks[b - 1];
      if (
        !player ||
        ![c, x, y, z, level, ult].every(Number.isSafeInteger) ||
        x <= 0 ||
        a <= (player.vitals.at(-1)?.tick ?? -1)
      )
        throw invalid;
      player.vitals.push({ tick: a, hp: c, max: x, cash: y, worth: z, level, ult });
    } else if (kind === 'buy' || kind === 'remove') {
      const player = tracks[b - 1];
      if (!player || !Number.isSafeInteger(c) || c <= 0 || a < (player.trades.at(-1)?.tick ?? -1))
        throw invalid;
      const trade = { id: c, removed: kind === 'remove' };
      player.trades.push({ tick: a, ...trade });
      transfers.push({ tick: a, slot: b, trade });
    } else if (kind === 'neutral' || kind === 'mid' || kind === 'pickup') {
      if (![c, x].every(Number.isFinite)) throw invalid;
      const pt = { kind, x: c, y: x };
      // Thin out nearby first sightings so a cluster of NPCs doesn't cover the map.
      if (kind === 'neutral') {
        const key = Math.round(c / 600) + ',' + Math.round(x / 600);
        if (!camps.has(key)) camps.set(key, pt);
      } else locations.push(pt);
    } else if (kind === 'kill') {
      const slots = [b, ...(Array.isArray(x) ? x : [0])];
      if (!Number.isSafeInteger(y) || !Number.isInteger(c) || c < 0 || c > tracks.length || slots.some((s) => !tracks[s - 1]))
        throw invalid;
      kills.set(a + ':' + b, { killer: c, helpers: x, ability: y });
    } else if (kind === 'score') {
      const player = tracks[b - 1];
      const values: number[] = row.slice(3);
      if (!player || values.length !== 8 || !values.every((n) => Number.isSafeInteger(n) && n >= 0)) throw invalid;
      const [kills, deaths, assists, lastHits, denies, damage, healing, objective] = values as Tally;
      player.scores.push({ tick: a, kills, deaths, assists, lastHits, denies, damage, healing, objective });
    } else if (kind === 'death') {
      if (b < 0 || b > 12) throw invalid;
      events.push({ tick: a, slot: b });
    } else if (kind === 'down') {
      const site = sites.get(b);
      if (!site) throw invalid;
      site.end = a;
      events.push({ tick: a, slot: 0, site });
    } else if (kind === 'life' || kind === 'xyz') {
      const player = tracks[b - 1];
      if (!player) throw invalid;
      if (kind === 'life') {
        if (typeof x !== 'boolean') throw invalid;
        player.team = c;
        player.life.push({ tick: a, alive: x });
      } else {
        if (![x, y, z].every(Number.isFinite) || a <= (player.samples.at(-1)?.tick ?? -1)) throw invalid;
        player.samples.push({ tick: a, entity: c, x, y, z });
      }
    } else {
      if (
        !['zip', 'guardian', 'walker', 'base', 'patron', 'shop', 'shrine'].includes(kind) ||
        ![x, y].every(Number.isFinite)
      )
        throw invalid;
      const site: Landmark = { changes: [], kind, id: a, team: b, x, y, end: Infinity };
      if (kind === 'zip') {
        if (!routes.has(c)) routes.set(c, []);
        routes.get(c)!.push(site);
      } else sites.set(a, site);
    }
  }
  if (tracks.some((t) => !t.samples.length)) throw invalid;
  for (const lane of routes.values()) lane.sort((a, b) => a.id - b.id);
  for (const e of events) {
    const kill = e.site ? undefined : kills.get(e.tick + ':' + e.slot);
    if (kill) e.kill = kill;
  }
  events.sort((a, b) => a.tick - b.tick);
  locations.push(...camps.values());
  const economy: { tick: number; delta: number }[] = [];
  if (tracks.every((t) => t.vitals.length)) {
    for (let tick = 16; tick <= game.ticks; tick += game.hz * 5) {
      const delta = advantage(tracks, tick);
      if (delta != null) economy.push({ tick, delta });
    }
  }
  return {
    tracks,
    activeAccount,
    localSlot: activeAccount && recordedAccount === activeAccount && localPlayers.size === 1
      ? [...localPlayers][0]! : null,
    events,
    transfers,
    world,
    pauses,
    urns: urnEvents(world),
    locations,
    economy,
    routes: [...routes.values()],
    sites: [...sites.values()],
  };
}

export type Scene = ReturnType<typeof parseFrames>;

export function indexAt(rows: { tick: number }[], tick: number) {
  let lo = 0,
    hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (rows[mid]!.tick <= tick) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

// Explicitly selected events can share their tick with another death or objective.
export function adjacentEvents(events: Moment[], tick: number, selected?: Moment) {
  const cursor = selected?.tick === tick ? events.indexOf(selected) : -1;
  const before = cursor >= 0 ? cursor - 1 : indexAt(events, Math.ceil(tick) - 1);
  const after = cursor >= 0 ? cursor + 1 : indexAt(events, tick) + 1;
  return { previous: events[before], next: events[after] };
}

export function position(track: Track, tick: number) {
  const i = indexAt(track.samples, tick);
  const a = track.samples[i],
    b = track.samples[i + 1];
  if (!a || tick - a.tick > 16) return null;
  const state = track.life[indexAt(track.life, tick)];
  const alive = state?.alive ?? true;
  // Don't animate across missing samples, a respawn or a teleport.
  const smooth =
    b && alive && b.tick - a.tick === 16 && a.entity === b.entity &&
    indexAt(track.life, a.tick) === indexAt(track.life, b.tick) &&
    Math.hypot(b.x - a.x, b.y - a.y) < 1100;
  const f = smooth ? (tick - a.tick) / 16 : 0;
  return { x: a.x + ((b?.x ?? a.x) - a.x) * f, y: a.y + ((b?.y ?? a.y) - a.y) * f, alive };
}

export function reviewStart(tick: number, hz: number, pauses: Pause[] = []) {
  return shift(pauses, tick, -8 * hz);
}

export function vitalsAt(track: Track, tick: number) {
  const v = track.vitals[indexAt(track.vitals, tick)];
  return v && tick - v.tick < 16 ? v : undefined;
}

export function inventoryAt(track: Track, tick: number) {
  const owned: number[] = [];
  for (const change of track.trades) {
    if (change.tick > tick) break;
    if (!change.removed) owned.push(change.id);
    else {
      const i = owned.indexOf(change.id);
      if (i >= 0) owned.splice(i, 1);
    }
  }
  return owned;
}

export function advantage(tracks: Track[], tick: number) {
  let delta = 0;
  for (const t of tracks) {
    const v = vitalsAt(t, tick);
    if (!v || (t.team !== 2 && t.team !== 3)) return null;
    delta += t.team === 2 ? v.worth : -v.worth;
  }
  return delta;
}

export function worldAt(scene: Scene, tick: number) {
  return scene.world.get(Math.floor(tick / 32) * 32);
}
export function buildingAt(site: Landmark, tick: number) {
  return site.changes[indexAt(site.changes, tick)];
}

// A disappearance alone can also be a drop, timeout or missing sample.
function urnEvents(world: Map<number, Marker[]>) {
  const result: Moment[] = [];
  let last: Marker | undefined;
  let start: Point | undefined;
  let previous = -1;
  for (const [tick, rows] of world) {
    const urn = rows.find((r) => r[0] === 'urn');
    if (tick - previous !== 32) {
      last = undefined;
      start = undefined;
    }
    if (urn) {
      if (!last && !urn[7]) start = { x: urn[2], y: urn[3] };
      if (urn[7] && urn[7] !== last?.[7]) result.push({ tick, slot: urn[7], urn: 'carry' });
    } else {
      if (
        last?.[7] &&
        start &&
        Math.abs(start.x) > 5000 &&
        Math.hypot(last[2] + start.x, last[3] + start.y) < 650
      ) {
        result.push({ tick, slot: last[7], urn: 'delivery' });
      }
      start = undefined;
    }
    last = urn;
    previous = tick;
  }
  return result;
}
