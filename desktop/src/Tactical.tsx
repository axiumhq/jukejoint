import { rememberMe, savedMe } from './me';
import { Icon } from '../../web/src/components/Icon';
import { getLocale } from '../../web/src/i18n/locale';
import { MapDrawing } from './MapDrawing';
import { replays as msg, replayError } from '../../web/src/i18n/replays';
import { MapLegend, Structure, Units, Midtown, xy, color, side, place } from './WorldMap';
import { type CSSProperties, type RefObject, memo, useRef, useEffect, useMemo, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { MatchPanel, MapReferences, RosterEntry, imageFor, itemName } from './MatchPanel';
import { matchEnd } from './review';
import { PostMatch } from './PostMatch';
import { heroes } from './heroes';
import {
  adjacentEvents,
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
      <rect width="1000" height="1000" fill="#222a26" />
      {detail && <Midtown />}
      {scene.routes.map((lane, i) => (
        <g opacity={detail ? 0.65 : 1} key={i} strokeLinejoin="round" fill="none">
          {(detail ? [8] : [40, 32, 4]).map((w) => (
            <polyline
              key={w}
              className={'lane-' + w}
              points={lane.map((p) => xy(p).join(',')).join(' ')}
              stroke={
                detail ? ['#f7ce51', '#67c8fb', '#b18df0'][i] : w === 40 ? '#141717' : w === 32 ? '#42433e' : '#a59d88'
              }
              strokeWidth={w}
              strokeDasharray={w === 4 ? '9 8' : undefined}
            />
          ))}
        </g>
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
  children,
}: {
  reset: () => void;
  children: React.ReactNode;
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
  const [detail, toggleDetail] = useState(true);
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
        onWheel={(e) => {
          if (!e.ctrlKey) changeZoom(zoom * (e.deltaY > 0 ? 0.8 : 1.25));
        }}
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
        aria-label={msg.mapLabel}
        viewBox={`${origin(cx)} ${origin(cy)} ${span} ${span}`}
      >
        <Terrain scene={scene} detail={detail} />
        <g key={getLocale()}>
          <MapReferences scene={scene} />
          {rows && <Units rows={rows} />}
        </g>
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
          for (let i = 1; i < 60 && drawn.some(([a, b]) => Math.hypot(u - a, v - b) < scale * 54); i++) {
            u = x + scale * Math.cos(2.4 * i) * 19 * Math.sqrt(i);
            v = y + scale * Math.sin(2.4 * i) * 19 * Math.sqrt(i);
          }
          const anchorVisible = !drawn.some(([a, b]) => Math.hypot(x - a, y - b) < scale * 23);
          drawn.push([u, v]);
          return (
            <g key={slot} className="player-pin" onClick={() => follow(slot)}>
              <title>
                {[scene.tracks[slot - 1]?.name, heroes[scene.tracks[slot - 1]!.hero]].filter(Boolean).join(' · ')}
              </title>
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
                {slot === focus && <circle r="30" fill="none" stroke="white" strokeWidth="3" />}
                <circle
                  r="26"
                  fill={pos.alive ? color(team) : '#231e1b'}
                  stroke={pos.alive ? '#131516' : color(team)}
                  strokeWidth="3"
                />
                {imageFor('hero', scene.tracks[slot - 1]!.hero) && pos.alive ? (
                  <image href={imageFor('hero', scene.tracks[slot - 1]!.hero)} x="-23" y="-23" width="46" height="46" />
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
        {children}
      </svg>
      <button
        onClick={() => {
          reset();
          changeZoom(1);
        }}
        disabled={!focus && zoom === 1}
      >
        {focus ? (heroes[scene.tracks[focus - 1]!.hero] ?? focus) + msg.back : msg.resetMap}
      </button>
      <div className="map-tools">
        <button aria-label={msg.zoomIn} onClick={() => changeZoom(zoom * 1.4)}>
          +
        </button>
        <button aria-label={msg.zoomOut} onClick={() => changeZoom(zoom / 1.4)}>
          −
        </button>

        <button title={msg.midtown} aria-pressed={detail} onClick={() => toggleDetail(!detail)}>
          {msg.streets}
        </button>
      </div>
    </>
  );
}

export type View = 'report' | 'board' | 'replay' | 'analysis';

/** Where the replay was left, or the moment to open next. */
type Place = { tick: number; focus: number; moment?: Moment };

function Player({
  scene,
  game,
  lines,
  setLines,
  initialFocus,
  onSelect,
  place: left,
}: {
  scene: Scene;
  game: Replay;
  lines: string[];
  setLines: (lines: string[]) => void;
  initialFocus: number;
  onSelect: (slot: number) => void;
  place: RefObject<Place | undefined>;
}) {
  const end = useMemo(() => matchEnd(scene)?.tick ?? game.ticks, [scene, game.ticks]);
  const duration = matchTick(scene.pauses, end);
  const [tick, seek] = useState(
    left.current?.tick ?? Math.min(end, Math.max(16, reviewStart(game.deaths[0] ?? 0, game.hz, scene.pauses))),
  );
  const elapsedTicks = matchTick(scene.pauses, tick);
  const [playing, play] = useState(!!left.current?.moment);
  const [drawing, draw] = useState(false);
  const [speed, rate] = useState(1);
  const [focus, setFocus] = useState(left.current?.focus ?? initialFocus);
  const [names, showNames] = useState(() => scene.tracks.some((t) => t.name));
  const [filter, setFilter] = useState('all');
  const [review, mark] = useState(left.current?.moment);
  useEffect(() => {
    left.current = { tick, focus };
  }, [left, tick, focus]);
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.metaKey || event.ctrlKey) return;
      const target = event.target;
      const slider = target instanceof HTMLInputElement && target.type === 'range';
      if (target instanceof HTMLElement && (
        target.isContentEditable || target.closest('dialog, select, textarea') ||
        (target instanceof HTMLInputElement && !slider)
      )) return;
      if (event.key === 'Escape') {
        if (drawing) draw(false);
        else setFocus(0);
        return;
      }
      const nativeSpace = target instanceof Element && target.closest('button, summary, a, input');
      if (event.code === 'KeyK' || (event.code === 'Space' && !nativeSpace)) {
        event.preventDefault();
        if (!event.repeat) toggle();
      }
      if (!slider && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
        event.preventDefault();
        const dt = (event.key === 'ArrowLeft' ? -1 : 1) * game.hz * 10;
        seek((t) => shift(scene.pauses, t, dt, end));
      }
      if (event.code === 'KeyJ') step(-10);
      if (event.code === 'KeyL') step(10);
      if (event.key === '[' || event.key === ']') {
        rate((v) => Math.min(8, Math.max(0.25, v * (event.key === '[' ? 0.5 : 2))));
      }
    };
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [game, scene, drawing, end]);
  const name = (slot: number) => {
    const player = scene.tracks[slot - 1]?.name;
    if (names && player) return player;
    const id = game.heroes[slot - 1]?.[1];
    return id ? (heroes[id] ?? msg.heroId + id) : msg.unknown;
  };
  const follow = (slot: number) => {
    onSelect(slot);
    setFocus((f) => (f === slot ? 0 : slot));
  };
  const subject = (e: Moment) => filter === 'kills' && e.kill?.killer ? e.kill.killer : e.slot;
  const title = (e: Moment) =>
    e.urn
      ? (e.urn === 'carry' ? msg.carry : msg.delivery) + ' · ' + name(e.slot)
      : e.trade
        ? name(e.slot) + ' · ' + itemName(e.trade.id)
        : e.site
          ? place()[e.site.kind] + ' · ' + side(e.site.team)
          : filter === 'kills' && e.kill?.killer
            ? msg.eliminated(name(e.kill.killer), name(e.slot))
            : name(e.slot);
  const filtered = useMemo(() => {
    if (filter === 'kills') return scene.events.filter((e) => e.kill?.killer);
    if (filter === 'urn') return scene.urns;
    if (filter === 'trades') return scene.transfers.filter((e) => !focus || e.slot === focus);
    return scene.events.filter(
      (e) => filter === 'all' || (filter === 'sites' ? !!e.site : filter === 'deaths' ? !e.site : e.slot === focus),
    );
  }, [scene, filter, focus]);
  const events = useMemo(() => filtered.filter((e) => e.tick <= end), [filtered, end]);
  const enriched = scene.tracks.some((t) => t.vitals.length > 0);
  const time = (n: number) => clock(matchTick(scene.pauses, n) / game.hz);
  const step = (seconds: number) => seek((t) => shift(scene.pauses, t, seconds * game.hz, end));
  const jump = (n: number) => seek(Math.max(0, Math.min(end, n)));
  const toggle = () => {
    draw(false);
    seek((t) => (t >= end ? 0 : t));
    play((p) => !p);
  };
  function reviewMoment(e: Moment) {
    draw(false);
    mark(e);
    const slot = subject(e);
    if (slot && !e.site) onSelect(slot);
    setFocus(slot);
    if (e.trade) {
      seek(e.tick);
      play(false);
      return;
    }
    seek(reviewStart(e.tick, game.hz, scene.pauses));
    play(true);
  }
  useEffect(() => {
    if (!playing) return;
    let last = performance.now(),
      frame = 0;
    function advance(now: number) {
      const elapsed = Math.max(0, now - last);
      if (elapsed > 0) {
        last = now;
        seek((t) => shift(scene.pauses, t, (elapsed * game.hz * speed) / 1000, end));
      }
      frame = requestAnimationFrame(advance);
    }
    frame = requestAnimationFrame(advance);
    return () => cancelAnimationFrame(frame);
  }, [playing, speed, game, scene, end]);
  useEffect(() => {
    if (tick >= end) play(false);
  }, [tick, end]);
  useEffect(() => {
    if (!focus && filter === 'player') setFilter('all');
  }, [focus, filter]);
  const locale = getLocale();
  const { previous, next } = adjacentEvents(events, tick, review);
  function seekEvent(event: Moment) {
    mark(event);
    play(false);
    jump(event.tick);
  }
  const list = useMemo(
    () =>
      events.map((e, i) => (
        <button key={i} aria-pressed={review === e} onClick={() => reviewMoment(e)}>
          <time>{time(e.tick)}</time>
          <b style={{ color: color(e.site?.team ?? scene.tracks[subject(e) - 1]?.team ?? 0) }}>
            {e.urn ? 'U' : e.trade ? (e.trade.removed ? '−' : '+') : e.site ? '◆' : '×'}
          </b>
          {e.trade && focus ? itemName(e.trade.id) : title(e)}
        </button>
      )),
    [events, names, scene, game, focus, review, locale, filter],
  );
  const marks = useMemo(
    () =>
      events.map((e, i) => (
        <button
          key={i}
          style={
            {
              left: (100 * matchTick(scene.pauses, e.tick)) / Math.max(1, duration) + '%',
              '--mark': color(e.site?.team ?? scene.tracks[subject(e) - 1]?.team ?? 0),
            } as CSSProperties
          }
          className={e.site || e.urn ? 'objective' : e.trade ? 'trade' : ''}
          title={time(e.tick) + ' · ' + title(e)}
          tabIndex={-1}
          onClick={() => reviewMoment(e)}
        />
      )),
    [events, names, scene, game, focus, review, locale, filter],
  );
  return (
    <>
      {!scene.world.size && <p>{msg.remap}</p>}
      <div className="player">
        <div className="review-tools">
          <MapLegend />
          <details className="map-key">
            <summary>{msg.shortcuts}</summary>
            <div>
              <span><kbd>K</kbd> {msg.play} / {msg.pause}</span>
              <span><kbd>J</kbd> {msg.rewind}</span>
              <span><kbd>L</kbd> {msg.forward}</span>
              <span><kbd>[</kbd> <kbd>]</kbd> {msg.speed}</span>
              <span><kbd>Esc</kbd> {msg.exitMode}</span>
            </div>
          </details>
          <button
            aria-pressed={drawing}
            onClick={() => {
              play(false);
              draw(!drawing);
            }}
          >
            <Icon name="pencil" />
            {msg.draw}
          </button>
          <button disabled={!lines.length} onClick={() => setLines(lines.slice(0, -1))}>
            <Icon name="undo" />
            {msg.undo}
          </button>
          <button disabled={!lines.length} onClick={() => setLines([])}>
            <Icon name="erase" />
            {msg.clearDrawing}
          </button>
        </div>
        {drawing && <p role="status">{msg.drawHint}</p>}
        {!scene.tracks.some((t) => t.name) && <p>{msg.noNames}</p>}
        <div className="tactical">
          <aside className="teams">
            {[2, 3].map((team) => (
              <div key={team}>
                <h2 style={{ color: color(team) }}>
                  {side(team)} <span>{msg.deaths}</span>
                </h2>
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
            <MapView scene={scene} tick={tick} focus={focus} follow={follow} reset={() => setFocus(0)}>
              <MapDrawing active={drawing} lines={lines} change={setLines} />
            </MapView>
            <button
              className="names"
              aria-label={msg.toggle}
              aria-pressed={names}
              disabled={!scene.tracks.some((t) => t.name)}
              title={scene.tracks.some((t) => t.name) ? msg.toggle : msg.retry}
              onClick={() => showNames(!names)}
            >
              {names ? msg.players : msg.heroes}
            </button>
            {game.build !== 10932 && <small>{msg.mapVersion}</small>}
          </section>
          <aside className="moments">
            {enriched && <MatchPanel scene={scene} focus={focus} tick={tick} ticks={end} jump={jump} />}
            <select aria-label={msg.filter} value={filter} onChange={(e) => setFilter(e.target.value)}>
              <option value="all">
                {msg.events} ({scene.events.length})
              </option>
              <option value="deaths">
                {msg.deaths} ({game.deaths.length})
              </option>
              {scene.events.some((e) => e.kill?.killer) && (
                <option value="kills">{msg.kills}</option>
              )}
              {enriched && (
                <option value="trades">
                  {msg.items}
                  {focus ? ' · ' + name(focus) : ''}
                </option>
              )}
              {!!scene.urns.length && <option value="urn">{msg.urn}</option>}
              <option value="sites">{msg.sites}</option>
              {focus > 0 && (
                <option value="player">
                  {msg.deathsOf}
                  {name(focus)}
                </option>
              )}
            </select>
            <small>{filter === 'trades' ? msg.transactions : msg.before}</small>
            <div key={filter + (filter === 'player' || filter === 'trades' ? focus : 0)}>
              {list}
              {!events.length && <p>{msg.empty}</p>}
            </div>
          </aside>
        </div>
        <div className="transport">
          <div className="timeline">
            {marks}
            <i style={{ left: (100 * elapsedTicks) / Math.max(1, duration) + '%' }} />
          </div>
          <input
            type="range"
            aria-label={msg.time}
            min={0}
            max={duration}
            step={1}
            value={Math.round(elapsedTicks)}
            aria-valuetext={time(tick)}
            onPointerDown={() => play(false)}
            onChange={(e) => {
              play(false);
              jump(shift(scene.pauses, 0, +e.target.value, end));
            }}
          />
          <div className="controls">
            <button
              disabled={!previous}
              title={msg.previousEvent}
              aria-label={msg.previousEvent}
              onClick={() => previous && seekEvent(previous)}
            >
              <Icon name="previous" />
            </button>
            <button title={msg.rewind + ' (J)'} aria-label={msg.rewind} onClick={() => step(-10)}>
              <Icon name="rewind" />
              10 s
            </button>
            <button
              autoFocus={!!review}
              className="primary"
              title={(playing ? msg.pause : msg.play) + ' (K / ' + msg.space + ')'}
              onClick={toggle}
            >
              <Icon name={playing ? 'pause' : 'play'} />
              {playing ? msg.pause : msg.play}
            </button>
            <button title={msg.forward + ' (L)'} aria-label={msg.forward} onClick={() => step(10)}>
              10 s<Icon name="forward" />
            </button>
            <button
              disabled={!next}
              title={msg.nextEvent}
              aria-label={msg.nextEvent}
              onClick={() => next && seekEvent(next)}
            >
              <Icon name="next" />
            </button>
            <strong>
              {time(tick)} / {time(end)}
            </strong>
            <span>
              {review && Math.abs(matchTick(scene.pauses, review.tick) - matchTick(scene.pauses, tick)) < 9 * game.hz
                ? title(review) + ' · ' + time(review.tick)
                : filter === 'urn'
                  ? msg.urnKey
                  : filter === 'trades'
                    ? msg.trades
                    : msg.eventKey}
            </span>
            <div className="rates" role="group" aria-label={msg.speed} title={msg.speed + ' ( [ / ] )'}>
              {[0.25, 0.5, 1, 2, 4, 8].map((n) => (
                <button key={n} aria-pressed={n === speed} onClick={() => rate(n)}>
                  {n.toLocaleString(locale)}×
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </>
  );
}

export function Tactical({
  account,
  game,
  measured,
  view,
  setView,
}: {
  game: Replay;
  measured: boolean;
  view: View;
  account: number;
  setView: (view: View) => void;
}) {
  const [lines, setLines] = useState<string[]>([]);
  const left = useRef<Place>(undefined);
  const [stored, setStored] = useState<number | null>(null);
  const [postSelected, setPostSelected] = useState<number>();
  const [postWanted, setPostWanted] = useState<boolean>();
  const [scene, setScene] = useState<Scene>();
  const [error, fail] = useState('');
  useEffect(() => {
    setPostSelected(undefined);
    setPostWanted(undefined);
  }, [game.match]);
  useEffect(() => {
    let active = true;
    invoke<ArrayBuffer>('replay_frames', { account, id: game.match })
      .then((bytes) => {
        if (active) {
          const parsed = parseFrames(new TextDecoder().decode(bytes), game);
          setStored(savedMe(game.match, parsed.activeAccount));
          setScene(parsed);
        }
      })
      .catch((e) => {
        if (active) fail(e instanceof Error ? 'frames' : String(e));
      });
    return () => {
      active = false;
    };
  }, [game, account]);
  if (!scene) return <p role={error ? 'alert' : 'status'}>{error ? replayError(error) : msg.loading}</p>;

  const mine = stored ?? scene.localSlot;
  const selected = postSelected ?? mine ?? 1;
  function select(slot: number) {
    if (selected !== slot) setPostWanted(undefined);
    setPostSelected(slot);
  }
  if (view === 'replay')
    return (
      <Player
        initialFocus={postSelected ?? mine ?? 0}
        onSelect={select}
        scene={scene}
        game={game}
        place={left}
        lines={lines}
        setLines={setLines}
      />
    );
  return (
    <PostMatch
      scene={scene}
      game={game}
      measured={measured}
      view={view}
      analyze={() => setView('analysis')}
      selected={selected}
      me={mine}
      setMe={(slot) => {
        rememberMe(game.match, scene.activeAccount, slot);
        setStored(slot);
      }}
      onSelect={(slot) => {
        select(slot);
        if (left.current) left.current.focus = slot;
      }}
      wanted={postWanted}
      onWanted={setPostWanted}
      watch={(moment) => {
        left.current = { tick: reviewStart(moment.tick, game.hz, scene.pauses), focus: moment.slot, moment };
        setView('replay');
      }}
    />
  );
}
