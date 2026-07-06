# Mercury — Core Architecture Requirements
> Status: Pre-build planning · Author: ShadowWalkerNC · July 2026

Mercury is the next system. It is a self-hosted communication and coordination
platform that replaces Discord as the primary surface for internal project work
and community management. It is built from Sigil's proven patterns, stripped of
Discord dependency, and designed to be owned end-to-end.

This document is the single source of truth for what Mercury must be before
any line of code is written in the Mercury repository.

---

## 1. What Mercury Is

Mercury is a self-hosted platform for:

- Real-time text communication in organised spaces and channels
- Identity and access management with roles and permissions
- Webhook-driven integrations with external services
- Rich card rendering for embeds, announcements, and events
- A web-first client that works on desktop and mobile browsers

Mercury is **not** a Discord clone, an open-source product, or a platform for
public hosting. It is a tool built for your own projects first. External use,
voice, mobile apps, E2EE, and federation are deferred until core messaging
is proven in real daily use.

---

## 2. Hard Requirements

These are non-negotiable. Mercury does not ship without all of them.

### 2.1 Security

- Server **must refuse to start** if any required secret is missing
- All tokens compared with `timingSafeEqual` after length validation
- CORS locked to explicit origin — no wildcard default
- Rate limiting applied before authentication on all endpoints
- Input validated on all routes — no raw user data reaches the database
- SSRF guard on all outbound URL fetch operations
- No secrets committed to the repository at any point

### 2.2 Authentication

- Password hashing with bcrypt (cost factor ≥ 12)
- Session tokens are signed JWTs with short expiry (15 min access, 7 day refresh)
- Refresh token rotation on every use — old token invalidated
- Sessions stored server-side and revocable
- `GET /api/v1/auth/me` returns the current user or 401 — never a default user
- Login attempts rate-limited per IP: 10 per minute maximum

### 2.3 Database

- SQLite with WAL mode and foreign keys enabled at connection time
- Single source of truth: one `db.ts` file owns the connection and all migrations
- Migrations are additive-only — no destructive schema changes in production
- `migrate()` helper silences duplicate-column errors, throws on all others
- Data directory auto-created on first boot if it does not exist
- Schema version tracked in a `schema_meta` table

### 2.4 API

- All routes versioned under `/api/v1/`
- Auth routes: `register`, `login`, `refresh`, `logout`, `me`
- Space routes: `GET /spaces`, `POST /spaces`, `GET /spaces/:id`
- Channel routes: `GET /spaces/:id/channels`, `POST /spaces/:id/channels`
- Message routes: `GET /channels/:id/messages`, `POST /channels/:id/messages`
- Member routes: `GET /spaces/:id/members`, `POST /spaces/:id/invites`
- HTTP status codes must be semantically correct — no 200 on errors
- All error responses return `{ error: string }` JSON, never HTML

### 2.5 Real-Time

- WebSocket gateway on the same server process
- Client must send `IDENTIFY` with a valid session token within 5 seconds or
  the connection is closed
- Server sends `READY` with current user, spaces, and channels on successful identify
- Events: `MESSAGE_CREATE`, `MESSAGE_UPDATE`, `MESSAGE_DELETE`,
  `TYPING_START`, `MEMBER_JOIN`, `MEMBER_LEAVE`, `PRESENCE_UPDATE`
- Heartbeat: client sends `PING` every 30 seconds, server replies `PONG`
- Reconnect: client must implement exponential backoff — 1s, 2s, 4s, 8s, max 30s

### 2.6 Web Client

- Framework: Vite + vanilla TypeScript or React — decided at scaffold time
- Must work in Chrome, Firefox, and Safari without polyfills for core flow
- App shell loads in under 2 seconds on a 10 Mbps connection
- Login and register pages functional before any other page is built
- Message pane renders the last 50 messages on channel select
- Message input sends on Enter, Shift+Enter for newline
- Typing indicator fires after 500ms of typing, clears after 3 seconds of silence
- Presence: online / idle / offline, driven by WebSocket connection state
- Installable as PWA after core messaging is stable — not a launch blocker

---

## 3. Data Model

### Core entities

