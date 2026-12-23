import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { heroes } from './heroes';
import './replays.css';

type Replay = {
  match: number;
  ticks: number;
  hz: number;
  heroes: [number, number][];
  deaths: number[];
  deathCounts: number[];
  build: number;
};

function clock(seconds: number) {
  return Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');
}

export function ReplayLab() {
  const [items, setItems] = useState<Replay[]>([]);
  const [selected, select] = useState<number>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const game = items.find(r => r.match === selected) ?? items[0];

  async function importDemo() {
    setError('');
    setBusy(true);
    try {
      const result = await invoke<Replay | null>('replay_import');
      if (result) {
        setItems(prev => [result, ...prev.filter(r => r.match !== result.match)]);
        select(result.match);
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    let active = true;
    invoke<[Replay[], boolean]>('replay_library').then(([rows, pending]) => {
      if (!active) return;
      setItems(rows);
      if (pending) void importDemo();
    }).catch(e => setError(String(e)));
    return () => { active = false; };
  }, []);

  return <main className="replay-lab">
    <header>
      <div><small>Jukejoint · Biblioteca local</small><h1>Replays</h1></div>
      <button disabled={busy} onClick={importDemo}>{busy ? 'Importando…' : '+  Importar .dem'}</button>
    </header>
    {error && <p role="alert">{error}</p>}
    {busy && <progress aria-label="Processando replay" />}
    {!game ? <section className="empty">
      <h2>{busy ? 'Lendo a partida…' : 'Abra sua primeira partida'}</h2>
      <p>Escolha um arquivo .dem descompactado de uma partida normal de Deadlock.</p>
      <p>O resumo fica neste computador. O arquivo original permanece intacto.</p>
    </section> : <>
      <div className="match">
        <label>Partida <select value={game.match} onChange={e => select(Number(e.target.value))}>
          {items.map(r => <option key={r.match} value={r.match}>#{r.match}</option>)}
        </select></label>
        <span>Build {game.build}</span>
      </div>
      <section className="events">
        <h2>{game.deaths.length} mortes</h2>
        <div className="ruler" aria-label="Distribuição de mortes na gravação">
          {game.deaths.map((t, i) => <i key={i} title={clock(t / game.hz)}
            style={{left: (100 * t / game.ticks) + '%'}} />)}
        </div>
        <div><span>0:00</span><span>{clock(game.ticks / game.hz)} de gravação</span></div>
      </section>
      <section className="lineup">
        {[0,6].map(start => <table key={start}>
          <thead><tr><th>Slot</th><th>Herói</th><th>Mortes</th></tr></thead>
          <tbody>{game.heroes.slice(start,start+6).map(([slot,id]) =>
            <tr key={slot}><td>{String(slot).padStart(2,'0')}</td><td>{heroes[id] ?? 'Herói #' + id}</td>
            <td>{game.deathCounts[slot]}</td></tr>)}</tbody>
        </table>)}
      </section>
      {game.deathCounts[0] ? <p>{game.deathCounts[0]} mortes sem jogador identificado.</p> : null}
    </>}
  </main>;
}
