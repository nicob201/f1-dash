// Ensayo: el reloj corre minuto a minuto sobre el fin de semana de Qatar 2026, con las respuestas reales
// y a las horas en que las vio el Worker de medición.
import { env } from 'cloudflare:workers'
import { drizzle } from 'drizzle-orm/d1'
import { saveCalendar, saveCircuits, saveResults, saveStandings } from '../db/save'
import { season2026, tracks } from '../notices/__fixtures__/season'
import { buildSnapshots } from '../snapshots/refresh'
import calendar from '../sources/__fixtures__/calendar-2026.json'
import constructors22 from '../sources/__fixtures__/constructorstandings-2026-22.json'
import constructorsStale from '../sources/__fixtures__/constructorstandings-2026-22-stale.json'
import drivers22 from '../sources/__fixtures__/driverstandings-2026-22.json'
import driversStale from '../sources/__fixtures__/driverstandings-2026-22-stale.json'
import grid22 from '../sources/__fixtures__/of1-grid-11424.json'
import of1Quali from '../sources/__fixtures__/of1-result-11424.json'
import of1Sessions from '../sources/__fixtures__/of1-sessions-2026.json'
import pits22 from '../sources/__fixtures__/pitstops-2026-22.json'
import quali22 from '../sources/__fixtures__/qualifying-2026-22.json'
import results22 from '../sources/__fixtures__/results-2026-22.json'
import { matchSessionKeys, parseSessions } from '../sources/openf1'
import { tick, type ClockEnv } from './run'

const db = drizzle(env.DB)
const CHANNEL = '-1001'
const clockEnv: ClockEnv = {
  DB: env.DB, TELEGRAM_BOT_TOKEN: 't', CHANNEL_ID: CHANNEL, ADMIN_CHAT_ID: '1', NOTIFY_FROM: '2026-11-26T00:00:00Z',
}

const NO_RACES = { MRData: { total: '0', limit: '100', RaceTable: { Races: [] } } }
const NO_TABLES = { MRData: { StandingsTable: { StandingsLists: [] } } }

/** Qué sirve cada URL según la hora: [desde cuándo, respuesta], de lo más nuevo a lo más viejo. */
// Las 19:00 de las tablas finales y las paradas son un supuesto: la medición no registró esas horas.
const JOLPICA: Record<string, [string, unknown][]> = {
  '22/qualifying': [['2026-11-28T23:48:00Z', quali22]],
  '22/results': [['2026-11-29T18:20:00Z', results22]],
  '22/driverstandings': [['2026-11-29T19:00:00Z', drivers22], ['2026-11-29T16:12:00Z', driversStale]],
  '22/constructorstandings': [['2026-11-29T19:00:00Z', constructors22], ['2026-11-29T16:40:00Z', constructorsStale]],
  '22/pitstops': [['2026-11-29T19:00:00Z', pits22]],
}
const GRID_FROM = Date.parse('2026-11-28T21:08:00Z')
// Otro supuesto: la medición no miró los tiempos de OpenF1. Jolpica en Qatar nunca los trajo.
const TIMES_FROM = Date.parse('2026-11-28T23:55:00Z')

function answer(url: URL, now: Date): Response {
  if (url.host === 'api.openf1.org') {
    const served: Record<string, [number, unknown]> = {
      '/v1/starting_grid': [GRID_FROM, grid22],
      '/v1/session_result': [TIMES_FROM, of1Quali],
    }
    const found = served[url.pathname]
    if (!found || url.searchParams.get('session_key') !== '11424') throw new Error(`inesperada ${url}`)
    return now.getTime() >= found[0] ? Response.json(found[1]) : new Response('{}', { status: 404 })
  }
  const path = url.pathname.replace('/ergast/f1/', '').replace('.json', '')
  if (path === '2026') return Response.json(calendar)
  if (path === '2027') return Response.json(NO_RACES)
  const timeline = JOLPICA[path.replace('2026/', '')]
  if (!timeline) throw new Error(`inesperada ${url}`)
  const found = timeline.find(([from]) => now.getTime() >= Date.parse(from))
  return Response.json(found ? found[1] : path.endsWith('standings') ? NO_TABLES : NO_RACES)
}

it('el fin de semana de Qatar sale solo', { timeout: 180_000 }, async () => {
  const d = season2026()
  await saveCalendar(db, d.races, matchSessionKeys(d.sessions, parseSessions(of1Sessions)))
  await saveCircuits(db, tracks(d.races))
  await saveResults(db, d)
  await saveStandings(db, d.standings)
  await buildSnapshots(db)

  const channel: { at: string; text: string }[] = []
  const admin: string[] = []
  const staleSeen: string[] = []
  const end = Date.parse('2026-11-30T00:00:00Z')
  for (let t = Date.parse('2026-11-26T12:00:00Z'); t <= end; t += 60_000) {
    const now = new Date(t)
    const fetcher = (async (input: string, init?: RequestInit) => {
      const url = new URL(String(input))
      if (url.host !== 'api.telegram.org') return answer(url, now)
      const { chat_id, text } = JSON.parse(String(init!.body)) as { chat_id: string; text: string }
      if (chat_id === CHANNEL) channel.push({ at: now.toISOString().slice(0, 16), text })
      else admin.push(text)
      return Response.json({ ok: true })
    }) as typeof fetch
    await tick(clockEnv, now, fetcher)

    // Si alguna vez hay tablas de la ronda 22, tienen que ser las finales.
    const leaders = await env.DB.prepare(
      "select kind, points from standings where round = 22 and entity_id in ('antonelli', 'mercedes')",
    ).all<{ kind: string; points: number }>()
    for (const l of leaders.results) {
      if (l.points !== (l.kind === 'drivers' ? 427 : 709)) staleSeen.push(`${now.toISOString()} ${l.kind} ${l.points}`)
    }
  }

  const keys = (await env.DB.prepare("select key from notices where key not like 'alert:%' order by claimed_at").all<{ key: string }>())
    .results.map((r) => r.key)
  expect(keys).toEqual(['2026:22:preview', '2026:22:quali', '2026:22:race-start', '2026:22:race-result'])
  // Los puestos se bajan a las 23:48; el aviso espera los tiempos (23:55) y sale en la ejecución siguiente.
  expect(channel.map((m) => m.at)).toEqual([
    '2026-11-26T13:00', '2026-11-28T23:56', '2026-11-29T16:00', expect.stringMatching(/^2026-11-29T19:0/),
  ])
  expect(channel[1]!.text).toContain('1:21.695')
  expect(channel[1]!.text).not.toContain('—')
  expect(channel[2]!.text).toContain('Grilla de salida')
  expect(channel[2]!.text).not.toContain('según la clasificación')
  expect(channel[3]!.text).toContain('427')
  expect(admin).toEqual([])
  expect(staleSeen).toEqual([])

  expect(await env.DB.prepare('select count(*) n from standings where round = 22').first('n')).toBeGreaterThan(30)
  expect(await env.DB.prepare('select count(*) n from pit_stops where round = 22').first('n')).toBe(41)
  expect((await env.DB.prepare('select part from pending').all()).results).toEqual([])
  const championship = await env.DB.prepare("select value from kv where key = 'championship'").first<string>('value')
  expect(JSON.parse(championship!).round).toBe(22)
})
