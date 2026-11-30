import { env } from 'cloudflare:workers'
import { drizzle } from 'drizzle-orm/d1'
import { saveCalendar, saveResults, saveStandings } from '../db/save'
import { season2026 } from '../notices/__fixtures__/season'
import { buildSnapshots } from '../snapshots/refresh'
import constructors22 from '../sources/__fixtures__/constructorstandings-2026-22.json'
import constructorsStale from '../sources/__fixtures__/constructorstandings-2026-22-stale.json'
import drivers22 from '../sources/__fixtures__/driverstandings-2026-22.json'
import driversStale from '../sources/__fixtures__/driverstandings-2026-22-stale.json'
import grid22 from '../sources/__fixtures__/of1-grid-11424.json'
import pits22 from '../sources/__fixtures__/pitstops-2026-22.json'
import quali22 from '../sources/__fixtures__/qualifying-2026-22.json'
import results21 from '../sources/__fixtures__/results-2026-21.json'
import results22 from '../sources/__fixtures__/results-2026-22.json'
import { runDownload } from './download'
import type { Dataset, Job } from './plan'

const db = drizzle(env.DB)
beforeEach(async () => {
  const tables = ['races', 'sessions', 'drivers', 'constructors', 'results', 'standings', 'pit_stops', 'grids', 'kv', 'circuits', 'notices', 'pending']
  await env.DB.batch(tables.map((t) => env.DB.prepare(`delete from ${t}`)))
  const d = season2026() // llega hasta la ronda 21
  await saveCalendar(db, d.races, d.sessions)
  await saveResults(db, d)
  await saveStandings(db, d.standings)
})

const now = new Date('2026-11-29T19:00:00Z')
const job = (dataset: Exclude<Dataset, 'grid'>, round = 22): Job => ({ source: 'jolpica', dataset, season: 2026, round })
const GRID: Job = { source: 'openf1', dataset: 'grid', season: 2026, round: 22, sessionKey: 11424 }

/** Responde siempre lo mismo y anota las URLs pedidas. */
function source(body: unknown, status = 200) {
  const urls: string[] = []
  const fetcher = (async (url: string) => {
    urls.push(String(url))
    return new Response(JSON.stringify(body), { status })
  }) as typeof fetch
  return { fetcher, urls }
}
const run = (j: Job, body: unknown, status = 200) => runDownload(db, j, now, source(body, status).fetcher)

const count = (sql: string) => env.DB.prepare(`select count(*) n from ${sql}`).first<number>('n')
const queued = async () => (await env.DB.prepare('select part from pending order by part').all<{ part: string }>()).results.map((r) => r.part)

it.each([
  ['quali', 'https://api.jolpi.ca/ergast/f1/2026/22/qualifying.json?limit=100', quali22],
  ['race', 'https://api.jolpi.ca/ergast/f1/2026/22/results.json?limit=100', results22],
] as const)('pide %s a su URL', async (dataset, url, body) => {
  const s = source(body)
  await runDownload(db, job(dataset), now, s.fetcher)
  expect(s.urls).toEqual([url])
})

it('guarda la clasificación y anota la página de la carrera', async () => {
  expect(await run(job('quali'), quali22)).toBe('saved')
  expect(await count("results where round = 22 and kind = 'quali'")).toBe(22)
  expect(await queued()).toEqual(['race:2026:22'])
})
it('guarda el resultado y anota sus partes', async () => {
  await buildSnapshots(db)
  expect(await run(job('race'), results22)).toBe('saved')
  expect(await count("results where round = 22 and kind = 'race'")).toBe(22)
  expect(await queued()).toEqual(['home', 'race:2026:22'])
})
it('con el primer resultado de una temporada anota todas sus páginas', async () => {
  await run(job('race'), results22) // kv vacío: ninguna página existe todavía
  const pages = Array.from({ length: 23 }, (_, i) => `race:2026:${i + 1}`)
  expect(await queued()).toEqual(['home', ...pages].sort())
})

