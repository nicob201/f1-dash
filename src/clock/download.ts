// Una descarga del reloj: pide, valida, anota qué partes de la web cambian y guarda.
// "Todavía no" se reintenta en el próximo turno; lo que lanza se le avisa al autor.
import { and, eq, inArray, like, sql } from 'drizzle-orm'
import { cause } from '../app'
import { saveCalendar, saveGrid, savePitStops, saveResults, saveStandings, type Db } from '../db/save'
import { drivers, kv, races, results, sessions, standings } from '../db/schema'
import { tableAddsUp } from '../notices/decide'
import { shownSeason } from '../snapshots/refresh'
import { fetchAllPages, fetchJson, HttpError, NotReady } from '../sources/http'
import { parseCalendar, parsePitStops, parseQualifying, parseResults, parseStandings } from '../sources/jolpica'
import { formatLap, knownDrivers, matchSessionKeys, parseGrid, parseSessionResult, parseSessions, sprintQualiRows } from '../sources/openf1'
import type { RaceRow, ResultRow, SessionRow } from '../types'
import { markCalendarSynced, queueParts } from './state'
import type { Job } from './plan'

export type Outcome = 'saved' | 'not-yet'
type SessionJob = Exclude<Job, { dataset: 'calendar' }>

const JOLPICA = 'https://api.jolpi.ca/ergast/f1'
const OPENF1 = 'https://api.openf1.org/v1'
const PATHS = {
  quali: 'qualifying', race: 'results', sprint: 'sprint', 'standings-drivers': 'driverstandings',
  'standings-constructors': 'constructorstandings', 'pit-stops': 'pitstops',
} as const
/** Corren 22. Con menos de esto, la fuente publicó a medias: el aviso no se corrige después. */
const MIN_ROWS = 18

/** Las claves de OpenF1 solo hacen falta para lo que se viene. */
const KEYS_AHEAD = 14 * 24 * 3_600_000

class Unreachable extends Error {}

/** Un "todavía no" no alerta: sin el motivo en los logs solo se puede adivinar. Solo OpenF1: Jolpica da 429 seguido. */
function why(source: Job['source'], reason: string): void {
  if (source === 'openf1') console.log(`openf1 not-yet: ${reason}`)
}

/** `undefined` es "todavía no". */
async function attempt<T>(source: Job['source'], fetcher: typeof fetch, work: (f: typeof fetch) => Promise<T>): Promise<T | undefined> {
  // Lo que lanza el fetcher (tiempo agotado, red) no es lo mismo que un error nuestro al leer la respuesta.
  const reaching: typeof fetch = async (url, init) => {
    try {
      return await fetcher(url, init)
    } catch (error) {
      throw new Unreachable('sin respuesta', { cause: error })
    }
  }
  try {
    return await work(reaching)
  } catch (e) {
    // OpenF1 responde 401 mientras hay una sesión en vivo.
    const waits = e instanceof Unreachable || e instanceof NotReady
      || (e instanceof HttpError && (e.status >= 500 || (source === 'openf1' && e.status === 401)))
    if (!waits) throw e
    why(source, e.cause ? `${e.message}: ${cause(e)}` : e.message)
    return undefined
  }
}

const get = (source: Job['source'], url: string, fetcher: typeof fetch) =>
  attempt(source, fetcher, async (f) => {
    const res = await fetchJson(url, f)
    if (res.kind === 'ok') return res.body
    why(source, `HTTP ${res.kind === 'missing' ? 404 : 429} en ${url}`)
    return undefined
  })

function checkRound(rows: { season: number; round: number }[], job: SessionJob): void {
  if (rows.some((r) => r.season !== job.season || r.round !== job.round)) {
    throw new Error(`La respuesta de ${job.dataset} no es de la ronda ${job.round} de ${job.season}`)
  }
}

