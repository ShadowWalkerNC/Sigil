
# Mercury — Core Architecture Requirements
> Status: Active development · Author: ShadowWalkerNC · July 2026 · v2

Mercury is the next system. It is a self-hosted communication and coordination
platform that replaces Discord as the primary surface for internal project work
and community management. It is built from Sigil's proven patterns, stripped of
Discord dependency, and designed to be owned end-to-end.

This document is the single source of truth for what Mercury must be.

---

## 1. What Mercury Is

Mercury is a self-hosted platform for:

- Real-time text communication in organised spaces and channels
- Direct messages (1:1 and group DMs)
- Identity and access management with roles and permissions
- Voice and video calls via LiveKit (self-hosted WebRTC SFU)
- File and image uploads
- Webhook-driven integrations with external services
- Rich card rendering for embeds, announcements, and events
- A web-first client that works on desktop and mobile browsers
- A PWA for installable mobile/desktop use
- An Electron desktop app wrapping the web client
- An admin UI for space, member, and server management

Mercury is **not** a Discord clone, an open-source product, or a platform for
public hosting. It is a tool built for your own projects first. Federation,
E2EE, and multi-tenant hosting are deferred until core messaging is proven.

---

## 2. Hard Requirements

These are non-negotiable. Mercury does not ship without all of them.

### 2.1 Security

- Server **must refuse to start** if any required secret is missing
- All tokens compared with `timingSafeEqual` after length validation
- CORS locked to explicit origin — no wildcard default
- Rate limiting applied before authentication on all endpoints
- Input validated on all routes — no raw user data reaches the database
- SSRF guard on all outbound URL fetch operations (including link previews)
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
  - `PATCH /channels/:id/messages/:msgId` (edit)
  - `DELETE /channels/:id/messages/:msgId` (delete)
- Member routes: `GET /spaces/:id/members`, `DELETE /spaces/:id/members/:userId`
- Invite routes: `POST /spaces/:id/invites`, `POST /invites/:code/redeem`
- DM routes: `POST /dm`, `GET /dm`, `GET /dm/:channelId/messages`
- Reaction routes: `POST /channels/:id/messages/:msgId/reactions`
- Upload routes: `POST /upload` (returns URL), served from `/uploads/`
- Search routes: `GET /search?q=&space_id=` (SQLite FTS5)
- Admin routes: `GET /admin/users`, `PATCH /admin/users/:id`, `GET /admin/stats`
- HTTP status codes must be semantically correct — no 200 on errors
- All error responses return `{ error: string }` JSON, never HTML

### 2.5 Real-Time

- WebSocket gateway on the same server process
- Client must send `IDENTIFY` with a valid session token within 5 seconds or
  the connection is closed
- Server sends `READY` with current user, spaces, and channels on successful identify
- Events: `MESSAGE_CREATE`, `MESSAGE_UPDATE`, `MESSAGE_DELETE`,
  `TYPING_START`, `MEMBER_JOIN`, `MEMBER_LEAVE`, `PRESENCE_UPDATE`,
  `REACTION_ADD`, `REACTION_REMOVE`, `DM_MESSAGE_CREATE`
- Heartbeat: client sends `PING` every 30 seconds, server replies `PONG`
- Reconnect: client must implement exponential backoff — 1s, 2s, 4s, 8s, max 30s

### 2.6 Web Client

- Framework: **React 19 + Vite + TypeScript**
- Must work in Chrome, Firefox, and Safari without polyfills for core flow
- App shell loads in under 2 seconds on a 10 Mbps connection
- Login and register pages functional before any other page is built
- Message pane renders the last 50 messages on channel select
- Message input sends on Enter, Shift+Enter for newline
- Typing indicator fires after 500ms of typing, clears after 3 seconds of silence
- Presence: online / idle / offline, driven by WebSocket connection state
- Dark-first design system; respects `prefers-color-scheme`

### 2.7 PWA

- `manifest.json` with name, icons (192px, 512px), theme colour, `standalone` display
- Service worker with cache-first strategy for the app shell
- Offline fallback page shown when network is unavailable
- Install prompt surfaced after first successful login

### 2.8 Electron

