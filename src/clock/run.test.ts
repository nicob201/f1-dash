import { env } from 'cloudflare:workers'
import { drizzle } from 'drizzle-orm/d1'
import { saveCalendar, saveCircuits, saveResults, saveStandings } from '../db/save'
import { season2026, tracks } from '../notices/__fixtures__/season'
import calendar from '../sources/__fixtures__/calendar-2026.json'
import grid22 from '../sources/__fixtures__/of1-grid-11424.json'
import quali22 from '../sources/__fixtures__/qualifying-2026-22.json'
import { parseCalendar, parseQualifying } from '../sources/jolpica'
import { tick, type ClockEnv } from './run'
import { claim, markCalendarSynced, queueParts } from './state'

const db = drizzle(env.DB)
beforeEach(async () => {
  const tables = ['races', 'sessions', 'drivers', 'constructors', 'results', 'standings', 'pit_stops', 'grids', 'kv', 'circuits', 'notices', 'pending']
  await env.DB.batch(tables.map((t) => env.DB.prepare(`delete from ${t}`)))
  const d = season2026()
  await saveCalendar(db, d.races, d.sessions)
  await saveResults(db, d)
  await saveStandings(db, d.standings)
})

const CHANNEL = '-1001'
const ADMIN = '1'
const base: ClockEnv = {
  DB: env.DB, TELEGRAM_BOT_TOKEN: 't', CHANNEL_ID: CHANNEL, ADMIN_CHAT_ID: ADMIN, NOTIFY_FROM: '2026-11-26T00:00:00Z',
}
const PREVIEW = '2026-11-26T13:00:00Z'
/** A esta hora toca el aviso de largada y, como la clasificación no llegó, también su descarga. */
const START = '2026-11-29T16:00:00Z'

type World = { channel?: number | 'timeout'; jolpica?: unknown; openf1?: unknown }
function world(o: World = {}) {
  const channel: string[] = []
  const admin: string[] = []
  const urls: string[] = []
  const fetcher = (async (input: string, init?: RequestInit) => {
    const url = String(input)
    if (url.includes('api.telegram.org')) {
      const { chat_id, text } = JSON.parse(String(init!.body)) as { chat_id: string; text: string }
      ;(chat_id === CHANNEL ? channel : admin).push(text)
      if (chat_id !== CHANNEL || o.channel === undefined) return Response.json({ ok: true })
      if (o.channel === 'timeout') throw new DOMException('timeout', 'TimeoutError')
      return Response.json({ ok: false, description: 'bot is not a member' }, { status: o.channel })
    }
    urls.push(url)
    const body = url.includes('openf1') ? o.openf1 : o.jolpica
    return body === undefined ? new Response('{}', { status: 404 }) : Response.json(body)
  }) as typeof fetch
  return { fetcher, channel, admin, urls }
}

/** Con los dos calendarios al día, para que no se metan en la cuenta. */
async function run(at: string, w = world(), over: Partial<ClockEnv> = {}) {
  const now = new Date(at)
  for (const year of [2026, 2027]) await markCalendarSynced(db, year, now)
  return tick({ ...base, ...over }, now, w.fetcher)
}

const claimKeys = (key: string) => claim(db, key, new Date('2026-11-29T00:00:00Z'))
const claimed = async () => (await env.DB.prepare('select key from notices order by key').all<{ key: string }>()).results.map((r) => r.key)
const queued = async () => (await env.DB.prepare('select part, tries from pending order by part').all()).results
const errors = (admin: string[]) => admin.filter((t) => t.startsWith('⚠️'))

