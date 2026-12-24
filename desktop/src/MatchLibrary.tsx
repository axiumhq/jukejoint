import { useEffect, useRef, useState } from 'react';
import { imageFor } from './MatchPanel';
import { heroes } from './heroes';
import { fileSize, filterMatches, heroIds, validDate } from './library';
import type { BrokenMatch, Filter, Library, SavedMatch } from './library';
import { clock, matchTick } from './replay';

const heroName = (id: number) => heroes[id] ?? 'Herói #' + id;
const format = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'medium' });
const day = (seconds: number) => format.format(seconds * 1000);
const count = (n: number, one: string, many: string) => n + ' ' + (n === 1 ? one : many);

export function MatchInfo({ item }: { item: SavedMatch }) {
  const date = validDate(item.date);
  const imported = validDate(item.importedAt);
  const length = clock(matchTick(item.pauses ?? [], item.ticks) / item.hz);
  return (
    <span className="match-info">
      <strong>#{item.match}</strong>
      <span title={item.pauses ? undefined : 'Pode incluir pausas. Reimporte para corrigir.'}>
        {item.pauses ? length : 'Até ' + length}
      </span>
      <span>{date ? 'Jogada em ' + day(date) : 'Data desconhecida'}</span>
      <span>{imported ? 'Importada em ' + day(imported) : 'Importação sem data'}</span>
      <span>{fileSize(item.bytes)}</span>
    </span>
  );
}

function Team({ ids }: { ids: number[] }) {
  return (
    <span className="lineup">
      {ids.map((id) => {
        const image = imageFor('hero', id);
        return image ? (
          <img key={id} src={image} alt={heroName(id)} title={heroName(id)} />
        ) : (
          <span key={id}>{heroName(id)}</span>
        );
      })}
    </span>
  );
}

function DeleteDialog({
  item,
  close,
  confirm,
}: {
  item: BrokenMatch;
  close: () => void;
  confirm: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!ref.current?.open) ref.current?.showModal();
  }, []);
  return (
    <dialog ref={ref} onClose={close} aria-labelledby="delete-title" aria-describedby="delete-text">
      <h2 id="delete-title">Excluir a partida #{item.match}?</h2>
      <div id="delete-text">
        <p>Isso apaga a cópia da biblioteca e libera {fileSize(item.bytes)}.</p>
        <p>O arquivo .dem original não é alterado. Para rever a partida, importe esse arquivo de novo.</p>
      </div>
      <div className="dialog-actions">
        <button autoFocus onClick={() => ref.current?.close()}>
          Cancelar
        </button>
        <button
          className="danger"
          onClick={() => {
            ref.current?.close();
            confirm();
          }}
        >
          Excluir partida
        </button>
      </div>
    </dialog>
  );
}

export function MatchLibrary({
  library,
  filter,
  setFilter,
  last,
  busy,
  open,
  remove,
}: {
  library: Library;
  filter: Filter;
  setFilter: (filter: Filter) => void;
  last: number | undefined;
  busy: boolean;
  open: (match: number) => void;
  remove: (item: BrokenMatch) => Promise<void>;
}) {
  const [target, setTarget] = useState<BrokenMatch>();
  const heading = useRef<HTMLHeadingElement>(null);
  const lastOpen = useRef<HTMLButtonElement>(null);
  useEffect(() => lastOpen.current?.focus(), []);
  const { matches, broken } = library;
  const shown = filterMatches(matches, filter, Date.now() / 1000);
  const options = heroIds(matches).sort((a, b) => heroName(a).localeCompare(heroName(b)));

  async function confirm(item: BrokenMatch) {
    await remove(item);
    heading.current?.focus();
  }
  const deleteButton = (item: BrokenMatch) => (
    <button disabled={busy} aria-label={`Excluir partida #${item.match}`} onClick={() => setTarget(item)}>
      Excluir
    </button>
  );

  return (
    <section className="library">
      <div className="match">
        <h2 ref={heading} tabIndex={-1}>
          {count(matches.length, 'partida', 'partidas')} · {fileSize(library.bytes)} em disco
        </h2>
        <div className="filters">
          <label>
            Herói
            <select value={filter.hero} onChange={(e) => setFilter({ ...filter, hero: +e.target.value })}>
              <option value={0}>Todos</option>
              {options.map((id) => (
                <option key={id} value={id}>
                  {heroName(id)}
                </option>
              ))}
            </select>
          </label>
          <label>
            Período
            <select value={filter.days} onChange={(e) => setFilter({ ...filter, days: +e.target.value })}>
              <option value={0}>Todo</option>
              <option value={7}>Últimos 7 dias</option>
              <option value={30}>Últimos 30 dias</option>
              <option value={90}>Últimos 90 dias</option>
              <option value={365}>Últimos 365 dias</option>
            </select>
          </label>
        </div>
      </div>
      <div role="status">
        {(filter.hero > 0 || filter.days > 0) && (
          <p>
            {count(shown.matches.length, 'partida encontrada', 'partidas encontradas')}.
            {shown.imported && ' Sem a data da partida, o período usa a data de importação.'}
            {shown.undated > 0 && ` ${count(shown.undated, 'partida', 'partidas')} sem data fora do resultado.`}
          </p>
        )}
      </div>
      <ul>
        {broken.map((item) => (
          <li key={item.match} className="broken">
            <div>
              <span className="match-info">
                <strong>#{item.match}</strong>
                <span>Dados danificados</span>
                <span>{fileSize(item.bytes)}</span>
              </span>
              <p>Exclua a cópia e importe o .dem de novo.</p>
            </div>
            {deleteButton(item)}
          </li>
        ))}
        {shown.matches.map((item) => (
          <li key={item.match}>
            <button
              ref={item.match === last ? lastOpen : undefined}
              className="open"
              onClick={() => open(item.match)}
            >
              <MatchInfo item={item} />
              <span className="lineups">
                <Team ids={item.heroes.slice(0, 6).map(([, id]) => id)} />
                <small>vs</small>
                <Team ids={item.heroes.slice(6).map(([, id]) => id)} />
              </span>
            </button>
            {deleteButton(item)}
          </li>
        ))}
      </ul>
      {matches.length > 0 && !shown.matches.length && (
        <button onClick={() => setFilter({ hero: 0, days: 0 })}>Limpar filtros</button>
      )}
      {target && (
        <DeleteDialog
          key={target.match}
          item={target}
          close={() => setTarget(undefined)}
          confirm={() => void confirm(target)}
        />
      )}
    </section>
  );
}
