import { env } from 'cloudflare:workers'
import { drizzle } from 'drizzle-orm/d1'
import { saveCalendar, saveGrid, savePitStops, saveResults, saveStandings } from '../db/save'
import { season2026 } from '../notices/__fixtures__/season'
import { claim, donePart, loadClockState, markCalendarSynced, queueParts, release, takePart } from './state'

const db = drizzle(env.DB)
beforeEach(async () => {
  const tables = ['races', 'sessions', 'drivers', 'constructors', 'results', 'standings', 'pit_stops', 'grids', 'kv', 'circuits', 'notices', 'pending']
  await env.DB.batch(tables.map((t) => env.DB.prepare(`delete from ${t}`)))
})

async function save2026() {
  const d = season2026()
  await saveCalendar(db, d.races, d.sessions)
  await saveResults(db, d)
  await saveStandings(db, d.standings)
}
const now = new Date('2026-11-23T00:00:00Z') // Las Vegas corrió el 22

it('lee solo la ventana', async () => {
  await save2026()
  const s = await loadClockState(db, now)
  expect(new Set(s.sessions.map((x) => x.round))).toEqual(new Set([21]))
  expect(s.sessions[0]!.startsAt).toBeInstanceOf(Date)
  expect(s.data.map((d) => d.season)).toEqual([2026])
  expect(new Set(s.data[0]!.results.map((r) => r.round))).toEqual(new Set([21]))
  expect([...s.have].sort()).toEqual([
    '2026:21:quali', '2026:21:quali-times', '2026:21:race', '2026:21:standings-constructors', '2026:21:standings-drivers',
  ])
})
it('una clasificación sin ningún tiempo no cuenta como con tiempos', async () => {
  await save2026()
  await env.DB.prepare("update results set q1 = null, q2 = null, q3 = null where kind = 'quali'").run()
  const { have } = await loadClockState(db, now)
  expect([have.has('2026:21:quali'), have.has('2026:21:quali-times')]).toEqual([true, false])
})
it('trae las tablas de la ronda anterior, para controlar las nuevas', async () => {
  await save2026()
  await saveStandings(db, season2026().standings.map((s) => ({ ...s, round: 20 })))
  const s = await loadClockState(db, now)
  expect(new Set(s.data[0]!.standings.map((x) => x.round))).toEqual(new Set([20, 21]))
  expect(s.have.has('2026:20:standings-drivers')).toBe(false) // la 20 no está en la ventana
})
it('cada grilla cuenta por separado, y las paradas', async () => {
  await save2026()
  await saveGrid(db, [{ season: 2026, round: 21, kind: 'sprint', carNumber: 1, position: 1, source: 'openf1' }])
  const sprintOnly = (await loadClockState(db, now)).have
  expect([sprintOnly.has('2026:21:grid'), sprintOnly.has('2026:21:sprint-grid')]).toEqual([false, true])
  await saveGrid(db, [{ season: 2026, round: 21, kind: 'race', carNumber: 1, position: 1, source: 'openf1' }])
  await savePitStops(db, [{ season: 2026, round: 21, driverId: 'max_verstappen', stop: 1, lap: 20, duration: '2.4' }])
  const { have } = await loadClockState(db, now)
  expect([have.has('2026:21:grid'), have.has('2026:21:pit-stops')]).toEqual([true, true])
})
it('la clasificación sprint y el resultado de la sprint cuentan', async () => {
  await save2026()
  const results = season2026().results.filter((r) => r.kind === 'race')
  await saveResults(db, { drivers: [], constructors: [], results: results.map((r) => ({ ...r, kind: 'sprint_quali' as const })) })
  await saveResults(db, { drivers: [], constructors: [], results: results.map((r) => ({ ...r, kind: 'sprint' as const })) })
  const { have } = await loadClockState(db, now)
  expect([have.has('2026:21:sprint-quali'), have.has('2026:21:sprint')]).toEqual([true, true])
})
it('sin sesiones cerca no trae datos', async () => {
  await save2026()
  const s = await loadClockState(db, new Date('2027-01-15T00:00:00Z'))
  expect([s.sessions, s.data, [...s.have]]).toEqual([[], [], []])
})
it('lo enviado son los reclamos de los últimos 7 días', async () => {
  await claim(db, 'viejo', new Date('2026-11-15T00:00:00Z'))
  await claim(db, 'nuevo', new Date('2026-11-20T00:00:00Z'))
  expect([...(await loadClockState(db, now)).sent]).toEqual(['nuevo'])
})
it('un reclamo se gana una sola vez y se puede liberar', async () => {
  expect(await claim(db, 'k', now)).toBe(true)
  expect(await claim(db, 'k', now)).toBe(false)
  await release(db, 'k')
  expect(await claim(db, 'k', now)).toBe(true)
})
const take = async () => (await takePart(db))!

it('una parte que falla pasa atrás', async () => {
  await queueParts(db, ['home', 'stats'])
  expect(await take()).toEqual({ part: 'home', tries: 1 })
  expect(await take()).toEqual({ part: 'stats', tries: 1 })
  await donePart(db, { part: 'stats', tries: 1 })
  expect(await take()).toEqual({ part: 'home', tries: 2 })
  await donePart(db, { part: 'home', tries: 2 })
  expect(await takePart(db)).toBeNull()
})
it('si se vuelve a anotar mientras se arma, no se pierde', async () => {
  await queueParts(db, ['home'])
  const taken = await take()
  await queueParts(db, ['home']) // llegaron datos nuevos mientras se armaba con los viejos
  await donePart(db, taken)
  expect(await take()).toEqual({ part: 'home', tries: 1 })
})
it('al avisar que la web cambió se limpian los reclamos de hace más de 30 días', async () => {
  await claim(db, 'viejo', new Date('2026-10-20T00:00:00Z'))
  await claim(db, 'reciente', new Date('2026-11-10T00:00:00Z'))
  await markCalendarSynced(db, 2026, now)
  expect((await env.DB.prepare('select key from notices').all()).results).toEqual([{ key: 'reciente' }])
})
it('las consultas de cada minuto usan índices', async () => {
  const indexes = await env.DB.prepare("select name from sqlite_master where type = 'index' and name like '%_idx' order by name").all()
  expect(indexes.results).toEqual([{ name: 'notices_claimed_at_idx' }, { name: 'sessions_starts_at_idx' }])
})
it('anota muchas partes de una vez, y ninguna si no hay', async () => {
  await queueParts(db, [])
  await queueParts(db, Array.from({ length: 60 }, (_, i) => `race:2026:${i + 1}`))
  expect(await env.DB.prepare('select count(*) n from pending').first('n')).toBe(60)
})
it('recuerda la última carga de cada calendario', async () => {
  await env.DB.prepare("insert into kv (key, value) values ('home', '{}')").run()
  await markCalendarSynced(db, 2026, new Date('2026-12-01T00:00:00Z'))
  await markCalendarSynced(db, 2026, now)
  await markCalendarSynced(db, 2027, now)
  expect((await loadClockState(db, now)).calendarSyncedAt).toEqual(new Map([[2026, now], [2027, now]]))
})
