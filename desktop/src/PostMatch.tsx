import { useMemo, useState } from 'react';
import { heroes } from './heroes';
import { items } from './items';
import { imageFor } from './MatchPanel';
import { clock, matchTick, type Moment, type Replay, type Scene } from './replay';
import { describe, matchEnd, reviewDeaths, scoreboard, type DeathReview, type Line, type Verdict } from './review';
import { color, side } from './WorldMap';

const ME = 'replays.me';
const format = new Intl.NumberFormat('pt-BR');
const num = (n: number | null | undefined) => (n == null ? '—' : format.format(n));
const list = new Intl.ListFormat('pt-BR');
const verdicts: Record<Verdict, string> = {
  review: 'Vale rever',
  trade: 'Provável troca',
  unclear: 'Sem conclusão',
};
const levels = { low: 'confiança baixa', medium: 'confiança média' };

function saved() {
  try {
    return localStorage.getItem(ME);
  } catch {
    return null;
  }
}

const columns: [label: string, title: string, value: (l: Line) => number | null | undefined][] = [
  ['Souls', 'Patrimônio no fim da partida', (l) => l.worth],
  ['Por min', 'Souls por minuto', (l) => l.perMinute],
  ['Dano', 'Dano em heróis', (l) => l.score?.damage],
  ['Objetivos', 'Dano em objetivos', (l) => l.score?.objective],
  ['Cura', 'Cura total', (l) => l.score?.healing],
  ['LH', 'Last hits', (l) => l.score?.lastHits],
  ['Denies', 'Orbes negados', (l) => l.score?.denies],
];

function Board({
  lines,
  scene,
  selected,
  select,
  toReview,
}: {
  lines: Line[];
  scene: Scene;
  selected: number;
  select: (slot: number) => void;
  toReview: (slot: number) => number;
}) {
  const best = columns.map(([, , value]) => Math.max(...lines.map((l) => value(l) ?? 0)));
  return (
    <table className="board">
      {[2, 3].map((team) => (
        <tbody key={team}>
          <tr>
            <th scope="col" style={{ color: color(team) }}>
              {side(team)}
            </th>
            <th scope="col" title="Abates, mortes e assistências">
              A / M / A
            </th>
            {columns.map(([label, title]) => (
              <th key={label} scope="col" title={title}>
                {label}
              </th>
            ))}
            <th scope="col" title="Mortes que valem rever">
              Rever
            </th>
          </tr>
          {lines
            .filter((l) => l.team === team)
            .map((l) => {
              const image = imageFor('hero', l.hero);
              const deaths = scene.events.filter((e) => !e.site && e.slot === l.slot).length;
              return (
                <tr key={l.slot} className={l.slot === selected ? 'selected' : ''} onClick={() => select(l.slot)}>
                  <th scope="row">
                    <button aria-pressed={l.slot === selected}>
                      {image && <img src={image} alt="" />}
                      <span>{heroes[l.hero] ?? '#' + l.hero}</span>
                    </button>
                  </th>
                  <td>{l.score ? `${l.score.kills} / ${l.score.deaths} / ${l.score.assists}` : `— / ${deaths} / —`}</td>
                  {columns.map(([label, , value], i) => {
                    const v = value(l);
                    return (
                      <td key={label} className={v && v === best[i] ? 'best' : ''}>
                        {num(v)}
                      </td>
                    );
                  })}
                  <td>{toReview(l.slot) || '—'}</td>
                </tr>
              );
            })}
        </tbody>
      ))}
    </table>
  );
}

function Death({
  item,
  moment,
  time,
  name,
  watch,
}: {
  item: DeathReview;
  moment: Moment;
  time: string;
  name: (slot: number) => string;
  watch: () => void;
}) {
  const text = describe(item, name);
  const kill = moment.kill;
  // The catalogue only has items. An ability stays unnamed instead of showing a number.
  const weapon = kill && items[kill.ability];
  return (
    <li className={item.verdict}>
      <div>
        <time>{time}</time>
        <strong>
          {!kill ? 'Autor não registrado' : kill.killer ? 'Abatido por ' + name(kill.killer) : 'Abatido fora de duelo'}
        </strong>
        <button onClick={watch} aria-label={`Rever a morte de ${time} no mapa`}>
          Rever
        </button>
      </div>
      {kill && (weapon || kill.helpers.length > 0) && (
        <p>{[weapon && `Com ${weapon}.`, kill.helpers.length && `Ajuda de ${list.format(kill.helpers.map(name))}.`]
            .filter(Boolean)
            .join(' ')}</p>
      )}
      <p>{[text.reason, ...text.objectives].join(' ')}</p>
      <small>
        {verdicts[item.verdict]}
        {item.confidence && ', ' + levels[item.confidence]}
      </small>
      {item.verdict !== 'unclear' && text.doubts.length > 0 && <small>{text.doubts.join(' ')}</small>}
    </li>
  );
}

