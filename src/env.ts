/**
 * Env with the bindings every command needs. Both environments now declare DB, but the Worker
 * still checks once at the entry point, so a missing binding fails clearly instead of in a command.
 */
export type AppEnv = Omit<Env, 'DB'> & { DB: D1Database };

export function requireBindings(env: Env): AppEnv {
  if (!env.DB) throw new Error('No DB binding: add d1_databases for this environment in wrangler.jsonc');
  return env as AppEnv;
}
