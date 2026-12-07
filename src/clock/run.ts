// Una ejecución del reloj. Hace una sola clase de trabajo: un aviso, las descargas del turno o una parte de la web.
import { eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/d1'
import type { Db } from '../db/save'
import { circuits, races } from '../db/schema'
import { runDownload } from './download'
import { alertError, alertOnce, sendDueNotice } from './notify'
import { arDay, arTime, unknownNames } from '../format/es'
import { buildPart } from './parts'
import { GIVE_UP, planDownloads, type Job, type Late } from './plan'
import { donePart, loadClockState, takePart } from './state'

export type ClockEnv = {
  DB: D1Database
  TELEGRAM_BOT_TOKEN: string
  CHANNEL_ID?: string
  ADMIN_CHAT_ID?: string
  NOTIFY_FROM?: string
  WEB_URL?: string
}

const NAMES: Record<Late['dataset'], string> = {
  quali: 'la clasificación',
  'quali-times': 'los tiempos de la clasificación',
  race: 'el resultado de la carrera',
  'standings-drivers': 'la tabla de pilotos',
  'standings-constructors': 'la tabla de constructores',
  'sprint-quali': 'la clasificación sprint',
  sprint: 'el resultado de la sprint',
}

/** Con tantos intentos encima, algo la corta o la hace fallar. */
const STUCK = 3

function lateText({ dataset, round, until, gaveUp }: Late): string {
  const what = `${NAMES[dataset]} de la ronda ${round}`
  if (gaveUp) {
    const gone = `⌛ Pasaron 72 h y dejé de buscar ${what}`
    if (dataset === 'quali-times') return `${gone}. La clasificación queda solo con los puestos; los tiempos solo se pueden traer a mano.`
    if (dataset === 'race') return `${gone}. Quedan sin cargar el resultado, las tablas y las paradas, y su aviso no sale. Solo se pueden traer a mano.`
    if (dataset.startsWith('standings')) {
      return `${gone}: no llegó o no cerraba con el resultado. Sin ella, el aviso del resultado no sale. Si hubo una sanción de puntos, hay que resolverlo a mano.`
    }
    return `${gone}. Ese dato queda sin cargar: solo se puede traer a mano.`
  }
  const retry = `Sigo probando cada 30 min hasta el ${arDay(until)} a las ${arTime(until)}.`
  if (dataset === 'quali-times') return `⏳ Pasaron 6 h y OpenF1 no dio ${what}. El aviso sale solo con los puestos. ${retry}`
  // Puede no haber llegado, o tener un auto sin identificar.
  if (dataset === 'sprint-quali') return `⏳ Pasaron 6 h y todavía no tengo ${what}. Si no llega antes de la sprint, ese aviso no sale. ${retry}`
  // Una tabla puede haber llegado y no cerrar: pasa mientras es la vieja, o por una sanción de puntos.
  return dataset.startsWith('standings')
    ? `⏳ Pasaron 6 h y ${what} no llegó o no cierra con el resultado. ${retry} Si hubo una sanción de puntos, hay que resolverlo a mano.`
    : `⏳ Pasaron 6 h y no llegó ${what}. ${retry}`
}

/** Lo que un calendario trae y la web no sabe mostrar: un nombre que saldría en inglés o un circuito sin trazado. */
async function checkNames(env: ClockEnv, db: Db, season: number, now: Date, fetcher: typeof fetch): Promise<void> {
  const [rows, tracks] = await db.batch([
    db.select().from(races).where(eq(races.season, season)),
    db.select({ id: circuits.id }).from(circuits),
  ])
  const known = new Set(tracks.map((t) => t.id))
  const names = [...new Set(rows.flatMap((r) => unknownNames(r)))].sort()
  const untracked = [...new Set(rows.map((r) => r.circuitId).filter((id) => !known.has(id)))].sort()
  if (names.length === 0 && untracked.length === 0) return
  // Las instrucciones van antes de las listas: la alerta se corta a los 500 caracteres.
  const text = [
    `🏷️ El calendario ${season} trae lo que la web y los avisos no saben mostrar.`,
    ...(names.length ? ['Los nombres van en src/format/es.ts y hay que desplegar.'] : []),
    ...(untracked.length ? ['Un trazado se suma al cruce de src/sources/circuits.ts y se carga con npm run circuits -- --remote.'] : []),
    ...(names.length ? [`En inglés: ${names.join(', ')}.`] : []),
    ...(untracked.length ? [`Sin trazado: ${untracked.join(', ')}.`] : []),
  ].join(' ')
  // La clave es la lista: lo mismo no se repite, algo nuevo vuelve a avisar.
  const key = `alert:names:${season}:${[...names, ...untracked.map((id) => `track:${id}`)].join('|')}`
  await alertOnce(env, key, text, now, fetcher)
}

const label = (j: Job) => `${j.dataset} ${j.season}${'round' in j ? `:${j.round}` : ''}`

/** Nunca lanza. Devuelve la línea de resumen, o null si no hubo nada que hacer. */
export async function tick(env: ClockEnv, now: Date, fetcher: typeof fetch = fetch): Promise<string | null> {
  const done: string[] = []
  const summary = () => (done.length ? `reloj ${done.join(', ')}` : null)
  /** Cada paso va aparte: uno que falla no frena a los demás. */
  const step = async (what: string, work: () => Promise<void>) => {
    try {
      await work()
    } catch (e) {
      done.push(`${what} error`)
      await alertError(env, what, e, now, fetcher)
    }
  }

  try {
    const db: Db = drizzle(env.DB)
    const state = await loadClockState(db, now)

    let delivered = false
    await step('aviso', async () => {
      // La hora de más que trae el estado es para avisar el abandono: lo que aparezca después de las 72 h no se publica.
      const live = state.sessions.filter((s) => now.getTime() - s.startsAt.getTime() < GIVE_UP)
      const notice = await sendDueNotice(env, { ...state, sessions: live }, now, fetcher)
      if (!notice) return
      done.push(`aviso ${notice.key} ${notice.result}`)
      // Uno que no salió se reintenta cada minuto: no puede frenar las descargas ni la web.
      delivered = notice.result === 'sent' || notice.result === 'uncertain'
    })
    if (delivered) return summary()

    const { jobs, late } = planDownloads({ ...state, now })
    for (const job of jobs) {
      await step(label(job), async () => {
        const outcome = await runDownload(db, job, now, fetcher)
        done.push(`${label(job)} ${outcome}`)
        if (job.dataset === 'calendar' && outcome === 'saved') await checkNames(env, db, job.season, now, fetcher)
      })
    }

    if (jobs.length === 0) {
      await step('parte', async () => {
        const taken = await takePart(db)
        if (!taken) return
        const { part, tries } = taken
        // Se avisa antes de armarla: si la CPU la corta, después ya no se puede.
        if (tries > STUCK) {
          const text = `⚠️ La parte «${part}» de la web no se pudo armar en ${STUCK} intentos. Si no hay otra alerta, puede ser el límite de CPU. Respaldo: npm run snapshots -- --remote`
          await alertOnce(env, `alert:part:${part}:${now.toISOString().slice(0, 10)}`, text, now, fetcher)
        }
        await buildPart(db, part)
        await donePart(db, taken)
        done.push(`parte ${part}`)
      })
    }

    const missing = late
      .map((l) => ({ ...l, key: `alert:${l.gaveUp ? 'giveup' : 'late'}:${l.season}:${l.round}:${l.dataset}` }))
      .find((l) => !state.sent.has(l.key))
    if (missing) {
      done.push(`${missing.gaveUp ? 'abandono' : 'atraso'} ${missing.dataset} ${missing.season}:${missing.round}`)
      await alertOnce(env, missing.key, lateText(missing), now, fetcher)
    }
  } catch (e) {
    done.push('error')
    await alertError(env, 'estado', e, now, fetcher)
  }
  return summary()
}
