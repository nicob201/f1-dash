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

const scheduled = (bindings = env as never, at = AT) =>
  worker.scheduled({ scheduledTime: at, cron: '* * * * *', noRetry() {} }, bindings)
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

describe('si el cron no puede llamar al reloj', () => {
  const sent: { chat_id: string; text: string }[] = []
  beforeEach(() => {
    sent.length = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      sent.push(JSON.parse(String(init!.body)))
      return Response.json({ ok: true })
    })
  })
  afterEach(() => void vi.restoreAllMocks())

  /** Las alertas salen desde adentro del reloj: si no responde, las tiene que mandar el cron. */
  const down = (get: () => unknown = () => ({ run: async () => { throw new Error('internal error; reference = abc') } })) =>
    ({ ...env, ADMIN_CHAT_ID: '1', CLOCK: { idFromName: (n: string) => n, get } }) as never

  it('no lanza y avisa al autor', async () => {
    await expect(scheduled(down())).resolves.toBeUndefined()
    expect(sent).toEqual([expect.objectContaining({
      chat_id: '1', text: '⚠️ El reloj falló: no se pudo llamar al reloj: internal error; reference = abc',
    })])
  })
  it('también si falla antes de llamarlo', async () => {
    await scheduled(down(() => { throw new Error('sin objeto') }))
    expect(sent).toHaveLength(1)
  })
  it('como mucho una alerta por hora', async () => {
    for (const minutes of [0, 1, 59]) await scheduled(down(), AT + minutes * 60_000)
    expect(sent).toHaveLength(1)
    await scheduled(down(), AT + 60 * 60_000)
    expect(sent).toHaveLength(2)
  })
})