```
users
  id          TEXT  PRIMARY KEY  (ulid)
  username    TEXT  UNIQUE NOT NULL
  email       TEXT  UNIQUE NOT NULL
  password    TEXT  NOT NULL          (bcrypt hash)
  avatar      TEXT
  status      TEXT  DEFAULT 'offline'
  created_at  TEXT  DEFAULT (datetime('now'))

sessions
  id            TEXT  PRIMARY KEY  (ulid)
  user_id       TEXT  NOT NULL  REFERENCES users(id)
  refresh_token TEXT  UNIQUE NOT NULL
  expires_at    TEXT  NOT NULL
  created_at    TEXT  DEFAULT (datetime('now'))

spaces
  id          TEXT  PRIMARY KEY  (ulid)
  name        TEXT  NOT NULL
  icon        TEXT
  owner_id    TEXT  NOT NULL  REFERENCES users(id)
  created_at  TEXT  DEFAULT (datetime('now'))

channels
  id          TEXT  PRIMARY KEY  (ulid)
  space_id    TEXT  NOT NULL  REFERENCES spaces(id) ON DELETE CASCADE
  name        TEXT  NOT NULL
  type        TEXT  NOT NULL  DEFAULT 'text'   -- text | announcement | voice
  position    INTEGER NOT NULL DEFAULT 0
  created_at  TEXT  DEFAULT (datetime('now'))

members
  id          TEXT  PRIMARY KEY  (ulid)
  space_id    TEXT  NOT NULL  REFERENCES spaces(id) ON DELETE CASCADE
  user_id     TEXT  NOT NULL  REFERENCES users(id)
  role        TEXT  NOT NULL  DEFAULT 'member'  -- owner | admin | moderator | member
  joined_at   TEXT  DEFAULT (datetime('now'))
  UNIQUE (space_id, user_id)

messages
  id          TEXT  PRIMARY KEY  (ulid)
  channel_id  TEXT  NOT NULL  REFERENCES channels(id) ON DELETE CASCADE
  author_id   TEXT  NOT NULL  REFERENCES users(id)
  content     TEXT  NOT NULL
  edited_at   TEXT
  created_at  TEXT  DEFAULT (datetime('now'))

invites
  code        TEXT  PRIMARY KEY
  space_id    TEXT  NOT NULL  REFERENCES spaces(id) ON DELETE CASCADE
  creator_id  TEXT  NOT NULL  REFERENCES users(id)
  uses        INTEGER NOT NULL DEFAULT 0
  max_uses    INTEGER
  expires_at  TEXT
  created_at  TEXT  DEFAULT (datetime('now'))
```

---

## 4. Package Structure

```
mercury/                        ← monorepo root
  package.json                  ← workspaces: ["packages/*"]
  tsconfig.base.json
  .env.example
  .gitignore
  docker-compose.yml
  README.md
  MERCURY.md                    ← this document (copied from Sigil)

  packages/
    shared/                     ← types, constants, WS protocol
      src/
        types.ts                ← User, Space, Channel, Message, Member, Invite
        events.ts               ← WS event payloads
        constants.ts
      package.json
      tsconfig.json

    server/                     ← Express + better-sqlite3 + ws
      src/
        index.ts                ← server entry point
        db.ts                   ← single DB connection + migrations
        middleware/
          auth.ts               ← JWT verification
          rateLimit.ts          ← in-memory sliding window
          validate.ts           ← input validation
          ssrf.ts               ← SSRF guard
          hmac.ts               ← webhook HMAC verification
        routes/
          auth.ts
          spaces.ts
          channels.ts
          messages.ts
          members.ts
          invites.ts
        gateway/
          index.ts              ← WebSocket server
          events.ts             ← event dispatch helpers
          heartbeat.ts          ← PING/PONG + connection cleanup
        utils/
          logger.ts
          sleep.ts
          queue.ts
          ulid.ts
      package.json
      tsconfig.json

    web/                        ← Vite + TypeScript client
      src/
        main.ts
        router.ts
        ws.ts                   ← WebSocket client with reconnect
        components/
          App.ts
          Login.ts
          Register.ts
          Sidebar.ts
          ChannelList.ts
          MessagePane.ts
          MessageInput.ts
          MemberList.ts
          TypingIndicator.ts
        store/
          auth.ts
          spaces.ts
          channels.ts
          messages.ts
          presence.ts
      index.html
      vite.config.ts
      package.json
      tsconfig.json
```

---

## 5. Migration Path from Sigil

These files from Sigil are promoted to Mercury with TypeScript rewrites:

| Sigil source                  | Mercury destination                              |
|-------------------------------|--------------------------------------------------|
| `src/utils/hmac.js`           | `packages/server/src/middleware/hmac.ts`         |
| `src/utils/ssrfGuard.js`      | `packages/server/src/middleware/ssrf.ts`         |
| `src/utils/validate.js`       | `packages/server/src/middleware/validate.ts`     |
| `src/utils/logger.js`         | `packages/server/src/utils/logger.ts`            |
| `src/utils/sleep.js`          | `packages/server/src/utils/sleep.ts`             |
| `src/utils/queue.js`          | `packages/server/src/utils/queue.ts`             |
| `src/utils/canvas.js`         | `packages/server/src/utils/canvas.ts`            |
| `src/utils/backgrounds.js`    | `packages/themes/src/backgrounds.ts`             |
| `src/utils/borders.js`        | `packages/themes/src/borders.ts`                 |
| `src/utils/colors.js`         | `packages/themes/src/colors.ts`                  |
| `src/utils/fonts.js`          | `packages/themes/src/fonts.ts`                   |
| `src/utils/gradient.js`       | `packages/themes/src/gradient.ts`                |
| `src/utils/xp.js`             | `packages/apps/src/xp.ts`                        |
| `src/db.js` (patterns only)   | `packages/server/src/db.ts` (rewritten)          |
| `src/server.js` (patterns)    | `packages/server/src/index.ts` (rewritten)       |

