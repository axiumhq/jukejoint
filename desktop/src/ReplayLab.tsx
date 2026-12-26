import { replays as msg, replayError } from '../../web/src/i18n/replays';
import { getLocale, getServerLocale, subscribeLocale } from '../../web/src/i18n/locale';
import { useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { MatchInfo, MatchLibrary } from './MatchLibrary';
import { Tactical, type View } from './Tactical';
import { fileSize, type BrokenMatch, type Library } from './library';
import type { Replay } from './replay';
import './replays.css';

let activeImport: Promise<Replay | null> | null = null;

export function ReplayLab() {
  useSyncExternalStore(subscribeLocale, getLocale, getServerLocale);
  const [library, setLibrary] = useState<Library>();
  const [filter, setFilter] = useState({ hero: 0, days: 0 });
  const [selected, select] = useState<number>();
  const [view, setView] = useState<View>('summary');
  const [last, setLast] = useState<number>();
  const [revision, refresh] = useState(0);
  const [busy, setBusy] = useState<'import' | 'delete' | undefined>(() => (activeImport ? 'import' : undefined));
  const [error, setError] = useState('');
  const [deleted, setDeleted] = useState<BrokenMatch>();
  const game = library?.matches.find((r) => r.match === selected);
  const empty = library && !library.matches.length && !library.broken.length;

  async function reload() {
    setLibrary(await invoke<Library>('replay_library'));
  }

  function open(match: number) {
    setError('');
    setDeleted(undefined);
    setLast(match);
    setView('summary');
    select(match);
  }

  async function importDemo() {
    setError('');
    setDeleted(undefined);
    setBusy('import');
    try {
      const pending = (activeImport ??= invoke<Replay | null>('replay_import').finally(() => {
        activeImport = null;
      }));
      const result = await pending;
      await reload();
      if (result) {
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
    setDeleted(undefined);
    setBusy('delete');
    try {
      await invoke('replay_delete', { id: item.match, stamp: item.stamp });
      setDeleted(item);
    } catch (e) {
      setError(String(e));
    }
    // A failed deletion can still have changed the library.
    await reload().catch((e) => setError(String(e)));
    setBusy(undefined);
  }

  useLayoutEffect(() => {
    // Rejoin before a library read can race with import completion.
    if (activeImport) {
      void importDemo();
      return;
    }
    let active = true;
    invoke<Library>('replay_library')
      .then((rows) => {
        if (!active) return;
        setLibrary(rows);
        if (rows.pending) void importDemo();
      })
      .catch((e) => active && setError(String(e)));
    return () => {
      active = false;
    };
  }, []);

  return (
    <section className="replay-lab" aria-label="Replays">
      <header>
        <div>
          <h1>{!game ? 'Replays' : view === 'summary' ? msg.summary : msg.map}</h1>
        </div>
        <button disabled={!!busy} onClick={importDemo}>
          {busy === 'import' ? msg.importing : msg.importFile}
        </button>
      </header>
      {error && <p role="alert">{replayError(error)}</p>}
      <div role="status">{deleted && <p>{msg.deleted(deleted.match, fileSize(deleted.bytes))}</p>}</div>
      {busy && <progress aria-label={busy === 'import' ? msg.processing : msg.deleting} />}
      {game ? (
        <>
          <div className="match">
            <button autoFocus onClick={() => select(undefined)}>
              ‹ {msg.matches}
            </button>
            <div className="switch" role="group" aria-label={msg.view}>
              <button aria-pressed={view === 'summary'} onClick={() => setView('summary')}>
                {msg.summary}
              </button>
              <button aria-pressed={view === 'replay'} onClick={() => setView('replay')}>
                Replay
              </button>
            </div>
            <MatchInfo item={game} />
            <span>Build {game.build}</span>
          </div>
          <Tactical
            key={game.match + '-' + revision}
            game={game}
            measured={!!game.pauses}
            view={view}
            setView={setView}
          />
        </>
      ) : empty ? (
        <section className="empty">
          <h2>{busy === 'import' ? msg.reading : msg.first}</h2>
          <p>{msg.choose}</p>
          <p>{msg.local}</p>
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
    </section>
  );
}
