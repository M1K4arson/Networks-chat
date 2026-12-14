# networks-chat

A real-time text-messaging web app written in TypeScript. One laptop runs the server, and phones or browsers on the same Wi-Fi network open it, create an account and chat.

- General chat that every account can read and write
- Direct messages to any user, found by searching name, `#tag` or user ID
- User-created group chats
- Accounts with a username and password; usernames may repeat, so each account also has a unique ID and `#tag`
- Accounts, sessions and messages stored in PostgreSQL (or in memory when no database is configured)
- Two messaging protocols on one server: a custom event protocol over Socket.IO, and XMPP over WebSocket

The design document is in [`docs/design.pdf`](docs/design.pdf).

## Quick start

Prerequisites: Git, Node.js 22, and Docker with the Compose plugin. On Windows, use WSL2.

```bash
git clone git@github.com:M1K4arson/networks-chat.git
cd networks-chat
npm install
```

### Option A: development with Docker (recommended)

```bash
docker compose -f docker-compose.dev.yml up --build
```

- Web app: http://localhost:5173
- API and WebSocket: http://localhost:3000
- Node debugger: port 9229

To use it from a phone, join the laptop's Wi-Fi network and open `http://<laptop-ip>:5173`. Find the laptop's address with `ip addr` (Linux) or `ipconfig` (Windows).

### Option B: development without Docker (in-memory store)

```bash
npm run dev
```

Without `DATABASE_URL` the server keeps data in memory, and everything is lost on restart.

### Option C: production-like

```bash
cp .env.example .env        # set POSTGRES_PASSWORD
docker compose up --build -d
```

The server serves the built web app and the API on `http://<laptop-ip>:3000`. Stop it with `docker compose down`.

### Choosing the protocol

The web app uses Socket.IO by default. Open `/?protocol=xmpp` to use XMPP instead, or use the protocol link in the sidebar header to switch (XMPP is on the XMPP branch).

## Configuration

Environment variables read by the server:

- `PORT`: HTTP and WebSocket port (default `3000`)
- `DATABASE_URL`: Postgres connection string; when unset, the in-memory store is used
- `CORS_ORIGIN`: comma-separated list of allowed origins (default `http://localhost:5173`)
- `LOG_LEVEL`: `fatal` to `trace`, or `silent` (default `info`)
- `CLIENT_DIST`: folder with the built client; when set, the server also serves the web app

## Project structure

```
networks-chat/
├── packages/
│   ├── shared/            types, zod schemas and limits used by client and server
│   │   └── src/index.ts
│   ├── server/            Express + Socket.IO + XMPP + storage
│   │   └── src/
│   │       ├── index.ts      startup and graceful shutdown
│   │       ├── app.ts        HTTP app, /api/health, static files, Socket.IO setup
│   │       ├── socket.ts     all real-time Socket.IO event handlers
│   │       ├── xmpp.ts       XMPP over WebSocket on /xmpp (shares the store and rooms)
│   │       ├── xmpp.test.ts  XMPP tests
│   │       ├── ltx.d.ts      minimal types for the ltx XML library
│   │       ├── store.ts      MessageStore interface: MemoryStore and PgStore
│   │       ├── password.ts   scrypt password hashing
│   │       ├── config.ts     environment validation
│   │       └── logger.ts     pino logger
│   └── client/            React + Vite web app
│       └── src/
│           ├── useChat.ts     connection and chat state (reducer)
│           ├── socket.ts      Socket.IO client and stored session
│           ├── xmppSocket.ts  XMPP client with the same interface as the Socket.IO client
│           └── components/    AuthForm, Sidebar, ChatPane, MessageList, Composer
├── docs/design.pdf        design document (3 pages)
├── Dockerfile             multi-stage: deps, dev, build, prod
├── docker-compose.dev.yml database, server (debug port), client with hot reload
└── docker-compose.yml     production-like stack
```

## Protocols

The app implements two different messaging protocols. Both share one store, so a user on one protocol can chat with a user on the other.

### 1. Custom event protocol over Socket.IO (default)

- Each message is a named event with a JSON payload; most events get an acknowledgement of the form `{ ok: true, ... }` or `{ ok: false, error }`.
- Carried by WebSocket, with HTTP long-polling as an automatic fallback transport.
- Client to server events: `user:register`, `user:login`, `accounts:lookup`, `session:logout`, `users:search`, `conversations:list`, `groups:create`, `groups:list`, `history:get`, `message:send`.
- Server to client events: `session:ready`, `session:replaced`, `message:new`, `group:new`.

### 2. XMPP over WebSocket (XMPP branch)

- A subset of XMPP (RFC 7395 framing) served on `/xmpp` by `packages/server/src/xmpp.ts`; the browser side is `packages/client/src/xmppSocket.ts`.
- Stream: `<open/>` and `<close/>` framing, SASL `PLAIN` login, stream restart after login, resource binding.
- Messages: `<message type="chat">` for direct messages and `<message type="groupchat">` for General (addressed as `general@conference.chat.local`), with sender nickname and a timestamp (`urn:xmpp:delay`).
- Requests: `<iq>` stanzas for keep-alive pings, user search (`jabber:iq:search`), registration (`jabber:iq:register`), and two custom namespaces for history (`urn:chat:history`) and the conversation list (`urn:chat:conversations`).
- Text is escaped on the way out and invalid XML control characters are removed, so any message arrives exactly as typed.
- The client wrapper has the same interface as the Socket.IO client, so the chat UI is identical for both protocols.
- Switch at run time from the sidebar link, or open `/?protocol=xmpp`; open `/` for Socket.IO again.
- Simplifications: history, the conversation list and the message echo are our own extensions, and General is room-shaped but is not a full multi-user chat (MUC) implementation.

### HTTP/1.1

`GET /api/health` and the static files of the web app. It is not used for messaging.

## Quality tools

```bash
npm run check          # lint, format check, typecheck, tests
npm run format         # Prettier
npm run typecheck
npm test
```

The XMPP tests (`packages/server/src/xmpp.test.ts`) check that tricky text (Arabic, quotes, `<`, `&`, braces, backslashes, line breaks) arrives exactly as typed and appears in history, that a wrong login is refused, and that an XMPP user and a Socket.IO user receive each other's messages.

Debugging: the VS Code launch configurations in `.vscode/launch.json` attach to the server in Docker (port 9229), launch it locally, debug the current Vitest file, and open the client in Chrome.

## Security notes

- Passwords are hashed with scrypt and a per-password salt; session tokens are stored only as SHA-256 hashes.
- Traffic is plain `ws://` on the local network; add HTTPS before exposing the server anywhere else.
- There is no password reset. Five wrong passwords lock an account for 15 minutes.
- The XMPP branch still uses the earlier device-token login, which the code marks as temporary; it does not yet support password login or user-created groups.
