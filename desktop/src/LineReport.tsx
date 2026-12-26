import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { heroes } from './heroes';
import { imageFor } from './MatchPanel';
import { rememberMe, savedMe } from './me';
import { clock, matchTick, type Moment, type Replay, type Scene } from './replay';
import { describe, matchEnd, reviewDeaths, scoreboard } from './review';
import { duels, soulsCurve, soulsPlace, spread, standing, valueOf, type Stat, type Tone } from './line-report';
import { side } from './WorldMap';

const format = new Intl.NumberFormat('pt-BR');
const num = (n: number) => format.format(Math.round(n));
const thousands = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const short = (n: number) => (Math.abs(n) >= 1000 ? thousands.format(n / 1000) + ' mil' : num(n));
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const stats: [stat: Stat, label: string][] = [
  ['worth', 'Souls'],
  ['kills', 'Abates'],
  ['deaths', 'Mortes'],
  ['assists', 'Assistências'],
  ['damage', 'Dano em heróis'],
  ['objective', 'Dano em objetivos'],
  ['healing', 'Cura'],
];
const words: Record<Tone, string> = { good: 'Acima', even: 'Na média', bad: 'Abaixo' };
const deathWords: Record<Tone, string> = { good: 'Poucas', even: 'Na média', bad: 'Muitas' };
type Panel = 'curve' | 'duels' | 'early' | Stat;

/** Dominant colour of the portrait, so each hero tints the page without a hand-made table. */
function useHeroColor(hero: number) {
  const [tint, setTint] = useState<string>();
  useEffect(() => {
    setTint(undefined);
    const src = imageFor('hero', hero);
    if (!src) return;
    let active = true;
    const image = new Image();
    image.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 24;
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (!active || !context) return;
      context.drawImage(image, 0, 0, 24, 24);
      const { data } = context.getImageData(0, 0, 24, 24);
      const sum = [0, 0, 0, 0];
      for (let i = 0; i < data.length; i += 4) {
        const [r, g, b, a] = [data[i]!, data[i + 1]!, data[i + 2]!, data[i + 3]!];
        const weight = (a / 255) * (Math.max(r, g, b) - Math.min(r, g, b)) ** 2;
        [r, g, b, 1].forEach((v, k) => (sum[k]! += v * weight));
      }
      if (sum[3]) setTint(`rgb(${sum.slice(0, 3).map((v) => Math.round(v / sum[3]!)).join(' ')})`);
    };
    image.src = src;
    return () => {
      active = false;
    };
  }, [hero]);
  return tint;
}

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
  chosen,
  choose,
  killer,
}: {
  curve: ReturnType<typeof soulsCurve>;
  deaths: { moment: Moment; seconds: number }[];
  /** Deaths on the scoreboard, which can exist without the moments. */
  died: number;
  chosen: Moment | undefined;
  choose: (moment: Moment) => void;
  killer: (moment: Moment) => { hero: number; text: string };
}) {
  const [ref, width] = useWidth();
  const { points, total } = curve;
  const top = Math.max(0, ...points.map((p) => p.delta));
  const low = Math.min(0, ...points.map((p) => p.delta));
  const span = top - low || 1;
  const x = (seconds: number) => (seconds / total) * 100;
  const y = (delta: number) => ((top - delta) / span) * 100;
  const zero = y(0);
  const line = points.map((p) => `${x(p.seconds).toFixed(2)} ${y(p.delta).toFixed(2)}`).join('L');
  const last = points.at(-1)!;
  const area = `M${x(points[0]!.seconds).toFixed(2)} ${zero}L${line}L${x(last.seconds).toFixed(2)} ${zero}Z`;
  const at = (seconds: number) => {
    let best = points[0]!;
    for (const p of points) if (Math.abs(p.seconds - seconds) < Math.abs(best.seconds - seconds)) best = p;
    return best.delta;
  };
  const wide = width >= deaths.length * 84;
  const gap = Math.min(wide ? 84 : 44, width / Math.max(1, deaths.length));
  const half = wide ? 38 : 20;
  const xs = spread(deaths.map((d) => (x(d.seconds) / 100) * width), gap, half, width - half);
  const every = total > 2700 ? 10 : 5;
  const marks = Array.from({ length: Math.floor(total / 60 / every) + 1 }, (_, i) => i * every);
  return (
    <div className="lr-curve">
      <span className="lr-side">Mortes</span>
      <div className="lr-deaths">
        {width > 0 &&
          deaths.map(({ moment, seconds }, i) => {
            const by = killer(moment);
            return (
              <button
                key={moment.tick}
                aria-pressed={chosen === moment}
                aria-label={`${by.text}, aos ${clock(seconds)}`}
                style={{ left: xs[i], width: Math.max(24, gap - 2) }}
                onClick={() => choose(moment)}
              >
                <Portrait hero={by.hero} />
                {wide && <span>{clock(seconds)}</span>}
              </button>
            );
          })}
        {!deaths.length && <p>{died ? 'O replay não informa quando.' : 'Nenhuma morte nesta partida.'}</p>}
      </div>
      <span className="lr-side lr-zero" style={{ '--zero': zero + '%' } as CSSProperties}>
        <i>Média</i>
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
              <path className="area" d={area} />
              <path className="line" d={'M' + line} />
            </g>
          ))}
          <path className="zero" d={`M0 ${zero}H100`} />
          {width > 0 &&
            deaths.map((d, i) => (
              <path
                key={d.moment.tick}
                className={chosen === d.moment ? 'pin on' : 'pin'}
                d={`M${(xs[i]! / width) * 100} -6L${x(d.seconds)} ${y(at(d.seconds))}`}
              />
            ))}
        </svg>
        {deaths.map((d) => (
          <b key={d.moment.tick} style={{ left: x(d.seconds) + '%', top: y(at(d.seconds)) + '%' }}>
            ×
          </b>
        ))}
      </div>
      <p className={`lr-end ${last.delta >= 0 ? 'good' : 'bad'}`} style={{ '--at': y(last.delta) + '%' } as CSSProperties}>
        <strong>{(last.delta >= 0 ? '+' : '−') + short(Math.abs(last.delta))}</strong>
        <span>{last.delta >= 0 ? 'acima' : 'abaixo'}</span>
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

