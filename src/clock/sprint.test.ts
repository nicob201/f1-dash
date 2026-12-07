// Ensayo: el reloj corre minuto a minuto sobre un fin de semana con sprint (Singapur 2026, ronda 17), con
// respuestas reales. Las horas a las que llega cada una son supuestos: no se midió ninguna sprint.
import { env } from 'cloudflare:workers'
import { drizzle } from 'drizzle-orm/d1'
import { saveCalendar, saveCircuits, saveResults, saveStandings } from '../db/save'
import { tracks } from '../notices/__fixtures__/season'
import { buildSnapshots } from '../snapshots/refresh'
import type { RaceSnapshot } from '../snapshots/types'
import calendar from '../sources/__fixtures__/calendar-2026.json'
import constructors16 from '../sources/__fixtures__/constructorstandings-2026-16.json'
import constructors17 from '../sources/__fixtures__/constructorstandings-2026-17.json'
import drivers16 from '../sources/__fixtures__/driverstandings-2026-16.json'
import drivers17 from '../sources/__fixtures__/driverstandings-2026-17.json'
import of1Grid from '../sources/__fixtures__/of1-grid-11379.json'
import of1SprintQuali from '../sources/__fixtures__/of1-result-11379.json'
import of1Sessions from '../sources/__fixtures__/of1-sessions-2026.json'
import pits17 from '../sources/__fixtures__/pitstops-2026-17.json'
import quali17 from '../sources/__fixtures__/qualifying-2026-17.json'
import results16 from '../sources/__fixtures__/results-2026-16.json'
import results17 from '../sources/__fixtures__/results-2026-17.json'
import sprint17 from '../sources/__fixtures__/sprint-2026-17.json'
import { parseCalendar, parseResults, parseStandings } from '../sources/jolpica'
import { matchSessionKeys, parseSessions } from '../sources/openf1'
import { tick, type ClockEnv } from './run'

const db = drizzle(env.DB)
const CHANNEL = '-1001'
const clockEnv: ClockEnv = {
  DB: env.DB, TELEGRAM_BOT_TOKEN: 't', CHANNEL_ID: CHANNEL, ADMIN_CHAT_ID: '1', NOTIFY_FROM: '2026-10-09T00:00:00Z',
}

const NO_RACES = { MRData: { total: '0', limit: '100', RaceTable: { Races: [] } } }
const NO_TABLES = { MRData: { StandingsTable: { StandingsLists: [] } } }
/** Antes de esta hora Jolpica no tiene las tablas de la ronda 17. */
const TABLES_FROM = '2026-10-11T15:00:00Z'

/** A qué hora aparece cada dato. */
const ARRIVALS = {
  sprintQuali: '2026-10-09T13:40:00Z',
  sprintGrid: '2026-10-10T07:00:00Z',
  sprint: '2026-10-10T10:20:00Z',
  quali: '2026-10-10T14:30:00Z',
  race: '2026-10-11T14:20:00Z',
}

function answer(url: URL, now: Date, at: typeof ARRIVALS): Response {
  const arrived = (from: string) => now.getTime() >= Date.parse(from)
  if (url.host === 'api.openf1.org') {
    const key = url.searchParams.get('session_key')
    const served: Record<string, [string, unknown]> = {
      '/v1/session_result?11379': [at.sprintQuali, of1SprintQuali],
      '/v1/starting_grid?11379': [at.sprintGrid, of1Grid],
    }
    const found = served[`${url.pathname}?${key}`]
    // La grilla de la carrera no tiene respuesta guardada: el aviso usa la clasificación.
    if (!found && url.pathname !== '/v1/starting_grid') throw new Error(`inesperada ${url}`)
    return found && arrived(found[0]) ? Response.json(found[1]) : new Response('{}', { status: 404 })
  }
  const path = url.pathname.replace('/ergast/f1/', '').replace('.json', '')
  if (path === '2026') return Response.json(calendar)
  if (path === '2027') return Response.json(NO_RACES)
  const served: Record<string, [string, unknown]> = {
    '2026/17/qualifying': [at.quali, quali17],
    '2026/17/sprint': [at.sprint, sprint17],
    '2026/17/results': [at.race, results17],
    '2026/17/driverstandings': [TABLES_FROM, drivers17],
    '2026/17/constructorstandings': [TABLES_FROM, constructors17],
    '2026/17/pitstops': [TABLES_FROM, pits17],
  }
  const found = served[path]
  if (!found) throw new Error(`inesperada ${url}`)
  return Response.json(arrived(found[0]) ? found[1] : path.endsWith('standings') ? NO_TABLES : NO_RACES)
}

