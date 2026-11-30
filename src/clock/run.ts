// Una ejecución del reloj. Hace una sola clase de trabajo: un aviso, las descargas del turno o una parte de la web.
import { drizzle } from 'drizzle-orm/d1'
import type { Db } from '../db/save'
import { runDownload } from './download'
import { alertError, alertOnce, sendDueNotice } from './notify'
import { buildPart } from './parts'
import { planDownloads, type Job, type Late } from './plan'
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
  race: 'el resultado de la carrera',
  'standings-drivers': 'la tabla de pilotos',
  'standings-constructors': 'la tabla de constructores',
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
      const notice = await sendDueNotice(env, state, now, fetcher)
      if (!notice) return
      done.push(`aviso ${notice.key} ${notice.result}`)
      // Uno que no salió se reintenta cada minuto: no puede frenar las descargas ni la web.
      delivered = notice.result === 'sent' || notice.result === 'uncertain'
    })
    if (delivered) return summary()

    const { jobs, late } = planDownloads({ ...state, now })
    for (const job of jobs) {
      await step(label(job), async () => {
        done.push(`${label(job)} ${await runDownload(db, job, now, fetcher)}`)
      })
    }

    if (jobs.length === 0) {
      let part: string | null = null
      await step('parte', async () => {
        part = await takePart(db)
        if (part === null) return
        await buildPart(db, part)
        await donePart(db, part)
        done.push(`parte ${part}`)
      })
    }

    const missing = late
      .map((l) => ({ ...l, key: `alert:late:${l.season}:${l.round}:${l.dataset}` }))
      .find((l) => !state.sent.has(l.key))
    if (missing) {
      const text = `⏳ Pasaron 6 h y no llegó ${NAMES[missing.dataset]} de la ronda ${missing.round}. Sigo probando cada 30 min.`
      await alertOnce(env, missing.key, text, now, fetcher)
    }
  } catch (e) {
    done.push('error')
    await alertError(env, 'estado', e, now, fetcher)
  }
  return summary()
}
