const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { COMMANDS, parsePolicy, approvedRelease, createHandler, RELEASE_TTL } = require('../src/admin/policy');
const { createReleaseLedger } = require('../src/admin/releaseLedger');
const { registerGuildCommands } = require('../src/index');

// Synthetic snowflakes and in-memory Discord adapter only. No network,
// credentials, existing guild identities, messages, or production data.
const now = Date.parse('2026-01-02T12:00:00Z');
const id = n => String(10000000000000000n + BigInt(n));
const projects = {
    id: id(1), role: 'projects', publicChannels: [id(2), id(3), id(4)],
    feedbackChannel: id(3), announcementChannel: id(4),
    faq: [{ topic: 'Downloads', answer: 'See the verified project website.' }],
    releases: [{ project: 'fixture', version: '1.0.0', commit: 'a'.repeat(40), url: 'https://example.com/release', approvedAt: new Date(now - 1000).toISOString() }],
};
const gaming = { id: id(10), role: 'gaming', publicChannels: [id(11), id(12)], feedbackChannel: id(12) };
const cfg = parsePolicy(JSON.stringify([projects, gaming]));
const version = 'candidate';
const handlers = (extra = {}) => createHandler(cfg, { version, now: () => now, ...extra });

function interaction({ command = 'sigil-help', guildId = id(1), channelId = id(2), publicChannel = true,
    options = {}, admin = false, interactionId = id(100), targetPrivate = false, targetWrongGuild = false,
    targetCannotSend = false, type = 0, sendFails = false, userId = id(9000) } = {}) {
    const sent = [], replies = [], fetched = [];
    const everyone = {}, me = {};
    const channel = (channelID, visibility, gid = guildId, channelType = 0, canSend = true) => ({
        id: channelID, guildId: gid, type: channelType,
        permissionsFor(subject) { return { has(permission) { return permission === 'ViewChannel' ? subject === everyone && visibility : subject === me && canSend; } }; },
        async send(message) { sent.push({ channelID, ...message }); if (sendFails) throw Error('simulated delivery timeout'); },
    });
    const value = {
        id: interactionId, guildId, channelId, commandName: command, user: { id: userId },
        channel: channel(channelId, publicChannel, guildId, type),
        guild: { id: guildId, roles: { everyone }, members: { me }, channels: {
            async fetch(targetId) {
                fetched.push(targetId);
                return channel(targetId, !targetPrivate, targetWrongGuild ? id(999) : guildId, 0, !targetCannotSend);
            },
        } },
        memberPermissions: { has(permission) { return permission === 'ManageGuild' && admin; } },
        options: { getString(field) { return options[field] ?? null; }, getBoolean(field) { return options[field] ?? false; } },
        isChatInputCommand: () => true,
        async reply(message) { replies.push(message); this.replied = true; },
    };
    return { value, sent, replies, fetched };
}

let draftCounter = 1000;
async function stageFeedback(handle, fixture) {
    const value = fixture.value;
    await handle({ ...value, id: id(draftCounter++), replied: false,
        options: { getString: field => value.options.getString(field), getBoolean: () => false },
        async reply(message) { assert.match(message.content, /Preview only/); } });
}

test('default denies all guilds and restricts exactly one to three roles', () => {
    for (const value of [undefined, '[]', '{}', '{', JSON.stringify([projects, projects]), JSON.stringify([{ ...projects, role: 'unknown' }])]) assert.throws(() => parsePolicy(value));
    assert.equal(cfg.size, 2);
    assert.throws(() => parsePolicy(JSON.stringify([{ ...projects, announcementChannel: id(999) }])));
    assert.throws(() => parsePolicy(JSON.stringify([{ ...projects, id: 'not-an-id' }])));
});