- Wraps the production web client — no separate codebase
- `packages/electron/` workspace: `main.ts` (BrowserWindow), `preload.ts`
- Context isolation enabled, node integration disabled
- Deep links: `mercury://` protocol registration
- Auto-updater via `electron-updater`
- System tray with unread badge
- Notification via Electron's native `Notification` API

### 2.9 Admin UI

- Protected route `/admin` — accessible to users with `is_admin = true`
- Sections: Users, Spaces, Invites, Server Stats
- **Users**: list all, search, ban/unban, force logout (delete all sessions)
- **Spaces**: list all, view members, delete space
- **Invites**: list active, revoke
- **Stats**: total users, total messages, DB size, uptime, WS connection count

### 2.10 Voice & Video

- Provider: **LiveKit** (self-hosted WebRTC SFU)
- Mercury server generates a LiveKit room token via the LiveKit server SDK
- Web client joins the room via `@livekit/components-react`
- Voice channels open a LiveKit room named `space-{spaceId}-channel-{channelId}`
- 1:1 DM video calls open a room named `dm-{channelId}`
- Video, audio, and screen share all handled by LiveKit — Mercury stores no media

### 2.11 Direct Messages

- DM channels are stored in the `channels` table with `space_id = NULL` and `type = 'dm'`
- Members of a DM channel stored in `dm_members` join table
- `POST /api/v1/dm` creates or returns existing DM channel between two users
- Group DMs: same structure, up to 10 participants
- DM messages fan out via WebSocket `DM_MESSAGE_CREATE` event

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
  is_admin    INTEGER NOT NULL DEFAULT 0
  is_banned   INTEGER NOT NULL DEFAULT 0
  created_at  TEXT  DEFAULT (datetime('now'))

sessions
  id            TEXT  PRIMARY KEY  (ulid)
  user_id       TEXT  NOT NULL  REFERENCES users(id) ON DELETE CASCADE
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
  space_id    TEXT  REFERENCES spaces(id) ON DELETE CASCADE  -- NULL for DMs
  name        TEXT  NOT NULL
  type        TEXT  NOT NULL  DEFAULT 'text'   -- text | announcement | voice | dm
  position    INTEGER NOT NULL DEFAULT 0
  created_at  TEXT  DEFAULT (datetime('now'))

dm_members
  channel_id  TEXT  NOT NULL  REFERENCES channels(id) ON DELETE CASCADE
  user_id     TEXT  NOT NULL  REFERENCES users(id)
  PRIMARY KEY (channel_id, user_id)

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

reactions
  id          TEXT  PRIMARY KEY  (ulid)
  message_id  TEXT  NOT NULL  REFERENCES messages(id) ON DELETE CASCADE
  user_id     TEXT  NOT NULL  REFERENCES users(id)
  emoji       TEXT  NOT NULL
  created_at  TEXT  DEFAULT (datetime('now'))
  UNIQUE (message_id, user_id, emoji)

attachments
  id          TEXT  PRIMARY KEY  (ulid)
  message_id  TEXT  NOT NULL  REFERENCES messages(id) ON DELETE CASCADE
  url         TEXT  NOT NULL
  filename    TEXT  NOT NULL
  size        INTEGER NOT NULL
  mime_type   TEXT  NOT NULL
  created_at  TEXT  DEFAULT (datetime('now'))

invites
  code        TEXT  PRIMARY KEY
  space_id    TEXT  NOT NULL  REFERENCES spaces(id) ON DELETE CASCADE
  creator_id  TEXT  NOT NULL  REFERENCES users(id)
  uses        INTEGER NOT NULL DEFAULT 0
  max_uses    INTEGER
  expires_at  TEXT
  created_at  TEXT  DEFAULT (datetime('now'))

