// Arma una sola parte de la web y lee solo lo que esa parte usa: el reloj tiene 10 ms de CPU.
// Los JSON son los mismos que arma buildSnapshots, que sigue para los scripts.
import { and, desc, eq, gte, inArray, sql } from 'drizzle-orm'
import { saveSnapshots, type Db } from '../db/save'
import { circuits, constructors, drivers, pitStops, races, results, sessions, standings } from '../db/schema'
import type { SeasonData } from '../notices/data'
import { homeSnapshot, raceSnapshot } from '../snapshots/build'
import { championshipSnapshot } from '../snapshots/championship'
import { shownSeason } from '../snapshots/refresh'
import { statsSnapshot } from '../snapshots/stats'

const racesOf = (db: Db, season: number) => db.select().from(races).where(eq(races.season, season))
const sessionsOf = (db: Db, season: number) => db.select().from(sessions).where(eq(sessions.season, season))
const driversOf = (db: Db, season: number) => db.select().from(drivers).where(eq(drivers.season, season))
const constructorsOf = (db: Db, season: number) => db.select().from(constructors).where(eq(constructors.season, season))

/** La última ronda con las dos tablas, o null. De ahí en adelante son las únicas que miran las partes. */
async function lastTables(db: Db, season: number): Promise<number | null> {
  const [last] = await db.select({ round: standings.round }).from(standings)
    .where(eq(standings.season, season))
    .groupBy(standings.round)
    .having(sql`count(distinct ${standings.kind}) = 2`)
    .orderBy(desc(standings.round)).limit(1)
  return last?.round ?? null
}

const empty = (season: number): SeasonData => ({
  season, races: [], sessions: [], drivers: [], constructors: [], results: [], standings: [], grids: [],
})

async function home(db: Db, season: number) {
  const from = (await lastTables(db, season)) ?? 0
  const [r, s, d, c, re, st, nextRaces, nextSessions] = await db.batch([
    racesOf(db, season), sessionsOf(db, season), driversOf(db, season), constructorsOf(db, season),
    db.select().from(results).where(and(eq(results.season, season), eq(results.kind, 'race'))),
    db.select().from(standings).where(and(eq(standings.season, season), gte(standings.round, from))),
    racesOf(db, season + 1), sessionsOf(db, season + 1),
  ])
  return homeSnapshot(
    { ...empty(season), races: r, sessions: s, drivers: d, constructors: c, results: re, standings: st },
    { season: season + 1, races: nextRaces, sessions: nextSessions },
  )
}

async function race(db: Db, season: number, round: number) {
  const [r, s, d, c, re, pits, tracks] = await db.batch([
    racesOf(db, season),
    db.select().from(sessions).where(and(eq(sessions.season, season), eq(sessions.round, round))),
    driversOf(db, season), constructorsOf(db, season),
    db.select().from(results).where(and(eq(results.season, season), eq(results.round, round))),
    db.select().from(pitStops).where(and(eq(pitStops.season, season), eq(pitStops.round, round))),
    db.select().from(circuits).where(inArray(
      circuits.id,
      db.select({ id: races.circuitId }).from(races).where(and(eq(races.season, season), eq(races.round, round))),
    )),
  ])
  if (!r.some((x) => x.round === round)) return null
  return raceSnapshot({ ...empty(season), races: r, sessions: s, drivers: d, constructors: c, results: re }, pits, round, tracks)
}

async function championship(db: Db, season: number) {
  const from = await lastTables(db, season)
  if (from === null) return null
  const [d, c, driverTables, teamTables] = await db.batch([
    driversOf(db, season), constructorsOf(db, season),
    // El gráfico usa los puntos de pilotos de todas las rondas.
    db.select().from(standings).where(and(eq(standings.season, season), eq(standings.kind, 'drivers'))),
    db.select().from(standings)
      .where(and(eq(standings.season, season), eq(standings.kind, 'constructors'), gte(standings.round, from))),
  ])
  return championshipSnapshot({ ...empty(season), drivers: d, constructors: c, standings: [...driverTables, ...teamTables] })
}

async function stats(db: Db, season: number) {
  const from = await lastTables(db, season)
  if (from === null) return null
  const [s, d, c, re, st] = await db.batch([
    sessionsOf(db, season), driversOf(db, season), constructorsOf(db, season),
    db.select().from(results).where(and(eq(results.season, season), inArray(results.kind, ['quali', 'race']))),
    db.select().from(standings).where(and(eq(standings.season, season), gte(standings.round, from))),
  ])
  return statsSnapshot({ ...empty(season), sessions: s, drivers: d, constructors: c, results: re, standings: st })
}

async function build(db: Db, part: string) {
  const page = /^race:(\d+):(\d+)$/.exec(part)
  if (page) return race(db, Number(page[1]), Number(page[2]))
  const builders = { home, championship, stats }
  if (!Object.hasOwn(builders, part)) return null
  const season = await shownSeason(db)
  return season === null ? null : builders[part as keyof typeof builders](db, season)
}

/** Si no hay con qué armarla, no escribe ni borra: queda lo último guardado. */
export async function buildPart(db: Db, part: string): Promise<void> {
  const value = await build(db, part)
  // Sin temporadas, saveSnapshots no borra ninguna página.
  if (value !== null) await saveSnapshots(db, [{ key: part, value: JSON.stringify(value) }], [])
}
