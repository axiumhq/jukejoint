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
export type Moment = { tick: number; slot: number; site?: Landmark };
export type Track = {
  slot: number;
  team: number;
  samples: Sample[];
  life: { tick: number; alive: boolean }[];
};

export function clock(seconds: number) {
  return Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');
}

export function parseFrames(text: string, game: Replay) {
  const tracks: Track[] = game.heroes.map(([slot]) => ({
    slot,
    team: slot <= 6 ? 2 : 3,
    samples: [],
    life: [],
  }));
  const sites = new Map<number, Landmark>();
  const routes = new Map<number, Landmark[]>();
  const events: Moment[] = [];
  const invalid = new Error('Dados de reprodução inválidos. Importe o arquivo novamente.');
  for (const line of text.split('\n')) {
    if (!line) continue;
    const [kind, a, b, c, x, y, z] = JSON.parse(line);
    if (![a, b].every(Number.isSafeInteger) || a < 0) throw invalid;
    if (['xyz', 'life', 'death', 'down'].includes(kind) && a > game.ticks) throw invalid;
    if (kind === 'death') {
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
  return { tracks, events, routes: [...routes.values()], sites: [...sites.values()] };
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
