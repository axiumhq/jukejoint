import { useEffect, useMemo } from 'react';
import { advantage, vitalsAt, type Scene } from './replay';
import { color, side } from './WorldMap';
import './mare.css';

export type Look = { style: 'city' | 'tide' | 'line'; light: boolean };
const KEY = 'replays.look';

export function savedLook(): Look {
  try {
    const { style, light } = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return { style: style === 'tide' || style === 'line' ? style : 'city', light: light === true };
  } catch {
    return { style: 'city', light: false };
  }
}

export function applyLook(look: Look) {
  const root = document.documentElement;
  root.dataset.look = look.style;
  root.dataset.light = String(look.light);
  try {
    localStorage.setItem(KEY, JSON.stringify(look));
  } catch {
    /* sem storage: vale só nesta abertura */
  }
}

export function LookSwitch({ look, change }: { look: Look; change: (look: Look) => void }) {
  const tide = look.style === 'tide';
  return (
    <div className="looks">
      <div role="group" aria-label="Visual">
        <button aria-pressed={look.style === 'city'} onClick={() => change({ ...look, style: 'city' })}>
          Cidade
        </button>
        <button aria-pressed={tide} onClick={() => change({ ...look, style: 'tide' })}>
          Maré
        </button>
        <button aria-pressed={look.style === 'line'} onClick={() => change({ ...look, style: 'line' })}>
          Linha
        </button>
      </div>
      {tide && (
        <div role="group" aria-label="Luz">
          <button aria-pressed={look.light} onClick={() => change({ ...look, light: true })}>
            Claro
          </button>
          <button aria-pressed={!look.light} onClick={() => change({ ...look, light: false })}>
            Escuro
          </button>
        </div>
      )}
    </div>
  );
}

/** Two tides, one per team. They move with --tide, from 0 (Safira) to 1 (Âmbar). */
export function TideBackground() {
  return (
    <div className="tide" aria-hidden="true">
      <i />
      <i />
    </div>
  );
}

const num = new Intl.NumberFormat('pt-BR');

export function TideAdvantage({
  scene,
  tick,
  ticks,
  jump,
}: {
  scene: Scene;
  tick: number;
  ticks: number;
  jump: (n: number) => void;
}) {
  const current = advantage(scene.tracks, tick);
  const total = scene.tracks.reduce((sum, t) => sum + (vitalsAt(t, tick)?.worth ?? 0), 0);
  const level = current && total ? Math.max(0, Math.min(1, 0.5 + (4 * current) / total)).toFixed(2) : '0.5';
  useEffect(() => {
    const { style } = document.documentElement;
    style.setProperty('--tide', level);
    return () => void style.removeProperty('--tide');
  }, [level]);
  const area = useMemo(() => {
    const peak = scene.economy.reduce((m, s) => Math.max(m, Math.abs(s.delta)), 1);
    const points = scene.economy.map(
      ({ tick, delta }) => `${((tick / ticks) * 1000).toFixed(1)} ${(37 - (32 * delta) / peak).toFixed(1)}`,
    );
    const last = ((scene.economy.at(-1)?.tick ?? 0) / ticks) * 1000;
    return points.length ? `M0 37L${points.join('L')}L${last.toFixed(1)} 37Z` : '';
  }, [scene, ticks]);
  if (!area) return null;
  return (
    <>
      <p className="tide-lead">
        <strong style={{ color: current ? color(current > 0 ? 2 : 3) : undefined }}>
          {current === null
            ? '—'
            : current === 0
              ? 'Empate'
              : `${side(current > 0 ? 2 : 3)} +${num.format(Math.abs(current))}`}
        </strong>{' '}
        vantagem em souls
      </p>
      <svg
        className="tide-area"
        viewBox="0 0 1000 74"
        preserveAspectRatio="none"
        role="img"
        aria-label="Vantagem em souls ao longo da partida"
        onClick={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          jump(Math.round((ticks * (e.clientX - box.left)) / box.width));
        }}
      >
        <clipPath id="tide-up">
          <rect width="1000" height="37" />
        </clipPath>
        <clipPath id="tide-down">
          <rect y="37" width="1000" height="37" />
        </clipPath>
        <path d={area} fill={color(2)} stroke={color(2)} clipPath="url(#tide-up)" />
        <path d={area} fill={color(3)} stroke={color(3)} clipPath="url(#tide-down)" />
        <path className="zero" d="M0 37H1000" />
      </svg>
    </>
  );
}
