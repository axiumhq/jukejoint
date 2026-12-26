import { Structure, Units, Midtown, mapAvailable, xy, color, side, place } from './WorldMap';
import { type CSSProperties, type RefObject, memo, useRef, useEffect, useMemo, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { MatchPanel, MapReferences, RosterEntry, imageFor, itemName } from './MatchPanel';
import { TideAdvantage } from './Mare';
import { PostMatch } from './PostMatch';
import { LineReport } from './LineReport';
import { heroes } from './heroes';
import {
  clock,
  matchTick,
  shift,
  vitalsAt,
  parseFrames,
  position,
  reviewStart,
  type Scene,
  worldAt,
  type Replay,
  type Moment,
} from './replay';

const Terrain = memo(function Terrain({ scene, detail }: { scene: Scene; detail: boolean }) {
  return (
    <>
      <defs>
        <pattern id="grid" width="50" height="50" patternUnits="userSpaceOnUse">
          <path d="M 50 0 H 0 V 50" fill="none" stroke="#ffffff" strokeOpacity=".065" strokeWidth="2" />
        </pattern>
        <linearGradient id="field" x1="0" y1="0" x2="0" y2="1">
          <stop stopColor="#173534" />
          <stop offset=".46" stopColor="#1d2425" />
          <stop offset=".54" stopColor="#232423" />
          <stop offset="1" stopColor="#392d22" />
        </linearGradient>
      </defs>
      <rect className="field" width="1000" height="1000" fill="url(#field)" />
      <rect className="field" width="1000" height="1000" fill="url(#grid)" />
      <path
        className="axis"
        d="M0 500H1000 M500 0V1000"
        stroke="#ccc"
        strokeOpacity=".18"
        strokeWidth="2"
        strokeDasharray="10 8"
      />
      {[2, 3].map((team) => (
        <circle
          key={team}
          cx={team === 2 ? 445 : 555}
          cy={team === 2 ? 890 : 110}
          r="105"
          fill={color(team)}
          opacity=".07"
          stroke={color(team)}
          strokeWidth="4"
        />
      ))}
      {detail && <Midtown />}
      {scene.routes.map((lane, i) => (
        <g opacity={detail ? 0.35 : 1} key={i} strokeLinejoin="round" fill="none">
          {[40, 32, 4].map((w) => (
            <polyline
              key={w}
              className={'lane-' + w}
              points={lane.map((p) => xy(p).join(',')).join(' ')}
              stroke={w === 40 ? '#141717' : w === 32 ? '#42433e' : '#a59d88'}
              strokeWidth={w}
              strokeDasharray={w === 4 ? '9 8' : undefined}
            />
          ))}
        </g>
      ))}
      {scene.routes.length === 3 &&
        ['OESTE', 'CENTRO', 'LESTE'].map((name, i) => (
          <text
            key={name}
            className="lane-name"
            x={[67, 420, 931][i]}
            y="508"
            fontSize="16"
            fontWeight="bold"
            fill="#fff"
            opacity=".8"
            textAnchor="middle"
            stroke="#121719"
            strokeWidth="4"
            paintOrder="stroke"
          >
            {name}
          </text>
        ))}
    </>
  );
});

function MapView({
  scene,
  tick,
  focus,
  follow,
  reset,
  build,
}: {
  reset: () => void;
  build: number;
  scene: Scene;
  tick: number;
  focus: number;
  follow: (slot: number) => void;
}) {
  const players = scene.tracks.map((t) => ({ ...t, pos: position(t, tick) }));
  const center = players[focus - 1]?.pos;
  const [zoom, setZoom] = useState(focus ? 2.1 : 1);
  useEffect(() => {
    setZoom(focus ? 2.1 : 1);
    setPan(undefined);
  }, [focus]);
  const [pan, setPan] = useState<[number, number]>();
  const drag = useRef<{ x: number; y: number; cx: number; cy: number } | null>(null);
  const [detail, toggleDetail] = useState(mapAvailable && build === 10932);
  const span = 1000 / zoom;
  const [cx, cy] = pan ?? (center ? xy(center) : [500, 500]);
  const changeZoom = (n: number) => {
    const z = Math.max(1, Math.min(5, n));
    setZoom(z);
    if (z === 1) setPan(undefined);
  };
  const rows = worldAt(scene, tick);
  const origin = (v: number) => Math.max(0, Math.min(1000 - span, v - span / 2));
  const scale = span / 1000;
  const drawn: [number, number][] = [];
  return (
    <>
      <svg
        onWheel={(e) => changeZoom(zoom * (e.deltaY > 0 ? 0.8 : 1.25))}
        onPointerDown={(e) => {
          if (zoom <= 1 || e.button !== 0 || (e.target as Element).closest('.player-pin')) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { x: e.clientX, y: e.clientY, cx: origin(cx), cy: origin(cy) };
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          const box = e.currentTarget.getBoundingClientRect();
          const k = span / Math.min(box.width, box.height);
          const move = (v: number) => origin(v + span / 2) + span / 2;
          setPan([move(d.cx + (d.x - e.clientX) * k), move(d.cy + (d.y - e.clientY) * k)]);
        }}
        onLostPointerCapture={() => {
          drag.current = null;
        }}
        role="group"
        aria-label="Mapa tático da gravação"
        viewBox={`${origin(cx)} ${origin(cy)} ${span} ${span}`}
      >
        <Terrain scene={scene} detail={detail} />
        <MapReferences scene={scene} />
        {rows && <Units rows={rows} />}
        {scene.sites.map((s) => (
          <Structure key={s.id} site={s} tick={tick} />
        ))}
        {players.map((t) => {
          if (!t.pos?.alive) return null;
          const pts = [xy(t.pos)];
          for (let i = 1; i <= 12; i++) {
            const p = position(t, tick - i * 16);
            if (!p?.alive) break;
            const q = xy(p),
              prev = pts.at(-1)!;
            if (Math.hypot(q[0] - prev[0], q[1] - prev[1]) > 48) break;
            pts.push(q);
          }
          return (
            <polyline
              key={t.slot}
              points={pts.map((q) => q.join(',')).join(' ')}
              fill="none"
              stroke={color(t.team)}
              strokeWidth={scale * 6}
              opacity=".58"
            />
          );
        })}
        {players.map(({ slot, team, pos }) => {
          if (!pos) return null;
          const [x, y] = xy(pos);
          const stats = vitalsAt(scene.tracks[slot - 1]!, tick);
          let u = x,
            v = y;
          // Offset overlapping labels only. The small anchor always marks the original coordinates.
          for (let i = 1; i < 60 && drawn.some(([a, b]) => Math.hypot(u - a, v - b) < scale * 45); i++) {
            u = x + scale * Math.cos(2.4 * i) * 19 * Math.sqrt(i);
            v = y + scale * Math.sin(2.4 * i) * 19 * Math.sqrt(i);
          }
          const anchorVisible = !drawn.some(([a, b]) => Math.hypot(x - a, y - b) < scale * 23);
          drawn.push([u, v]);
          return (
            <g key={slot} className="player-pin" onClick={() => follow(slot)}>
              {anchorVisible && u !== x && (
                <>
                  <circle cx={x} cy={y} r={5 * scale} fill={color(team)} />
                  <line x1={x} y1={y} x2={u} y2={v} stroke={color(team)} strokeWidth={scale * 2} />
                </>
              )}
              <g transform={`translate(${u} ${v}) scale(${scale})`}>
                {stats && pos.alive && (
                  <g pointerEvents="none">
                    <rect x="-23" y="-34" width="46" height="8" rx="2" fill="#101312" />
                    <rect
                      x="-21"
                      y="-32"
                      width={42 * Math.min(1, Math.max(0, stats.hp / stats.max))}
                      height="4"
                      fill="#abd989"
                    />
                  </g>
                )}
                {slot === focus && <circle r="28" fill="none" stroke="white" strokeWidth="3" />}
                <circle
                  r="21"
                  fill={pos.alive ? color(team) : '#231e1b'}
                  stroke={pos.alive ? '#131516' : color(team)}
                  strokeWidth="3"
                />
                {imageFor('hero', scene.tracks[slot - 1]!.hero) && pos.alive ? (
                  <image
                    href={imageFor('hero', scene.tracks[slot - 1]!.hero)}
                    x="-18"
                    y="-18"
                    width="36"
                    height="36"
                  />
                ) : (
                  <text
                    textAnchor="middle"
                    y="8"
                    fontSize="23"
                    fontWeight="800"
                    fill={pos.alive ? '#16191a' : color(team)}
                  >
                    {slot}
                  </text>
                )}
              </g>
            </g>
          );
        })}
        {scene.events
          .filter((e) => tick >= e.tick && tick < e.tick + 128)
          .map((e, i) => {
            const p = e.site ?? (e.slot ? position(scene.tracks[e.slot - 1]!, e.tick) : null);
            if (!p) return null;
            const [x, y] = xy(p);
            return (
              <circle
                key={i}
                cx={x}
                cy={y}
                r={(27 + (tick - e.tick) / 4) * scale}
                fill="none"
                stroke="#ff806b"
                strokeWidth={scale * 5}
                opacity={1 - (tick - e.tick) / 128}
                pointerEvents="none"
              />
            );
          })}
      </svg>
      <button
        onClick={() => {
          reset();
          changeZoom(1);
        }}
        disabled={!focus && zoom === 1}
      >
        {focus ? (heroes[scene.tracks[focus - 1]!.hero] ?? focus) + ' · Voltar ao mapa' : 'Visão geral'}
      </button>
      <div className="map-tools">
        <button aria-label="Ampliar" onClick={() => changeZoom(zoom * 1.4)}>
          +
        </button>
        <button aria-label="Reduzir" onClick={() => changeZoom(zoom / 1.4)}>
          −
        </button>
        {mapAvailable && (
          <button
            title="Midtown · referência do mapa, pode variar por versão"
            aria-pressed={detail}
            onClick={() => toggleDetail(!detail)}
          >
            Ruas
          </button>
        )}
      </div>
    </>
  );
}

/** 'report' only exists in the Linha look. */
export type View = 'report' | 'summary' | 'replay';

/** Where the replay was left, or the moment to open next. */
type Place = { tick: number; focus: number; moment?: Moment };

function Player({
  scene,
  game,
  tide,
  place: left,
}: {
  scene: Scene;
  game: Replay;
  tide: boolean;
  place: RefObject<Place | undefined>;
}) {
  const [tick, seek] = useState(
    left.current?.tick ??
      Math.min(game.ticks, Math.max(16, reviewStart(game.deaths[0] ?? 0, game.hz, scene.pauses))),
  );
  const [playing, play] = useState(!!left.current?.moment);
  const [speed, rate] = useState(1);
  const [focus, setFocus] = useState(left.current?.focus ?? 0);
  const [names, showNames] = useState(false);
  const [filter, setFilter] = useState('all');
  const [review, mark] = useState(left.current?.moment);
  useEffect(() => {
    left.current = { tick, focus };
  }, [left, tick, focus]);
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (
        event.altKey ||
        event.metaKey ||
        event.ctrlKey ||
        event.target instanceof HTMLInputElement ||
        event.target instanceof HTMLSelectElement
      )
        return;
      if (event.code === 'Space' && !(event.target instanceof HTMLButtonElement)) {
        event.preventDefault();
        if (!event.repeat) toggle();
      }
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault();
        const dt = (event.key === 'ArrowLeft' ? -1 : 1) * game.hz * 10;
        seek((t) => shift(scene.pauses, t, dt, game.ticks));
      }
      if (event.key === 'Escape') setFocus(0);
    };
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [game, scene]);
  const name = (slot: number) => {
    const id = game.heroes[slot - 1]?.[1];
    return id ? (heroes[id] ?? 'Herói #' + id) : 'Desconhecido';
  };
  const follow = (slot: number) => setFocus((f) => (f === slot ? 0 : slot));
  const title = (e: Moment) =>
    e.urn
      ? e.urn + ' · ' + name(e.slot)
      : e.trade
        ? name(e.slot) + ' · ' + itemName(e.trade.id)
        : e.site
          ? place[e.site.kind] + ' · ' + side(e.site.team)
          : name(e.slot);
  const events = useMemo(() => {
    if (filter === 'urn') return scene.urns;
    if (filter === 'trades') return scene.transfers.filter((e) => !focus || e.slot === focus);
    return scene.events.filter(
      (e) =>
        filter === 'all' || (filter === 'sites' ? !!e.site : filter === 'deaths' ? !e.site : e.slot === focus),
    );
  }, [scene, filter, focus]);
  const enriched = scene.tracks.some((t) => t.vitals.length > 0);
  const time = (n: number) => clock(matchTick(scene.pauses, n) / game.hz);
  const step = (seconds: number) => seek((t) => shift(scene.pauses, t, seconds * game.hz, game.ticks));
  const jump = (n: number) => seek(Math.max(0, Math.min(game.ticks, n)));
  const toggle = () => {
    seek((t) => (t >= game.ticks ? 0 : t));
    play((p) => !p);
  };
  function reviewMoment(e: Moment) {
    mark(e);
    if (e.trade) {
      setFocus(e.slot);
      seek(e.tick);
      play(false);
      return;
    }
    seek(reviewStart(e.tick, game.hz, scene.pauses));
    setFocus(e.slot);
    play(true);
  }
  useEffect(() => {
    if (!playing) return;
    let last = performance.now(),
      frame = 0;
    function advance(now: number) {
      const elapsed = Math.max(0, now - last);
      if (elapsed >= 30) {
        last = now;
        seek((t) => shift(scene.pauses, t, (elapsed * game.hz * speed) / 1000, game.ticks));
      }
      frame = requestAnimationFrame(advance);
    }
    frame = requestAnimationFrame(advance);
    return () => cancelAnimationFrame(frame);
  }, [playing, speed, game, scene]);
  useEffect(() => {
    if (tick >= game.ticks) play(false);
  }, [tick, game.ticks]);
  useEffect(() => {
    if (!focus && filter === 'player') setFilter('all');
  }, [focus, filter]);
  return (
    <>
      {!scene.world.size && (
        <p>Reimporte o .dem com o leitor atualizado para incluir nomes, estruturas e tropas.</p>
      )}
      <div className="player">
      <div className="tactical">
        <aside className="teams">
          {[2, 3].map((team) => (
            <div key={team}>
              <h3 style={{ color: color(team) }}>
                {side(team)} <span>Mortes</span>
              </h3>
              {scene.tracks
                .filter((t) => t.team === team)
                .map((t) => (
                  <button key={t.slot} onClick={() => follow(t.slot)} aria-pressed={focus === t.slot}>
                    <b style={{ color: color(team) }}>{t.slot}</b>
                    <RosterEntry
                      label={names ? t.name : undefined}
                      track={t}
                      tick={tick}
                      alive={position(t, tick)?.alive !== false}
                    />
                    <em>{scene.events.filter((e) => e.slot === t.slot && e.tick <= tick).length}</em>
                  </button>
                ))}
            </div>
          ))}
        </aside>
        <section className="tacmap">
          <MapView
            scene={scene}
            tick={tick}
            focus={focus}
            follow={follow}
            reset={() => setFocus(0)}
            build={game.build}
          />
          <button
            className="names"
            aria-pressed={names}
            disabled={!scene.tracks.some((t) => t.name)}
            title={
              scene.tracks.some((t) => t.name)
                ? 'Alternar nomes na lista de jogadores'
                : 'Reimporte o .dem com o novo leitor'
            }
            onClick={() => showNames(!names)}
          >
            Nomes {names ? '✓' : ''}
          </button>
          <small title="Visão global do replay. Vermelho indica dano recente em estruturas.">
            {scene.world.size
              ? '● Tropas e jungle　+ Bônus　M Boss　U Urna　R Rejuv'
              : '● Jungle　+ Pickup　M Mid Boss'}
          </small>
        </section>
        <aside className="moments">
          {enriched && (!tide || focus > 0) && <MatchPanel scene={scene} focus={focus} tick={tick} ticks={game.ticks} jump={jump} />}
          <select aria-label="Filtrar eventos" value={filter} onChange={(e) => setFilter(e.target.value)}>
            <option value="all">Eventos ({scene.events.length})</option>
            <option value="deaths">Mortes ({game.deaths.length})</option>
            {enriched && <option value="trades">Itens{focus ? ' · ' + name(focus) : ''}</option>}
            {!!scene.urns.length && <option value="urn">Urna</option>}
            <option value="sites">Estruturas</option>
            {focus > 0 && <option value="player">Mortes de {name(focus)}</option>}
          </select>
          <small>{filter === 'trades' ? 'Compra +　Remoção −' : 'Rever 8 s antes'}</small>
          <div key={filter + (filter === 'player' || filter === 'trades' ? focus : 0)}>
            {events.map((e, i) => (
              <button key={i} aria-pressed={review === e} onClick={() => reviewMoment(e)}>
                <time>{time(e.tick)}</time>
                <b style={{ color: color(e.site?.team ?? scene.tracks[e.slot - 1]?.team ?? 0) }}>
                  {e.urn ? 'U' : e.trade ? (e.trade.removed ? '−' : '+') : e.site ? '◆' : '×'}
                </b>
                {e.trade && focus ? itemName(e.trade.id) : title(e)}
              </button>
            ))}
            {!events.length && <p>Sem eventos.</p>}
          </div>
        </aside>
      </div>
      <div className="transport">
        <div className="timeline">
          {tide && <TideAdvantage scene={scene} tick={tick} ticks={game.ticks} jump={jump} />}
          {events.map((e, i) => (
            <button
              key={i}
              style={
                {
                  left: (100 * e.tick) / game.ticks + '%',
                  '--mark': color(e.site?.team ?? scene.tracks[e.slot - 1]?.team ?? 0),
                } as CSSProperties
              }
              className={e.site || e.urn ? 'objective' : e.trade ? 'trade' : ''}
              title={time(e.tick) + ' · ' + title(e)}
              tabIndex={-1}
              onClick={() => reviewMoment(e)}
            />
          ))}
          <i style={{ left: (100 * tick) / game.ticks + '%' }} />
        </div>
        <input
          type="range"
          aria-label="Tempo de gravação"
          min={0}
          max={game.ticks}
          step={1}
          value={Math.round(tick)}
          onChange={(e) => jump(+e.target.value)}
        />
        <div className="controls">
          <button onClick={() => step(-10)}>−10 s</button>
          <button className="primary" onClick={toggle}>
            {playing ? 'Pausar' : 'Reproduzir'}
          </button>
          <button onClick={() => step(10)}>+10 s</button>
          <strong>
            {time(tick)} / {time(game.ticks)}
          </strong>
          <span>
            {review &&
            Math.abs(matchTick(scene.pauses, review.tick) - matchTick(scene.pauses, tick)) < 9 * game.hz
              ? title(review) + ' · ' + time(review.tick)
              : filter === 'urn'
                ? 'U Urna'
                : filter === 'trades'
                  ? 'Transações'
                  : '◆ Estrutura   × Morte'}
          </span>
          <select aria-label="Velocidade" value={speed} onChange={(e) => rate(+e.target.value)}>
            {[0.25, 0.5, 1, 2, 4, 8].map((n) => (
              <option key={n} value={n}>
                {n}×
              </option>
            ))}
          </select>
        </div>
      </div>
      </div>
    </>
  );
}

