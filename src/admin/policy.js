'use strict';

const { createHash } = require('node:crypto');

const ID = /^[1-9][0-9]{16,19}$/;
const ROLES = new Set(['projects', 'gaming', 'ops']);
const COMMANDS = Object.freeze([
    { name: 'sigil-help', description: 'Show the community bot commands' },
    { name: 'sigil-status', description: 'Check this Sigil bot session' },
    { name: 'sigil-faq', description: 'Read an approved community answer', options: [
        { name: 'topic', description: 'FAQ topic, or omit to list topics', type: 3, required: false },
    ] },
    { name: 'sigil-feedback', description: 'Send feedback to the configured public feedback channel', options: [
        { name: 'message', description: 'Public feedback (do not include private information)', type: 3, required: true, max_length: 500 },
        { name: 'project', description: 'Optional configured project key for issue triage', type: 3, required: false, max_length: 50 },
        { name: 'confirm_public', description: 'True only after reviewing the public feedback preview', type: 5, required: false },
    ] },
    { name: 'sigil-release', description: 'Post an approved current release announcement', default_member_permissions: '32', options: [
        { name: 'project', description: 'Approved project key', type: 3, required: true, max_length: 50 },
        { name: 'version', description: 'Exact approved release version', type: 3, required: true, max_length: 80 },
    ] },
]);
const COMMAND_NAMES = new Set(COMMANDS.map(command => command.name));
const VIEW = 'ViewChannel';
const SEND = 'SendMessages';
const RELEASE_TTL = 24 * 60 * 60 * 1000;
const NO_MENTIONS = Object.freeze({ parse: [], repliedUser: false });

function id(value) {
    if (typeof value !== 'string' || !ID.test(value)) throw new Error('Invalid Discord ID in Sigil guild policy.');
    return value;
}
function plain(value, max) {
    if (typeof value !== 'string' || !value.trim() || value.length > max) throw new Error('Invalid Sigil policy text.');
    return value.trim();
}
function publicUrl(value) {
    let url;
    try { url = new URL(value); } catch { throw new Error('Invalid approved release URL.'); }
    if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Approved release URL must use HTTPS.');
    return url.href;
}

function parsePolicy(raw) {
    let input;
    try { input = JSON.parse(raw || '[]'); } catch { throw new Error('SIGIL_GUILDS_JSON is invalid JSON.'); }
    if (!Array.isArray(input) || input.length < 1 || input.length > 3) {
        throw new Error('Configure one to three explicitly approved guilds; no default guild is enabled.');
    }
    const guilds = new Map();
    const roles = new Set();
    for (const item of input) {
        if (!item || !ROLES.has(item.role) || roles.has(item.role)) throw new Error('Invalid or duplicate guild role.');
        const guildId = id(item.id);
        if (guilds.has(guildId)) throw new Error('Duplicate guild ID.');
        if (!Array.isArray(item.publicChannels) || !item.publicChannels.length || item.publicChannels.length > 30) {
            throw new Error('Each guild needs explicit public channel IDs.');
        }
        const publicChannels = new Set(item.publicChannels.map(id));
        if (publicChannels.size !== item.publicChannels.length) throw new Error('Duplicate public channel ID.');
        const feedback = item.feedbackChannel ? id(item.feedbackChannel) : null;
        const announcements = item.announcementChannel ? id(item.announcementChannel) : null;
        if ([feedback, announcements].some(target => target && !publicChannels.has(target))) {
            throw new Error('Feedback and announcement destinations must be in that guild public-channel allowlist.');
        }
        const faq = new Map();
        if (item.faq !== undefined && !Array.isArray(item.faq)) throw new Error('FAQ must be an array.');
        for (const entry of item.faq || []) {
            const topic = plain(entry.topic, 50).toLowerCase();
            if (faq.has(topic) || faq.size >= 12) throw new Error('Invalid or duplicate FAQ topic.');
            faq.set(topic, plain(entry.answer, 800));
        }
        const feedbackRoutes = new Map();
        if (item.feedbackRoutes !== undefined && !Array.isArray(item.feedbackRoutes)) throw new Error('Feedback routes must be an array.');
        for (const entry of item.feedbackRoutes || []) {
            const project = plain(entry.project, 50);
            const url = new URL(publicUrl(entry.issueUrl));
            if (feedbackRoutes.has(project) || feedbackRoutes.size >= 12 || url.hostname !== 'github.com'
                || !/^\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/issues\/new(\/choose)?$/.test(url.pathname)
                || url.search || url.hash) throw new Error('Invalid approved GitHub issue form URL.');
            feedbackRoutes.set(project, url.href);
        }
        const releases = new Map();
        if (item.releases !== undefined && !Array.isArray(item.releases)) throw new Error('Releases must be an array.');
        for (const entry of item.releases || []) {
            const project = plain(entry.project, 50);
            if (releases.has(project) || releases.size >= 12) throw new Error('Invalid or duplicate approved project.');
            const approvedAt = Date.parse(entry.approvedAt);
            if (!Number.isFinite(approvedAt)) throw new Error('Invalid release approval date.');
            const publishAt = entry.publishAt ? Date.parse(entry.publishAt) : null;
            if (publishAt !== null && (!Number.isFinite(publishAt) || publishAt < approvedAt || publishAt - approvedAt > RELEASE_TTL)) {
                throw new Error('Scheduled release must be inside the approved evidence window.');
            }
            if (typeof entry.commit !== 'string' || !/^[0-9a-f]{40}$/i.test(entry.commit)) throw new Error('Approved release needs an exact Git commit.');
            releases.set(project, { version: plain(entry.version, 80), commit: entry.commit.toLowerCase(), url: publicUrl(entry.url), approvedAt, publishAt });
        }
        roles.add(item.role);
        guilds.set(guildId, { guildId, role: item.role, publicChannels, feedback, announcements, faq, feedbackRoutes, releases });
    }
    return guilds;
}

