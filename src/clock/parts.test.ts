import { env } from 'cloudflare:workers'
import { drizzle } from 'drizzle-orm/d1'
import { saveCalendar, saveCircuits, savePitStops, saveResults, saveStandings } from '../db/save'
import { season2026 } from '../notices/__fixtures__/season'
import { buildSnapshots } from '../snapshots/refresh'
import constructors20 from '../sources/__fixtures__/constructorstandings-2026-20.json'
import drivers20 from '../sources/__fixtures__/driverstandings-2026-20.json'
import { parseStandings } from '../sources/jolpica'
import { buildPart } from './parts'

const db = drizzle(env.DB)
beforeEach(async () => {
  const tables = ['races', 'sessions', 'drivers', 'constructors', 'results', 'standings', 'pit_stops', 'grids', 'kv', 'circuits', 'notices', 'pending']
  await env.DB.batch(tables.map((t) => env.DB.prepare(`delete from ${t}`)))
})

const rows = async () => (await env.DB.prepare('select key, value from kv order by key').all<{ key: string; value: string }>()).results

/** Con todo lo que cambia el contenido: dos rondas de tablas, paradas, circuito y el calendario siguiente. */
async function save() {
  const d = season2026()
  await saveCalendar(db, d.races, d.sessions)
  const as2027 = <T extends { season: number }>(list: T[]) => list.map((r) => ({ ...r, season: 2027 }))
  await saveCalendar(db, as2027(d.races), as2027(d.sessions))
  await saveResults(db, d)
  await saveStandings(db, [...parseStandings(drivers20, 'drivers'), ...parseStandings(constructors20, 'constructors'), ...d.standings])
  await savePitStops(db, [{ season: 2026, round: 21, driverId: 'max_verstappen', stop: 1, lap: 20, duration: '2.4' }])
  await saveCircuits(db, [{ id: 'losail', length: 5380, altitude: 5, opened: 2004, firstGp: 2021, path: 'M2,98L98,98Z' }])
}

async function expectSameByParts() {
  await buildSnapshots(db)
  const whole = await rows()
  await env.DB.prepare('delete from kv').run()
  for (const { key } of whole) await buildPart(db, key)
  expect(await rows()).toEqual(whole)
  return whole
}

it('por partes da lo mismo que armar todo', async () => {
  await save()
  expect((await expectSameByParts()).length).toBe(26)
})
it('con la tabla de pilotos de una ronda nueva y sin la de constructores, también', async () => {
  await save()
  await saveStandings(db, season2026().standings.filter((s) => s.kind === 'drivers').map((s) => ({ ...s, round: 22 })))
  await expectSameByParts()
})
it('con dos rondas seguidas a medias, muestra la última completa', async () => {
  await save()
  const partial = season2026().standings.filter((s) => s.kind === 'drivers')
  await saveStandings(db, [22, 23].flatMap((round) => partial.map((s) => ({ ...s, round }))))
  await expectSameByParts()
})
it('arma solo la fila pedida y no borra las demás', async () => {
  await save()
  await env.DB.prepare("insert into kv (key, value) values ('race:2026:1', '{}')").run()
  await buildPart(db, 'race:2026:21')
  expect((await rows()).map((r) => r.key)).toEqual(['race:2026:1', 'race:2026:21'])
})
it.each(['race:2026:99', 'race:2025:1', 'cualquiera', 'toString', 'constructor'])('%s no se puede armar: no escribe ni borra', async (part) => {
  await save()
  await env.DB.prepare("insert into kv (key, value) values ('home', '{}')").run()
  await buildPart(db, part)
  expect(await rows()).toEqual([{ key: 'home', value: '{}' }])
})
it.each(['championship', 'stats'])('sin tablas, %s queda como estaba', async (part) => {
  const d = season2026()
  await saveCalendar(db, d.races, d.sessions)
  await env.DB.prepare('insert into kv (key, value) values (?, ?)').bind(part, '{"viejo":1}').run()
  await buildPart(db, part)
  expect(await rows()).toEqual([{ key: part, value: '{"viejo":1}' }])
})
it.each(['home', 'championship', 'stats'])('con la base vacía, %s no hace nada', async (part) => {
  await buildPart(db, part)
  expect(await rows()).toEqual([])
})
