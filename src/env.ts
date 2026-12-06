/**
 * Env with the bindings every command needs. wrangler types marks DB optional because the
 * production environment doesn't declare a database yet (Phase 6); the Worker checks once at
 * the entry point instead of in every command.
 */
export type AppEnv = Omit<Env, 'DB'> & { DB: D1Database };

export function requireBindings(env: Env): AppEnv {
  if (!env.DB) throw new Error('No DB binding: add d1_databases for this environment in wrangler.jsonc');
  return env as AppEnv;
}