// GuildText only: exclude DMs, forum posts, private threads and announcement
// channels until explicitly implemented. An allowlisted channel can become
// private after configuration, so verify @everyone visibility at action time.
function isPublicText(channel, guild) {
    return Boolean(channel && guild && channel.guildId === guild.id
        && channel.type === 0
        && channel.permissionsFor(guild.roles.everyone)?.has(VIEW));
}

function allowedContext(interaction, policies) {
    if (!interaction.guildId || !interaction.guild || interaction.guildId !== interaction.guild.id) return null;
    const policy = policies.get(interaction.guildId);
    if (!policy || !COMMAND_NAMES.has(interaction.commandName)
        || !policy.publicChannels.has(interaction.channelId)
        || interaction.channel?.id !== interaction.channelId
        || !isPublicText(interaction.channel, interaction.guild)) return null;
    return policy;
}

function approvedRelease(policy, project, version, now = Date.now()) {
    const record = policy.releases.get(project);
    if (!record || record.version !== version || record.approvedAt > now || now - record.approvedAt > RELEASE_TTL) return null;
    return record;
}

// Never log member messages or channel data. Error replies deliberately say
// delivery is unconfirmed rather than automatically retrying a possible send.
function createHandler(policies, { version, now = Date.now, claimRelease = () => false, allowReleasePosting = false } = {}) {
    const seen = new Map();
    const feedbackLimits = new Map();
    const feedbackDrafts = new Map();
    function matchDraft(interaction, draft, confirm) {
        if (!ID.test(interaction.user?.id || '')) return false;
        const time = now();
        for (const [key, entry] of feedbackDrafts) if (entry.until <= time) feedbackDrafts.delete(key);
        const key = [interaction.guildId, interaction.channelId, interaction.user.id].join(':');
        const digest = createHash('sha256').update(draft).digest('hex');
        if (!confirm) {
            if (!feedbackDrafts.has(key) && feedbackDrafts.size >= 1000) return false;
            feedbackDrafts.set(key, { digest, until: time + 5 * 60 * 1000 });
            return true;
        }
        const previous = feedbackDrafts.get(key);
        if (!previous || previous.digest !== digest) return false;
        feedbackDrafts.delete(key);
        return true;
    }
    function canSubmitFeedback(interaction) {
        if (!ID.test(interaction.user?.id || '')) return false;
        const time = now();
        for (const [key, entry] of feedbackLimits) if (entry.until <= time) feedbackLimits.delete(key);
        const key = interaction.guildId + ':' + interaction.user.id;
        let entry = feedbackLimits.get(key);
        if (!entry) {
            if (feedbackLimits.size >= 1000) return false;
            entry = { count: 0, until: time + 5 * 60 * 1000 };
            feedbackLimits.set(key, entry);
        }
        if (entry.count >= 3) return false;
        entry.count++;
        return true;
    }
    const claim = interactionId => {
        if (!ID.test(interactionId || '')) return false;
        const time = now();
        for (const [key, deadline] of seen) if (deadline <= time) seen.delete(key);
        if (seen.has(interactionId) || seen.size >= 1000) return false;
        seen.set(interactionId, time + 15 * 60 * 1000);
        return true;
    };
    const reply = (interaction, content) => interaction.reply({ content, flags: 64, allowedMentions: NO_MENTIONS });
    async function target(interaction, policy, channelId) {
        if (!channelId || !policy.publicChannels.has(channelId)) return null;
        const channel = await interaction.guild.channels.fetch(channelId);
        if (!isPublicText(channel, interaction.guild) || !channel.permissionsFor(interaction.guild.members.me)?.has(SEND)) return null;
        return channel;
    }
    async function send(interaction, channel, content) {
        // Discord deduplicates the same nonce within its supported recent
        // message window; the local claim prevents concurrent repeats too.
        await channel.send({ content, allowedMentions: NO_MENTIONS, nonce: interaction.id, enforceNonce: true });
    }
    return async function handle(interaction) {
        if (!interaction.isChatInputCommand()) return;
        const policy = allowedContext(interaction, policies);
        if (!policy) return reply(interaction, 'This command is not available here.');
        if (!claim(interaction.id)) return; // repeated interaction: no extra side effect
        const name = interaction.commandName;
        try {
            if (name === 'sigil-help') return reply(interaction, COMMANDS.map(c => '/' + c.name + ' â€” ' + c.description).join('\n'));
            if (name === 'sigil-status') return reply(interaction, 'Sigil ' + version + ' Â· admin/community mode Â· connected to this approved guild. Other services are not checked.');
            if (name === 'sigil-faq') {
                const topic = interaction.options.getString('topic')?.trim().toLowerCase();
                return reply(interaction, topic ? policy.faq.get(topic) || 'No approved answer for that topic.' :
                    policy.faq.size ? 'Approved FAQ topics: ' + [...policy.faq.keys()].join(', ') : 'No FAQ answers are configured.');
            }
            if (name === 'sigil-feedback') {
                const content = plain(interaction.options.getString('message'), 500);
                const project = interaction.options.getString('project')?.trim();
                const issueUrl = project ? policy.feedbackRoutes.get(project) : null;
                if (project && !issueUrl) return reply(interaction, 'That project does not have an approved feedback route in this guild.');
                const draft = 'Community feedback' + (project ? ' for ' + project : '') + ':\n' + content
                    + (issueUrl ? '\nHuman triage: ' + issueUrl : '');
                const confirm = interaction.options.getBoolean('confirm_public') === true;
                if (!matchDraft(interaction, draft, confirm)) return reply(interaction,
                    'No matching recent feedback preview. Run this command without confirmation to review the exact message first.');
                if (!confirm) return reply(interaction,
                    'Preview only (not sent):\n' + draft + '\nIf suitable for public posting, run this command again with confirm_public:true.');
                if (!canSubmitFeedback(interaction)) return reply(interaction, 'Feedback limit reached. Please wait five minutes before trying again.');
                const channel = await target(interaction, policy, policy.feedback);
                if (!channel) return reply(interaction, 'Feedback destination is not available. Ask a server admin.');
                await send(interaction, channel, draft);
                return reply(interaction, 'Feedback sent to the configured public feedback channel.');
            }
            if (name === 'sigil-release') {
                if (!interaction.memberPermissions?.has('ManageGuild')) return reply(interaction, 'Only a server administrator can publish approved releases.');
                const project = interaction.options.getString('project');
                const requested = interaction.options.getString('version');
                const release = approvedRelease(policy, project, requested, now());
                if (!release) return reply(interaction, 'No current matching approved release record. Refresh the evidence before announcing.');
                if (!allowReleasePosting) return reply(interaction, 'Preview only (not sent): ' + project + ' ' + release.version + '\nCommit: ' + release.commit + '\n' + release.url);
                const channel = await target(interaction, policy, policy.announcements);
                if (!channel) return reply(interaction, 'Announcement destination is not available. Ask a server admin.');
                if (!claimRelease(policy.guildId, project, release.version)) return reply(interaction, 'Release posting is disabled or this version was already claimed. Check the existing announcement.');
                await send(interaction, channel, 'Approved release: ' + project + ' ' + release.version + '\nCommit: ' + release.commit + '\n' + release.url);
                return reply(interaction, 'Approved release announcement sent.');
            }
        } catch {
            if (!interaction.replied && !interaction.deferred) {
                return reply(interaction, 'Delivery was not confirmed. An admin should check the destination before retrying.');
            }
        }
    };
}

module.exports = { COMMANDS, parsePolicy, isPublicText, allowedContext, approvedRelease, createHandler, RELEASE_TTL };
