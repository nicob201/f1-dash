// La lógica del front, sin React: se prueba sola.
import type { HomeSnapshot, RaceInfo, RaceSnapshot, Track } from '../src/snapshots/types'

export type Route =
  | { page: 'home' }
  | { page: 'races' }
  | { page: 'race'; season: number; round: number }
  | { page: 'championship' }
  | { page: 'stats' }
  | { page: 'notFound' }

export function matchRoute(pathname: string): Route {
  const path = pathname.replace(/(.)\/$/, '$1')
  if (path === '/') return { page: 'home' }
  if (path === '/carreras') return { page: 'races' }
  if (path === '/campeonato') return { page: 'championship' }
  if (path === '/stats') return { page: 'stats' }
  // La misma dirección que arma el mensaje de la carrera.
  const race = /^\/carreras\/(\d+)\/(\d+)$/.exec(path)
  return race ? { page: 'race', season: Number(race[1]), round: Number(race[2]) } : { page: 'notFound' }
}

export type Loaded<T> = { status: 'ok'; data: T } | { status: 'notFound' } | { status: 'error' }

export async function loadJson<T>(url: string, fetcher: typeof fetch = (...args) => fetch(...args)): Promise<Loaded<T>> {
  try {
    const res = await fetcher(url)
    if (res.status === 404) return { status: 'notFound' }
    if (!res.ok) return { status: 'error' }
    return { status: 'ok', data: (await res.json()) as T }
  } catch {
    return { status: 'error' }
  }
}

/** El enlace del botón, o null. Solo va a t.me: acepta "@canal" o un enlace de invitación. */
export function channelUrl(value: string | null): string | null {
  if (!value) return null
  if (/^@\w+$/.test(value)) return `https://t.me/${value.slice(1)}`
  return value.startsWith('https://t.me/') ? value : null
}

const startOf = (race: RaceInfo): number => {
  const session = race.sessions.find((s) => s.kind === 'race')
  return session ? Date.parse(session.startsAt) : NaN
}

export function nextRace(home: HomeSnapshot, now: Date): { kind: 'race'; race: RaceInfo } | { kind: 'unpublished'; season: number } {
  const race = [...home.races, ...home.upcoming.races].find((r) => startOf(r) > now.getTime())
  return race ? { kind: 'race', race } : { kind: 'unpublished', season: home.upcoming.season }
}

export function countdown(target: Date, now: Date) {
  const minutes = Math.max(0, Math.floor((target.getTime() - now.getTime()) / 60_000))
  return { days: Math.floor(minutes / 1440), hours: Math.floor(minutes / 60) % 24, minutes: minutes % 60 }
}

/** Ya pasó la hora de largada y no hay resultado. No afirma que se haya corrido. */
export const resultPending = (race: RaceSnapshot, now: Date): boolean => race.race.length === 0 && startOf(race) <= now.getTime()

/** Las cuatro cifras de la altitud van sin punto, como pide la RAE. */
export const trackFacts = (t: Track): [string, string][] => [
  ['Longitud', `${(t.length / 1000).toFixed(3).replace('.', ',')} km`],
  ['Altitud', `${t.altitude} m`],
  ['Inaugurado en', String(t.opened)],
  ['Primer GP', String(t.firstGp)],
]

/**
 * Separa posiciones verticales (en % desde arriba) para que ninguna quede a menos de `gap` de otra,
 * sin pasar de `max`. Devuelve en el orden de entrada.
 */
export function spreadLabels(ys: number[], gap: number, max: number): number[] {
  const order = ys.map((_, i) => i).sort((a, b) => ys[a]! - ys[b]!)
  const out = [...ys]
  for (let k = 1; k < order.length; k++) out[order[k]!] = Math.max(out[order[k]!]!, out[order[k - 1]!]! + gap)
  const last = order.at(-1)
  if (last !== undefined && out[last]! > max) {
    out[last] = max
    for (let k = order.length - 2; k >= 0; k--) out[order[k]!] = Math.min(out[order[k]!]!, out[order[k + 1]!]! - gap)
  }
  return out
}

export const formatAverage = (v: number | null): string => (v === null ? '—' : v.toFixed(1).replace('.', ','))
export const formatGained = (v: number): string => (v > 0 ? `+${v}` : String(v))

export const chartNote = (lines: { dashed: boolean }[]): string =>
  `Ronda en el eje horizontal. Los cinco primeros, en color${lines.some((l) => l.dashed) ? '; el compañero de equipo, punteado' : ''}.`

/**
 * El `d` de una línea del gráfico. Un null corta la línea; un punto suelto va como segmento de largo cero,
 * que el extremo redondeado dibuja como un punto (un `M` solo no se ve).
 */
export function linePath(points: (number | null)[], x: (i: number) => number, y: (p: number) => number): string {
  return points
    .map((p, i) => {
      if (p === null) return ''
      const xy = `${x(i)},${y(p)}`
      const starts = i === 0 || points[i - 1] === null
      const alone = starts && (i === points.length - 1 || points[i + 1] === null)
      return starts ? `M${xy}${alone ? `L${xy}` : ''}` : `L${xy}`
    })
    .join('')
}
