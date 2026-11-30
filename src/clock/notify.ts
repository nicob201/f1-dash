// Manda el aviso que toca al canal, a lo sumo una vez, y las alertas al autor.
import { drizzle } from 'drizzle-orm/d1'
import { cause } from '../app'
import { loadForNotice } from '../db/queries'
import { decideNotices, readyResults, type Notice } from '../notices/decide'
import { noticeText } from '../notices/messages'
import { escapeHtml } from '../format/es'
import { isPrivateChat, sendMessage } from '../telegram'
import { claim, release, type ClockState } from './state'
import type { ClockEnv } from './run'

/** Los errores comparten la clave de la hora: como mucho una alerta por hora. */
export const errorKey = (now: Date): string => `alert:error:${now.toISOString().slice(0, 13)}`

/** Nunca lanza: es lo que se usa cuando algo ya falló. */
export async function alertOnce(env: ClockEnv, key: string, text: string, now: Date, fetcher: typeof fetch): Promise<void> {
  try {
    // Traen detalles de errores: solo a un chat privado, aunque el secreto esté mal cargado.
    if (!env.ADMIN_CHAT_ID || !isPrivateChat(env.ADMIN_CHAT_ID)) {
      return console.error(`alerta sin un ADMIN_CHAT_ID privado: ${text}`)
    }
    const db = drizzle(env.DB)
    let claimed = false
    try {
      if (!(await claim(db, key, now))) return
      claimed = true
    } catch (e) {
      console.error(`alerta sin reclamar: ${cause(e)}`)
      // Con la base caída no se sabe si ya salió: solo en el minuto en punto, para no repetir cada minuto.
      if (now.getUTCMinutes() !== 0) return
    }
    const result = await sendMessage(env.TELEGRAM_BOT_TOKEN, env.ADMIN_CHAT_ID, escapeHtml(text.slice(0, 500)), fetcher)
    if (result.ok) return
    if (claimed) await release(db, key)
    console.error(`alerta: Telegram ${result.status ?? 'sin respuesta'} ${result.description}`)
  } catch (e) {
    console.error(`alerta: ${cause(e)}`)
  }
}

export const alertError = (env: ClockEnv, what: string, e: unknown, now: Date, fetcher: typeof fetch): Promise<void> => {
  console.error(`${what}: ${cause(e)}`)
  return alertOnce(env, errorKey(now), `⚠️ El reloj falló: ${what}: ${cause(e)}`, now, fetcher)
}

export type Delivery = { key: string; result: 'sent' | 'rejected' | 'uncertain' | 'error' }

/** `retryNext`: el problema es de este mensaje, así que se puede probar con el que sigue. */
async function deliver(
  env: ClockEnv, channel: string, notice: Notice, now: Date, fetcher: typeof fetch,
): Promise<(Delivery & { retryNext?: boolean }) | null> {
  const db = drizzle(env.DB)
  const { key, type, season, round } = notice
  // El mensaje se arma antes de reclamar: si la CPU corta acá, el aviso no se pierde.
  const text = noticeText(type, await loadForNotice(db, season, round), round, env.WEB_URL || null)
  if (!(await claim(db, key, now))) return null

  const sent = await sendMessage(env.TELEGRAM_BOT_TOKEN, channel, text, fetcher)
  if (sent.ok) return { key, result: 'sent' }
  // Con un 4xx es seguro que no se publicó.
  if (sent.status !== null && sent.status >= 400 && sent.status < 500) {
    await release(db, key)
    await alertError(env, `aviso ${key}`, `Telegram ${sent.status} ${sent.description}`, now, fetcher)
    // Un 400 es de este texto; los demás (permisos, token, límite) valen para cualquiera.
    return { key, result: 'rejected', retryNext: sent.status === 400 }
  }
  await alertOnce(env, `alert:uncertain:${key}`, `❓ Puede que no haya salido el aviso ${key}. Revisá el canal.`, now, fetcher)
  return { key, result: 'uncertain' }
}

/** Un aviso que no salió se reintenta en el turno siguiente: así no suma su CPU a cada ejecución. */
const RETRY_MS = 5 * 60 * 1000

/** Publica como mucho un aviso. Uno que falla por sí solo no tapa a los que vienen atrás. */
export async function sendDueNotice(env: ClockEnv, state: ClockState, now: Date, fetcher: typeof fetch): Promise<Delivery | null> {
  const notifyFrom = new Date(env.NOTIFY_FROM ?? '')
  if (!env.CHANNEL_ID || Number.isNaN(notifyFrom.getTime())) return null
  const ready = new Set(state.data.flatMap((d) => [...readyResults(d)]))

  // `*` frena a todos: el problema es del canal y no de un mensaje.
  const hold = (what: string) => `hold:${what}:${Math.floor(now.getTime() / RETRY_MS)}`
  if (state.sent.has(hold('*'))) return null
  const db = drizzle(env.DB)

  let failed: Delivery | null = null
  for (const notice of decideNotices({ sessions: state.sessions, ready, sent: state.sent, now, notifyFrom })) {
    if (state.sent.has(hold(notice.key))) continue
    try {
      const delivery = await deliver(env, env.CHANNEL_ID, notice, now, fetcher)
      if (delivery?.result !== 'rejected') return delivery
      await claim(db, hold(delivery.retryNext ? notice.key : '*'), now)
      failed = { key: delivery.key, result: delivery.result }
      if (!delivery.retryNext) return failed
    } catch (e) {
      await alertError(env, `aviso ${notice.key}`, e, now, fetcher)
      // Si lo que falla es la base, tampoco se puede anotar: se reintenta en la próxima ejecución.
      await claim(db, hold(notice.key), now).catch(() => {})
      failed = { key: notice.key, result: 'error' }
    }
  }
  return failed
}
