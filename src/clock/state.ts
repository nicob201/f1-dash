// Lo que el reloj lee y anota en D1. Corre cada minuto: nunca lee la temporada entera.
import { and, asc, eq, gte, inArray, like, lte, sql } from 'drizzle-orm'
import type { Db } from '../db/save'
import { grids, kv, notices, pending, pitStops, results, sessions, standings } from '../db/schema'
import type { SeasonData } from '../notices/data'
import type { SessionRow } from '../types'
import type { Dataset, Have } from './plan'

const HOUR = 3_600_000
/** Hacia atrás, hasta que el reloj abandona una sesión; hacia adelante, para llegar a la previa. */
const BEHIND = 72 * HOUR
const AHEAD = 48 * HOUR
const SENT_DAYS = 7 * 24 * HOUR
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
      db.select({ round: grids.round }).from(grids)
        .where(and(eq(grids.season, season), eq(grids.kind, 'race'), inArray(grids.round, rounds))),
      db.selectDistinct({ round: pitStops.round }).from(pitStops)
        .where(and(eq(pitStops.season, season), inArray(pitStops.round, rounds))),
    ])
    data.push({ season, results: results_, standings: standings_ })

    const add = (round: number, dataset: Dataset) => {
      if (rounds.includes(round)) have.add(`${season}:${round}:${dataset}`)
    }
    for (const r of results_) if (r.kind === 'quali' || r.kind === 'race') add(r.round, r.kind)
    for (const s of standings_) add(s.round, `standings-${s.kind}`)
    for (const g of grids_) add(g.round, 'grid')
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

/** Volver a anotar una parte no le borra los intentos. */
export async function queueParts(db: Db, parts: string[]): Promise<void> {
  // La lista va en un solo parámetro: D1 admite 100 por query.
  if (parts.length === 0) return
  await db.run(sql`insert or ignore into ${pending} (part) select value from json_each(${JSON.stringify(parts)})`)
}

/** La de menos intentos y, entre iguales, la más vieja. El intento se suma antes de armarla: si corta, pasa atrás. */
export async function takePart(db: Db): Promise<string | null> {
  const [next] = await db.select().from(pending).orderBy(asc(pending.tries), sql`rowid`).limit(1)
  if (!next) return null
  await db.update(pending).set({ tries: next.tries + 1 }).where(eq(pending.part, next.part))
  return next.part
}

export async function donePart(db: Db, part: string): Promise<void> {
  await db.delete(pending).where(eq(pending.part, part))
}

export async function markCalendarSynced(db: Db, season: number, now: Date): Promise<void> {
  const value = String(now.getTime())
  await db.insert(kv).values({ key: `${CALENDAR_KEY}${season}`, value }).onConflictDoUpdate({ target: kv.key, set: { value } })
}
