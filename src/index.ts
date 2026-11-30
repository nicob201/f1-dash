import { createApp, type Bindings } from './app'
import type { Clock } from './clock/object'
import type { ClockEnv } from './clock/run'

export { Clock } from './clock/object'

type Env = Bindings & ClockEnv & { CLOCK: DurableObjectNamespace<Clock> }

const app = createApp()

export default {
  fetch: app.fetch,
  /** El cron de cada minuto. Solo le pasa la hora programada al único reloj. */
  async scheduled(controller, env) {
    const summary = await env.CLOCK.get(env.CLOCK.idFromName('reloj')).run(controller.scheduledTime)
    if (summary) console.log(summary)
  },
} satisfies ExportedHandler<Env>
