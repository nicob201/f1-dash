import { createApp, type Bindings } from './app'
import { tick, type ClockEnv } from './clock/run'

const app = createApp()

export default {
  fetch: app.fetch,
  /** El cron de cada minuto. Se usa la hora programada, no la de arranque. */
  async scheduled(controller, env) {
    const summary = await tick(env, new Date(controller.scheduledTime))
    if (summary) console.log(summary)
  },
} satisfies ExportedHandler<Bindings & ClockEnv>