/** La página de la carrera y, con el primer resultado de una temporada, las que todavía no existen. */
async function missingPages(db: Db, season: number): Promise<string[]> {
  const [calendar, saved] = await db.batch([
    db.select({ round: races.round }).from(races).where(eq(races.season, season)),
    db.select({ key: kv.key }).from(kv).where(like(kv.key, `race:${season}:%`)),
  ])
  const existing = new Set(saved.map((r) => r.key))
  return calendar.map((r) => `race:${season}:${r.round}`).filter((key) => !existing.has(key))
}

async function saveTable(db: Db, job: SessionJob, body: unknown): Promise<Outcome> {
  const kind = job.dataset === 'standings-drivers' ? 'drivers' : 'constructors'
  const rows = parseStandings(body, kind)
  checkRound(rows, job)
  const [previous, awarded] = await db.batch([
    db.select().from(standings)
      .where(and(eq(standings.season, job.season), eq(standings.round, job.round - 1), eq(standings.kind, kind))),
    db.select({ kind: results.kind, points: results.points }).from(results)
      .where(and(eq(results.season, job.season), eq(results.round, job.round), inArray(results.kind, ['race', 'sprint']))),
  ])
  // Sin el resultado, la copia de la tabla anterior que sirve Jolpica "cerraría": suma cero puntos de más.
  if (!awarded.some((r) => r.kind === 'race') || !tableAddsUp(job.round, rows, previous, awarded)) return 'not-yet'
  await queueParts(db, ['home', 'championship', 'stats'])
  await saveStandings(db, rows)
  return 'saved'
}

/** Lo que la web muestra del calendario. Las claves de OpenF1 no se ven: no cuentan. */
const shown = (raceRows: RaceRow[], sessionRows: SessionRow[]) =>
  JSON.stringify([
    raceRows.map((r) => JSON.stringify([r.round, r.name, r.circuit, r.circuitId, r.locality, r.country])).sort(),
    sessionRows.map((s) => JSON.stringify([s.round, s.kind, s.startsAt.getTime()])).sort(),
  ])

/** Anota lo que cambia en la web y borra las páginas de las rondas que salieron. */
async function calendarChanged(db: Db, season: number, raceRows: RaceRow[]): Promise<void> {
  const current = await shownSeason(db)
  // El año que viene todavía no se muestra: solo aparece en la cuenta regresiva del inicio.
  if (current !== null && season > current) return queueParts(db, ['home'])
  const pages = raceRows.map((r) => `race:${season}:${r.round}`)
  await queueParts(db, ['home', 'championship', 'stats', ...pages])
  await db.delete(kv)
    .where(and(like(kv.key, `race:${season}:%`), sql`${kv.key} not in (select value from json_each(${JSON.stringify(pages)}))`))
}

async function downloadCalendar(db: Db, season: number, now: Date, fetcher: typeof fetch): Promise<Outcome> {
  const body = await get('jolpica', `${JOLPICA}/${season}.json?limit=100`, fetcher)
  if (body === undefined) return 'not-yet'
  const calendar = parseCalendar(body)
  if (calendar.races.some((r) => r.season !== season)) throw new Error(`El calendario recibido no es el de ${season}`)
  // Vacío es un calendario sin publicar: cuenta como carga y no borra nada.
  if (calendar.races.length === 0) {
    await markCalendarSynced(db, season, now)
    return 'saved'
  }

  const [storedRaces, storedSessions] = await db.batch([
    db.select().from(races).where(eq(races.season, season)),
    db.select().from(sessions).where(eq(sessions.season, season)),
  ])
  const keys = new Map(storedSessions.map((s) => [`${s.round}:${s.kind}`, s.openf1Key]))
  let incoming = calendar.sessions.map((s) => ({ ...s, openf1Key: keys.get(`${s.round}:${s.kind}`) ?? null }))
  const t = now.getTime()
  const needsKeys = incoming.some(
    (s) => s.openf1Key === null && s.startsAt.getTime() >= t && s.startsAt.getTime() <= t + KEYS_AHEAD,
  )
  let gotKeys = true
  if (needsKeys) {
    const of1 = await get('openf1', `${OPENF1}/sessions?year=${season}`, fetcher)
    if (of1 === undefined) gotKeys = false
    else incoming = matchSessionKeys(calendar.sessions, parseSessions(of1))
  }

  const changed = shown(storedRaces, storedSessions) !== shown(calendar.races, calendar.sessions)
  const newKeys = incoming.some((s) => s.openf1Key !== null && s.openf1Key !== keys.get(`${s.round}:${s.kind}`))
  if (changed) await calendarChanged(db, season, calendar.races)
  // Sin novedades no se reescribe: mientras falte OpenF1 esto corre cada 10 minutos, y D1 tiene un cupo de escrituras.
  if (changed || newKeys) await saveCalendar(db, calendar.races, incoming)
  // Sin las claves no se da por cargado: se reintenta en 10 minutos.
  if (!gotKeys) return 'not-yet'
  await markCalendarSynced(db, season, now)
  return 'saved'
}