/** The twelve players ordered by a number. Height follows the value, and the number is always written. */
function Ranking({
  rows,
  selected,
  select,
  lowest,
}: {
  rows: { slot: number; hero: number; value: number }[];
  selected: number;
  select: (slot: number) => void;
  lowest?: boolean;
}) {
  const sorted = [...rows].sort((a, b) => (lowest ? a.value - b.value : b.value - a.value));
  const max = Math.max(...rows.map((r) => r.value));
  const min = Math.min(...rows.map((r) => r.value));
  return (
    <ol className="lr-twelve">
      {sorted.map((r) => (
        <li key={r.slot} style={{ '--fall': max === min ? 0.5 : (max - r.value) / (max - min) } as CSSProperties}>
          <button aria-pressed={r.slot === selected} onClick={() => select(r.slot)}>
            <strong>{num(r.value)}</strong>
            <Portrait hero={r.hero} />
            <span>{heroes[r.hero] ?? '#' + r.hero}</span>
          </button>
        </li>
      ))}
    </ol>
  );
}

function Duels({ rows, hero }: { rows: NonNullable<ReturnType<typeof duels>>; hero: (slot: number) => number }) {
  const result = (d: number) => (d > 0 ? 'good' : d < 0 ? 'bad' : 'even');
  return (
    <div className="lr-duels">
      <table>
        <thead>
          <tr>
            <td />
            {rows.map((r) => (
              <th key={r.slot} scope="col">
                <Portrait hero={hero(r.slot)} />
                <span>{heroes[hero(r.slot)] ?? '#' + hero(r.slot)}</span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          <tr>
            <th scope="row">Matou</th>
            {rows.map((r) => (
              <td key={r.slot}>{r.won}</td>
            ))}
          </tr>
          <tr>
            <th scope="row">Morreu para</th>
            {rows.map((r) => (
              <td key={r.slot}>{r.lost}</td>
            ))}
          </tr>
          <tr className="lr-result">
            <th scope="row">Resultado</th>
            {rows.map((r) => (
              <td key={r.slot} className={result(r.won - r.lost)}>
                {{ good: 'Melhor', bad: 'Pior', even: 'Igual' }[result(r.won - r.lost)]}
              </td>
            ))}
          </tr>
        </tbody>
      </table>
    </div>
  );
}

export function LineReport({
  scene,
  game,
  measured,
  selected: savedSlot,
  onSelect,
  chosen,
  onChoose,
  watch,
}: {
  scene: Scene;
  game: Replay;
  /** Whether the reader recorded the match clock. */
  measured: boolean;
  selected: number | undefined;
  onSelect: (slot: number) => void;
  /** The death left open, kept by the parent so that it is still there after the replay. */
  chosen: Moment | undefined;
  onChoose: (moment: Moment | undefined) => void;
  watch: (moment: Moment) => void;
}) {
  const [me, setMe] = useState(savedMe);
  const [panel, setPanel] = useState<Panel>('curve');
  // Duels open from Abates or from Mortes, and that number stays marked.
  const [owner, setOwner] = useState<Stat>('kills');
  const selected = savedSlot ?? scene.tracks.find((t) => t.name && t.name === me)?.slot ?? 1;
  const track = scene.tracks[selected - 1]!;
  const tint = useHeroColor(track.hero);
  const lines = useMemo(() => scoreboard(scene, game), [scene, game]);
  const reviews = useMemo(() => reviewDeaths(scene, game, measured), [scene, game, measured]);
  const curve = useMemo(() => soulsCurve(scene, game, selected), [scene, game, selected]);
  const early = useMemo(() => soulsPlace(scene, game, selected), [scene, game, selected]);
  const versus = useMemo(() => duels(scene, game, selected), [scene, game, selected]);
  const end = matchEnd(scene);
  const last = end?.tick ?? game.ticks;
  const seconds = (tick: number) => matchTick(scene.pauses, tick) / game.hz;
  const heroOf = (slot: number) => game.heroes[slot - 1]?.[1] ?? 0;
  const name = (slot: number) => heroes[heroOf(slot)] ?? 'Herói #' + heroOf(slot);
  const isMe = !!track.name && track.name === me;
  const who = name(selected);
  const won = end && end.winner === track.team;
  const title = !end ? who : isMe ? `${won ? 'Vitória' : 'Derrota'} com ${who}` : `${who} ${won ? 'venceu' : 'perdeu'}`;
  const deaths = scene.events
    .filter((e) => !e.site && e.slot === selected && e.tick <= last)
    .map((moment) => ({ moment, seconds: seconds(moment.tick) }));
  const killer = (moment: Moment) => {
    const id = moment.kill?.killer;
    return {
      hero: id ? heroOf(id) : 0,
      text: !moment.kill ? 'Autor não registrado' : id ? `Morte para ${name(id)}` : 'Morte fora de duelo',
    };
  };
  const open = deaths.find((d) => d.moment === chosen);
  const review = open && reviews.find((r) => r.tick === open.moment.tick && r.slot === selected);
  const souls = standing(lines, selected, 'worth');
  const final = curve.points.at(-1);
  // A stat with no reading cannot stay open after changing player.
  const shown: Panel =
    (panel === 'duels' && !versus) || (panel === 'early' && !early) ? 'curve' : panel;

  function select(slot: number) {
    onSelect(slot);
    onChoose(undefined);
  }
  function show(next: Panel) {
    onChoose(undefined);
    if (next === 'kills' || next === 'deaths') setOwner(next);
    setPanel(shown === next || (shown === 'duels' && next === owner) ? 'curve' : next);
  }

  let heading: string;
  let note = '';
  if (shown === 'duels') {
    const best = versus![0]!;
    const worst = versus!.at(-1)!;
    const pick = best.won > best.lost ? best : worst.lost > worst.won ? worst : null;
    heading = pick
      ? `${pick === best ? 'Melhor' : 'Pior'} duelo contra ${name(pick.slot)}: ${plural(pick.won, 'abate', 'abates')} e ${plural(pick.lost, 'morte', 'mortes')}`
      : 'Os duelos ficaram iguais';
    note = 'Conta só quem deu o golpe final.';
  } else if (shown === 'early') {
    const gap = early!.rival?.gap ?? 0;
    heading = `${who} era ${early!.place}º em souls aos 10 minutos`;
    note = !early!.rival
      ? ''
      : gap === 0
        ? `Empate com ${name(early!.rival.slot)}, do outro time.`
        : `${num(Math.abs(gap))} ${gap > 0 ? 'na frente de' : 'atrás de'} ${name(early!.rival.slot)}, o inimigo mais próximo.`;
  } else if (shown !== 'curve') {
    const s = standing(lines, selected, shown);
    const label = stats.find(([k]) => k === shown)![1];
    heading = s ? `${label}: ${s.place}º entre os 12` : `${label} dos 12`;
    note = s ? `${who} fez ${num(s.value)}. A média da partida foi ${num(s.average)}.` : 'Falta a leitura de parte dos jogadores.';
  } else if (open && review) {
    heading = `${killer(open.moment).text}, aos ${clock(open.seconds)}`;
    const text = describe(review, name);
    note = [text.reason, ...text.objectives].join(' ');
  } else if (final) {
    heading = `${who} terminou ${short(Math.abs(final.delta))} souls ${final.delta >= 0 ? 'acima' : 'abaixo'} da média da partida`;
    note = 'A linha compara com a média dos 12 a cada momento.';
  } else {
    heading = 'Sem a curva de souls desta partida';
    note = 'Reimporte o .dem com o leitor atualizado para ver souls ao longo do tempo.';
  }

  const twelve = (stat: Stat) =>
    lines.flatMap((l) => {
      const value = valueOf(l, stat);
      return value === null ? [] : [{ slot: l.slot, hero: l.hero, value }];
    });

  return (
    <div className="line-report" style={tint ? ({ '--hero': tint } as CSSProperties) : undefined}>
      <section className="lr-top" aria-label="Resumo">
        <div className="lr-portrait">
          <Portrait hero={track.hero} />
        </div>
        <div>
          <h2>{title}</h2>
          <p>
            Equipe {side(track.team)}, partida de {measured ? '' : 'até '}
            {clock(seconds(last))}
            {!end && '. Resultado não registrado'}
          </p>
          <div className="lr-who">
            <label>
              Jogador
              <select value={selected} onChange={(e) => select(+e.target.value)}>
                {[2, 3].map((team) => (
                  <optgroup key={team} label={'Equipe ' + side(team)}>
                    {scene.tracks
                      .filter((t) => t.team === team)
                      .map((t) => (
                        <option key={t.slot} value={t.slot}>
                          {name(t.slot) + (t.name ? ` (${t.name})` : '')}
                        </option>
                      ))}
                  </optgroup>
                ))}
              </select>
            </label>
            {track.name && (
              <button
                aria-pressed={isMe}
                title="O app abre as próximas partidas neste jogador"
                onClick={() => {
                  // Keep this player on screen when the default player changes.
                  onSelect(selected);
                  setMe(rememberMe(isMe ? null : track.name!));
                }}
              >
                {isMe ? 'Este sou eu ✓' : 'Este sou eu'}
              </button>
            )}
          </div>
        </div>
        <dl>
          <div>
            <dt>Souls na partida</dt>
            <dd>{souls ? `${souls.place}º de 12` : 'Sem dado'}</dd>
          </div>
          <div>
            <dt>Aos 10 minutos</dt>
            <dd>
              {early ? (
                <button aria-pressed={shown === 'early'} onClick={() => show('early')}>
                  {early.place}º em souls
                </button>
              ) : seconds(last) < 600 ? (
                'Acabou antes'
              ) : (
                'Sem dado'
              )}
            </dd>
          </div>
        </dl>
      </section>

      <section className="lr-main" aria-label="Detalhe">
        <header>
          <div role="status">
            <h3>{heading}</h3>
            {note && <p>{note}</p>}
          </div>
          {versus && (shown === 'kills' || shown === 'deaths' || shown === 'duels') && (
            <div className="switch" role="group" aria-label="Ver">
              <button aria-pressed={shown !== 'duels'} onClick={() => setPanel(owner)}>
                Os 12
              </button>
              <button aria-pressed={shown === 'duels'} onClick={() => setPanel('duels')}>
                Contra cada inimigo
              </button>
            </div>
          )}
          {shown !== 'curve' && (
            <button className="lr-back" onClick={() => setPanel('curve')}>
              Voltar ao gráfico
            </button>
          )}
          {shown === 'curve' && open && (
            <button className="primary" onClick={() => watch(open.moment)}>
              Rever no replay
            </button>
          )}
        </header>
        {shown === 'curve' ? (
          curve.points.length > 1 && (
            <Curve
              curve={curve}
              deaths={deaths}
              died={valueOf(lines[selected - 1]!, 'deaths') ?? 0}
              chosen={open?.moment}
              choose={(m) => onChoose(m === chosen ? undefined : m)}
              killer={killer}
            />
          )
        ) : shown === 'duels' ? (
          <Duels rows={versus!} hero={heroOf} />
        ) : shown === 'early' ? (
          <Ranking rows={early!.rows.map((r) => ({ ...r, hero: heroOf(r.slot) }))} selected={selected} select={select} />
        ) : (
          <Ranking rows={twelve(shown)} selected={selected} select={select} lowest={shown === 'deaths'} />
        )}
      </section>

      <section className="lr-stats" aria-label="Números">
        {stats.map(([stat, label]) => {
          const s = standing(lines, selected, stat);
          const value = valueOf(lines[selected - 1]!, stat);
          const active = shown === stat || (shown === 'duels' && stat === owner);
          return (
            <button key={stat} aria-pressed={active} disabled={value === null} onClick={() => show(stat)} className={s?.tone}>
              <span>{label}</span>
              <strong>{value === null ? 'Sem dado' : num(value)}</strong>
              {s && <em>{(stat === 'deaths' ? deathWords : words)[s.tone]}</em>}
              {s && <small>média {num(s.average)}</small>}
              {s && (s.place === 1 && s.value > 0 ? <mark>1º da partida</mark> : <small>{s.place}º de 12</small>)}
            </button>
          );
        })}
      </section>
    </div>
  );
}
