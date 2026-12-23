import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Tactical } from './Tactical';
import type { Replay } from './replay';
import './replays.css';

export function ReplayLab() {
  const [items, setItems] = useState<Replay[]>([]);
  const [selected, select] = useState<number>();
  const [revision, refresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const game = items.find((r) => r.match === selected) ?? items[0];

  async function importDemo() {
    setError('');
    setBusy(true);
    try {
      const result = await invoke<Replay | null>('replay_import');
      if (result) {
        setItems((prev) => [result, ...prev.filter((r) => r.match !== result.match)]);
        select(result.match);
        refresh((n) => n + 1);
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    let active = true;
    invoke<[Replay[], boolean]>('replay_library')
      .then(([rows, pending]) => {
        if (!active) return;
        setItems(rows);
        if (pending) void importDemo();
      })
      .catch((e) => setError(String(e)));
    return () => {
      active = false;
    };
  }, []);

  return (
    <main className="replay-lab">
      <header>
        <div>
          <small>Jukejoint · Biblioteca local</small>
          <h1>Replay tático</h1>
        </div>
        <button disabled={busy} onClick={importDemo}>
          {busy ? 'Importando…' : '+  Importar .dem'}
        </button>
      </header>
      {error && <p role="alert">{error}</p>}
      {busy && <progress aria-label="Processando replay" />}
      {!game ? (
        <section className="empty">
          <h2>{busy ? 'Lendo a partida…' : 'Abra sua primeira partida'}</h2>
          <p>Escolha um arquivo .dem descompactado de uma partida normal de Deadlock.</p>
          <p>O resumo fica neste computador. O arquivo original permanece intacto.</p>
        </section>
      ) : (
        <>
          <div className="match">
            <label>
              Partida{' '}
              <select value={game.match} onChange={(e) => select(Number(e.target.value))}>
                {items.map((r) => (
                  <option key={r.match} value={r.match}>
                    #{r.match}
                  </option>
                ))}
              </select>
            </label>
            <span>Build {game.build}</span>
          </div>
          <Tactical key={game.match + '-' + revision} game={game} />
        </>
      )}
    </main>
  );
}