/** Completa con OpenF1 los tiempos de una clasificación ya guardada. Puestos, pilotos y equipos quedan como vinieron. */
async function downloadQualiTimes(db: Db, job: SessionJob & { source: 'openf1' }, fetcher: typeof fetch): Promise<Outcome> {
  const body = await get(job.source, `${OPENF1}/session_result?session_key=${job.sessionKey}`, fetcher)
  if (body === undefined) return 'not-yet'
  const of1 = parseSessionResult(body)
  const stored = await db.select().from(results)
    .where(and(eq(results.season, job.season), eq(results.round, job.round), eq(results.kind, 'quali')))
  const times = new Map(of1.map((r) => [r.carNumber, r.times]))
  const rows = stored.map((r) => {
    const [q1 = null, q2 = null, q3 = null] = times.get(r.carNumber) ?? []
    return { ...r, q1: formatLap(q1), q2: formatLap(q2), q3: formatLap(q3) }
  })
  // El primero corre las tres tandas: sin su Q3 todavía faltan datos. Y se completan una sola vez.
  if (of1.length < MIN_ROWS || !rows.find((r) => r.position === 1)?.q3) {
    why(job.source, `tiempos incompletos (${of1.length} autos)`)
    return 'not-yet'
  }
  await queueParts(db, [`race:${job.season}:${job.round}`])
  await saveResults(db, { drivers: [], constructors: [], results: rows })
  return 'saved'
}

const roundResults = (db: Db, job: SessionJob, kind: ResultRow['kind']) =>
  db.select().from(results).where(and(eq(results.season, job.season), eq(results.round, job.round), eq(results.kind, kind)))

/** La clasificación sprint solo está en OpenF1, que no sabe de pilotos: cada auto se identifica por su número. */
async function downloadSprintQuali(db: Db, job: SessionJob & { source: 'openf1' }, fetcher: typeof fetch): Promise<Outcome> {
  const body = await get(job.source, `${OPENF1}/session_result?session_key=${job.sessionKey}`, fetcher)
  if (body === undefined) return 'not-yet'
  const of1 = parseSessionResult(body)
  // El primero corre las tres tandas: sin su SQ3 todavía faltan datos.
  if (of1.length < MIN_ROWS || (of1.find((r) => r.position === 1)?.times[2] ?? null) === null) {
    why(job.source, `clasificación sprint incompleta (${of1.length} autos)`)
    return 'not-yet'
  }
  const [season, sprint] = await db.batch([
    db.select().from(drivers).where(eq(drivers.season, job.season)),
    roundResults(db, job, 'sprint'),
  ])
  const known = knownDrivers(season, sprint)
  const numbers = new Set(known.map((d) => d.carNumber))
  const unknown = of1.map((r) => r.carNumber).filter((n) => !numbers.has(n)).sort((a, b) => a - b)
  if (unknown.length) {
    why(job.source, `pilotos sin identificar (autos ${unknown.join(', ')})`)
    return 'not-yet'
  }
  await queueParts(db, [`race:${job.season}:${job.round}`])
  await saveResults(db, { drivers: [], constructors: [], results: sprintQualiRows(of1, job.season, job.round, known) })
  return 'saved'
}

