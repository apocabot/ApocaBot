import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: './wrangler.jsonc' },
      // Applied to the test D1 database by test/setup.ts.
      miniflare: { bindings: { TEST_MIGRATIONS: await readD1Migrations('./migrations') } },
    })),
  ],
  test: {
    setupFiles: ['./test/setup.ts'],
    // discord-api-types ships CJS with a thin ESM re-export wrapper; pre-bundle it so its
    // enums resolve inside the Workers runtime (wrangler's own bundler handles this already).
    deps: { optimizer: { ssr: { enabled: true, include: ['discord-api-types/v10'] } } },
  },
});