export function PostMatch({
  scene,
  game,
  measured,
  selected: savedSlot,
  onSelect,
  wanted,
  onWanted,
  watch,
}: {
  scene: Scene;
  game: Replay;
  /** Whether the reader recorded the match clock. */
  measured: boolean;
  selected?: number;
  onSelect?: (slot: number) => void;
  wanted?: boolean;
  onWanted?: (wanted: boolean | undefined) => void;
  watch: (moment: Moment) => void;
}) {
  const [me, setMe] = useState(saved);
  const [localSelected, setLocalSelected] = useState(
    () => scene.tracks.find((t) => t.name && t.name === me)?.slot ?? 1,
  );
  const [localWanted, setLocalWanted] = useState<boolean>();
  const selected = savedSlot ?? localSelected;
  const choose = onSelect ?? setLocalSelected;
  const wantedAll = onWanted ? wanted : localWanted;
  const showAll = onWanted ?? setLocalWanted;
  const reviews = useMemo(() => reviewDeaths(scene, game, measured), [scene, game, measured]);
  const lines = useMemo(() => scoreboard(scene, game), [scene, game]);
  const moments = useMemo(() => scene.events.filter((e) => !e.site), [scene]);
  const end = matchEnd(scene);
  const scored = lines.some((l) => l.score);
  const teamScored = (team: number) => {
    const members = lines.filter((l) => l.team === team);
    return members.length > 0 && members.every((l) => l.score);
  };
  const kills2 = teamScored(2);
  const kills3 = teamScored(3);
  const name = (slot: number) => {
    const hero = game.heroes[slot - 1]?.[1];
    return hero ? (heroes[hero] ?? 'Herói #' + hero) : 'Desconhecido';
  };
  const time = (tick: number) => clock(matchTick(scene.pauses, tick) / game.hz);
  const sum = (team: number, value: (l: Line) => number | null | undefined) =>
    lines.filter((l) => l.team === team).reduce((n, l) => n + (value(l) ?? 0), 0);
  const track = scene.tracks[selected - 1]!;
  const line = lines[selected - 1]!;
  const mine = reviews.map((item, i) => ({ item, moment: moments[i]! })).filter((d) => d.item.slot === selected);
  const worth = mine.filter((d) => d.item.verdict === 'review');
  // Without a highlighted death, start with the whole list instead of an empty one.
  const all = wantedAll ?? !worth.length;
  const shown = all ? mine : worth;
  const killers = new Map<number, number>();
  for (const { moment } of mine) {
    const id = moment.kill?.killer;
    if (id) killers.set(id, (killers.get(id) ?? 0) + 1);
  }
  const [nemesis] = [...killers].sort((a, b) => b[1] - a[1]);
  const isMe = !!track.name && track.name === me;

  function select(slot: number) {
    choose(slot);
    showAll(undefined);
  }

  function remember() {
    const next = isMe ? null : track.name!;
    setMe(next);
    try {
      if (next) localStorage.setItem(ME, next);
      else localStorage.removeItem(ME);
    } catch {
      /* sem storage: vale só nesta abertura */
    }
  }

  return (
    <div className="post-match">
      <section className="result" aria-label="Resultado">
        <h2 style={{ color: end && color(end.winner) }}>
          {end ? 'Vitória da equipe ' + side(end.winner) : 'Resultado não registrado'}
        </h2>
        <dl>
          <div>
            <dt>Duração</dt>
            <dd>{(measured ? '' : 'Até ') + time(end?.tick ?? game.ticks)}</dd>
          </div>
          {(kills2 || kills3) && (
            <div>
              <dt>Abates</dt>
              <dd>
                <b style={{ color: color(2) }}>{kills2 ? sum(2, (l) => l.score?.kills) : '—'}</b> a{' '}
                <b style={{ color: color(3) }}>{kills3 ? sum(3, (l) => l.score?.kills) : '—'}</b>
              </dd>
            </div>
          )}
          {lines.every((l) => l.worth !== null) && (
            <div>
              <dt>Souls</dt>
              <dd>
                <b style={{ color: color(2) }}>{num(sum(2, (l) => l.worth))}</b> a{' '}
                <b style={{ color: color(3) }}>{num(sum(3, (l) => l.worth))}</b>
              </dd>
            </div>
          )}
        </dl>
      </section>
      <section className="scores" aria-label="Placar">
        <Board
          lines={lines}
          scene={scene}
          selected={selected}
          select={select}
          toReview={(slot) => reviews.filter((r) => r.slot === slot && r.verdict === 'review').length}
        />
        {!scored && <p>Reimporte o .dem com o leitor atualizado para ver abates, dano e quem causou cada morte.</p>}
      </section>
      <section className="deaths" aria-label={'Mortes de ' + name(selected)}>
        <header>
          <h2>{name(selected)}</h2>
          {track.name && (
            <button aria-pressed={isMe} onClick={remember} title="O app abre as próximas partidas neste jogador">
              {isMe ? 'Este sou eu ✓' : 'Este sou eu'}
            </button>
          )}
        </header>
        <p>
          {mine.length === 0
            ? 'Nenhuma morte nesta partida.'
            : `Fora de jogo por ${clock(line.dead)}.` +
              (nemesis && nemesis[1] > 1 ? ` ${name(nemesis[0])} causou ${nemesis[1]} das ${mine.length} mortes.` : '')}
        </p>
        {mine.length > 0 && (
          <div className="switch" role="group" aria-label="Mortes exibidas">
            <button aria-pressed={!all} onClick={() => showAll(false)}>
              Vale rever ({worth.length})
            </button>
            <button aria-pressed={all} onClick={() => showAll(true)}>
              Todas ({mine.length})
            </button>
          </div>
        )}
        <ol key={selected + String(all)} tabIndex={0} aria-label="Lista de mortes">
          {shown.map(({ item, moment }) => (
            <Death
              key={item.tick}
              item={item}
              moment={moment}
              time={time(item.tick)}
              name={name}
              watch={() => watch(moment)}
            />
          ))}
        </ol>
        {mine.length > 0 && !shown.length && <p>Nenhuma se destacou pelos dados do replay.</p>}
        <small>“Vale rever” não quer dizer erro. O replay não mostra o que a pessoa via.</small>
      </section>
    </div>
  );
}
