/**
 * Bulk-overwrite the application's slash commands with the ones defined in src/commands.
 *
 *   npm run register:dev      -> dev app, commands on DISCORD_DEV_GUILD_ID only (instant updates)
 *   npm run register:global   -> dev app, global commands
 *   npm run register:prod     -> production app, global commands (only when a person asks)
 *
 * dev reads DISCORD_APPLICATION_ID, DISCORD_TOKEN and DISCORD_DEV_GUILD_ID from .dev.vars;
 * prod reads DISCORD_APPLICATION_ID and DISCORD_TOKEN from .prod.vars. --production must be
 * given exactly when the credentials are the production app's, so neither can change the other.
 */
import { Routes } from 'discord-api-types/v10';
import { commands } from '../src/commands/index.js';

/** The production Discord application (the original ApocaBot). */
const PRODUCTION_APPLICATION_ID = '723981824455344180';

const scope = process.argv.includes('--global') ? 'global' : process.argv.includes('--guild') ? 'guild' : null;
if (!scope) fail('Pass --guild or --global.');

const production = process.argv.includes('--production');
const applicationId = requireEnv('DISCORD_APPLICATION_ID');
if (production && (scope !== 'global' || applicationId !== PRODUCTION_APPLICATION_ID)) {
  fail(`--production registers global commands for application ${PRODUCTION_APPLICATION_ID} only; check .prod.vars.`);
}
if (!production && applicationId === PRODUCTION_APPLICATION_ID) {
  fail("These are the production app's credentials. Use npm run register:prod, and only when asked to.");
}
const token = requireEnv('DISCORD_TOKEN');
const guildId = scope === 'guild' ? requireEnv('DISCORD_DEV_GUILD_ID') : null;

const route = guildId
  ? Routes.applicationGuildCommands(applicationId, guildId)
  : Routes.applicationCommands(applicationId);
const res = await fetch(`https://discord.com/api/v10${route}`, {
  method: 'PUT',
  headers: { Authorization: `Bot ${token}`, 'Content-Type': 'application/json' },
  body: JSON.stringify(commands.map((c) => c.definition)),
});

if (!res.ok) fail(`Discord returned ${res.status}:\n${await res.text()}`);
const registered = (await res.json()) as { name: string }[];
console.log(
  `Registered ${registered.length} ${scope} command(s) for application ${applicationId}` +
    (guildId ? ` in guild ${guildId}` : '') +
    `: ${registered.map((c) => '/' + c.name).join(', ')}`,
);

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value)
    fail(
      `${name} is not set. Fill it in in ${production ? '.prod.vars (see .prod.vars.example)' : '.dev.vars (see .dev.vars.example)'}.`,
    );
  return value;
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}