Rate limiter pattern: keep the sliding window + `rateMap` approach from `src/server.js`.
Auth pattern: keep `timingSafeEqual` length check and hard-fail startup from `src/server.js`.
DB pattern: keep WAL pragma, foreign keys, `migrate()` helper from `src/db.js`.

---

## 6. Build Sequence

### Pre-Mercury: Sigil cleanup (commits in Sigil repo)

```
sigil-fix-1   ✅  security: hard-fail SECRET, timingSafeEqual, CORS
sigil-fix-2   ✅  security: rate limiting on all endpoints
sigil-fix-3   ✅  refactor: consolidate db, delete src/utils/db.js
sigil-fix-4   ⏳  chore: remove Discord-only source files
sigil-fix-5   ⏳  chore: tag Sigil v1-archive and freeze
```

### Phase 0 — Mercury scaffold

```
M-001   chore: init monorepo with npm workspaces
M-002   chore: tsconfig.base.json and per-package tsconfigs
M-003   chore: scaffold packages/shared — types + WS protocol
M-004   chore: scaffold packages/server — Express + ws skeleton
M-005   chore: scaffold packages/web — Vite config + index.html
M-006   chore: .env.example, .gitignore, docker-compose.yml
M-007   docs: README.md and copy MERCURY.md from Sigil
```

### Phase 1 — Auth (target: working login before anything else)

```
M-008   feat(server): migrate security middleware from Sigil
M-009   feat(server): db.ts with schema — users, sessions, schema_meta
M-010   feat(server): POST /api/v1/auth/register
M-011   feat(server): POST /api/v1/auth/login + JWT issue
M-012   feat(server): POST /api/v1/auth/refresh + token rotation
M-013   feat(server): GET /api/v1/auth/me + POST /api/v1/auth/logout
```

### Phase 2 — Spaces and channels

```
M-014   feat(server): spaces migration + GET/POST /api/v1/spaces
M-015   feat(server): channels migration + GET/POST /api/v1/spaces/:id/channels
M-016   feat(server): members migration + join/leave + role enforcement
M-017   feat(server): invites — create code, redeem code
M-018   feat(shared): Space, Channel, Member, Invite TypeScript types
```

### Phase 3 — Messaging

```
M-019   feat(server): messages migration + GET/POST /api/v1/channels/:id/messages
M-020   feat(server): WebSocket gateway — IDENTIFY, READY, connection management
M-021   feat(server): MESSAGE_CREATE fan-out to channel members
M-022   feat(server): TYPING_START + read state
M-023   feat(shared): finalise full WS event protocol
```

### Phase 4 — Web client

```
M-024   feat(web): app shell, routing, base CSS variables
M-025   feat(web): login + register pages
M-026   feat(web): WebSocket client with heartbeat + reconnect
M-027   feat(web): space sidebar
M-028   feat(web): channel list
M-029   feat(web): message pane with history load
M-030   feat(web): message input with optimistic send
M-031   feat(web): member list sidebar
M-032   feat(web): typing indicator
M-033   feat(web): presence indicators
```

**Total: 5 Sigil cleanup commits + 33 Mercury commits = 38 commits to a working platform.**

---

## 7. Deferred (not in scope until core is proven)

- Voice channels
- End-to-end encryption
- Native mobile app
- Electron desktop app
- Federation or ActivityPub
- AI assistant integration
- Public hosting / multi-tenant
- Discord bridge / import
- Plugin system

---

## 8. Definition of Done — Mercury v0

- [ ] User can register, login, and stay logged in across browser sessions
- [ ] User can create a space, create channels, and invite another user
- [ ] Two browser tabs in the same channel see each other's messages in real time
- [ ] Typing indicator fires and clears correctly
- [ ] Presence shows online/offline correctly
- [ ] Message history loads on channel select
- [ ] All API routes return correct HTTP status codes
- [ ] Server refuses to start without required secrets
- [ ] Rate limiting blocks >60 req/min per IP with 429 + Retry-After
- [ ] No Discord dependency anywhere in the codebase

---

*Mercury architecture requirements — ShadowWalkerNC — July 2026*
