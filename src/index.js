'use strict';

const http = require('node:http');
const { COMMANDS, parsePolicy, createHandler } = require('./admin/policy');
const { version } = require('../package.json');
const { createReleaseLedger } = require('./admin/releaseLedger');
const { runDueReleases } = require('./admin/releaseScheduler');

async function registerGuildCommands(rest, routes, applicationId, policies) {
    // Only this application's guild commands in the explicit allowlist.
    // No global registration or cleanup; owner must explicitly enable this.
    for (const id of policies.keys()) await rest.put(routes.applicationGuildCommands(applicationId, id), { body: COMMANDS });
}

async function main(env = process.env) {
    require('dotenv').config();
    const policies = parsePolicy(env.SIGIL_GUILDS_JSON);
    if (!env.DISCORD_TOKEN || !env.CLIENT_ID) throw new Error('DISCORD_TOKEN and CLIENT_ID are required.');
    const { Client, GatewayIntentBits, Events, REST, Routes } = require('discord.js');
    const client = new Client({ intents: [GatewayIntentBits.Guilds], allowedMentions: { parse: [], repliedUser: false } });
    const claimRelease = createReleaseLedger(env.SIGIL_STATE_DIR);
    const allowReleasePosting = env.SIGIL_ENABLE_RELEASE_POSTING === '1';
    const handle = createHandler(policies, { version, claimRelease, allowReleasePosting });
    let ready = false;
    client.on(Events.InteractionCreate, interaction => {
        if (ready) handle(interaction).catch(() => console.error('[Sigil] Interaction delivery unconfirmed.'));
    });
    const onReady = new Promise(resolve => client.once(Events.ClientReady, resolve));
    // Minimal health only when a deployment port is explicitly configured.
    // No public admin API, legacy GUI, private logs or guild information.
    if (env.PORT) {
        const port = Number(env.PORT);
        if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid health port.');
        http.createServer((req, res) => {
            if (req.method !== 'GET' || req.url !== '/health') { res.writeHead(404).end(); return; }
            res.writeHead(ready && client.isReady() ? 200 : 503, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ status: ready && client.isReady() ? 'ready' : 'starting', version }));
        }).listen(port);
    }
    await client.login(env.DISCORD_TOKEN);
    await onReady;
    if (client.application?.id !== env.CLIENT_ID || [...policies.keys()].some(id => !client.guilds.cache.has(id))) {
        client.destroy();
        throw new Error('Bot application or configured guild membership does not match approved policy.');
    }
    // Guild command registration is off by default, even after login.
    if (env.SIGIL_REGISTER_GUILD_COMMANDS === '1') {
        await registerGuildCommands(new REST({ version: '10' }).setToken(env.DISCORD_TOKEN), Routes, env.CLIENT_ID, policies);
    }
    ready = true;
    console.log('[Sigil] Connected in admin/community mode.');
    if (allowReleasePosting && env.SIGIL_ENABLE_SCHEDULED_RELEASES === '1' && env.SIGIL_STATE_DIR) {
        let running = false;
        const tick = async () => {
            if (running || !client.isReady()) return;
            running = true;
            try {
                const outcomes = await runDueReleases(client, policies, claimRelease);
                if (outcomes.includes('unconfirmed')) console.warn('[Sigil] Scheduled release delivery unconfirmed; review the destination before retrying.');
            } finally { running = false; }
        };
        setInterval(() => tick().catch(() => console.error('[Sigil] Scheduled release check failed.')), 60_000).unref();
    }
}

if (require.main === module) main().catch(() => { console.error('[Sigil] Startup failed; check approved guild policy and credentials.'); process.exit(1); });
module.exports = { main, registerGuildCommands };
