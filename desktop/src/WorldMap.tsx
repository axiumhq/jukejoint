import { replays as msg } from '../../web/src/i18n/replays';
import { memo } from 'react';
import { buildingAt, type Landmark, type Marker, type Point } from './replay';

export const color = (team: number) =>
  team === 2 ? 'var(--team-2, #ffc479)' : team === 3 ? 'var(--team-3, #7adbd5)' : '#cac0ab';
export const side = (team: number) => (team === 2 ? msg.amber : msg.sapphire);
export const place = (): Record<string, string> => ({
  guardian: msg.guardian,
  walker: 'Walker',
  base: msg.base,
  patron: msg.patron,
  shop: msg.shop,
  shrine: 'Shrine',
});
export const xy = (p: Point) => [500 + p.x / 23, 500 - p.y / 23] as const;
const map = import.meta.glob<string>('./replay-media/*.png', { eager: true, query: '?url', import: 'default' })[
  './replay-media/midtown.png'
];
const radius = 10752 / 23;
export const mapAvailable = !!map;
export function Midtown() {
  return (
    <image href={map} x={500 - radius} y={500 - radius} width={2 * radius} height={2 * radius} opacity=".75" />
  );
}
const laneNames = (): Record<number, string> => ({ 1: msg.west, 4: msg.middle, 6: msg.east });
const icons: Record<string, string> = {
  guardian: 'M-14 -14L0 -19 14 -14V1Q13 12 0 19Q-13 12 -14 1Z M0 -10V10',
  walker: 'M-17 -5L-11 -17H11L17 -5 11 6H-11Z M-9 6L-18 18M9 6L18 18M0 6V18M-5 -6H5',
  base: 'M-8 10V-10H-4V-5H4V-10H8V10Z',
  shrine: 'M-13 13H13L9 6H-9Z M0 -18L8 -6 0 3 -8 -6Z',
  patron: 'M-23 -12L-12 -3 0 -22 12 -3 23 -12 16 16H-16Z M-10 5H10',
};
export function MapLegend() {
  const labels = place();
  return (
    <details className="map-key">
      <summary>{msg.legend}</summary>
      <div>
        {Object.entries(icons).map(([kind, path]) => (
          <span key={kind}>
            <svg width="22" height="22" viewBox="-25 -25 50 50" aria-hidden="true">
              <path d={path} fill="none" stroke="currentColor" strokeWidth="3.5" strokeLinejoin="round" />
            </svg>
            {labels[kind]}
          </span>
        ))}
        <span>○ {msg.shop}</span>
      </div>
      <p>● {msg.units} · + {msg.bonus} · M Mid Boss · U {msg.urn} · R Rejuvenator</p>
      <p>{msg.eventKey} · {msg.transactions}. {msg.red}</p>
    </details>
  );
}

export function Structure({ site: s, tick }: { site: Landmark; tick: number }) {
  const [x, y] = xy(s),
    v = buildingAt(s, tick),
    down = tick >= s.end;
  const tint = color(s.team);
  if (s.kind === 'shop')
    return (
      <circle className="shop" cx={x} cy={y} r="7" fill="#1c2324" stroke="#b3b7a8" strokeWidth="3">
        <title>{msg.shop}</title>
      </circle>
    );
  const phase =
    s.kind === 'patron' && v
      ? ({ 0: msg.initial, 2: msg.transition, 1: msg.weakened } as Record<number, string>)[v.phase]
      : null;
  const w = s.kind === 'base' ? 18 : s.kind === 'patron' ? 52 : 36;
  const hit = v && tick - v.hit < 128 && !down;
  return (
    <g className="structure" transform={`translate(${x} ${y})`} opacity={down ? 0.4 : 1}>
      <title>
        {[
          place()[s.kind],
          side(s.team),
          v && laneNames()[v.lane],
          phase,
          down ? msg.destroyed : v && v.hp + ' / ' + v.max + msg.hp,
          hit && msg.hit,
        ]
          .filter(Boolean)
          .join(' · ')}
      </title>
      {hit && <circle r={w * 0.75} fill="#ff684644" stroke="#ff8264" strokeWidth="3" />}
      <path d={icons[s.kind]} fill="#111917" stroke={tint} strokeWidth="3.5" strokeLinejoin="round" />
      {down ? (
        <path className="down" d="M-11 -11L11 11M11 -11L-11 11" stroke="#fff" strokeWidth="4" />
      ) : (
        v && (
          <g transform={`translate(${-w / 2} ${s.kind === 'base' ? -19 : -30})`}>
            <rect width={w} height="7" fill="#100f0e" stroke="#100f0e" strokeWidth="2" />
            <rect width={w * Math.max(0, Math.min(1, v.hp / v.max))} height="7" fill={hit ? '#ff765c' : tint} />
          </g>
        )
      )}
      {phase && v?.phase !== 0 && !down && (
        <text y="39" fontSize="17" fill="white" textAnchor="middle">
          {phase}
        </text>
      )}
    </g>
  );
}

export const Units = memo(function Units({ rows }: { rows: Marker[] }) {
  return (
    <g>
      {rows.map(([kind, id, x, y, team, hp, max, slot]) => {
        const [cx, cy] = xy({ x, y });
        const key = kind + id;
        if (kind === 'wave' || kind === 'camp') {
          const wave = kind === 'wave';
          return (
            <circle
              key={key}
              className={kind}
              cx={cx}
              cy={cy}
              r={wave ? 6 : 4.5}
              fill={wave ? color(team) : hp < max ? '#ff9163' : '#c3d59f'}
              stroke="#151817"
              strokeWidth="1.6"
            >
              <title>
                {wave ? 'Trooper · ' + side(team) : 'Jungle'} · {hp} / {max}{msg.hp}
              </title>
            </circle>
          );
        }
        const symbol = kind === 'boss' ? 'M' : kind === 'power' ? '+' : kind === 'urn' ? 'U' : 'R';
        const label =
          kind === 'boss'
            ? 'Mid Boss · ' + hp + ' / ' + max + msg.hp
            : kind === 'power'
              ? msg.power
              : kind === 'urn'
                ? msg.urn + (slot ? msg.playerSlot + slot : '')
                : 'Rejuvenator';
        return (
          <g key={key} transform={`translate(${cx} ${cy - (slot ? 50 : 0)})`}>
            <title>{label}</title>
            <circle
              r={kind === 'boss' ? 23 : 16}
              fill="#22182b"
              stroke={kind === 'power' ? '#aeef7c' : '#d7a7fa'}
              strokeWidth="3"
            />
            <text textAnchor="middle" fontSize="23" fontWeight="bold" y="8" fill="white">
              {symbol}
            </text>
            {kind === 'boss' && max > 0 && (
              <rect x="-22" y="-32" width={44 * Math.max(0, Math.min(1, hp / max))} height="6" fill="#d7a7fa" />
            )}
          </g>
        );
      })}
    </g>
  );
});
