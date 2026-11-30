// El cron: el reloj corre dentro de un Durable Object, que en el plan gratis no tiene el corte de 10 ms de CPU.
import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { drizzle } from 'drizzle-orm/d1'
import { Clock } from './clock/object'
import { markCalendarSynced, queueParts } from './clock/state'
import { saveCalendar } from './db/save'
import worker from './index'
import { season2026 } from './notices/__fixtures__/season'

const db = drizzle(env.DB)
/** Sin carreras cerca y con los calendarios al día: lo único para hacer es la web, sin salir a la red. */
const AT = Date.parse('2026-12-20T12:00:00Z')

beforeEach(async () => {
  const tables = ['races', 'sessions', 'drivers', 'constructors', 'results', 'standings', 'pit_stops', 'grids', 'kv', 'circuits', 'notices', 'pending']
  await env.DB.batch(tables.map((t) => env.DB.prepare(`delete from ${t}`)))
  const d = season2026()
  await saveCalendar(db, d.races, d.sessions)
  for (const year of [2026, 2027]) await markCalendarSynced(db, year, new Date(AT))
  await queueParts(db, ['home'])
})

const scheduled = (bindings = env as never) =>
  worker.scheduled({ scheduledTime: AT, cron: '* * * * *', noRetry() {} }, bindings)
const homes = () => env.DB.prepare("select count(*) n from kv where key = 'home'").first<number>('n')

it('los tests no ven los chats de verdad', () => {
  const e = env as unknown as Record<string, string>
  expect([e.CHANNEL_ID, e.ADMIN_CHAT_ID, e.TELEGRAM_BOT_TOKEN]).toEqual(['', '', 'token-de-prueba'])
})
it('el cron le pasa la hora programada a un único objeto', async () => {
  const calls: unknown[] = []
  const CLOCK = {
    idFromName: (name: string) => name,
    get: (id: string) => ({ run: async (time: number) => { calls.push([id, time]); return null } }),
  }
  await scheduled({ ...env, CLOCK } as never)
  expect(calls).toEqual([['reloj', AT]])
  expect(await homes()).toBe(0) // el Worker no corre el reloj por su cuenta
})
it('el reloj corre dentro del Durable Object', async () => {
  const ns = (env as unknown as { CLOCK: DurableObjectNamespace<Clock> }).CLOCK
  const summary = await runInDurableObject(ns.get(ns.idFromName('reloj')), (clock) => {
    expect(clock).toBeInstanceOf(Clock)
    return clock.run(AT)
  })
  expect(summary).toBe('reloj parte home')
  expect(await homes()).toBe(1)
})
it('de punta a punta, el cron hace el trabajo', async () => {
  await scheduled()
  expect(await homes()).toBe(1)
})