/**
 * La clasificación sprint ya guardada, con el piloto y el equipo que dice el resultado de la sprint:
 * antes se la cruzó con lo que había. Vacío si no hay, o si dos filas quedarían con el mismo piloto.
 */
async function correctedSprintQuali(db: Db, job: SessionJob, sprint: ResultRow[]): Promise<ResultRow[]> {
  const stored = await roundResults(db, job, 'sprint_quali')
  const byNumber = new Map(sprint.map((r) => [r.carNumber, r]))
  const rows = stored.map((r) => {
    const exact = byNumber.get(r.carNumber)
    return exact ? { ...r, driverId: exact.driverId, constructorId: exact.constructorId } : r
  })
  const ids = rows.map((r) => r.driverId)
  const twice = [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))]
  if (twice.length === 0) return rows
  console.log(`clasificación sprint ${job.season}:${job.round} sin corregir: quedaría repetido ${twice.join(', ')}`)
  return []
}

export async function runDownload(db: Db, job: Job, now: Date, fetcher: typeof fetch = fetch): Promise<Outcome> {
  if (job.dataset === 'calendar') return downloadCalendar(db, job.season, now, fetcher)
  if (job.dataset === 'quali-times') return downloadQualiTimes(db, job, fetcher)
  if (job.dataset === 'sprint-quali') return downloadSprintQuali(db, job, fetcher)
  const page = `race:${job.season}:${job.round}`

  if (job.dataset === 'grid' || job.dataset === 'sprint-grid') {
    const kind = job.dataset === 'grid' ? 'race' as const : 'sprint' as const
    const body = await get(job.source, `${OPENF1}/starting_grid?session_key=${job.sessionKey}`, fetcher)
    const grid = body === undefined ? [] : parseGrid(body)
    // Se guarda una sola vez y sale sin aclaración: a medias no sirve.
    if (grid.length < MIN_ROWS) {
      // Sin respuesta, el motivo ya quedó anotado.
      if (body !== undefined) why(job.source, `grilla incompleta (${grid.length} autos)`)
      return 'not-yet'
    }
    await saveGrid(db, grid.map((g) => ({ ...g, season: job.season, round: job.round, kind, source: 'openf1' })))
    return 'saved'
  }

  const url = `${JOLPICA}/${job.season}/${job.round}/${PATHS[job.dataset]}.json`

  if (job.dataset === 'pit-stops') {
    const bodies = await attempt(job.source, fetcher, (f) => fetchAllPages(url, async () => {}, f))
    const stops = (bodies ?? []).flatMap(parsePitStops)
    if (stops.length === 0) return 'not-yet'
    checkRound(stops, job)
    await queueParts(db, [page])
    await savePitStops(db, stops)
    return 'saved'
  }

  const body = await get(job.source, `${url}?limit=100`, fetcher)
  if (body === undefined) return 'not-yet'
  if (job.dataset === 'standings-drivers' || job.dataset === 'standings-constructors') {
    // Una lista vacía no tiene ronda que comprobar: tampoco cierra.
    return saveTable(db, job, body)
  }

  const parsed = job.dataset === 'quali' ? parseQualifying(body) : parseResults(body, job.dataset)
  checkRound(parsed.results, job)
  if (parsed.results.length < MIN_ROWS) return 'not-yet'
  // En el mismo guardado que el resultado de la sprint: entran las dos o ninguna.
  const corrected = job.dataset === 'sprint' ? await correctedSprintQuali(db, job, parsed.results) : []
  // Las partes van antes de guardar: si se corta en el medio, a lo sumo se rearma de más.
  await queueParts(db, job.dataset === 'race' ? [page, 'home', ...(await missingPages(db, job.season))] : [page])
  await saveResults(db, { ...parsed, results: [...parsed.results, ...corrected] })
  return 'saved'
}