test('only safe slash commands are defined; moderation and legacy commands absent', () => {
    assert.deepEqual(COMMANDS.map(c => c.name), ['sigil-help', 'sigil-status', 'sigil-faq', 'sigil-feedback', 'sigil-release']);
    assert.equal(COMMANDS.at(-1).default_member_permissions, '32');
});

test('guild registration is scoped to exact configured guild IDs, no global route', async () => {
    const calls = [];
    await registerGuildCommands({ put: async (...args) => calls.push(args) },
        { applicationGuildCommands: (app, guild) => app + '/' + guild }, id(900), cfg);
    assert.deepEqual(calls.map(c => c[0]), [id(900) + '/' + id(1), id(900) + '/' + id(10)]);
    assert(calls.every(c => c[1].body === COMMANDS));
});

test('DM, unapproved guild, channel and legacy command cannot fetch or send', async () => {
    const handle = handlers();
    for (const info of [{ guildId: null }, { guildId: id(999) }, { channelId: id(999) }, { command: 'ban' }]) {
        const t = interaction(info);
        await handle(t.value);
        assert.match(t.replies[0].content, /not available/);
        assert.equal(t.fetched.length, 0); assert.equal(t.sent.length, 0);
    }
});

test('allowlisted channel that became private and thread type are denied', async () => {
    for (const info of [{ publicChannel: false }, { type: 12 }]) {
        const t = interaction({ ...info, command: 'sigil-feedback', options: { message: 'fixture', confirm_public: true } });
        await handlers()(t.value);
        assert.match(t.replies[0].content, /not available/);
        assert.equal(t.fetched.length, 0);
    }
});

test('status and help are ephemeral and FAQ stays guild-specific', async () => {
    const t = interaction({ command: 'sigil-status' });
    await handlers()(t.value); assert.equal(t.replies[0].flags, 64); assert.match(t.replies[0].content, /candidate/);
    const f = interaction({ command: 'sigil-faq', options: { topic: 'Downloads' } });
    await handlers()(f.value); assert.match(f.replies[0].content, /verified project website/);
    const g = interaction({ guildId: id(10), channelId: id(11), command: 'sigil-faq' });
    await handlers()(g.value); assert.match(g.replies[0].content, /No FAQ/);
});

test('feedback routes to correct public guild channel, suppresses mentions, ignores repeat interaction', async () => {
    const handle = handlers();
    const t = interaction({ guildId: id(10), channelId: id(11), command: 'sigil-feedback', options: { message: 'Hello @everyone', confirm_public: true } });
    await stageFeedback(handle, t);
    await Promise.all([handle(t.value), handle(t.value)]);
    assert.deepEqual(t.fetched, [id(12)]); assert.equal(t.sent.length, 1); assert.equal(t.sent[0].channelID, id(12));
    assert.deepEqual(t.sent[0].allowedMentions.parse, []);
    assert.equal(t.sent[0].nonce, t.value.id); assert.equal(t.sent[0].enforceNonce, true);
    assert.equal(t.replies[0].flags, 64);
});

test('feedback destination fails closed if private, from another guild, or no SendMessages', async () => {
    for (const extra of [{ targetPrivate: true }, { targetWrongGuild: true }, { targetCannotSend: true }]) {
        const t = interaction({ ...extra, command: 'sigil-feedback', options: { message: 'fixture', confirm_public: true } });
        const handle = handlers(); await stageFeedback(handle, t); await handle(t.value);
        assert.equal(t.sent.length, 0); assert.match(t.replies[0].content, /destination is not available/);
    }
});

test('release rejects nonadmin, wrong version, future and stale evidence', async () => {
    const policy = cfg.get(id(1));
    assert(approvedRelease(policy, 'fixture', '1.0.0', now));
    assert.equal(approvedRelease(policy, 'fixture', '1.0.1', now), null);
    assert.equal(approvedRelease(policy, 'fixture', '1.0.0', now + RELEASE_TTL), null);
    assert.equal(approvedRelease(policy, 'fixture', '1.0.0', now - 2000), null);
    for (const data of [{ admin: false, options: { project: 'fixture', version: '1.0.0' } },
        { admin: true, options: { project: 'fixture', version: '2.0.0' } }]) {
        const t = interaction({ ...data, command: 'sigil-release' });
        await handlers()(t.value);
        assert.equal(t.sent.length, 0); assert.equal(t.fetched.length, 0);
    }
});