describe('avisos', () => {
  it('manda el aviso al canal y no hace nada más en esa ejecución', async () => {
    const w = world()
    await queueParts(db, ['home'])
    expect(await run(START, w)).toBe('reloj aviso 2026:22:race-start sent')
    expect(w.channel).toHaveLength(1)
    expect(w.channel[0]).toContain('Hora de largada')
    expect(w.urls).toEqual([])
    expect(await queued()).toEqual([{ part: 'home', tries: 0 }])
    expect(await claimed()).toContain('2026:22:race-start')
  })
  it('no lo repite', async () => {
    const w = world()
    await run(PREVIEW, w)
    await run('2026-11-26T13:01:00Z', w)
    expect(w.channel).toHaveLength(1)
    expect(w.channel[0]).toContain('Se viene el GP de Qatar')
  })
  it('dos ejecuciones a la vez: un solo mensaje', async () => {
    const w = world()
    await Promise.all([run(PREVIEW, w), run(PREVIEW, w)])
    expect(w.channel).toHaveLength(1)
  })
  it.each([undefined, 'no-es-fecha'])('con NOTIFY_FROM %s no reclama ni manda, y descarga igual', async (NOTIFY_FROM) => {
    const w = world()
    await run(START, w, { NOTIFY_FROM })
    expect(w.channel).toEqual([])
    expect((await claimed()).filter((k) => !k.startsWith('alert:'))).toEqual([])
    expect(w.urls).toHaveLength(1)
  })
  it('sin CHANNEL_ID no reclama ni manda', async () => {
    const w = world()
    await run(PREVIEW, w, { CHANNEL_ID: undefined })
    expect([w.channel, await claimed()]).toEqual([[], []])
  })
  it('lo anterior a NOTIFY_FROM no sale', async () => {
    const w = world()
    await run(PREVIEW, w, { NOTIFY_FROM: '2026-12-01T00:00:00Z' })
    expect(w.channel).toEqual([])
  })
  it('un rechazo de Telegram libera la clave, alerta una vez y las descargas siguen', async () => {
    const w = world({ channel: 403 })
    await run(START, w)
    await run('2026-11-29T16:30:00Z', w)
    expect(w.channel).toHaveLength(2) // reintentó
    expect(await claimed()).not.toContain('2026:22:race-start')
    expect(errors(w.admin)).toHaveLength(1)
    expect(errors(w.admin)[0]).toContain('403 bot is not a member')
    expect(w.urls).toHaveLength(2)
  })
  it('un aviso que no sale se reintenta cada 5 minutos, no en cada ejecución', async () => {
    const w = world({ channel: 403 })
    for (const minute of ['00', '01', '02', '04']) await run(`2026-11-29T16:${minute}:00Z`, w)
    expect(w.channel).toHaveLength(1)
    await run('2026-11-29T16:05:00Z', w)
    expect(w.channel).toHaveLength(2)
  })
  it('uno que no se puede armar tampoco se rearma hasta el turno siguiente', async () => {
    await env.DB.prepare('delete from races where round = 22').run()
    await run(START)
    const [first, second] = [await run('2026-11-29T16:01:00Z'), await run('2026-11-29T16:05:00Z')]
    expect([first, second?.includes('aviso 2026:22:race-start error')]).toEqual([null, true])
  })
  it.each([500, 'timeout'] as const)('con un %s deja la clave reclamada y avisa que revises', async (channel) => {
    const w = world({ channel })
    await run(START, w)
    await run('2026-11-29T16:01:00Z', w)
    expect(w.channel).toHaveLength(1)
    expect(await claimed()).toContain('2026:22:race-start')
    expect(w.admin).toContain('❓ Puede que no haya salido el aviso 2026:22:race-start. Revisá el canal.')
  })
  it('si armar el mensaje falla, no reclama, alerta y sigue con las descargas', async () => {
    await env.DB.prepare('delete from races where round = 22').run()
    const w = world()
    await run(START, w)
    expect(w.channel).toEqual([])
    expect(await claimed()).not.toContain('2026:22:race-start')
    expect(errors(w.admin)[0]).toContain('No existe la ronda 22')
    expect(w.urls).toHaveLength(1)
  })
})

