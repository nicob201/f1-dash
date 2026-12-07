// Lo que el reloj lee y anota en D1. Corre cada minuto: nunca lee la temporada entera.
import { and, asc, eq, gte, inArray, like, lt, lte, sql } from 'drizzle-orm'
import type { Db } from '../db/save'
import { grids, kv, notices, pending, pitStops, results, sessions, standings } from '../db/schema'
import { hasTimes, type SeasonData } from '../notices/data'
import type { SessionRow } from '../types'
import { GIVE_UP, type Dataset, type Have } from './plan'

const HOUR = 3_600_000
/** Hacia atrás, hasta una hora después de abandonar una sesión, para avisar qué quedó sin cargar; hacia adelante, para llegar a la previa. */
const BEHIND = GIVE_UP + HOUR
const AHEAD = 48 * HOUR
const SENT_DAYS = 7 * 24 * HOUR
/** Un reclamo de hace un mes ya no repite avisos ni alertas de sesión, que se abandonan antes. La de nombres sí vuelve, si sigue sin resolver: es un recordatorio. */
const KEEP = 30 * 24 * HOUR
const CALENDAR_KEY = 'clock:calendar:'

export type ClockState = {
  sessions: SessionRow[]
  data: Pick<SeasonData, 'season' | 'results' | 'standings'>[]
  have: Have
  sent: ReadonlySet<string>
  calendarSyncedAt: ReadonlyMap<number, Date>
}

export async function loadClockState(db: Db, now: Date): Promise<ClockState> {
  const t = now.getTime()
  const [near, claimed, synced] = await db.batch([
    db.select().from(sessions)
      .where(and(gte(sessions.startsAt, new Date(t - BEHIND)), lte(sessions.startsAt, new Date(t + AHEAD)))),
    db.select({ key: notices.key }).from(notices).where(gte(notices.claimedAt, new Date(t - SENT_DAYS))),
    db.select().from(kv).where(like(kv.key, `${CALENDAR_KEY}%`)),
  ])

  const data: ClockState['data'] = []
  const have = new Set<string>()
  for (const season of new Set(near.map((s) => s.season))) {
    const rounds = [...new Set(near.filter((s) => s.season === season).map((s) => s.round))]
    const [results_, standings_, grids_, pits] = await db.batch([
      db.select().from(results).where(and(eq(results.season, season), inArray(results.round, rounds))),
      // La ronda anterior hace falta para saber si una tabla cierra.
      db.select().from(standings)
        .where(and(eq(standings.season, season), inArray(standings.round, [...rounds, ...rounds.map((r) => r - 1)]))),
      db.select({ round: grids.round, kind: grids.kind }).from(grids)
        .where(and(eq(grids.season, season), inArray(grids.round, rounds))),
      db.selectDistinct({ round: pitStops.round }).from(pitStops)
        .where(and(eq(pitStops.season, season), inArray(pitStops.round, rounds))),
    ])
    data.push({ season, results: results_, standings: standings_ })

    const add = (round: number, dataset: Dataset) => {
      if (rounds.includes(round)) have.add(`${season}:${round}:${dataset}`)
    }
    for (const r of results_) {
      add(r.round, r.kind === 'sprint_quali' ? 'sprint-quali' : r.kind)
      if (r.kind === 'quali' && hasTimes([r])) add(r.round, 'quali-times')
    }
    for (const s of standings_) add(s.round, `standings-${s.kind}`)
    for (const g of grids_) add(g.round, g.kind === 'race' ? 'grid' : 'sprint-grid')
    for (const p of pits) add(p.round, 'pit-stops')
  }

  return {
    sessions: near,
    data,
    have,
    sent: new Set(claimed.map((c) => c.key)),
    calendarSyncedAt: new Map(synced.map((r) => [Number(r.key.slice(CALENDAR_KEY.length)), new Date(Number(r.value))])),
  }
}

/** `true` solo para la primera ejecución que lo pide. */
export async function claim(db: Db, key: string, now: Date): Promise<boolean> {
  const won = await db.insert(notices).values({ key, claimedAt: now }).onConflictDoNothing().returning()
  return won.length > 0
}

export async function release(db: Db, key: string): Promise<void> {
  await db.delete(notices).where(eq(notices.key, key))
}

/** Volver a anotar una parte le reinicia los intentos: si se estaba armando, ya no se da por hecha. */
export async function queueParts(db: Db, parts: string[]): Promise<void> {
  if (parts.length === 0) return
  // La lista va en un solo parámetro: D1 admite 100 por query. El `where true` lo pide SQLite antes de `on conflict`.
  await db.run(sql`insert into ${pending} (part) select value from json_each(${JSON.stringify(parts)}) where true
    on conflict (part) do update set tries = 0`)
}

export type Taken = { part: string; tries: number }

/** La de menos intentos y, entre iguales, la más vieja. El intento se suma antes de armarla: si corta, pasa atrás. */
export async function takePart(db: Db): Promise<Taken | null> {
  const [next] = await db.select().from(pending).orderBy(asc(pending.tries), sql`rowid`).limit(1)
  if (!next) return null
  const tries = next.tries + 1
  await db.update(pending).set({ tries }).where(eq(pending.part, next.part))
  return { part: next.part, tries }
}

/** Si mientras tanto se volvió a anotar, queda pendiente: se armó con datos viejos. */
export async function donePart(db: Db, { part, tries }: Taken): Promise<void> {
  await db.delete(pending).where(and(eq(pending.part, part), eq(pending.tries, tries)))
}

/** Se llama una vez por día y por calendario: de paso limpia los reclamos viejos. */
export async function markCalendarSynced(db: Db, season: number, now: Date): Promise<void> {
  const value = String(now.getTime())
  await db.batch([
    db.insert(kv).values({ key: `${CALENDAR_KEY}${season}`, value }).onConflictDoUpdate({ target: kv.key, set: { value } }),
    db.delete(notices).where(lt(notices.claimedAt, new Date(now.getTime() - KEEP))),
  ])
}
