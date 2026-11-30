import { createApp, type Bindings } from './app'
import { alertError } from './clock/notify'
import type { Clock } from './clock/object'
import type { ClockEnv } from './clock/run'

export { Clock } from './clock/object'

type Env = Bindings & ClockEnv & { CLOCK: DurableObjectNamespace<Clock> }

const app = createApp()

export default {
  fetch: app.fetch,
  /** El cron de cada minuto. Solo le pasa la hora programada al único reloj. */
  async scheduled(controller, env) {
    try {
      const summary = await env.CLOCK.get(env.CLOCK.idFromName('reloj')).run(controller.scheduledTime)
      if (summary) console.log(summary)
    } catch (e) {
      // Las alertas salen desde adentro del reloj: si no responde, avisa el cron. El minuto que viene reintenta.
      await alertError(env, 'no se pudo llamar al reloj', e, new Date(controller.scheduledTime), fetch)
    }
  },
} satisfies ExportedHandler<Env>