describe('un aviso que falla no frena a los que siguen', () => {
  /** Con la clasificación guardada, a la hora de largada hay dos avisos pendientes: primero ella. */
  const twoDue = () => saveResults(db, parseQualifying(quali22))
  /** Telegram rechaza solo el mensaje de la clasificación. */
  const rejectingQuali = (w: ReturnType<typeof world>, status: number) =>
    (async (url: string, init?: RequestInit) => {
      const res = await w.fetcher(url, init)
      return String(init?.body ?? '').includes('⏱️') && !String(init?.body).includes('"chat_id":"1"')
        ? Response.json({ ok: false, description: "can't parse entities" }, { status })
        : res
    }) as typeof fetch

  it('si Telegram rechaza ese mensaje con un 400, sale el siguiente', async () => {
    await twoDue()
    const w = world()
    expect(await run(START, { ...w, fetcher: rejectingQuali(w, 400) })).toBe('reloj aviso 2026:22:race-start sent')
    expect(w.channel).toHaveLength(2)
    const keys = await claimed()
    expect(keys).toContain('2026:22:race-start')
    expect(keys).not.toContain('2026:22:quali')
    expect(errors(w.admin)[0]).toContain('2026:22:quali')
  })
  it.each([401, 403, 429])('un %i es de todo el canal: no se prueba con otro', async (status) => {
    await twoDue()
    const w = world()
    await run(START, { ...w, fetcher: rejectingQuali(w, status) })
    expect(w.channel).toHaveLength(1)
    expect(await claimed()).not.toContain('2026:22:race-start')
  })
  it('si ese mensaje no se puede armar, sale el siguiente', async () => {
    // Una clasificación lista de una ronda que no está en el calendario: armarla lanza.
    await env.DB.batch([
      env.DB.prepare("insert into sessions (season, round, kind, starts_at) values (2026, 99, 'quali', ?)").bind(Date.parse('2026-11-28T00:00:00Z')),
      env.DB.prepare("insert into results (season, round, kind, driver_id, constructor_id, car_number, position) values (2026, 99, 'quali', 'x', 'y', 1, 1)"),
    ])
    const w = world()
    expect(await run(START, w)).toContain('aviso 2026:22:race-start sent')
    expect(w.channel).toHaveLength(1)
    expect(await claimed()).not.toContain('2026:99:quali')
    expect(errors(w.admin)[0]).toContain('No existe la ronda 99')
  })
})

describe('las alertas son privadas', () => {
  it.each([CHANNEL, '@f1dash', '-42'])('con ADMIN_CHAT_ID %s no se manda ninguna', async (ADMIN_CHAT_ID) => {
    const w = world()
    await run('2026-11-29T01:00:00Z', w, { ADMIN_CHAT_ID })
    expect([w.channel, w.admin, await claimed()]).toEqual([[], [], []])
  })
})