beforeEach(async () => {
  const tables = ['races', 'sessions', 'drivers', 'constructors', 'results', 'standings', 'pit_stops', 'grids', 'kv', 'circuits', 'notices', 'pending']
  await env.DB.batch(tables.map((t) => env.DB.prepare(`delete from ${t}`)))
  const { races, sessions } = parseCalendar(calendar)
  await saveCalendar(db, races, matchSessionKeys(sessions, parseSessions(of1Sessions)))
  await saveCircuits(db, tracks(races))
  await saveResults(db, parseResults(results16, 'race'))
  await saveStandings(db, [...parseStandings(drivers16, 'drivers'), ...parseStandings(constructors16, 'constructors')])
  await buildSnapshots(db)
})

async function weekend(late: Partial<typeof ARRIVALS> = {}) {
  const at = { ...ARRIVALS, ...late }
  const channel: string[] = []
  const admin: string[] = []
  let earlyTables = 0
  const end = Date.parse('2026-10-11T20:00:00Z')
  for (let t = Date.parse('2026-10-08T12:00:00Z'); t <= end; t += 60_000) {
    const now = new Date(t)
    const fetcher = (async (input: string, init?: RequestInit) => {
      const url = new URL(String(input))
      if (url.host !== 'api.telegram.org') return answer(url, now, at)
      const { chat_id, text } = JSON.parse(String(init!.body)) as { chat_id: string; text: string }
      ;(chat_id === CHANNEL ? channel : admin).push(text)
      return Response.json({ ok: true })
    }) as typeof fetch
    await tick(clockEnv, now, fetcher)
    if (t < Date.parse(TABLES_FROM)) {
      earlyTables += (await env.DB.prepare('select count(*) n from standings where round = 17').first<number>('n'))!
    }
  }

  const sent = (await env.DB.prepare("select key from notices where key not like 'alert:%' and key not like 'hold:%' order by claimed_at")
    .all<{ key: string }>()).results.map((r) => r.key.replace('2026:17:', ''))
  const page = JSON.parse((await env.DB.prepare("select value from kv where key = 'race:2026:17'").first<string>('value'))!) as RaceSnapshot
  const championship = JSON.parse((await env.DB.prepare("select value from kv where key = 'championship'").first<string>('value'))!) as { round: number }

  // Lo que vale en los tres casos.
  expect(earlyTables).toBe(0)
  expect(championship.round).toBe(17)
  expect([page.sprintQuali!.length, page.sprint.length, page.race.length]).toEqual([22, 22, 22])
  expect((await env.DB.prepare('select part from pending').all()).results).toEqual([])

  const message = (title: string) => channel.find((m) => m.includes(title))
  return { sent, admin, channel, message }
}

const ALL = ['preview', 'sprint-quali', 'sprint-start', 'sprint-result', 'quali', 'race-start', 'race-result']
const without = (key: string) => ALL.filter((k) => k !== key)

it('con todo a tiempo salen los siete avisos, uno de cada uno', { timeout: 180_000 }, async () => {
  const w = await weekend()
  expect(w.sent).toEqual(ALL)
  expect(w.channel).toHaveLength(ALL.length)
  expect(w.message('clasificación sprint')).toContain('1:31.156')
  expect(w.message('Hora de la sprint')).toContain('Grilla de salida')
  expect(w.message('Hora de la sprint')).not.toContain('según la clasificación')
  expect(w.admin).toEqual([])
})

it('si OpenF1 responde recién después de la sprint, no avisa tarde y la web se completa', { timeout: 180_000 }, async () => {
  const w = await weekend({ sprintQuali: '2026-10-10T10:00:00Z', sprintGrid: '2026-10-10T10:00:00Z' })
  expect(w.sent).toEqual(without('sprint-quali'))
  expect(w.message('clasificación sprint')).toBeUndefined()
  // Sin grilla ni clasificación sprint, solo el título.
  expect(w.message('Hora de la sprint')).not.toContain('Grilla')
  expect(w.admin).toEqual([expect.stringContaining('todavía no tengo la clasificación sprint')])
})

it('un resultado de la sprint muy atrasado no frena las tablas ni el aviso de la carrera', { timeout: 180_000 }, async () => {
  const w = await weekend({ sprint: '2026-10-11T15:30:00Z' })
  expect(w.sent).toEqual(without('sprint-result'))
  expect(w.message('resultado de la sprint')).toBeUndefined()
  expect(w.admin).toEqual([expect.stringContaining('no llegó el resultado de la sprint')])
})
