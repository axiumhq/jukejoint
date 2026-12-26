import { replays as msg } from '../../web/src/i18n/replays';
import { getLocale } from '../../web/src/i18n/locale';
import { useMemo, useRef } from 'react';
import { heroes } from './heroes';
import { items } from './items';
import { LineReport, Duels } from './LineReport';
import { rememberMe } from './me';
import type { View } from './Tactical';
import { imageFor, itemName } from './MatchPanel';
import { clock, inventoryAt, matchTick, type Moment, type Replay, type Scene } from './replay';
import { describe, matchEnd, reviewDeaths, scoreboard, type DeathReview, type Line, type Verdict } from './review';
import { color, side } from './WorldMap';

const num = (n: number | null | undefined) => (n == null ? '—' : n.toLocaleString(getLocale()));
const verdicts = (): Record<Verdict, string> => ({
  review: msg.worth,
  trade: msg.trade,
  unclear: msg.unclear,
});
const levels = () => ({ low: msg.low, medium: msg.medium });

const getColumns = (): [label: string, title: string, value: (l: Line) => number | null | undefined][] => [
  ['Souls', msg.netWorth, (l) => l.worth],
  [msg.perMinute, msg.spm, (l) => l.perMinute],
  [msg.damage, msg.heroDamage, (l) => l.score?.damage],
  [msg.objectives, msg.objectiveDamage, (l) => l.score?.objective],
  [msg.healing, msg.totalHealing, (l) => l.score?.healing],
  ['LH', 'Last hits', (l) => l.score?.lastHits],
  ['Denies', msg.denies, (l) => l.score?.denies],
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
  const columns = getColumns();
  const best = columns.map(([, , value]) => Math.max(...lines.map((l) => value(l) ?? 0)));
  return (
    <table className="board">
      {[2, 3].map((team) => (
        <tbody key={team}>
          <tr>
            <th scope="col" style={{ color: color(team) }}>
              {side(team)}
            </th>
            <th scope="col" title={msg.kda}>
              {msg.abbr}
            </th>
            {columns.map(([label, title]) => (
              <th key={label} scope="col" title={title}>
                {label}
              </th>
            ))}
            <th scope="col" title={msg.reviewDeaths}>
              {msg.review}
            </th>
          </tr>
          {lines
            .filter((l) => l.team === team)
            .map((l) => {
              const player = scene.tracks[l.slot - 1]?.name;
              const image = imageFor('hero', l.hero);
              const deaths = scene.events.filter((e) => !e.site && e.slot === l.slot).length;
              return (
                <tr key={l.slot} className={l.slot === selected ? 'selected' : ''} onClick={() => select(l.slot)}>
                  <th scope="row">
                    <button aria-pressed={l.slot === selected}>
                      {image && <img src={image} alt="" />}
                      <span className="identity">
                        {player && <bdi title={player}>{player}</bdi>}
                        <span>{heroes[l.hero] ?? '#' + l.hero}</span>
                      </span>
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
  portrait,
  watch,
}: {
  item: DeathReview;
  moment: Moment;
  time: string;
  name: (slot: number) => string;
  portrait?: string;
  watch: () => void;
}) {
  const text = describe(item, name);
  const kill = moment.kill;
  // The catalogue only has items. An ability stays unnamed instead of showing a number.
  const weapon = kill && items[kill.ability] && itemName(kill.ability);
  return (
    <li className={item.verdict}>
      <div>
        <time>{time}</time>
        {portrait && <img width="36" height="36" src={portrait} alt="" />}
        <strong>{!kill ? msg.unknownKiller : kill.killer ? msg.killedBy + name(kill.killer) : msg.otherDeath}</strong>
        <button onClick={watch} aria-label={msg.watch(time)}>
          {msg.review}
        </button>
      </div>
      {kill && (weapon || kill.helpers.length > 0) && (
        <p>
          {[
            weapon && msg.weapon(weapon),
            kill.helpers.length && msg.help(new Intl.ListFormat(getLocale()).format(kill.helpers.map(name))),
          ]
            .filter(Boolean)
            .join(' ')}
        </p>
      )}
      <p>{[text.reason, ...text.objectives].join(' ')}</p>
      <small>
        {verdicts()[item.verdict]}
        {item.confidence && ', ' + levels()[item.confidence]}
      </small>
      {item.verdict !== 'unclear' && text.doubts.length > 0 && <small>{text.doubts.join(' ')}</small>}
    </li>
  );
}

export function PostMatch({
  scene,
  game,
  measured,
  view,
  analyze,
  selected,
  me,
  setMe,
  onSelect,
  wanted,
  onWanted,
  watch,
}: {
  scene: Scene;
  game: Replay;
  /** Whether the reader recorded the match clock. */
  measured: boolean;
  view: Exclude<View, 'replay'>;
  analyze: () => void;
  selected: number;
  me: string | null;
  setMe: (name: string | null) => void;
  onSelect: (slot: number) => void;
  wanted?: boolean;
  onWanted: (wanted: boolean | undefined) => void;
  watch: (moment: Moment) => void;
}) {
  const focusAnalysis = useRef(false);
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
    const character = hero ? (heroes[hero] ?? msg.heroId + hero) : msg.unknown;
    const player = scene.tracks[slot - 1]?.name;
    return player ? player + ' · ' + character : character;
  };
  const time = (tick: number) => clock(matchTick(scene.pauses, tick) / game.hz);
  const sum = (team: number, value: (l: Line) => number | null | undefined) =>
    lines.filter((l) => l.team === team).reduce((n, l) => n + (value(l) ?? 0), 0);
  const track = scene.tracks[selected - 1]!;
  const line = lines[selected - 1]!;
  const mine = reviews.map((item, i) => ({ item, moment: moments[i]! })).filter((d) => d.item.slot === selected);
  const worth = mine.filter((d) => d.item.verdict === 'review');
  // Without a highlighted death, start with the whole list instead of an empty one.
  const all = wanted ?? !worth.length;
  const shown = all ? mine : worth;
  const killers = new Map<number, number>();
  for (const { moment } of mine) {
    const id = moment.kill?.killer;
    if (id) killers.set(id, (killers.get(id) ?? 0) + 1);
  }
  const [nemesis] = [...killers].sort((a, b) => b[1] - a[1]);
  const duplicate = scene.tracks.some((t) => t !== track && t.name === track.name);
  const isMe = !duplicate && !!track.name && track.name === me;
  const inventory = view === 'board' ? inventoryAt(track, end?.tick ?? game.ticks) : [];

  return (
    <div className="post-match">
      <section className="result" aria-label={msg.result}>
        <h2 style={{ color: end && color(end.winner) }}>{end ? msg.win + side(end.winner) : msg.noResult}</h2>
        <dl>
          <div>
            <dt>{msg.duration}</dt>
            <dd>{(measured ? '' : msg.until) + time(end?.tick ?? game.ticks)}</dd>
          </div>
          {(kills2 || kills3) && (
            <div>
              <dt>{msg.kills}</dt>
              <dd>
                <b style={{ color: color(2) }}>{kills2 ? sum(2, (l) => l.score?.kills) : '—'}</b> :{' '}
                <b style={{ color: color(3) }}>{kills3 ? sum(3, (l) => l.score?.kills) : '—'}</b>
              </dd>
            </div>
          )}
          {lines.every((l) => l.worth !== null) && (
            <div>
              <dt>Souls</dt>
              <dd>
                <b style={{ color: color(2) }}>{num(sum(2, (l) => l.worth))}</b> :{' '}
                <b style={{ color: color(3) }}>{num(sum(3, (l) => l.worth))}</b>
              </dd>
            </div>
          )}
        </dl>
      </section>
      <div className="match-player">
        <div className="player-choice" style={{ color: color(track.team) }}>
          {imageFor('hero', track.hero) && <img src={imageFor('hero', track.hero)} alt="" />}
          <select value={selected} aria-label={msg.players} onChange={(e) => onSelect(+e.target.value)}>
            {[2, 3].map((team) => (
              <optgroup key={team} label={side(team)}>
                {scene.tracks
                  .filter((t) => t.team === team)
                  .map((t) => (
                    <option key={t.slot} value={t.slot}>
                      {name(t.slot)}
                    </option>
                  ))}
              </optgroup>
            ))}
          </select>
        </div>
        {track.name && (
          <button
            disabled={duplicate}
            aria-pressed={isMe}
            title={duplicate ? msg.duplicate : msg.remember}
            onClick={() => setMe(rememberMe(isMe ? null : track.name!))}
          >
            {isMe ? msg.selectedMe : msg.me}
          </button>
        )}
        {view !== 'analysis' && (
          <button
            className="primary"
            onClick={() => {
              focusAnalysis.current = true;
              analyze();
            }}
          >
            {msg.analyze} ({mine.length})
          </button>
        )}
      </div>
      {view === 'report' && (
        <LineReport
          measured={measured}
          scene={scene}
          game={game}
          selected={selected}
          lines={lines}
          select={onSelect}
          watch={watch}
          name={name}
        />
      )}
      {view === 'board' && (
        <div className="match-board">
          <section className="scores" aria-label={msg.board}>
            <p>{msg.boardHelp}</p>
            {!scene.tracks.some((t) => t.name) && <p>{msg.noNames}</p>}
            <Board
              lines={lines}
              scene={scene}
              selected={selected}
              select={onSelect}
              toReview={(slot) => reviews.filter((r) => r.slot === slot && r.verdict === 'review').length}
            />
            {!scored && <p>{msg.rescore}</p>}
          </section>
          <div className="board-detail">
            <section>
              <h2>
                {msg.inventory} · {heroes[track.hero]}
              </h2>
              <ul>
                {inventory.map((id, i) => (
                  <li key={i}>
                    {imageFor('item', id) && <img src={imageFor('item', id)} alt="" />}
                    {itemName(id)}
                  </li>
                ))}
              </ul>
              {!inventory.length && <p>{track.trades.length ? msg.noItems : msg.noInventory}</p>}
            </section>
            <Duels scene={scene} game={game} selected={selected} name={name} />
          </div>
        </div>
      )}
      {view === 'analysis' && (
        <section className="deaths" aria-label={msg.deathsOf + name(selected)}>
          <header>
            <h2
              tabIndex={-1}
              ref={(heading) => {
                if (heading && focusAnalysis.current) {
                  focusAnalysis.current = false;
                  heading.focus();
                }
              }}
            >
              {name(selected)}
            </h2>
          </header>
          <p>
            {mine.length === 0
              ? line.score?.deaths
                ? msg.missingTime
                : msg.noDeaths
              : msg.dead(clock(line.dead)) +
                (nemesis && nemesis[1] > 1 ? msg.nemesis(name(nemesis[0]), nemesis[1], mine.length) : '')}
          </p>
          {mine.length > 0 && (
            <div className="switch" role="group" aria-label={msg.shown}>
              <button aria-pressed={!all} onClick={() => onWanted(false)}>
                {msg.worth} ({worth.length})
              </button>
              <button aria-pressed={all} onClick={() => onWanted(true)}>
                {msg.all} ({mine.length})
              </button>
            </div>
          )}
          <ol key={selected + String(all)} tabIndex={0} aria-label={msg.list}>
            {shown.map(({ item, moment }) => (
              <Death
                key={item.tick}
                item={item}
                moment={moment}
                time={time(item.tick)}
                name={name}
                portrait={
                  moment.kill?.killer ? imageFor('hero', scene.tracks[moment.kill.killer - 1]!.hero) : undefined
                }
                watch={() => watch(moment)}
              />
            ))}
          </ol>
          {mine.length > 0 && !shown.length && <p>{msg.none}</p>}
          <small>{msg.caution}</small>
        </section>
      )}
    </div>
  );
}
