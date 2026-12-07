// Qué se descarga en esta ejecución y qué dato está atrasado. Pura, como decideNotices.
import type { SessionRow } from '../types'

export type Dataset =
  | 'quali' | 'quali-times' | 'grid' | 'race' | 'standings-drivers' | 'standings-constructors' | 'pit-stops'
  | 'sprint-quali' | 'sprint-grid' | 'sprint'
/** Las que se le piden a OpenF1: necesitan la clave de una clasificación. */
type FromOpenF1 = 'quali-times' | 'grid' | 'sprint-quali' | 'sprint-grid'
/** `temporada:ronda:dataset` de lo que ya está guardado. */
export type Have = ReadonlySet<string>
export type Job =
  | { source: 'jolpica'; dataset: Exclude<Dataset, FromOpenF1>; season: number; round: number }
  | { source: 'openf1'; dataset: FromOpenF1; season: number; round: number; sessionKey: number }
  | { source: 'jolpica'; dataset: 'calendar'; season: number }
/** `until`: cuándo se deja de pedir. Desde ahí, `gaveUp`: el dato no se va a cargar solo. */
export type Late = {
  dataset: 'quali' | 'quali-times' | 'race' | 'standings-drivers' | 'standings-constructors' | 'sprint-quali' | 'sprint'
  season: number; round: number; until: Date; gaveUp: boolean
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE
export const GIVE_UP = 72 * HOUR
const LATE = 6 * HOUR
const GRID_WINDOW = 3 * HOUR

type SessionDataset = Exclude<Dataset, FromOpenF1>
// Qué trae cada sesión, en el orden en que se pide, y cuánto después del inicio termina.
const RESULTS: Partial<Record<SessionRow['kind'], { end: number; chain: SessionDataset[] }>> = {
  sprint: { end: 60 * MINUTE, chain: ['sprint'] },
  quali: { end: 60 * MINUTE, chain: ['quali'] },
  race: { end: 120 * MINUTE, chain: ['race', 'standings-drivers', 'standings-constructors', 'pit-stops'] },
}

const onTurn = (now: number, from: number, every: number) =>
  (Math.floor(now / MINUTE) - Math.floor(from / MINUTE)) % every === 0

export function planDownloads(input: {
  sessions: SessionRow[]
  have: Have
  calendarSyncedAt: ReadonlyMap<number, Date>
  now: Date
}): { jobs: Job[]; late: Late[] } {
  const { have, calendarSyncedAt } = input
  const now = input.now.getTime()
  const jolpica: Job[] = []
  const openf1: Job[] = []
  const late: Late[] = []

  // La sesión que empezó más tarde va primero: es la que se queda con el turno de Jolpica.
  for (const s of [...input.sessions].sort((a, b) => b.startsAt.getTime() - a.startsAt.getTime())) {
    const { season, round } = s
    const start = s.startsAt.getTime()
    const missing = (dataset: Dataset) => !have.has(`${season}:${round}:${dataset}`)
    const until = start + GIVE_UP
    const gaveUp = now >= until
    const lateOf = (dataset: Late['dataset']): Late => ({ dataset, season, round, until: new Date(until), gaveUp })

    const sibling = (kind: SessionRow['kind']) =>
      input.sessions.find((q) => q.season === season && q.round === round && q.kind === kind)

    if (s.kind === 'race') {
      const from = start - GRID_WINDOW
      const sessionKey = sibling('quali')?.openf1Key
      if (sessionKey && missing('grid') && now >= from && now < start && onTurn(now, from, 5)) {
        openf1.push({ source: 'openf1', dataset: 'grid', season, round, sessionKey })
      }
    }
    if (s.kind === 'sprint') {
      const from = start - GRID_WINDOW
      const sessionKey = sibling('sprint_quali')?.openf1Key
      // Un minuto corrida: sin eso cae siempre con la clasificación sprint, y hay un solo pedido de OpenF1 por ejecución.
      if (sessionKey && missing('sprint-grid') && now >= from && now < start && onTurn(now, from + MINUTE, 5)) {
        openf1.push({ source: 'openf1', dataset: 'sprint-grid', season, round, sessionKey })
      }
    }
    // La clasificación sprint solo existe en OpenF1.
    if (s.kind === 'sprint_quali' && missing('sprint-quali')) {
      const from = start + 45 * MINUTE
      if (!gaveUp && s.openf1Key && now >= from && onTurn(now, from, now < from + LATE ? 5 : 30)) {
        openf1.push({ source: 'openf1', dataset: 'sprint-quali', season, round, sessionKey: s.openf1Key })
      }
      if (now >= from + LATE) late.push(lateOf('sprint-quali'))
    }

    const results = RESULTS[s.kind]
    if (!results) continue

    // Los tiempos que Jolpica no trajo salen de OpenF1. La grilla va antes: se agrega primero, por ser la carrera.
    if (s.kind === 'quali' && !missing('quali') && missing('quali-times')) {
      const from = start + results.end
      if (!gaveUp && s.openf1Key && now >= from && onTurn(now, from, now < from + LATE ? 5 : 30)) {
        openf1.push({ source: 'openf1', dataset: 'quali-times', season, round, sessionKey: s.openf1Key })
      }
      if (now >= from + LATE) late.push(lateOf('quali-times'))
    }
    const from = start + results.end
    const dataset = results.chain.find(missing)
    if (!dataset || now < from) continue
    if (!gaveUp && onTurn(now, from, now < from + LATE ? 2 : 30)) jolpica.push({ source: 'jolpica', dataset, season, round })
    // Sin paradas la web sigue entera: no vale una alerta.
    if (now >= from + LATE && dataset !== 'pit-stops') late.push(lateOf(dataset))
  }

  // Las tablas no cierran sin los puntos de la sprint: si las dos tocan, va la sprint. Sin esperarla, una cancelada no frena la carrera.
  // Las paradas son lo menos urgente y no alertan: ceden el turno a cualquier otro dato de sesión.
  const rank = (j: Job) => (j.dataset === 'sprint' ? 0 : j.dataset === 'pit-stops' ? 2 : 1)
  jolpica.sort((a, b) => rank(a) - rank(b))

  const year = input.now.getUTCFullYear()
  const stale = [year, year + 1].find((y) => now - (calendarSyncedAt.get(y)?.getTime() ?? 0) >= 24 * HOUR)
  if (stale !== undefined && input.now.getUTCMinutes() % 10 === 0) {
    jolpica.push({ source: 'jolpica', dataset: 'calendar', season: stale })
  }

  return { jobs: [...jolpica.slice(0, 1), ...openf1.slice(0, 1)], late }
}
