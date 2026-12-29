import { replays as msg } from '../../web/src/i18n/replays';
import { getLocale } from '../../web/src/i18n/locale';
import { memo, useMemo } from 'react';
import { items } from './items';
import { heroes } from './heroes';
import { color } from './WorldMap';
import { advantage, matchTick, shift, inventoryAt, vitalsAt, type Scene, type Track } from './replay';

const files = import.meta.glob<string>('./replay-media/*.webp', {
  eager: true,
  query: '?url',
  import: 'default',
});
export const imageFor = (kind: 'hero' | 'item', id: number) => files[`./replay-media/${kind}-${id}.webp`];
export function itemName(id: number) {
  const name = items[id];
  if (!name) return 'Item #' + id;
  if (!name.startsWith('upgrade_')) return name;
  return name
    .slice(8)
    .split('_')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}
const num = (value: number) => value.toLocaleString(getLocale());

export function RosterEntry({
  track,
  tick,
  alive,
  label,
}: {
  label?: string | undefined;
  track: Track;
  tick: number;
  alive: boolean;
}) {
  const state = vitalsAt(track, tick);
  const image = imageFor('hero', track.hero);
  return (
    <>
      {image && <img className={alive ? 'portrait' : 'portrait dead'} src={image} alt="" />}
      <span className="player-info" title={label ? label + ' · ' + heroes[track.hero] : heroes[track.hero]}>
        <span className={alive ? '' : 'dead'}>{label || heroes[track.hero] || '#' + track.hero}</span>
        {state && (
          <meter
            min="0"
            max={state.max}
            value={alive ? state.hp : 0}
            title={`${state.hp} / ${state.max}${msg.hp}`}
            aria-label={msg.health}
          />
        )}
      </span>
    </>
  );
}

export const MapReferences = memo(function MapReferences({ scene }: { scene: Scene }) {
  return (
    <g>
      {scene.locations.map((p, i) => {
        const x = 500 + p.x / 23,
          y = 500 - p.y / 23;
        if (scene.world.size)
          return p.kind === 'pickup' ? (
            <circle key={i} cx={x} cy={y} r="4" stroke="#9aae89" opacity=".55" strokeWidth="2" fill="none">
              <title>{msg.pickupUnknown}</title>
            </circle>
          ) : null;
        if (p.kind === 'mid')
          return (
            <g key={i} transform={`translate(${x} ${y})`}>
              <title>{msg.boss}</title>
              <circle r="26" fill="#33253d" stroke="#dca4f2" strokeWidth="3" />
              <text textAnchor="middle" y="9" fontSize="26" fontWeight="800" fill="#efcaff">
                M
              </text>
            </g>
          );
        return p.kind === 'pickup' ? (
          <path key={i} d={`M${x - 6} ${y}h12m-6 -6v12`} stroke="#bcd88d" strokeWidth="3">
            <title>{msg.pickup}</title>
          </path>
        ) : (
          <circle key={i} cx={x} cy={y} r="6" fill="#b5c2ae" opacity=".55">
            <title>{msg.jungle}</title>
          </circle>
        );
      })}
    </g>
  );
});

function Inventory({ track, tick }: { track: Track; tick: number }) {
  const v = vitalsAt(track, tick);
  const active = inventoryAt(track, tick);
  const portrait = imageFor('hero', track.hero);
  return (
    <section className="details">
      <div className="hero">
        {portrait && <img src={portrait} alt="" />}
        <strong>{heroes[track.hero] ?? '#' + track.hero}</strong>
        {v && (
          <small>
            {msg.level} {v.level}
          </small>
        )}
      </div>
      {v ? (
        <dl>
          <div>
            <dt>{msg.health}</dt>
            <dd>
              {num(v.hp)} / {num(v.max)}
            </dd>
          </div>
          <div title={msg.cooldown}>
            <dt>Ultimate</dt>
            <dd>{v.ult < 0 ? '—' : v.ult === 0 ? msg.ready : v.ult + ' s'}</dd>
          </div>
          <div>
            <dt>Souls</dt>
            <dd>{num(v.cash)}</dd>
          </div>
          <div>
            <dt>{msg.wealth}</dt>
            <dd>{num(v.worth)}</dd>
          </div>
        </dl>
      ) : (
        <p>{msg.missing}</p>
      )}
      <div className="inventory" aria-label={msg.inventory}>
        {active.length ? (
          active.map((id, i) => {
            const url = imageFor('item', id);
            return (
              <span key={i} title={itemName(id)}>
                {url ? <img src={url} alt={itemName(id)} /> : itemName(id).slice(0, 3)}
              </span>
            );
          })
        ) : (
          <small>{msg.noItems}</small>
        )}
      </div>
    </section>
  );
}

export function MatchPanel({
  scene,
  focus,
  tick,
  ticks,
  jump,
}: {
  scene: Scene;
  focus: number;
  tick: number;
  ticks: number;
  jump: (n: number) => void;
}) {
  const track = scene.tracks[focus - 1];
  const current = advantage(scene.tracks, tick);
  const duration = Math.max(1, matchTick(scene.pauses, ticks));
  const graph = useMemo(() => {
    const samples = scene.economy.filter((s) => s.tick <= ticks);
    const peak = samples.reduce((m, s) => Math.max(m, Math.abs(s.delta)), 1);
    return samples.map(({ tick, delta }, i) => {
      const elapsed = matchTick(scene.pauses, tick);
      const previous = samples[i - 1];
      const move = !previous || elapsed - matchTick(scene.pauses, previous.tick) > 5 * 64;
      return (move ? 'M' : 'L') + (elapsed / duration) * 300 + ',' + (40 - (36 * delta) / peak);
    }).join(' ');
  }, [scene, ticks, duration]);
  if (track) return <Inventory track={track} tick={tick} />;
  return (
    <section className="economy">
      <small>{msg.lead}</small>
      <strong style={{ color: !current ? 'var(--tx)' : color(current > 0 ? 2 : 3) }}>
        {current === null
          ? '—'
          : current === 0
            ? msg.tie
            : (current > 0 ? msg.amber : msg.sapphire) + ' +' + num(Math.abs(current))}
      </strong>
      <svg
        viewBox="0 0 300 80"
        preserveAspectRatio="none"
        role="img"
        aria-label={msg.gap}
        onClick={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          jump(shift(scene.pauses, 0, Math.round((duration * (e.clientX - box.left)) / box.width), ticks));
        }}
      >
        <defs>
          <linearGradient
            id="economic"
            x1="0"
            x2="0"
            y1="0"
            y2="1"
            gradientUnits="userSpaceOnUse"
            gradientTransform="scale(1 80)"
          >
            <stop offset="50%" stopColor={color(2)} />
            <stop offset="50%" stopColor={color(3)} />
          </linearGradient>
        </defs>
        <path d="M0 40H300" stroke="#877f71" strokeDasharray="3 4" />
        <path d={graph} fill="none" stroke="url(#economic)" strokeWidth="2" />
        <path d={`M${(matchTick(scene.pauses, tick) / duration) * 300} 0v80`} stroke="#eee" strokeWidth="2" />
      </svg>
    </section>
  );
}
