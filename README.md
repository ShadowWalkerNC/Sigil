# Sigil — scoped community administration

**Status: source candidate under review, not a live deployment.** Sigil supports the owner’s explicitly approved project, gaming and operations guilds with a small, deterministic command set. The previous Railway instance is inactive; no current bot session, invitation, production credentials, or working public URL is claimed.

## Current scope

| Command | Purpose |
| --- | --- |
| /sigil-help | Short list of the available commands |
| /sigil-status | Current bot session/version only; no private service data |
| /sigil-faq | Approved answers specific to this guild |
| /sigil-feedback | Preview feedback privately; confirm the same text to submit to the configured public feedback channel, optionally with an approved GitHub issue form for human triage |
| /sigil-release | Server administrator previews the exact, current, approved release; posting is disabled unless separately enabled |

Release posting and scheduling are optional, off by default, and uses the same verified release and durable duplicate guard. It only posts a configured release within ten minutes of its approved publish time and within 24 hours of source approval. Missed or unconfirmed sends need human review. Automated GitHub issue creation is not enabled: a maintainer reviews feedback and chooses whether to submit an issue.

The bot uses only the Discord Guilds gateway intent. It does not request Message Content, read channel history, auto-ban, grant roles, scrape private channels, start the old dashboard, run AI calls, or monitor external services. Discord's native AutoMod and human moderation remain separate. No global command updates occur.

## Configuration and activation

The default starts **nothing** if approved guilds are absent. Do not use demonstration data, arbitrary guilds, or a new token. Configure the known existing bot application only after checking its identity, permissions and membership with the owner.

1. Set the existing bot's authorized DISCORD_TOKEN and CLIENT_ID in the approved secret store. Never put them in source or logs.
2. Set SIGIL_GUILDS_JSON to one to three guild policies. Each requires the exact verified guild ID, one role from projects/gaming/ops, and a list of specific public text channel IDs. Optional feedbackChannel and announcementChannel must be in that list. The bot checks @everyone visibility again at use time. Only regular guild text channels are supported.
3. Optional faq entries have topic and answer; optional feedbackRoutes entries have project and the exact approved public GitHub issue-form URL; optional releases entries have project, version, exact 40-character Git commit, approved HTTPS url, approvedAt timestamp and optional publishAt timestamp. Only owner-reviewed source records belong here.
4. Set SIGIL_STATE_DIR to a verified persistent private directory for release duplicate claims. Without it, all release posting is refused. The claims store contains hashed release keys only, not member content. A human reviews uncertain deliveries, rather than deleting claims to blindly retry.
5. Start the bot only after permission review. The configured bot ID and membership in every approved guild must match on connection. Set SIGIL_REGISTER_GUILD_COMMANDS=1 only for a separately approved command registration: it replaces this application’s guild commands in those specific guilds. Remove the flag after registration. It never touches global commands or another bot’s commands.
6. SIGIL_ENABLE_RELEASE_POSTING=1 explicitly enables manual release publishing after owner approval. Optional SIGIL_ENABLE_SCHEDULED_RELEASES=1 then enables the scheduled release loop, only with the persistent claims directory. Leave both off until verified. A configured PORT exposes only GET /health readiness and package version. No public dashboard or data endpoint is started.

Minimum bot channel permissions: View Channel and Send Messages in approved destinations; use application commands. Keep privileged intents and broad Administrator permissions disabled. The bot verifies member Manage Server permission before a manual release.

No credentials, real guild/channel IDs, or release entries are added by this candidate. Historical .env path metadata exists: review and rotate any potentially exposed credentials before enabling a runtime. Never inspect or print historical secret values. Existing broad modules and historical docs are preserved; they are not loaded by the default entrypoint. Do not launch the legacy server/GUI/MCP scripts or register legacy global commands in this profile.

## Verification and rollback

Run npm test and node --check src/index.js. Tests use an in-memory Discord adapter, actual policy/routing source, synthetic IDs and a disposable local claim directory. They verify permissions, scoped registration, public channel checks, no mentions, feedback routing, stale release rejection, schedule timing and restart-safe dedupe. Feedback confirms the same preview text within five minutes and is limited to three confirmed attempts per member per five minutes. Preview hashes and rate counters are memory only. These are not live Discord acceptance tests.

Before production: identify the existing bot and its actual runtime, review dependency lock/security status, verify exact configuration and visibility with the owner, prove the bot's five commands in a public text channel within an authorized test guild only if the owner approves, then enable one public guild at a time. No new deployment or bot invitation is implied by this change. The inactive old deployment must not be presented as a working fallback. To rollback a future trial, disable registration and scheduling flags, stop the candidate process, and preserve the configuration/claims; do not automatically reinstate legacy moderation or automation.

Historical all-in-one documentation: [previous main README](https://github.com/ShadowWalkerNC/Sigil/blob/963a61e15180417c16cd2b0842007022c10e3460/README.md). Legacy source is retained for reference and future separately approved review.

Official API reference: [discord.js 14.26.4](https://discord.js.org/docs/packages/discord.js/14.26.4), [message nonce and mention options](https://discord.js.org/docs/packages/discord.js/14.26.4/MessageCreateOptions:Interface).