describe('descargas y web', () => {
  it('una respuesta inválida alerta como mucho una vez por hora y no frena la otra fuente', async () => {
    await env.DB.prepare("update sessions set openf1_key = 11424 where round = 22 and kind = 'quali'").run()
    const w = world({ jolpica: { MRData: {} }, openf1: grid22 })
    const summary = await run('2026-11-29T13:00:00Z', w, { CHANNEL_ID: undefined })
    await run('2026-11-29T13:30:00Z', w, { CHANNEL_ID: undefined })
    expect(summary).toBe('reloj quali 2026:22 error, grid 2026:22 saved, atraso quali 2026:22')
    expect(errors(w.admin)).toHaveLength(1)
    expect(w.urls.filter((u) => u.includes('jolpi'))).toHaveLength(2)
    expect(await env.DB.prepare('select count(*) n from grids where round = 22').first('n')).toBe(22)
  })
  it('el resumen dice qué pasó', async () => {
    expect(await run('2026-11-28T19:00:00Z')).toBe('reloj quali 2026:22 not-yet')
  })
  it('el atraso se avisa una sola vez', async () => {
    const w = world()
    await run('2026-11-29T00:59:00Z', w)
    expect(w.admin).toEqual([])
    await run('2026-11-29T01:00:00Z', w)
    await run('2026-11-29T01:30:00Z', w)
    expect(w.admin).toEqual(['⏳ Pasaron 6 h y no llegó la clasificación de la ronda 22. Sigo probando cada 30 min hasta el Mar 1 a las 15:00.'])
  })
  it('si la alerta no sale, se reintenta en la próxima ejecución', async () => {
    const w = world()
    const down = (async (u: string, i?: RequestInit) =>
      String(u).includes('telegram') ? Response.json({ ok: false }, { status: 500 }) : w.fetcher(u, i)) as typeof fetch
    await run('2026-11-29T01:00:00Z', { ...w, fetcher: down })
    expect(await claimed()).toEqual([])
    await run('2026-11-29T01:01:00Z', w)
    expect(w.admin).toHaveLength(1)
  })
  it('sin avisos ni descargas arma una parte y la saca de la lista', async () => {
    await queueParts(db, ['home', 'stats'])
    expect(await run('2026-12-20T12:00:00Z')).toBe('reloj parte home')
    expect(await queued()).toEqual([{ part: 'stats', tries: 0 }])
    expect(await env.DB.prepare("select count(*) n from kv where key = 'home'").first('n')).toBe(1)
  })
  it('con una descarga en el turno, la parte espera', async () => {
    await queueParts(db, ['home'])
    await run('2026-11-28T19:00:00Z')
    expect(await queued()).toEqual([{ part: 'home', tries: 0 }])
  })
  it('una parte que lanza queda anotada y pasa atrás', async () => {
    // Un resultado de una ronda que no está en el calendario: el inicio no se puede armar.
    await env.DB.prepare("insert into results (season, round, kind, driver_id, constructor_id, car_number, position) values (2026, 99, 'race', 'x', 'y', 1, 1)").run()
    await queueParts(db, ['home', 'race:2026:1'])
    const w = world()
    await run('2026-12-20T12:00:00Z', w)
    expect(await queued()).toEqual([{ part: 'home', tries: 1 }, { part: 'race:2026:1', tries: 0 }])
    expect(errors(w.admin)).toHaveLength(1)
    await run('2026-12-20T12:01:00Z', w)
    expect(await queued()).toEqual([{ part: 'home', tries: 1 }])
  })
  describe('una parte que no termina', () => {
    const stuck = (attempts: number) => env.DB.prepare("insert into pending (part, tries) values ('home', ?)").bind(attempts).run()
    const partAlerts = (admin: string[]) => admin.filter((t) => t.includes('«home»'))

    it('con tres intentos encima, avisa antes de volver a armarla, una vez por día', async () => {
      await stuck(3)
      const w = world()
      await run('2026-12-20T12:00:00Z', w)
      await stuck(5)
      await run('2026-12-20T12:01:00Z', w)
      expect(partAlerts(w.admin)).toEqual([
        '⚠️ La parte «home» de la web no se pudo armar en 3 intentos. Si no hay otra alerta, puede ser el límite de CPU. Respaldo: npm run snapshots -- --remote',
      ])
    })
    it('si CPU corta el armado, la alerta ya salió', async () => {
      await stuck(3)
      const order: string[] = []
      const w = world()
      const watching = (async (u: string, i?: RequestInit) => {
        order.push(String(await env.DB.prepare("select count(*) n from kv where key = 'home'").first('n')))
        return w.fetcher(u, i)
      }) as typeof fetch
      await run('2026-12-20T12:00:00Z', { ...w, fetcher: watching })
      expect(order).toEqual(['0']) // al avisar, la parte todavía no estaba armada
    })
    it('con menos intentos no avisa', async () => {
      await stuck(2)
      const w = world()
      await run('2026-12-20T12:00:00Z', w)
      expect(w.admin).toEqual([])
    })
  })

  it('una ejecución que solo avisa un atraso también deja resumen', async () => {
    expect(await run('2026-11-29T01:01:00Z')).toBe('reloj atraso quali 2026:22')
  })
  it('de los tiempos, el atraso aclara que el aviso sale sin ellos', async () => {
    await saveResults(db, parseQualifying(quali22))
    const w = world()
    await run('2026-11-29T01:01:00Z', w, { CHANNEL_ID: undefined })
    expect(w.admin).toEqual([
      '⏳ Pasaron 6 h y OpenF1 no dio los tiempos de la clasificación de la ronda 22. El aviso sale solo con los puestos. Sigo probando cada 30 min hasta el Mar 1 a las 15:00.',
    ])
  })
  it('de la clasificación sprint, el atraso aclara que el aviso puede no salir', async () => {
    const w = world()
    await run('2026-10-09T19:15:00Z', w, { CHANNEL_ID: undefined })
    expect(w.admin).toEqual([
      '⏳ Pasaron 6 h y todavía no tengo la clasificación sprint de la ronda 17. Si no llega antes de la sprint, ese aviso no sale. Sigo probando cada 30 min hasta el Lun 12 a las 09:30.',
    ])
  })
  it('el atraso del resultado de la sprint', async () => {
    const w = world()
    await run('2026-10-10T16:00:00Z', w, { CHANNEL_ID: undefined })
    expect(w.admin).toEqual(['⏳ Pasaron 6 h y no llegó el resultado de la sprint de la ronda 17. Sigo probando cada 30 min hasta el Mar 13 a las 06:00.'])
  })
  it('de una tabla, el atraso aclara que puede no cerrar', async () => {
    await env.DB.prepare("insert into results (season, round, kind, driver_id, constructor_id, car_number, position, points) values (2026, 22, 'race', 'x', 'y', 1, 1, 25)").run()
    const w = world()
    await claimKeys('alert:late:2026:22:quali')
    await run('2026-11-30T00:01:00Z', w)
    expect(w.admin).toEqual([
      '⏳ Pasaron 6 h y la tabla de pilotos de la ronda 22 no llegó o no cierra con el resultado. Sigo probando cada 30 min hasta el Mié 2 a las 13:00. Si hubo una sanción de puntos, hay que resolverlo a mano.',
    ])
  })
  describe('al abandonar un dato que falta', () => {
    // La clasificación de Qatar empezó el 28/11 a las 18:00Z: se abandona el 1/12 a la misma hora.
    const gaveUp = (admin: string[]) => admin.filter((t) => t.startsWith('⌛'))

    it('lo avisa una sola vez y dice qué queda sin cargar', async () => {
      const w = world()
      const summaries = []
      for (const minute of ['00', '01', '02']) summaries.push(await run(`2026-12-01T18:${minute}:00Z`, w, { CHANNEL_ID: undefined }))
      expect(gaveUp(w.admin)).toEqual([
        '⌛ Pasaron 72 h y dejé de buscar la clasificación de la ronda 22. Ese dato queda sin cargar: solo se puede traer a mano.',
      ])
      expect(summaries).toContain('reloj abandono quali 2026:22')
    })
    // La carrera de Qatar empezó el 29/11 a las 16:00Z: se abandona el 2/12 a la misma hora.
    it('de la carrera, aclara que tampoco quedan las tablas ni su aviso', async () => {
      const w = world()
      await run('2026-12-02T16:00:00Z', w, { CHANNEL_ID: undefined })
      expect(gaveUp(w.admin)).toEqual([
        '⌛ Pasaron 72 h y dejé de buscar el resultado de la carrera de la ronda 22. Quedan sin cargar el resultado, ' +
          'las tablas y las paradas, y su aviso no sale. Solo se pueden traer a mano.',
      ])
    })
    it('de una tabla, recuerda que puede haber llegado sin cerrar', async () => {
      await env.DB.prepare("insert into results (season, round, kind, driver_id, constructor_id, car_number, position, points) values (2026, 22, 'race', 'x', 'y', 1, 1, 25)").run()
      const w = world()
      await run('2026-12-02T16:00:00Z', w, { CHANNEL_ID: undefined })
      expect(gaveUp(w.admin)).toEqual([
        '⌛ Pasaron 72 h y dejé de buscar la tabla de pilotos de la ronda 22: no llegó o no cerraba con el resultado. ' +
          'Sin ella, el aviso del resultado no sale. Si hubo una sanción de puntos, hay que resolverlo a mano.',
      ])
    })
    it('un dato cargado a mano en esa hora no se publica: el aviso ya venció', async () => {
      await saveResults(db, parseQualifying(quali22))
      const w = world()
      await run('2026-12-01T18:30:00Z', w)
      expect(w.channel).toEqual([])
    })
    it('de los tiempos, aclara que la clasificación queda con los puestos', async () => {
      await saveResults(db, parseQualifying(quali22))
      const w = world()
      for (const minute of ['00', '01', '02']) await run(`2026-12-01T18:${minute}:00Z`, w, { CHANNEL_ID: undefined })
      expect(gaveUp(w.admin)).toEqual([
        '⌛ Pasaron 72 h y dejé de buscar los tiempos de la clasificación de la ronda 22. La clasificación queda solo con los puestos; los tiempos solo se pueden traer a mano.',
      ])
    })
  })
  it('sin nada que hacer no devuelve resumen', async () => {
    expect(await run('2026-12-20T12:00:00Z')).toBeNull()
  })
  describe('con la base caída', () => {
    const broken = () => { throw new Error('D1 caída') }
    const DB = { prepare: broken, batch: broken } as unknown as D1Database

    it('no lanza y avisa en el minuto en punto, sin poder reclamar', async () => {
      const w = world()
      await expect(tick({ ...base, DB }, new Date(START), w.fetcher)).resolves.toBe('reloj error')
      expect(errors(w.admin)).toHaveLength(1)
    })
    it('el resto de la hora no repite', async () => {
      const w = world()
      await tick({ ...base, DB }, new Date('2026-11-29T16:01:00Z'), w.fetcher)
      expect(w.admin).toEqual([])
    })
  })
})

