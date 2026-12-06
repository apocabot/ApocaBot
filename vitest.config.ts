import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [cloudflareTest({ wrangler: { configPath: './wrangler.jsonc' } })],
  test: {
    // discord-api-types ships CJS with a thin ESM re-export wrapper; pre-bundle it so its
    // enums resolve inside the Workers runtime (wrangler's own bundler handles this already).
    deps: { optimizer: { ssr: { enabled: true, include: ['discord-api-types/v10'] } } },
  },
});
