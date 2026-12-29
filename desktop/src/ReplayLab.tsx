import { replays as msg, replayError } from '../../web/src/i18n/replays';
import { getLocale, getServerLocale, subscribeLocale } from '../../web/src/i18n/locale';
import { useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { MatchLibrary } from './MatchLibrary';
import { Tactical, type View } from './Tactical';
import { fileSize, type BrokenMatch, type Library } from './library';
import type { Replay } from './replay';
import './replays.css';

const imports = new Map<number, Promise<Replay | null>>();

export function ReplayLab() {
  useSyncExternalStore(subscribeLocale, getLocale, getServerLocale);
  const [account, setAccount] = useState<number>();
  const [failed, setFailed] = useState(false);
  useLayoutEffect(() => {
    let active = true;
    let checking = false;
    async function check() {
      if (checking) return;
      checking = true;
      try {
        const rows = await invoke<Library>('replay_library', { probe: true });
        if (active) {
          setAccount(rows.account);
          setFailed(false);
        }
      } catch {
        if (active) setFailed(true);
      } finally {
        checking = false;
      }
    }
    void check();
    const timer = window.setInterval(check, 2000);
    window.addEventListener('focus', check);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener('focus', check);
    };
  }, []);
  if (failed) return <p role="alert">{replayError('storage')}</p>;
  return account === undefined ? null : <AccountLibrary key={account} account={account} />;
}

function AccountLibrary({ account }: { account: number }) {
  const activeImport = imports.get(account);
  const [library, setLibrary] = useState<Library>();
  const [filter, setFilter] = useState({ hero: 0, days: 0 });
  const [selected, select] = useState<number>();
  const [view, setView] = useState<View>('report');
  const [last, setLast] = useState<number>();
  const [revision, refresh] = useState(0);
  const [busy, setBusy] = useState<'import' | 'delete' | 'restore' | undefined>(() => (activeImport ? 'import' : undefined));
  const [error, setError] = useState('');
  const [recovered, setRecovered] = useState<number>();
  const [deleted, setDeleted] = useState<BrokenMatch>();
  const game = library?.matches.find((r) => r.match === selected);
  const empty = library && !library.matches.length && !library.broken.length;

  async function reload() {
    const rows = await invoke<Library>('replay_library');
    if (rows.account === account) setLibrary(rows);
  }

  function open(match: number) {
    setError('');
    setDeleted(undefined);
    setRecovered(undefined);
    setLast(match);
    setView('report');
    select(match);
  }

  async function importDemo() {
    setError('');
    setDeleted(undefined);
    setRecovered(undefined);
    setBusy('import');
    try {
      let pending = imports.get(account);
      if (!pending) {
        pending = invoke<Replay | null>('replay_import', { account }).finally(() => {
          imports.delete(account);
        });
        imports.set(account, pending);
      }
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

  async function restore() {
    setDeleted(undefined);
    setRecovered(undefined);
    setBusy('restore');
    setError('');
    try {
      const rows = await invoke<Library>('replay_library', { restore: account });
      if (rows.account === account) {
        setRecovered(rows.recovered);
        setLibrary(rows);
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(undefined);
    }
  }

  async function remove(item: BrokenMatch) {
    setError('');
    setDeleted(undefined);
    setRecovered(undefined);
    setBusy('delete');
    try {
      await invoke('replay_delete', { account, id: item.match, stamp: item.stamp });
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
        if (!active || rows.account !== account) return;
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
          <h1>{game ? 'Replays · #' + game.match : 'Replays'}</h1>
        </div>
        <button disabled={!!busy} onClick={importDemo}>
          {busy === 'import' ? msg.importing : msg.importFile}
        </button>
      </header>
      {!game && !account && <p>{msg.localProfile}</p>}
      {!game && library?.legacy && !!account && (
        <div>
          <p>{msg.legacyInfo}</p>
          <button disabled={!!busy} onClick={restore}>{msg.restore}</button>
        </div>
      )}
      {error && <p role="alert">{replayError(error)}</p>}
      <div role="status">
        {deleted && <p>{msg.deleted(deleted.match, fileSize(deleted.bytes))}</p>}
        {recovered !== undefined && <p>{recovered ? msg.recovered(recovered) : msg.noRecovery}</p>}
      </div>
      {busy && <progress aria-label={busy === 'restore' ? msg.restore : busy === 'import' ? msg.processing : msg.deleting} />}
      {game ? (
        <>
          <div className="match">
            <button autoFocus onClick={() => select(undefined)}>
              ‹ {msg.matches}
            </button>
            <div className="switch" role="group" aria-label={msg.view}>
              {(['report', 'board', 'replay', 'analysis'] as const).map((tab) => (
                <button key={tab} aria-pressed={view === tab} onClick={() => setView(tab)}>
                  {{ report: msg.overview, board: msg.board, replay: 'Replay', analysis: msg.analysis }[tab]}
                </button>
              ))}
            </div>
            <span className="build">Build {game.build}</span>
          </div>
          <Tactical
            key={game.match + '-' + revision}
            account={account}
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
