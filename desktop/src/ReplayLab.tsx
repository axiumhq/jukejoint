import { useEffect, useLayoutEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { MatchInfo, MatchLibrary } from './MatchLibrary';
import { applyLook, LookSwitch, savedLook, TideBackground } from './Mare';
import { Tactical, type View } from './Tactical';
import { fileSize, type BrokenMatch, type Library } from './library';
import type { Replay } from './replay';
import './replays.css';
import './linha.css';

const titles: Record<View, string> = { report: 'Relatório', summary: 'Pós-jogo', replay: 'Replay tático' };

let activeImport: Promise<Replay | null> | null = null;

export function ReplayLab() {
  const [look, setLook] = useState(savedLook);
  const [library, setLibrary] = useState<Library>();
  const [filter, setFilter] = useState({ hero: 0, days: 0 });
  const [selected, select] = useState<number>();
  const [view, setView] = useState<View>('summary');
  const line = look.style === 'line';
  // The report belongs to Linha. Any other look shows the same match in the post-match screen.
  const shown = view === 'report' && !line ? 'summary' : view;
  const [last, setLast] = useState<number>();
  const [revision, refresh] = useState(0);
  const [busy, setBusy] = useState<'import' | 'delete' | undefined>(() => (activeImport ? 'import' : undefined));
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const tide = look.style === 'tide';
  useLayoutEffect(() => {
    const root = document.documentElement;
    const prevLook = root.dataset.look;
    const prevLight = root.dataset.light;
    applyLook(look);
    return () => {
      if (prevLook === undefined) delete root.dataset.look;
      else root.dataset.look = prevLook;
      if (prevLight === undefined) delete root.dataset.light;
      else root.dataset.light = prevLight;
    };
  }, [look]);
  const game = library?.matches.find((r) => r.match === selected);
  const empty = library && !library.matches.length && !library.broken.length;

  async function reload() {
    setLibrary(await invoke<Library>('replay_library'));
  }

  function open(match: number) {
    setError('');
    setNotice('');
    setLast(match);
    setView('report');
    select(match);
  }

  async function importDemo() {
    setError('');
    setNotice('');
    setBusy('import');
    try {
      const pending = (activeImport ??= invoke<Replay | null>('replay_import').finally(() => {
        activeImport = null;
      }));
      const result = await pending;
      if (result) {
        await reload();
        open(result.match);
        refresh((n) => n + 1);
      }
    } catch (e) {
      setError(String(e));
      await reload().catch(() => {});
      refresh((n) => n + 1);
    } finally {
      setBusy(undefined);
    }
  }

  async function remove(item: BrokenMatch) {
    setError('');
    setNotice('');
    setBusy('delete');
    try {
      await invoke('replay_delete', { id: item.match, stamp: item.stamp });
      setNotice(`Partida #${item.match} excluída. ${fileSize(item.bytes)} liberados.`);
    } catch (e) {
      setError(String(e));
    }
    // A failed deletion can still have changed the library.
    await reload().catch((e) => setError(String(e)));
    setBusy(undefined);
  }

  useEffect(() => {
    let active = true;
    invoke<Library>('replay_library')
      .then((rows) => {
        if (!active) return;
        setLibrary(rows);
        if (rows.pending || activeImport) void importDemo();
      })
      .catch((e) => active && setError(String(e)));
    return () => {
      active = false;
    };
  }, []);

  return (
    <main className="replay-lab">
      {tide && <TideBackground />}
      <header>
        <div>
          <small>Jukejoint · Replays (Beta)</small>
          <h1>{!game ? 'Partidas' : line && shown === 'summary' ? 'Placar' : titles[shown]}</h1>
        </div>
        <LookSwitch look={look} change={setLook} />
        <button disabled={!!busy} onClick={importDemo}>
          {busy === 'import' ? 'Importando…' : '+  Importar .dem'}
        </button>
      </header>
      {error && <p role="alert">{error}</p>}
      <div role="status">{notice && <p>{notice}</p>}</div>
      {busy && <progress aria-label={busy === 'import' ? 'Processando replay' : 'Excluindo partida'} />}
      {game ? (
        <>
          <div className="match">
            <button autoFocus onClick={() => select(undefined)}>
              ‹ Partidas
            </button>
            <div className="switch" role="group" aria-label="Tela">
              {line && (
                <button aria-pressed={shown === 'report'} onClick={() => setView('report')}>
                  Relatório
                </button>
              )}
              <button aria-pressed={shown === 'summary'} onClick={() => setView('summary')}>
                {line ? 'Placar' : 'Pós-jogo'}
              </button>
              <button aria-pressed={shown === 'replay'} onClick={() => setView('replay')}>
                Replay
              </button>
            </div>
            <MatchInfo item={game} />
            <span>Build {game.build}</span>
          </div>
          <Tactical
            key={game.match + '-' + revision}
            game={game}
            tide={tide}
            measured={!!game.pauses}
            view={shown}
            setView={setView}
          />
        </>
      ) : empty ? (
        <section className="empty">
          <h2>{busy === 'import' ? 'Lendo a partida…' : 'Abra sua primeira partida'}</h2>
          <p>Escolha um arquivo .dem descompactado de uma partida normal de Deadlock.</p>
          <p>O resumo fica neste computador. O arquivo original permanece intacto.</p>
        </section>
      ) : (
        library && (
          <MatchLibrary
            library={library}
            filter={filter}
            setFilter={setFilter}
            last={last}
            busy={!!busy}
            open={open}
            remove={remove}
          />
        )
      )}
    </main>
  );
}