describe('tablas', () => {
  const TABLES = [
    ['standings-drivers', driversStale, drivers22],
    ['standings-constructors', constructorsStale, constructors22],
  ] as const

  it.each(TABLES)('%s: la tabla vieja que sirve Jolpica durante la carrera no se guarda', async (dataset, stale) => {
    await run(job('race'), results22)
    await env.DB.prepare('delete from pending').run()
    expect(await run(job(dataset), stale)).toBe('not-yet')
    expect(await count('standings where round = 22')).toBe(0)
    expect(await queued()).toEqual([])
  })
  it.each(TABLES)('%s: sin el resultado de la carrera no se guarda ni la vieja', async (dataset, stale) => {
    expect(await run(job(dataset), stale)).toBe('not-yet')
    expect(await count('standings where round = 22')).toBe(0)
  })
  it.each(TABLES)('%s: la final sí', async (dataset, _, final) => {
    await run(job('race'), results22)
    await env.DB.prepare('delete from pending').run()
    expect(await run(job(dataset), final)).toBe('saved')
    expect(await count('standings where round = 22')).toBeGreaterThan(10)
    expect(await queued()).toEqual(['championship', 'home', 'stats'])
  })
  it('los puntos finales quedan bien', async () => {
    await run(job('race'), results22)
    await run(job('standings-drivers'), drivers22)
    expect(await env.DB.prepare("select points from standings where round = 22 and entity_id = 'antonelli'").first('points')).toBe(427)
  })
})

describe('respuestas que no son un error', () => {
  it.each([404, 429, 500, 502, 530])('HTTP %i es todavía no', async (status) => {
    expect(await run(job('race'), {}, status)).toBe('not-yet')
  })
  it('401 de OpenF1 es todavía no', async () => {
    expect(await run(GRID, { detail: 'Live F1 session in progress' }, 401)).toBe('not-yet')
  })
  it.each([401, 403])('%i de Jolpica lanza', async (status) => {
    await expect(run(job('race'), {}, status)).rejects.toThrow(String(status))
  })
  it('el fetcher que lanza es todavía no', async () => {
    const down = (async () => { throw new DOMException('timeout', 'TimeoutError') }) as typeof fetch
    expect(await runDownload(db, job('race'), now, down)).toBe('not-yet')
  })
  it('vacío es todavía no', async () => {
    expect(await run(job('quali'), { MRData: { RaceTable: { Races: [] } } })).toBe('not-yet')
    expect(await run(job('standings-drivers'), { MRData: { StandingsTable: { StandingsLists: [] } } })).toBe('not-yet')
    expect(await run(GRID, [])).toBe('not-yet')
    expect(await run(job('pit-stops'), { MRData: { total: '0', limit: '100', RaceTable: { Races: [] } } })).toBe('not-yet')
    expect(await queued()).toEqual([])
  })
  it.each([
    ['quali', quali22, 'QualifyingResults'],
    ['race', results22, 'Results'],
  ] as const)('%s con 17 filas no se guarda', async (dataset, fixture, field) => {
    const half = structuredClone(fixture) as any
    half.MRData.RaceTable.Races[0][field] = half.MRData.RaceTable.Races[0][field].slice(0, 17)
    expect(await run(job(dataset), half)).toBe('not-yet')
    expect(await count('results where round = 22')).toBe(0)
  })
})

it('una respuesta de otra ronda lanza', async () => {
  await expect(run(job('race'), results21)).rejects.toThrow('ronda')
  expect(await count('results where round = 22')).toBe(0)
})
it('una forma inesperada lanza y no escribe nada', async () => {
  await expect(run(job('race'), { MRData: {} })).rejects.toThrow()
  expect(await queued()).toEqual([])
})

it('la grilla se guarda como de OpenF1 y no anota partes', async () => {
  const s = source(grid22)
  expect(await runDownload(db, GRID, now, s.fetcher)).toBe('saved')
  expect(s.urls).toEqual(['https://api.openf1.org/v1/starting_grid?session_key=11424'])
  expect(await count("grids where round = 22 and kind = 'race' and source = 'openf1'")).toBe(22)
  expect(await queued()).toEqual([])
})

describe('paradas', () => {
  const stops = pits22.MRData.RaceTable.Races[0]!.PitStops
  /** Jolpica aplicando un límite de 25: dos páginas. */
  const paged = (second: number) =>
    (async (url: string) => {
      const offset = Number(new URL(String(url)).searchParams.get('offset'))
      const body = structuredClone(pits22)
      body.MRData.limit = '25'
      body.MRData.RaceTable.Races[0]!.PitStops = stops.slice(offset, offset + 25)
      return new Response(JSON.stringify(body), { status: offset ? second : 200 })
    }) as typeof fetch

  it('llegan completas aunque vengan en dos páginas', async () => {
    expect(await runDownload(db, job('pit-stops'), now, paged(200))).toBe('saved')
    expect(await count('pit_stops where round = 22')).toBe(41)
    expect(await queued()).toEqual(['race:2026:22'])
  })
  it('si una página no llega, no se guarda ninguna', async () => {
    expect(await runDownload(db, job('pit-stops'), now, paged(429))).toBe('not-yet')
    expect(await count('pit_stops')).toBe(0)
  })
})
