import { env } from 'cloudflare:workers'
import { drizzle } from 'drizzle-orm/d1'
import { saveCalendar, saveResults, saveStandings } from '../db/save'
import { season2026 } from '../notices/__fixtures__/season'
import { buildSnapshots } from '../snapshots/refresh'
import calendar from '../sources/__fixtures__/calendar-2026.json'
import of1Sessions from '../sources/__fixtures__/of1-sessions-2026.json'
import of1Quali from '../sources/__fixtures__/of1-result-11424.json'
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
const job = (dataset: Exclude<Dataset, 'grid' | 'quali-times'>, round = 22): Job => ({ source: 'jolpica', dataset, season: 2026, round })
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
  it('una respuesta que se corta a la mitad es todavía no', async () => {
    const cut = (async () => new Response(new ReadableStream({
      start(c) { c.error(new DOMException('timeout', 'TimeoutError')) },
    }))) as typeof fetch
    expect(await runDownload(db, job('race'), now, cut)).toBe('not-yet')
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

it('una grilla de 17 autos no se guarda: se publicaría como la oficial', async () => {
  expect(await run(GRID, grid22.slice(0, 17))).toBe('not-yet')
  expect(await count('grids')).toBe(0)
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

describe('calendario', () => {
  const JOB: Job = { source: 'jolpica', dataset: 'calendar', season: 2026 }
  type Calendar = typeof calendar

  /** Jolpica devuelve `body`; OpenF1, las sesiones o el status pedido. */
  function sources(body: unknown, of1Status = 200) {
    const urls: string[] = []
    const fetcher = (async (url: string) => {
      urls.push(String(url))
      return String(url).includes('openf1')
        ? new Response(JSON.stringify(of1Sessions), { status: of1Status })
        : new Response(JSON.stringify(body))
    }) as typeof fetch
    return { fetcher, urls }
  }
  const sync = (body: unknown = calendar, j: Job = JOB, of1Status = 200) =>
    runDownload(db, j, now, sources(body, of1Status).fetcher)
  const changed = (edit: (races: Calendar['MRData']['RaceTable']['Races']) => void) => {
    const copy = structuredClone(calendar)
    edit(copy.MRData.RaceTable.Races)
    return copy
  }
  const marked = (season = 2026) => count(`kv where key = 'clock:calendar:${season}'`)
  const raceOf23 = () => env.DB.prepare("select starts_at, openf1_key from sessions where round = 23 and kind = 'race'")
    .first<{ starts_at: number; openf1_key: number }>()
  const pages = (rounds: number) => Array.from({ length: rounds }, (_, i) => `race:2026:${i + 1}`)

  it('el mismo calendario no anota nada y marca la carga', async () => {
    const s = sources(calendar)
    expect(await runDownload(db, JOB, now, s.fetcher)).toBe('saved')
    expect(s.urls[0]).toBe('https://api.jolpi.ca/ergast/f1/2026.json?limit=100')
    expect(await queued()).toEqual([])
    expect(await marked()).toBe(1)
  })
  it('pide las claves solo si faltan en los próximos 14 días', async () => {
    const first = sources(calendar)
    await runDownload(db, JOB, now, first.fetcher)
    expect(first.urls[1]).toBe('https://api.openf1.org/v1/sessions?year=2026')
    expect((await raceOf23())!.openf1_key).toBe(11436)
    const second = sources(calendar)
    await runDownload(db, JOB, now, second.fetcher)
    expect(second.urls).toHaveLength(1)
  })
  it('sin OpenF1 guarda el calendario y no marca la carga', async () => {
    const moved = changed((r) => { r[22]!.time = '14:00:00Z' })
    expect(await sync(moved, JOB, 429)).toBe('not-yet')
    expect((await raceOf23())!.starts_at).toBe(Date.parse('2026-12-06T14:00:00Z'))
    expect(await marked()).toBe(0)
  })
  it('mientras falte OpenF1 no reescribe un calendario que no cambió', async () => {
    await env.DB.batch([
      env.DB.prepare('create table writes (n integer)'),
      env.DB.prepare('create trigger count_writes after update on sessions begin insert into writes values (1); end'),
    ])
    try {
      expect(await sync(calendar, JOB, 429)).toBe('not-yet')
      expect(await count('writes')).toBe(0)
      await sync() // llegan las claves: ahí sí hay algo que guardar
      expect(await count('writes')).toBeGreaterThan(0)
    } finally {
      await env.DB.batch([env.DB.prepare('drop trigger count_writes'), env.DB.prepare('drop table writes')])
    }
  })
  it('un horario nuevo anota inicio, campeonato, stats y las 23 páginas', async () => {
    await sync()
    await sync(changed((r) => { r[22]!.time = '14:00:00Z' }))
    expect(await queued()).toEqual(['championship', 'home', 'stats', ...pages(23)].sort())
    expect(await raceOf23()).toEqual({ starts_at: Date.parse('2026-12-06T14:00:00Z'), openf1_key: 11436 })
  })
  it('una ronda que sale pierde su página', async () => {
    await buildSnapshots(db)
    await sync(changed((r) => { r.pop() }))
    expect(await count("kv where key = 'race:2026:23'")).toBe(0)
    expect(await count("kv where key like 'race:2026:%'")).toBe(22)
    expect(await queued()).toEqual(['championship', 'home', 'stats', ...pages(22)].sort())
  })
  it('el calendario siguiente solo anota el inicio', async () => {
    const next = JSON.parse(JSON.stringify(calendar).replaceAll('2026-', '2027-').replaceAll('"season":"2026"', '"season":"2027"'))
    expect(await sync(next, { ...JOB, season: 2027 })).toBe('saved')
    expect(await count('races where season = 2027')).toBe(23)
    expect(await queued()).toEqual(['home'])
    expect(await marked(2027)).toBe(1)
  })
  it('sin publicar cuenta como carga y no borra nada', async () => {
    expect(await sync({ MRData: { RaceTable: { Races: [] } } })).toBe('saved')
    expect(await count('races where season = 2026')).toBe(23)
    expect(await queued()).toEqual([])
    expect(await marked()).toBe(1)
  })
  it('un calendario de otro año lanza', async () => {
    await expect(sync(calendar, { ...JOB, season: 2027 })).rejects.toThrow('2027')
    expect(await marked(2027)).toBe(0)
  })
  it('un 429 no marca la carga', async () => {
    expect(await run(JOB, {}, 429)).toBe('not-yet')
    expect(await marked()).toBe(0)
  })
})

describe('tiempos de la clasificación desde OpenF1', () => {
  const TIMES: Job = { source: 'openf1', dataset: 'quali-times', season: 2026, round: 22, sessionKey: 11424 }
  const stored = () => env.DB.prepare(
    "select driver_id, car_number, position, q1, q2, q3 from results where round = 22 and kind = 'quali' order by position",
  ).all<Record<string, unknown>>().then((r) => r.results)

  /** Como en Qatar: Jolpica trae los puestos y ningún tiempo. */
  async function jolpicaWithoutTimes() {
    await run(job('quali'), quali22)
    await env.DB.prepare('delete from pending').run()
  }

  it('completa los tiempos por número de auto, sin tocar lo demás', async () => {
    await jolpicaWithoutTimes()
    const before = await stored()
    expect(before.some((r) => r.q1 !== null)).toBe(false)
    const s = source(of1Quali)
    expect(await runDownload(db, TIMES, now, s.fetcher)).toBe('saved')
    expect(s.urls).toEqual(['https://api.openf1.org/v1/session_result?session_key=11424'])
    const after = await stored()
    expect(after.map((r) => [r.driver_id, r.car_number, r.position])).toEqual(before.map((r) => [r.driver_id, r.car_number, r.position]))
    expect(after[0]).toMatchObject({ driver_id: 'russell', q1: '1:22.557', q2: '1:22.079', q3: '1:21.695' })
    expect(after.filter((r) => r.q1 !== null).length).toBeGreaterThanOrEqual(18)
    expect(await queued()).toEqual(['race:2026:22'])
  })
  it('sin la clasificación guardada no hay a quién completar', async () => {
    expect(await run(TIMES, of1Quali)).toBe('not-yet')
    expect(await count('results where round = 22')).toBe(0)
  })
  const without = (edit: (rows: any[]) => any[]) => edit(structuredClone(of1Quali) as any[])
  it.each([
    ['17 autos', without((r) => r.slice(0, 17))],
    ['ningún tiempo', without((r) => r.map((x) => ({ ...x, duration: [null, null, null] })))],
    ['el primero sin Q3 todavía', without((r) => r.map((x) => (x.position === 1 ? { ...x, duration: [x.duration[0], x.duration[1], null] } : x)))],
  ])('con %s es todavía no y no escribe', async (_, body) => {
    await jolpicaWithoutTimes()
    expect(await run(TIMES, body)).toBe('not-yet')
    expect((await stored()).some((r) => r.q1 !== null)).toBe(false)
    expect(await queued()).toEqual([])
  })
  it.each([401, 404, 429])('un %i es todavía no', async (status) => {
    await jolpicaWithoutTimes()
    expect(await run(TIMES, {}, status)).toBe('not-yet')
  })

  describe('deja en los logs el motivo del todavía no', () => {
    afterEach(() => { vi.restoreAllMocks() })
    /** Lo que se escribe en los logs mientras corre `j`. */
    async function logged(j: Job, fetcher: typeof fetch) {
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})
      expect(await runDownload(db, j, now, fetcher)).toBe('not-yet')
      return log.mock.calls.map((c) => c.join(' '))
    }
    const URL_TIMES = 'https://api.openf1.org/v1/session_result?session_key=11424'

    it.each([401, 404, 429, 503])('el HTTP %i', async (status) => {
      expect(await logged(TIMES, source({}, status).fetcher)).toEqual([`openf1 not-yet: HTTP ${status} en ${URL_TIMES}`])
    })
    it('el tiempo agotado', async () => {
      const down = (async () => { throw new DOMException('The operation timed out', 'TimeoutError') }) as typeof fetch
      expect(await logged(TIMES, down)).toEqual(['openf1 not-yet: sin respuesta: The operation timed out'])
    })
    it('la respuesta cortada', async () => {
      const cut = (async () => new Response(new ReadableStream({
        start(c) { c.error(new DOMException('The operation timed out', 'TimeoutError')) },
      }))) as typeof fetch
      expect(await logged(TIMES, cut)).toEqual([`openf1 not-yet: Respuesta cortada en ${URL_TIMES}: The operation timed out`])
    })
    it('los tiempos incompletos, con cuántos autos llegaron', async () => {
      await jolpicaWithoutTimes()
      expect(await logged(TIMES, source(of1Quali.slice(0, 17)).fetcher))
        .toEqual(['openf1 not-yet: tiempos incompletos (17 autos)'])
    })
    it('la grilla incompleta, con cuántos autos llegaron', async () => {
      expect(await logged(GRID, source(grid22.slice(0, 17)).fetcher))
        .toEqual(['openf1 not-yet: grilla incompleta (17 autos)'])
    })
    it('lo de Jolpica no se anota: su 429 es de todos los turnos', async () => {
      expect(await logged(job('race'), source({}, 429).fetcher)).toEqual([])
    })
  })
})
