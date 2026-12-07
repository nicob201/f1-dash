// El detalle de una carrera. Una sección sin datos no se muestra.
import { arDate } from '../../src/format/es'
import type { DriverRef, QualiLine, RaceSnapshot, ResultLine, Track } from '../../src/snapshots/types'
import { resultPending, trackFacts } from '../lib'
import { Async, DriverTag, FastestNote, Link, PositionChip, RIGHT, Schedule, Section, useJson, useTitle, WIDE, type Column } from '../ui'

export function Race({ season, round }: { season: number; round: number }) {
  const [state, retry] = useJson<RaceSnapshot>(`/api/races/${season}/${round}`)
  return (
    <Async state={state} retry={retry}>
      {(race) => <Detail race={race} />}
    </Async>
  )
}

function Arrow({ season, round, label, symbol }: { season: number; round: number; label: string; symbol: string }) {
  return (
    <Link
      href={`/carreras/${season}/${round}`}
      aria-label={label}
      title={label}
      className="slant grid h-9 w-11 place-items-center bg-panel text-lg font-bold hover:bg-line"
    >
      <span aria-hidden>{symbol}</span>
    </Link>
  )
}

const driver = <T extends DriverRef>(): Column<T> => ({
  head: 'Piloto',
  cell: (r) => <DriverTag color={r.color} label={r.code} title={`${r.name}, ${r.team}`} />,
})
const names = <T extends DriverRef>(): Column<T>[] => [
  { head: 'Nombre', cell: (r) => r.name, className: WIDE },
  { head: 'Equipo', cell: (r) => r.team, className: WIDE },
]
const position = <T extends { finish: string }>(): Column<T> => ({
  head: 'Pos',
  cell: (r) => <PositionChip finish={r.finish} />,
  className: 'w-11',
})

/** Las dos clasificaciones: la sprint llama SQ a sus tandas. */
const qualiColumns = (prefix: 'Q' | 'SQ'): Column<QualiLine>[] => [
  position(),
  driver(),
  ...(['q1', 'q2', 'q3'] as const).map((q, i) => ({
    head: `${prefix}${i + 1}`,
    cell: (r: QualiLine) => r[q] ?? '—',
    className: `${RIGHT} text-[13px]`,
  })),
]

/** La vuelta rápida va en violeta y además se dice, para que no dependa del color. */
const time: Column<ResultLine> = {
  head: 'Tiempo',
  cell: (r) =>
    r.fastest ? (
      <span className="font-bold text-fastest" title="Vuelta rápida">
        {r.time ?? r.note ?? '—'}
        <span className="sr-only"> (vuelta rápida)</span>
      </span>
    ) : (
      (r.time ?? r.note ?? '—')
    ),
  className: RIGHT,
}
const points: Column<ResultLine> = {
  head: 'Pts',
  cell: (r) => <span className="condensed text-base">{r.points || ''}</span>,
  className: RIGHT,
}

function Gained({ value }: { value: number | null }) {
  const [shown, said] =
    value === null
      ? ['—', 'no se calcula']
      : value === 0
        ? ['=', 'sin cambios']
        : value > 0
          ? [`▲ ${value}`, `ganó ${value}`]
          : [`▼ ${-value}`, `perdió ${-value}`]
  return (
    <>
      <span aria-hidden className={value ? '' : 'text-muted'}>
        {shown}
      </span>
      <span className="sr-only">{said}</span>
    </>
  )
}

