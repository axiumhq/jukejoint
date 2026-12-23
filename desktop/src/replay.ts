export type Replay = {
  match: number;
  ticks: number;
  hz: number;
  heroes: [number, number][];
  deaths: number[];
  deathCounts: number[];
  build: number;
};

export type Point = { x: number; y: number };
type Sample = Point & { tick: number; entity: number };
export type Landmark = Point & { id: number; kind: string; team: number; end: number };
export type Trade = { id: number; removed: boolean };
export type Moment = { tick: number; slot: number; site?: Landmark; trade?: Trade };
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
  vitals: Vital[];
  trades: (Trade & { tick: number })[];
  samples: Sample[];
  life: { tick: number; alive: boolean }[];
};

export function clock(seconds: number) {
  return Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');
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
  }));
  const sites = new Map<number, Landmark>();
  const routes = new Map<number, Landmark[]>();
  const events: Moment[] = [];
  const transfers: Moment[] = [];
  const locations: (Point & { kind: string })[] = [];
  const camps = new Map<string, Point & { kind: string }>();
  const invalid = new Error('Dados de reprodução inválidos. Importe o arquivo novamente.');
  for (const line of text.split('\n')) {
    if (!line) continue;
    const [kind, a, b, c, x, y, z, level, ult] = JSON.parse(line);
    if (![a, b].every(Number.isSafeInteger) || a < 0) throw invalid;
    if (
      ['xyz', 'life', 'death', 'down', 'vital', 'buy', 'remove', 'mid', 'neutral', 'pickup'].includes(kind) &&
      a > game.ticks
    )
      throw invalid;
    if (kind === 'vital') {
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
        player.samples.push({ tick: a, entity: c, x, y });
      }
    } else {
      if (
        !['zip', 'guardian', 'walker', 'base', 'patron', 'shop'].includes(kind) ||
        ![x, y].every(Number.isFinite)
      )
        throw invalid;
      const site = { kind, id: a, team: b, x, y, end: Infinity };
      if (kind === 'zip') {
        if (!routes.has(c)) routes.set(c, []);
        routes.get(c)!.push(site);
      } else sites.set(a, site);
    }
  }
  if (tracks.some((t) => !t.samples.length)) throw invalid;
  for (const lane of routes.values()) lane.sort((a, b) => a.id - b.id);
  events.sort((a, b) => a.tick - b.tick);
  locations.push(...camps.values());
  const economy: { tick: number; delta: number }[] = [];
  if (tracks.every((t) => t.vitals.length)) {
    for (let tick = 16; tick <= game.ticks; tick += game.hz * 5) {
      const delta = advantage(tracks, tick);
      if (delta != null) economy.push({ tick, delta });
    }
  }
  return { tracks, events, transfers, locations, economy, routes: [...routes.values()], sites: [...sites.values()] };
}

export type Scene = ReturnType<typeof parseFrames>;

function indexAt(rows: { tick: number }[], tick: number) {
  let lo = 0,
    hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (rows[mid]!.tick <= tick) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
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
    b && alive && b.tick - a.tick === 16 && a.entity === b.entity && Math.hypot(b.x - a.x, b.y - a.y) < 1100;
  const f = smooth ? (tick - a.tick) / 16 : 0;
  return { x: a.x + ((b?.x ?? a.x) - a.x) * f, y: a.y + ((b?.y ?? a.y) - a.y) * f, alive };
}

export function reviewStart(tick: number, hz: number) {
  return Math.max(0, tick - 8 * hz);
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
