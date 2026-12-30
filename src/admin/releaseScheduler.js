'use strict';
const { createHash } = require('node:crypto');
const { isPublicText, approvedRelease } = require('./policy');
const GRACE = 10 * 60 * 1000;

// Read only the explicit approved release policy, never message history or a
// channel list. A missing/late or uncertain delivery needs human review.
async function runDueReleases(client, policies, claimRelease, now = Date.now()) {
    const outcomes = [];
    for (const policy of policies.values()) {
        if (!policy.announcements || !policy.publicChannels.has(policy.announcements)) continue;
        for (const [project, release] of policy.releases) {
            if (release.publishAt === null || release.publishAt > now || now - release.publishAt > GRACE
                || !approvedRelease(policy, project, release.version, now)) continue;
            const guild = client.guilds.cache.get(policy.guildId);
            if (!guild || guild.id !== policy.guildId) continue;
            try {
                const channel = await guild.channels.fetch(policy.announcements);
                if (!isPublicText(channel, guild) || !channel.permissionsFor(guild.members.me)?.has('SendMessages')) continue;
                if (!claimRelease(policy.guildId, project, release.version)) continue;
                const nonce = createHash('sha256').update(JSON.stringify([policy.guildId, project, release.version])).digest('hex').slice(0, 24);
                await channel.send({ content: 'Approved release: ' + project + ' ' + release.version + '\nCommit: ' + release.commit + '\n' + release.url,
                    allowedMentions: { parse: [], repliedUser: false }, nonce, enforceNonce: true });
                outcomes.push('sent');
            } catch {
                outcomes.push('unconfirmed');
            }
        }
    }
    return outcomes; // only counts/status; no user text, IDs, or secrets
}
module.exports = { runDueReleases, GRACE };