/** El trazado y los datos del circuito. En la computadora va en la columna de la izquierda. */
function TrackPanel({ track, circuit }: { track: Track; circuit: string }) {
  return (
    <aside
      aria-label="El circuito"
      className="mt-6 flex items-center gap-5 bg-panel p-4 lg:sticky lg:top-6 lg:col-start-1 lg:row-span-2 lg:row-start-1 lg:mt-1 lg:block lg:self-start"
    >
      <svg viewBox="0 0 100 100" role="img" aria-label={`Trazado: ${circuit}`} className="w-28 shrink-0 lg:w-full">
        <path d={track.path} fill="none" stroke="currentColor" strokeWidth={3} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
      </svg>
      <dl className="grow text-sm lg:mt-4">
        {trackFacts(track).map(([label, value]) => (
          <div key={label} className="flex items-baseline justify-between gap-3 border-t border-line py-1.5 first:border-t-0">
            <dt className="text-muted">{label}</dt>
            <dd className="condensed text-base">{value}</dd>
          </div>
        ))}
      </dl>
    </aside>
  )
}

function Detail({ race }: { race: RaceSnapshot }) {
  useTitle(`${race.gp} ${race.season}`)
  const start = race.sessions.find((s) => s.kind === 'race')
  // El código de respaldo puede repetirse; el nombre no.
  const byDriver = (r: DriverRef) => r.name

  return (
    <article
      className={`mx-auto px-6 py-6 ${
        race.track ? 'max-w-5xl lg:grid lg:grid-cols-[15rem_minmax(0,1fr)] lg:grid-rows-[auto_1fr] lg:gap-x-12' : 'max-w-3xl'
      }`}
    >
      <header className="lg:col-start-2">
        {/* Las flechas van arriba para que el título use todo el ancho en mobile. */}
        <div className="flex items-center justify-between gap-4">
          <p className="text-[13px] text-muted">
            Ronda {race.round} de {race.rounds}
            {start && `, ${arDate(new Date(start.startsAt))}`}
          </p>
          <nav aria-label="Otras carreras" className="flex gap-2">
            {race.prev !== null && <Arrow season={race.season} round={race.prev} label="Carrera anterior" symbol="←" />}
            {race.next !== null && <Arrow season={race.season} round={race.next} label="Carrera siguiente" symbol="→" />}
          </nav>
        </div>
        <h1 className="title-gp mt-1.5 mb-1.5 text-5xl sm:text-6xl">{race.gp}</h1>
        <p className="text-sm text-muted">{race.circuit}</p>
      </header>

      {race.track && <TrackPanel track={race.track} circuit={race.circuit} />}

      <div className="lg:col-start-2">
        {race.race.length === 0 && (
          <div className="mt-8">
            {resultPending(race, new Date()) && <p className="mb-4 bg-panel px-4 py-3">Todavía no tenemos el resultado.</p>}
            <Schedule sessions={race.sessions} />
          </div>
        )}

        <Section
          title="Resultado"
          rows={race.race}
          rowKey={byDriver}
          columns={[
            position(),
            driver(),
            ...names<ResultLine>(),
            time,
            points,
            { head: 'Posiciones', cell: (r) => <Gained value={r.gained} />, className: RIGHT },
          ]}
        >
          {race.fastest && <FastestNote fastest={race.fastest} />}
          <p className="mt-1 text-xs text-muted">Posiciones: las ganadas o perdidas desde la grilla.</p>
        </Section>

        <Section
          title="Sprint"
          rows={race.sprint}
          rowKey={byDriver}
          columns={[position(), driver(), ...names<ResultLine>(), time, points]}
        />

        <Section title="Clasificación" rows={race.quali} rowKey={byDriver} columns={qualiColumns('Q')} />

        <Section title="Clasificación sprint" rows={race.sprintQuali ?? []} rowKey={byDriver} columns={qualiColumns('SQ')} />

        <Section
          title="Paradas en boxes"
          rows={race.pits}
          rowKey={(r) => `${r.name} ${r.stop}`}
          columns={[
            driver(),
            { head: 'Parada', cell: (r) => r.stop, className: RIGHT },
            { head: 'Vuelta', cell: (r) => r.lap, className: RIGHT },
            { head: 'Duración', cell: (r) => r.duration ?? '—', className: RIGHT },
          ]}
        />
      </div>
    </article>
  )
}
