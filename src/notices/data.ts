// La temporada tal como sale de la base, y las búsquedas que comparten los mensajes.
import type { ConstructorRow, DriverRow, GridRow, RaceRow, ResultKind, ResultRow, SessionRow, StandingRow } from '../types'

export type SeasonData = {
  season: number
  races: RaceRow[]
  sessions: SessionRow[]
  drivers: DriverRow[]
  constructors: ConstructorRow[]
  results: ResultRow[]
  standings: StandingRow[]
  grids: GridRow[]
}

const byPosition = <T extends { position: number | null }>(a: T, b: T) => (a.position ?? Infinity) - (b.position ?? Infinity)

export function raceOf(d: SeasonData, round: number): RaceRow {
  const race = d.races.find((r) => r.round === round)
  if (!race) throw new Error(`No existe la ronda ${round} en ${d.season}`)
  return race
}

export const resultsOf = (d: Pick<SeasonData, 'results'>, round: number, kind: ResultKind): ResultRow[] =>
  d.results.filter((r) => r.round === round && r.kind === kind).sort(byPosition)

export const standingsOf = (d: Pick<SeasonData, 'standings'>, round: number, kind: StandingRow['kind']): StandingRow[] =>
  d.standings.filter((s) => s.round === round && s.kind === kind).sort(byPosition)

/** Jolpica puede publicar la clasificación solo con los puestos, como en Qatar 2026. */
export const hasTimes = (rows: Pick<ResultRow, 'q1' | 'q2' | 'q3'>[]): boolean => rows.some((r) => r.q1 || r.q2 || r.q3)

export const driverCode = (d: SeasonData, driverId: string): string =>
  d.drivers.find((x) => x.driverId === driverId)?.code ?? driverId.slice(0, 3).toUpperCase()

export const lastRound = (rows: { round: number }[]): number | null =>
  rows.length ? Math.max(...rows.map((r) => r.round)) : null

/** La última ronda con las dos tablas: con una sola, la otra saldría vacía. */
export function lastCompleteStandingsRound(d: SeasonData): number | null {
  const has = (round: number, kind: StandingRow['kind']) => d.standings.some((s) => s.round === round && s.kind === kind)
  return lastRound(d.standings.filter((s) => has(s.round, 'drivers') && has(s.round, 'constructors')))
}