-- FTS5 virtual table for message search
messages_fts  (content, message_id)  -- populated via triggers
```

---

## 4. Package Structure

```
mercury/                          ← monorepo root
  package.json                    ← workspaces: ["packages/*"]
  tsconfig.base.json
  .env.example
  .gitignore
  docker-compose.yml
  README.md

  packages/
    shared/                       ← types, constants, WS protocol
      src/
        types.ts
        events.ts
        constants.ts
      package.json
      tsconfig.json

    server/                       ← Express + better-sqlite3 + ws
      src/
        index.ts
        db.ts
        config.ts
        app.ts
        middleware/
          auth.ts
          rateLimit.ts
          validate.ts
          ssrf.ts
          hmac.ts
          admin.ts              ← NEW: requireAdmin guard
        routes/
          auth.ts               ✅
          spaces.ts             ✅
          channels.ts           ✅
          messages.ts           ✅
          members.ts            ✅
          invites.ts            ✅
          dm.ts                 ← NEW
          reactions.ts          ← NEW
          uploads.ts            ← NEW
          search.ts             ← NEW
          admin.ts              ← NEW
          livekit.ts            ← NEW
        gateway/
          index.ts              ✅
          events.ts             ✅
          heartbeat.ts          ✅
        utils/
          logger.ts             ✅
          sleep.ts              ✅
          ulid.ts               ✅
          queue.ts
      package.json
      tsconfig.json
      Dockerfile

    web/                          ← React 19 + Vite + TypeScript
      src/
        main.tsx
        App.tsx
        router.tsx
        ws.ts                   ← WS client with heartbeat + reconnect
        api.ts                  ← typed fetch wrapper
        components/
          auth/
            Login.tsx
            Register.tsx
          layout/
            AppShell.tsx
            Sidebar.tsx
            ChannelList.tsx
            MemberList.tsx
          messages/
            MessagePane.tsx
            MessageInput.tsx
            Message.tsx
            TypingIndicator.tsx
            Reactions.tsx
          dm/
            DMList.tsx
            DMPane.tsx
          voice/
            VoiceChannel.tsx    ← LiveKit room
            VideoCall.tsx
          admin/
            AdminShell.tsx
            UsersPanel.tsx
            SpacesPanel.tsx
            InvitesPanel.tsx
            StatsPanel.tsx
        store/
          auth.ts
          spaces.ts
          channels.ts
          messages.ts
          presence.ts
          dm.ts
        hooks/
          useWS.ts
          usePresence.ts
          useTyping.ts
      index.html
      vite.config.ts
      manifest.json             ← PWA
      sw.ts                     ← Service worker
      package.json
      tsconfig.json
      Dockerfile

    electron/                     ← NEW: Electron shell
      src/
        main.ts                 ← BrowserWindow, tray, deep links
        preload.ts              ← contextBridge
        updater.ts
      package.json
      tsconfig.json
      electron-builder.yml
```

---

## 5. Migration Path from Sigil

These files from Sigil are promoted to Mercury with TypeScript rewrites:

| Sigil source | Mercury destination |
|---|---|
| `src/utils/hmac.js` | `packages/server/src/middleware/hmac.ts` |
| `src/utils/ssrfGuard.js` | `packages/server/src/middleware/ssrf.ts` ✅ |
| `src/utils/validate.js` | `packages/server/src/middleware/validate.ts` ✅ |
| `src/utils/logger.js` | `packages/server/src/utils/logger.ts` ✅ |
| `src/utils/sleep.js` | `packages/server/src/utils/sleep.ts` ✅ |
| `src/utils/queue.js` | `packages/server/src/utils/queue.ts` |

---

## 6. Build Sequence

### Pre-Mercury: Sigil cleanup

```
sigil-fix-1   ✅  security: hard-fail SECRET, timingSafeEqual, CORS
sigil-fix-2   ✅  security: rate limiting on all endpoints
sigil-fix-3   ✅  refactor: consolidate db, delete src/utils/db.js
sigil-fix-4   ⏳  chore: remove Discord-only source files
sigil-fix-5   ⏳  chore: tag Sigil v1-archive and freeze
```

### Phase 0 — Scaffold

```
M-001–M-007   ✅  Monorepo, tsconfig, shared types, server skeleton,
                  web skeleton, .env, docker-compose, README
```

### Phase 1 — Auth

```
M-008–M-009   ✅  Security middleware + db schema
M-010–M-013   ✅  register, login, refresh, me, logout
```

### Phase 2 — Spaces & Channels

```
M-014–M-017   ✅  Spaces, channels, members, invites
```

### Phase 3 — Messaging & WebSocket

```
M-019–M-022   ✅  Messages (GET/POST), WebSocket gateway (IDENTIFY,
                  READY, fan-out, TYPING, heartbeat, presence)