export function Tactical({
  game,
  tide,
  measured,
  view,
  setView,
}: {
  game: Replay;
  tide: boolean;
  measured: boolean;
  view: View;
  setView: (view: View) => void;
}) {
  const left = useRef<Place>(undefined);
  const [postSelected, setPostSelected] = useState<number>();
  const [postWanted, setPostWanted] = useState<boolean>();
  const [chosen, setChosen] = useState<Moment>();
  const [scene, setScene] = useState<Scene>();
  const [error, fail] = useState('');
  useEffect(() => {
    setPostSelected(undefined);
    setPostWanted(undefined);
  }, [game.match]);
  useEffect(() => {
    let active = true;
    invoke<ArrayBuffer>('replay_frames', { id: game.match })
      .then((bytes) => {
        if (active) setScene(parseFrames(new TextDecoder().decode(bytes), game));
      })
      .catch((e) => {
        if (active) fail(String(e));
      });
    return () => {
      active = false;
    };
  }, [game]);
  if (!scene) return <p role="status">{error || 'Lendo posições…'}</p>;
  if (view === 'replay') return <Player scene={scene} game={game} tide={tide} place={left} />;
  function watch(moment: Moment) {
    left.current = { tick: reviewStart(moment.tick, game.hz, scene!.pauses), focus: moment.slot, moment };
    setView('replay');
  }
  if (view === 'report')
    return (
      <LineReport
        scene={scene}
        game={game}
        measured={measured}
        selected={postSelected}
        onSelect={setPostSelected}
        chosen={chosen}
        onChoose={setChosen}
        watch={watch}
      />
    );
  return (
    <PostMatch
      scene={scene}
      game={game}
      measured={measured}
      selected={postSelected}
      onSelect={setPostSelected}
      wanted={postWanted}
      onWanted={setPostWanted}
      watch={watch}
    />
  );
}