test('release is disabled without explicit persistent claim ledger', async () => {
    const t = interaction({ admin: true, command: 'sigil-release', options: { project: 'fixture', version: '1.0.0' } });
    await handlers({ allowReleasePosting: true })(t.value); assert.equal(t.sent.length, 0); assert.match(t.replies[0].content, /disabled/);
});

test('durable exclusive release claim prevents duplicate across handler restart', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-fixture-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const data = { admin: true, command: 'sigil-release', options: { project: 'fixture', version: '1.0.0' } };
    const first = interaction(data);
    await handlers({ allowReleasePosting: true, claimRelease: createReleaseLedger(dir) })(first.value);
    assert.equal(first.sent.length, 1); assert.match(first.sent[0].content, /1.0.0/);
    const second = interaction({ ...data, interactionId: id(101) });
    await handlers({ allowReleasePosting: true, claimRelease: createReleaseLedger(dir) })(second.value);
    assert.equal(second.sent.length, 0); assert.match(second.replies[0].content, /already claimed/);
});

test('uncertain release delivery remains claimed after restart with no automatic resend', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-fixture-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const data = { admin: true, command: 'sigil-release', options: { project: 'fixture', version: '1.0.0' } };
    const first = interaction({ ...data, sendFails: true });
    await handlers({ allowReleasePosting: true, claimRelease: createReleaseLedger(dir) })(first.value);
    assert.match(first.replies[0].content, /not confirmed/);
    const second = interaction({ ...data, interactionId: id(102) });
    await handlers({ allowReleasePosting: true, claimRelease: createReleaseLedger(dir) })(second.value);
    assert.equal(second.sent.length, 0);
});
const { runDueReleases, GRACE } = require('../src/admin/releaseScheduler');

test('scheduler sends only explicitly scheduled fresh release to approved public destination, once across restart', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sigil-scheduler-fixture-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const scheduled = { ...projects, releases: [{ ...projects.releases[0], publishAt: new Date(now).toISOString() }] };
    const policies = parsePolicy(JSON.stringify([scheduled, gaming]));
    const fixture = interaction();
    const client = { guilds: { cache: new Map([[projects.id, fixture.value.guild]]) } };
    assert.deepEqual(await runDueReleases(client, policies, createReleaseLedger(dir), now - 100), []);
    assert.deepEqual(await runDueReleases(client, policies, createReleaseLedger(dir), now), ['sent']);
    assert.deepEqual(await runDueReleases(client, policies, createReleaseLedger(dir), now + 1), []);
    assert.equal(fixture.sent.length, 1);
    assert.equal(fixture.sent[0].channelID, id(4));
    assert.deepEqual(fixture.sent[0].allowedMentions.parse, []);
    assert.equal(fixture.sent[0].nonce.length, 24);
});

test('scheduler refuses stale, disabled or private destination; approval date must precede scheduling', async () => {
    const scheduled = { ...projects, releases: [{ ...projects.releases[0], publishAt: new Date(now).toISOString() }] };
    const policy = parsePolicy(JSON.stringify([scheduled]));
    for (const info of [{ at: now + GRACE + 1 }, { at: now, targetPrivate: true }, { at: now, targetWrongGuild: true }, { at: now, targetCannotSend: true }]) {
        const fixture = interaction(info);
        const client = { guilds: { cache: new Map([[projects.id, fixture.value.guild]]) } };
        assert.deepEqual(await runDueReleases(client, policy, () => true, info.at), []);
        assert.equal(fixture.sent.length, 0);
    }
    const fixture = interaction();
    const client = { guilds: { cache: new Map([[projects.id, fixture.value.guild]]) } };
    assert.deepEqual(await runDueReleases(client, policy, () => false, now), []);
    assert.deepEqual(await runDueReleases(client, cfg, () => true, now), []);
    assert.throws(() => parsePolicy(JSON.stringify([{ ...projects, releases: [{ ...projects.releases[0], publishAt: new Date(now - 2000).toISOString() }] }])));
});