describe('un calendario con nombres o circuitos que no conocemos', () => {
  /** Un 20/12 no hay sesiones cerca: a las 12:00 solo toca el calendario 2026. */
  async function sync(at: string, w: ReturnType<typeof world>) {
    await markCalendarSynced(db, 2027, new Date(at))
    return tick({ ...base, CHANNEL_ID: undefined }, new Date(at), w.fetcher)
  }
  const names = (admin: string[]) => admin.filter((t) => t.startsWith('🏷️'))

  beforeEach(() => saveCircuits(db, tracks(parseCalendar(calendar).races)))

  it('el de 2026 no avisa', async () => {
    const w = world({ jolpica: calendar })
    expect(await sync('2026-12-20T12:00:00Z', w)).toBe('reloj calendar 2026 saved')
    expect(w.admin).toEqual([])
  })
  it('uno nuevo avisa una sola vez qué falta y cómo se resuelve', async () => {
    const moon = structuredClone(calendar) as any
    moon.MRData.RaceTable.Races[0].raceName = 'Moon Grand Prix'
    Object.assign(moon.MRData.RaceTable.Races[0].Circuit, { circuitId: 'crater', circuitName: 'Crater Ring' })
    const w = world({ jolpica: moon })
    await sync('2026-12-20T12:00:00Z', w)
    expect(await sync('2026-12-21T12:00:00Z', w)).toBe('reloj calendar 2026 saved')
    expect(names(w.admin)).toEqual([
      '🏷️ El calendario 2026 trae lo que la web y los avisos no saben mostrar. Los nombres van en src/format/es.ts y hay que desplegar. ' +
        'Un trazado se suma al cruce de src/sources/circuits.ts y se carga con npm run circuits -- --remote. ' +
        'En inglés: Crater Ring, Moon Grand Prix. Sin trazado: crater.',
    ])
  })
  it('con una lista larga, las instrucciones no se cortan', async () => {
    const renamed = structuredClone(calendar) as any
    for (const race of renamed.MRData.RaceTable.Races) {
      race.raceName = `Grand Prix of the Round Number ${race.round} Grand Prix`
      Object.assign(race.Circuit, { circuitId: `round_${race.round}`, circuitName: `Circuit of the Round Number ${race.round}` })
    }
    const w = world({ jolpica: renamed })
    await sync('2026-12-20T12:00:00Z', w)
    expect(names(w.admin)).toHaveLength(1)
    expect(names(w.admin)[0]).toContain('src/format/es.ts')
    expect(names(w.admin)[0]).toContain('npm run circuits -- --remote')
  })
})
