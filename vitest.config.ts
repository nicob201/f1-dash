import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: './wrangler.jsonc' },
      miniflare: {
        bindings: {
          TEST_MIGRATIONS: await readD1Migrations('./drizzle'),
          // Pisan lo de .dev.vars: ningún test puede escribir en el canal ni en un chat de verdad.
          TELEGRAM_BOT_TOKEN: 'token-de-prueba',
          TELEGRAM_WEBHOOK_SECRET: 'secreto-de-prueba',
          CHANNEL_ID: '',
          ADMIN_CHAT_ID: '',
        },
      },
    })),
  ],
  test: { globals: true, setupFiles: ['./test/apply-migrations.ts'] },
})