```

### Phase 3b — Messaging completeness

```
M-023   ⏳  feat(server): PATCH + DELETE messages
M-024   ⏳  feat(server): reactions (add/remove, REACTION_ADD/REMOVE events)
M-025   ⏳  feat(server): file/image uploads (local storage, served as /uploads/*)
M-026   ⏳  feat(server): full-text search (FTS5 virtual table + trigger)
M-027   ⏳  feat(server): direct messages (dm.ts route + DM_MESSAGE_CREATE event)
M-028   ⏳  feat(server): LiveKit token endpoint (livekit.ts)
M-029   ⏳  feat(server): admin routes (users, spaces, invites, stats)
M-030   ⏳  feat(server): admin middleware (requireAdmin guard)
M-031   ⏳  feat(db): migrate users table — add is_admin, is_banned columns
```

### Phase 4 — Web client (React 19 + Vite)

```
M-032   ⏳  feat(web): React scaffold — App.tsx, router, api.ts, ws.ts
M-033   ⏳  feat(web): design system — dark-first CSS variables, base styles
M-034   ⏳  feat(web): Login + Register pages
M-035   ⏳  feat(web): AppShell — sidebar, space list, channel list
M-036   ⏳  feat(web): MessagePane — history load, scroll anchor
M-037   ⏳  feat(web): MessageInput — Enter send, Shift+Enter newline
M-038   ⏳  feat(web): typing indicator + presence badges
M-039   ⏳  feat(web): reactions UI
M-040   ⏳  feat(web): file upload UI (drag-drop + paste)
M-041   ⏳  feat(web): DM list + DM pane
M-042   ⏳  feat(web): voice channel UI (LiveKit components)
M-043   ⏳  feat(web): search UI
M-044   ⏳  feat(web): member list sidebar
M-045   ⏳  feat(web): admin UI (/admin shell + all panels)
```

### Phase 5 — PWA

```
M-046   ⏳  feat(web): manifest.json + icons
M-047   ⏳  feat(web): service worker (cache-first shell, offline fallback)
M-048   ⏳  feat(web): install prompt after first login
```

### Phase 6 — Electron

```
M-049   ⏳  feat(electron): BrowserWindow + tray + deep links
M-050   ⏳  feat(electron): preload.ts (contextBridge, contextIsolation)
M-051   ⏳  feat(electron): auto-updater (electron-updater)
M-052   ⏳  feat(electron): native notifications + unread badge
M-053   ⏳  chore(electron): electron-builder config + build pipeline
```

**Total: 5 Sigil cleanup + 53 Mercury commits = 58 commits to a full platform.**

---

## 7. Deferred (not in scope until core is proven)

- End-to-end encryption
- Native mobile app (iOS / Android)
- Federation or ActivityPub
- Multi-tenant / public hosting
- Plugin system
- Discord bridge / import
- AI assistant integration

---

## 8. Definition of Done — Mercury v0

- [ ] User can register, login, and stay logged in across browser sessions
- [ ] User can create a space, create channels, and invite another user
- [ ] Two browser tabs in the same channel see each other's messages in real time
- [ ] Message edit, delete, and reactions work
- [ ] File and image uploads work
- [ ] Direct messages work between two users
- [ ] Voice channel connects via LiveKit
- [ ] Typing indicator fires and clears correctly
- [ ] Presence shows online/offline correctly
- [ ] Message history loads on channel select
- [ ] Full-text search returns relevant results
- [ ] Admin UI accessible to admin users — ban, manage spaces, view stats
- [ ] PWA installable from Chrome and Safari
- [ ] Electron app builds and runs on macOS and Windows
- [ ] All API routes return correct HTTP status codes
- [ ] Server refuses to start without required secrets
- [ ] Rate limiting blocks >60 req/min per IP with 429 + Retry-After
- [ ] No Discord dependency anywhere in the codebase

---

*Mercury architecture requirements — ShadowWalkerNC — July 2026 · v2*