test('optional project feedback routes to an approved GitHub issue form for human triage without external issue writes', async () => {
    const config = parsePolicy(JSON.stringify([{ ...projects, feedbackRoutes: [{ project: 'fixture', issueUrl: 'https://github.com/example/project/issues/new/choose' }] }]));
    const t = interaction({ command: 'sigil-feedback', options: { project: 'fixture', message: 'sample review', confirm_public: true } });
    const handle = createHandler(config, { version, now: () => now }); await stageFeedback(handle, t); await handle(t.value);
    assert.equal(t.sent.length, 1); assert.match(t.sent[0].content, /Human triage: https:\/\/github\.com\/example\/project\/issues\/new\/choose/);
    const wrong = interaction({ command: 'sigil-feedback', options: { project: 'other', message: 'sample' } });
    await createHandler(config, { version, now: () => now })(wrong.value);
    assert.equal(wrong.fetched.length, 0); assert.match(wrong.replies[0].content, /approved feedback route/);
    assert.throws(() => parsePolicy(JSON.stringify([{ ...projects, feedbackRoutes: [{ project: 'fixture', issueUrl: 'https://evil.example/issues/new' }] }])));
});

test('feedback previews without explicit confirmation, and per-member confirmation rate is bounded', async () => {
    const handle = handlers();
    const draft = interaction({ command: 'sigil-feedback', options: { message: 'preview content' } });
    await handle(draft.value);
    assert.equal(draft.fetched.length, 0); assert.match(draft.replies[0].content, /Preview only/);
    for (let i = 0; i < 4; i++) {
        const t = interaction({ command: 'sigil-feedback', interactionId: id(200 + i),
            options: { message: 'confirmed', confirm_public: true } });
        await stageFeedback(handle, t); await handle(t.value);
        assert.equal(t.sent.length, i < 3 ? 1 : 0);
        if (i === 3) assert.match(t.replies[0].content, /limit reached/);
    }
});

test('release is preview-only by default even when given a fresh matching record and working claim', async () => {
    const t = interaction({ admin: true, command: 'sigil-release', options: { project: 'fixture', version: '1.0.0' } });
    await handlers({ claimRelease: () => true })(t.value);
    assert.equal(t.fetched.length, 0); assert.equal(t.sent.length, 0);
    assert.match(t.replies[0].content, /Preview only/); assert.match(t.replies[0].content, /Commit:/);
});

test('feedback confirmation must match the same recent preview, guild, channel and member', async () => {
    const handle = handlers();
    const raw = interaction({ command: 'sigil-feedback', options: { message: 'unreviewed', confirm_public: true } });
    await handle(raw.value); assert.equal(raw.sent.length, 0); assert.match(raw.replies[0].content, /No matching recent/);
    const t = interaction({ command: 'sigil-feedback', interactionId: id(300), options: { message: 'reviewed', confirm_public: true } });
    await stageFeedback(handle, t);
    const wrong = interaction({ command: 'sigil-feedback', interactionId: id(301), options: { message: 'changed', confirm_public: true } });
    await handle(wrong.value); assert.equal(wrong.sent.length, 0);
    const other = interaction({ command: 'sigil-feedback', interactionId: id(302), userId: id(9999), options: { message: 'reviewed', confirm_public: true } });
    await handle(other.value); assert.equal(other.sent.length, 0);
    await handle(t.value); assert.equal(t.sent.length, 1);
});
