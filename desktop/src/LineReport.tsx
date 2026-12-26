import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { getLocale } from '../../web/src/i18n/locale';
import { replays as msg } from '../../web/src/i18n/replays';
import { imageFor } from './MatchPanel';
import { clock, matchTick, type Moment, type Replay, type Scene } from './replay';
import { matchEnd, type Line } from './review';
import { duels, soulsCurve, soulsPlace, spread, standing, valueOf, type Stat } from './line-report';
import { color } from './WorldMap';
import './report.css';

const num = (n: number) => Math.round(n).toLocaleString(getLocale());
const signed = (n: number) => Math.round(n).toLocaleString(getLocale(), { signDisplay: 'exceptZero' });

function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const measure = () => setWidth(node.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

function Portrait({ hero }: { hero: number }) {
  const image = imageFor('hero', hero);
  return image ? <img src={image} alt="" /> : null;
}

function Curve({
  curve,
  deaths,
  died,
  choose,
  killer,
}: {
  curve: ReturnType<typeof soulsCurve>;
  deaths: { moment: Moment; seconds: number }[];
  /** Deaths on the scoreboard, which can exist without the moments. */
  died: number;
  choose: (moment: Moment) => void;
  killer: (moment: Moment) => { hero: number; text: string };
}) {
  const [ref, width] = useWidth();
  const { points, total } = curve;
  const top = Math.max(0, ...points.map((p) => p.delta));
  const low = Math.min(0, ...points.map((p) => p.delta));
  const span = top - low || 1;
  const x = (seconds: number) => (seconds / total) * 100;
  const y = (delta: number) => (top === low ? 50 : 5 + ((top - delta) / span) * 90);
  const zero = y(0);
  const last = points.at(-1)!;
  // A missing sample must leave a gap rather than imply continuous income.
  const segments: (typeof points)[] = [];
  for (const point of points) {
    const group = segments.at(-1);
    if (!group || point.seconds - group.at(-1)!.seconds > 10) segments.push([point]);
    else group.push(point);
  }
  const paths = segments.map((group) => {
    const line = 'M' + group.map((p) => `${x(p.seconds)} ${y(p.delta)}`).join('L');
    return { line, area: line + `L${x(group.at(-1)!.seconds)} ${zero}H${x(group[0]!.seconds)}Z` };
  });
  const pins = deaths.flatMap((death, index) => {
    const { seconds } = death;
    const group = segments.find((g) => g[0]!.seconds <= seconds && seconds <= g.at(-1)!.seconds);
    if (!group) return [];
    let best = group[0]!;
    for (const p of group) if (Math.abs(p.seconds - seconds) < Math.abs(best.seconds - seconds)) best = p;
    return [{ ...death, index, top: y(best.delta) }];
  });
  const wide = width >= deaths.length * 84;
  const gap = Math.min(wide ? 84 : 44, width / Math.max(1, deaths.length));
  const half = gap / 2;
  const xs = spread(
    deaths.map((d) => (x(d.seconds) / 100) * width),
    gap,
    half,
    width - half,
  );
  const every = total > 2700 ? 10 : 5;
  const marks = Array.from({ length: Math.floor(total / 60 / every) + 1 }, (_, i) => i * every);
  return (
    <div className="lr-curve" style={{ minWidth: deaths.length * 36 + 180 }}>
      <span className="lr-side">{msg.deaths}</span>
      <div className="lr-deaths">
        {width > 0 &&
          deaths.map(({ moment, seconds }, i) => {
            const by = killer(moment);
            return (
              <button
                key={moment.tick}
                title={by.text + ' · ' + clock(seconds)}
                aria-label={`${by.text} · ${clock(seconds)}`}
                style={{ left: xs[i], width: Math.max(24, gap - 2) }}
                onClick={() => choose(moment)}
              >
                {by.hero ? <Portrait hero={by.hero} /> : <span>×</span>}
                {wide && <span>{clock(seconds)}</span>}
              </button>
            );
          })}
        {!deaths.length && <p>{died ? msg.missingTime : msg.noDeaths}</p>}
      </div>
      <span className="lr-side lr-zero" style={{ '--zero': zero + '%' } as CSSProperties}>
        <i>{msg.average}</i>
      </span>
      <div className="lr-plot" ref={ref}>
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <clipPath id="lr-up">
            <rect y="-5" width="100" height={zero + 5} />
          </clipPath>
          <clipPath id="lr-down">
            <rect y={zero} width="100" height={105 - zero} />
          </clipPath>
          {(['up', 'down'] as const).map((part) => (
            <g key={part} className={part} clipPath={`url(#lr-${part})`}>
              {paths.map(({ area, line }, i) => (
                <g key={i}>
                  <path className="area" d={area} />
                  <path className="line" d={line} />
                </g>
              ))}
            </g>
          ))}
          <path className="zero" d={`M0 ${zero}H100`} />
          {width > 0 &&
            pins.map((d) => (
              <path
                key={d.moment.tick}
                className="pin"
                d={`M${(xs[d.index]! / width) * 100} -6L${x(d.seconds)} ${d.top}`}
              />
            ))}
        </svg>
        {pins.map((d) => (
          <button
            className="death-pin"
            title={killer(d.moment).text + ' · ' + clock(d.seconds)}
            aria-label={killer(d.moment).text + ' · ' + clock(d.seconds)}
            onClick={() => choose(d.moment)}
            key={d.moment.tick}
            style={{ left: x(d.seconds) + '%', top: d.top + '%' }}
          >
            ×
          </button>
        ))}
      </div>
      <p
        className={`lr-end ${last.delta >= 0 ? 'good' : 'bad'}`}
        style={{ '--at': y(last.delta) + '%' } as CSSProperties}
      >
        <strong>{signed(last.delta)}</strong>
        <span>{Math.round(last.delta) === 0 ? msg.even : last.delta > 0 ? msg.above : msg.below}</span>
      </p>
      <div className="lr-axis" aria-hidden="true">
        {marks.map((m) => (
          <span key={m} style={{ left: x(m * 60) + '%' }}>
            {m}
          </span>
        ))}
      </div>
      <span className="lr-unit" aria-hidden="true">
        min
      </span>
    </div>
  );
}

type MatchProps = {
  scene: Scene;
  game: Replay;
  selected: number;
  name: (slot: number) => string;
};

export function Duels({ scene, game, selected, name }: MatchProps) {
  const rows = duels(scene, game, selected);
  return (
    <section>
      <h2>{msg.duels}</h2>
      {!rows ? (
        <p>{msg.noDuels}</p>
      ) : (
        <>
          <p>{msg.duelHint}</p>
          <table className="duels">
            <thead>
              <tr>
                <th>{msg.players}</th>
                <th>{msg.wonDuels}</th>
                <th>{msg.lostDuels}</th>
                <th>{msg.difference}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ slot, won, lost }) => (
                <tr key={slot}>
                  <th scope="row">
                    <Portrait hero={scene.tracks[slot - 1]!.hero} />
                    {name(slot)}
                  </th>
                  <td>{won}</td>
                  <td>{lost}</td>
                  <td>{signed(won - lost)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}

export function LineReport({
  measured,
  scene,
  game,
  selected,
  lines,
  select,
  watch,
  name,
}: MatchProps & {
  measured: boolean;
  lines: Line[];
  select: (slot: number) => void;
  watch: (moment: Moment) => void;
}) {
  const [panel, show] = useState<Stat | 'early'>();
  const curve = useMemo(() => soulsCurve(scene, game, selected), [scene, game, selected]);
  const early = useMemo(
    () => (measured ? soulsPlace(scene, game, selected) : null),
    [scene, game, selected, measured],
  );
  const end = matchEnd(scene)?.tick ?? game.ticks;
  const deaths = scene.events
    .filter((e) => !e.site && e.slot === selected && e.tick <= end)
    .map((moment) => ({ moment, seconds: matchTick(scene.pauses, moment.tick) / game.hz }));
  const stats: Record<Stat, string> = {
    worth: 'Souls',
    kills: msg.kills,
    deaths: msg.deaths,
    assists: msg.assists,
    damage: msg.heroDamage,
    objective: msg.objectiveDamage,
    healing: msg.healing,
  };
  const rows =
    panel === 'early' ? early?.rows : panel && lines.map((l) => ({ slot: l.slot, value: valueOf(l, panel) }));
  const ranked = rows?.slice().sort((a, b) => {
    if (a.value === null || b.value === null) return Number(a.value === null) - Number(b.value === null);
    return panel === 'deaths' ? a.value - b.value : b.value - a.value;
  });
  return (
    <div className="report">
      <section className="report-chart">
        <header>
          <h2>{panel ? (panel === 'early' ? msg.early : stats[panel]) : msg.curve}</h2>
          {panel && <button onClick={() => show(undefined)}>{msg.backCurve}</button>}
        </header>
        {ranked ? (
          <ol className="ranking">
            {ranked.map(({ slot, value }) => (
              <li key={slot}>
                <button aria-pressed={slot === selected} onClick={() => select(slot)}>
                  <span>{value === null ? '—' : ranked.findIndex((r) => r.value === value) + 1}</span>
                  <Portrait hero={scene.tracks[slot - 1]!.hero} />
                  <bdi>{name(slot)}</bdi>
                  <strong style={{ color: color(scene.tracks[slot - 1]!.team) }}>
                    {value === null ? '—' : num(value)}
                  </strong>
                </button>
              </li>
            ))}
          </ol>
        ) : curve.points.length > 1 ? (
          <>
            <p>
              {msg.deltaHint} {!!deaths.length && msg.curveHint}
            </p>
            <div className="curve-scroll">
              <Curve
                curve={curve}
                deaths={deaths}
                died={lines[selected - 1]!.score?.deaths ?? 0}
                choose={watch}
                killer={(moment) => {
                  const id = moment.kill?.killer;
                  return {
                    hero: id ? (scene.tracks[id - 1]?.hero ?? 0) : 0,
                    text: !moment.kill ? msg.unknownKiller : id ? msg.killedBy + name(id) : msg.otherDeath,
                  };
                }}
              />
            </div>
          </>
        ) : (
          <p>{msg.noCurve}</p>
        )}
        {early && (
          <button
            className="early"
            aria-pressed={panel === 'early'}
            onClick={() => show(panel === 'early' ? undefined : 'early')}
          >
            <span>
              {msg.early} <strong>{num(early.rows[selected - 1]!.value)}</strong> · #{early.place}
            </span>
            {early.rival && (
              <span>
                {msg.rival} · {name(early.rival.slot)} ({signed(early.rival.gap)})
              </span>
            )}
          </button>
        )}
      </section>
      <section className="report-stats">
        <h2>{msg.stats}</h2>
        <p>{msg.compare}</p>
        <div className="stat-head">
          <span>{msg.metric}</span>
          <span>{msg.average}</span>
          <span>{msg.rank}</span>
        </div>
        {(Object.keys(stats) as Stat[]).map((stat) => {
          const s = standing(lines, selected, stat);
          const value = valueOf(lines[selected - 1]!, stat);
          return (
            <button
              key={stat}
              aria-pressed={panel === stat}
              onClick={() => show(panel === stat ? undefined : stat)}
              disabled={!lines.some((l) => valueOf(l, stat) !== null)}
            >
              <span>
                {stats[stat]}
                <strong>{value === null ? '—' : num(value)}</strong>
              </span>
              <span>
                {s && num(s.average)}
                <em className={s?.tone}>
                  {s &&
                    (s.tone === 'even'
                      ? msg.even
                      : s.tone === 'good'
                        ? stat === 'deaths'
                          ? msg.few
                          : msg.above
                        : stat === 'deaths'
                          ? msg.many
                          : msg.below)}
                </em>
              </span>
              <span>{s ? '#' + s.place : '—'}</span>
            </button>
          );
        })}
      </section>
    </div>
  );
}
