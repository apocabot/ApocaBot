/**
 * Bulk-overwrite the application's slash commands with the ones defined in src/commands.
 *
 *   npm run register:dev      -> commands on DISCORD_DEV_GUILD_ID only (instant updates)
 *   npm run register:global   -> global commands (can take a while to appear everywhere)
 *
 * Reads DISCORD_APPLICATION_ID, DISCORD_TOKEN and DISCORD_DEV_GUILD_ID from .dev.vars.
 * Whichever application those credentials belong to is the one that gets changed.
 */
import { Routes } from 'discord-api-types/v10';
import { commands } from '../src/commands/index.js';

const scope = process.argv.includes('--global') ? 'global' : process.argv.includes('--guild') ? 'guild' : null;
if (!scope) fail('Pass --guild or --global.');

const applicationId = requireEnv('DISCORD_APPLICATION_ID');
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
  if (!value) fail(`${name} is not set. Fill it in in .dev.vars (see .dev.vars.example).`);
  return value;
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}
