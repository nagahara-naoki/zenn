import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin'
import { defineConfig } from 'vitest/config'

export default defineConfig(async () => ({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: './workers/wrangler.jsonc' },
      miniflare: {
        bindings: { MIGRATIONS: await readD1Migrations('./workers/migrations') },
      },
    }),
  ],
  test: { include: ['workers/*.test.ts'] },
}))
