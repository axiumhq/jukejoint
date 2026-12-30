import { createContext, useContext, useState, useEffect, useRef, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useLocation } from 'react-router';
import { SITE_URL } from '../data/source';
import { desktop, DESKTOP_EVENTS, IN_DESKTOP, onDesktop, toEngineError, type SessionEvent } from '../lib/desktop';
import type { Intent, WaitingSnapshot as Snapshot } from '../lib/api';
import { useSession } from './sessionContext';
import '../styles/waiting.css';

type Request = (i: Intent, quiet?: boolean, missing?: () => void) => Promise<unknown>;
const Context = createContext<{
  snapshot?: Snapshot;
  request: Request;
  run: (mode: string) => void;
  notice: string;
  game?: boolean;
  active: boolean;
} | null>(null);

export function WaitingProvider({
  snapshot,
  request,
  children,
}: {
  snapshot?: Snapshot;
  request: Request;
  children: ReactNode;
}) {
  const { user, connection } = useSession();
  const key = 'jj.waiting.' + user?.id;
  const { pathname } = useLocation();
  const [notice, set] = useState('');
  const [game, status] = useState<boolean>();
  const [active, mark] = useState(false);
  const roster = useRef<{ name: string; steamId?: string }[]>([]);
  const launching = useRef(false);
  const owned = useRef<{ id: number; room: string; mode: string; code?: string; host: boolean } | undefined>(undefined);
  const sessionKey = key + '.training';
  const pendingClear = useRef<string | null>(null);
  const room = snapshot?.room;
  const liveRoom = useRef(room?.ID);
  useEffect(() => {
    liveRoom.current = room?.ID;
  }, [room?.ID]);
  const target = pathname.match(/^\/espera\/([^/]+)/)?.[1];
  useEffect(() => {
    if (snapshot && (!snapshot.room || snapshot.self === user?.id)) {
      if (room) sessionStorage.setItem(key, room.ID);
      else sessionStorage.removeItem(key);
    }
  }, [snapshot, room, key]);
  useEffect(() => {
    if (!user || connection !== 'online') {
      if (owned.current) owned.current.code = undefined;
      return;
    }
    const id = target || sessionStorage.getItem(key) || '';
    if (!id && !(IN_DESKTOP && pathname === '/espera')) return;
    let cancelled = false;
    async function open() {
      let missing = false;
      const resume = !!id && !target && IN_DESKTOP && pathname === '/espera';
      let ok = await request(
        { type: 'waiting_open', lobbyId: id, accept: IN_DESKTOP },
        false,
        resume
          ? () => {
              missing = true;
            }
          : undefined,
      );
      if (cancelled) return;
      if (!ok && missing) {
        sessionStorage.removeItem(key);
        ok = await request({ type: 'waiting_open', lobbyId: '', accept: true });
      }
      if (!cancelled) set(ok ? '' : 'Convite inválido ou sala indisponível.');
    }
    void open();
    return () => {
      cancelled = true;
    };
  }, [target, pathname, connection, user?.id, request]);
  useEffect(() => {
    if (!IN_DESKTOP) return;
    let disposed = false;
    let polling = false;
    async function poll() {
      if (polling) return;
      polling = true;
      try {
        if (room) status(await desktop.gameStatus().catch(() => undefined));
        if (disposed) return;
        if (pendingClear.current && connection === 'online' && room?.ID === pendingClear.current) {
          if (await request({ type: 'waiting_host', lobbyId: pendingClear.current, message: '' }, true))
            pendingClear.current = null;
        }
        if (!owned.current && room && !launching.current) {
          const raw = sessionStorage.getItem(sessionKey);
          if (!raw) return;
          let saved;
          try {
            saved = JSON.parse(raw);
          } catch {
            sessionStorage.removeItem(sessionKey);
            return;
          }
          if (saved?.room !== room.ID) return;
          const native = await desktop.session();
          if (disposed || owned.current || launching.current) return;
          if (!native?.running || native.id !== saved.id || native.kind !== (saved.host ? 'host' : 'join')) {
            sessionStorage.removeItem(sessionKey);
            return;
          }
          owned.current = { id: native.id, room: room.ID, mode: saved.mode, host: saved.host };
          mark(true);
        }
        const current = owned.current;
        if (!current || disposed) return;
        const s = await desktop.session();
        if (disposed || current !== owned.current) return;
        if (s?.running && s.id === current.id && snapshot && room?.ID !== current.room) {
          await desktop.stop();
          return;
        }
        if (!s?.running || s.id !== current.id) {
          sessionStorage.removeItem(sessionKey);
          roster.current = [];
          owned.current = undefined;
          mark(false);
          if (current.host && room?.ID === current.room) {
            pendingClear.current = current.room;
            if (await request({ type: 'waiting_host', lobbyId: current.room, message: '' }, true))
              pendingClear.current = null;
          }
        } else if (
          connection === 'online' &&
          room?.ID === current.room &&
          current.host &&
          s.joinCode &&
          current.code !== s.joinCode
        ) {
          if (await request({ type: 'waiting_host', lobbyId: current.room, message: current.mode, code: s.joinCode })) {
            if (disposed || owned.current !== current) return;
            current.code = s.joinCode;
            // The server clears game presence when the host socket drops.
            for (const player of roster.current) {
              void request({
                type: 'waiting_joined',
                lobbyId: current.room,
                message: player.name,
                userId: player.steamId,
              });
            }
          }
        }
      } catch (e) {
        set(toEngineError(e).message);
      } finally {
        polling = false;
      }
    }
    const timer = setInterval(() => void poll(), 2000);
    void poll();
    const off = onDesktop<SessionEvent>(DESKTOP_EVENTS.engine, ({ session, event }) => {
      const current = owned.current;
      if (
        !current?.host ||
        session !== current.id ||
        event?.kind !== 'host' ||
        !['joined', 'left'].includes(String(event.event))
      )
        return;
      const data = event.data as { name?: string; steamId?: string };
      if (!data?.name) return;
      const players = roster.current;
      const index = players.findIndex((p) => (data.steamId ? p.steamId === data.steamId : p.name === data.name));
      if (event.event === 'joined') {
        if (index >= 0 && data.steamId) return;
        players.push({ name: data.name, steamId: data.steamId });
      } else {
        if (index < 0) return;
        players.splice(index, 1);
      }
      if (current.code && connection === 'online')
        void request({
          type: `waiting_${event.event}`,
          lobbyId: current.room,
          message: data.name,
          userId: data.steamId,
        });
    });
    return () => {
      disposed = true;
      clearInterval(timer);
      off();
    };
  }, [room?.ID, snapshot === undefined, sessionKey, connection, request]);
  async function run(mode: string) {
    if (!room || launching.current) return;
    if (pendingClear.current === room.ID) {
      set('Aguardando confirmação do fim do treino.');
      return;
    }
    launching.current = true;
    try {
      set('');
      if (owned.current) {
        if ((await desktop.session())?.id === owned.current.id) await desktop.stop();
        return;
      }
      if (await desktop.gameStatus()) {
        set('Deadlock aberto. Continue nas atividades do grupo ou feche o jogo para iniciar o treino.');
        return;
      }
      const host = room.Leader === snapshot?.self;
      const s = host
        ? await desktop.host(
            mode === 'Duelo' ? 'duelo-meia-noite' : mode === 'Mira' ? 'warmup-mira' : 'warmup-movimento',
          )
        : await desktop.join(snapshot?.code || '');
      roster.current = [];
      if (liveRoom.current !== room.ID) {
        if ((await desktop.session())?.id === s.id) await desktop.stop();
        return;
      }
      owned.current = { id: s.id, room: room.ID, mode, host };
      sessionStorage.setItem(sessionKey, JSON.stringify(owned.current));
      mark(true);
      if (host) await request({ type: 'waiting_host', lobbyId: room.ID, message: mode });
    } catch (e) {
      set(toEngineError(e).message);
    } finally {
      launching.current = false;
    }
  }
  return (
    <Context.Provider
      value={{
        snapshot: user && (!user.id || snapshot?.self === user.id) ? snapshot : undefined,
        request,
        run,
        notice,
        game,
        active,
      }}
    >
      {children}
    </Context.Provider>
  );
}
export function WaitingPill({ children }: { children: ReactNode }) {
  const r = useContext(Context)?.snapshot?.room;
  return r ? (
    <Link to="/espera">
      {r.Queue} · {Object.keys(r.Members).length} no grupo
    </Link>
  ) : (
    children
  );
}
export function WaitingPage() {
  const ctx = useContext(Context);
  const { user, signIn } = useSession();
  const { id } = useParams();
  const navigate = useNavigate();
  const [challenge, edit] = useState('Conquistar o primeiro objetivo juntos?');
  const invalidChallenge = new TextEncoder().encode(challenge.trim()).length > 160;
  const [feedback, set] = useState('');
  const s = ctx?.snapshot,
    r = s?.room;
  if (!ctx || !user || !r || !s || (id && id !== r.ID))
    return (
      <section className="waiting">
        <h1>Sala de espera</h1>
        {!ctx ? (
          'Conecte o app à API.'
        ) : !user ? (
          <>
            <button onClick={signIn}>Entrar com Steam</button>
            {id && !IN_DESKTOP && <a href={`jukejoint://join/wait_${encodeURIComponent(id)}`}>Abrir no app</a>}
          </>
        ) : (
          ctx.notice || (s?.room === null ? 'Sala encerrada.' : 'Aguardando sala…')
        )}{' '}
        <Link to="/">Voltar</Link>
      </section>
    );
  const leader = r.Leader === s.self && IN_DESKTOP;
  const members = Object.entries(r.Members);
  const send = (action: string, message?: string) => ctx.request({ type: `waiting_${action}`, message, lobbyId: r.ID });
  return (
    <main className="waiting">
      <h1>Sala de espera</h1>
      <p>
        Fila escolhida pelo líder · {r.Queue}
        {ctx.game !== undefined && (ctx.game ? ' · Deadlock aberto' : ' · Deadlock fechado')}
      </p>
      {leader &&
        ['Pré-fila', 'Ranked', 'Standard', 'Street Brawl'].map((q) => (
          <button key={q} aria-pressed={q === r.Queue} onClick={() => send('queue', q)}>
            {q}
          </button>
        ))}
      <section>
        <h2>Grupo · {members.length}</h2>
        {members.map(([uid, m]) => (
          <p key={uid}>
            {m.Name}
            {r.Players?.some((p) => p.ID === uid) ? ' · No treino' : ''}
            {uid === r.Leader ? ' · Líder' : ''} · {m.Ready ? 'Pronto' : 'Aguardando'} {m.Vote && ' · ' + m.Vote}
          </p>
        ))}
        <button onClick={() => ctx.request({ type: 'waiting_ready', lobbyId: r.ID, ready: !r.Members[s.self]?.Ready })}>
          Alternar prontidão
        </button>
        <button
          onClick={() => {
            const appOnly = IN_DESKTOP && !SITE_URL;
            void navigator.clipboard
              .writeText(appOnly ? `jukejoint://join/wait_${r.ID}` : (SITE_URL || location.origin) + '/espera/' + r.ID)
              .then(
                () => set(appOnly ? 'Convite exclusivo para o app copiado' : 'Convite copiado'),
                () => set('Falha ao copiar'),
              );
          }}
        >
          Copiar convite
        </button>
        <button
          disabled={ctx.active}
          onClick={async () => {
            if (await send('leave')) {
              sessionStorage.removeItem('jj.waiting.' + user.id);
              navigate('/');
            }
          }}
        >
          {leader ? 'Encerrar sala' : 'Sair'}
        </button>
        <p role="status">{feedback}</p>
      </section>
      <section>
        <h2>Aquecimento {r.Mode && '· ' + r.Mode}</h2>
        {!IN_DESKTOP ? (
          <>
            <a href={`jukejoint://join/wait_${r.ID}`}>Abrir no app</a> ·{' '}
            <Link to="/instalar">Instalar app para treinar</Link>
          </>
        ) : ctx.active ? (
          <button onClick={() => ctx.run('')}>Encerrar treino</button>
        ) : leader ? (
          ['Mira', 'Movimento', 'Duelo'].map((m) => (
            <button key={m} onClick={() => ctx.run(m)}>
              {m}
            </button>
          ))
        ) : r.Mode === 'Duelo' && (r.Players?.length || 0) >= 2 ? (
          <p>Duelo lotado · 2 de 2</p>
        ) : s.code ? (
          <button onClick={() => ctx.run(r.Mode)}>Entrar no treino</button>
        ) : (
          'Aguardando o líder'
        )}
        {r.Mode && r.Mode !== 'Duelo' && (
          <p>
            Para repetir, digite no chat {r.Mode === 'Mira' ? '/warmup mira' : '/movimento'} ou /competicao para
            disputar 30 segundos de mira.
          </p>
        )}
        {r.Players?.length ? (
          <p>
            No treino ·{' '}
            {r.Players.filter((p) => !r.Members[p.ID])
              .map((p) => p.Name)
              .join(', ') || 'grupo identificado'}
          </p>
        ) : null}
        <p role="status">{ctx.notice}</p>
      </section>
      <section>
        <h2>Desafio da partida</h2>
        {leader && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!invalidChallenge && challenge.trim()) void send('event', challenge.trim());
            }}
          >
            <input
              aria-label="Desafio"
              aria-invalid={invalidChallenge}
              value={challenge}
              onChange={(e) => edit(e.target.value)}
            />
            {invalidChallenge && <p role="alert">O desafio excede 160 bytes.</p>}
            <button disabled={invalidChallenge || !challenge.trim()}>Iniciar votação</button>
          </form>
        )}
        {r.Challenge ? (
          <>
            <p>{r.Challenge}</p>
            {['Sim', 'Não'].map((v) => (
              <button
                key={v}
                aria-pressed={r.Members[s.self]?.Vote === v}
                onClick={() => ctx.request({ type: 'waiting_vote', message: v, lobbyId: r.ID, revision: r.Revision })}
              >
                {v} · {members.filter(([, m]) => m.Vote === v).length}
              </button>
            ))}
          </>
        ) : (
          'Aguardando proposta do líder.'
        )}
      </section>
    </main>
  );
}
