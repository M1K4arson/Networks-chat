import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import pg from 'pg';
import { tagFor, type ChatMessage, type DirectConversation, type UserSummary } from '@chat/shared';

export interface NewDevice {
  username: string;
  /** SHA-256 of the secret token. The token itself is never stored. */
  tokenHash: string;
  userAgent: string;
  ip: string;
}

export interface NewMessage {
  senderId: string;
  /** null = the General group chat */
  recipientId: string | null;
  body: string;
}

/** Storage boundary: swap the implementation without touching the socket layer. */
export interface MessageStore {
  init(): Promise<void>;
  /** Creates a user and the one device that belongs to it, atomically. */
  registerDevice(input: NewDevice): Promise<{ user: UserSummary; deviceId: string }>;
  /** Returns the owner of a device when the token hash matches, and records the visit. */
  authenticate(deviceId: string, tokenHash: string): Promise<UserSummary | null>;
  touchDevice(deviceId: string): Promise<void>;
  getUser(id: string): Promise<UserSummary | null>;
  /** Case-insensitive substring search on usernames, excluding `excludeId`. */
  searchUsers(query: string, excludeId: string, limit: number): Promise<UserSummary[]>;
  addMessage(message: NewMessage): Promise<ChatMessage>;
  /** Newest `limit` messages of General (peerId null) or of the chat between two users, oldest first. */
  history(viewerId: string, peerId: string | null, limit: number): Promise<ChatMessage[]>;
  /** The user's direct chats, most recently active first. */
  conversations(userId: string, limit: number): Promise<DirectConversation[]>;
  /** Throws when the backing store is unreachable (used by the health check). */
  ping(): Promise<void>;
  close(): Promise<void>;
}

const byUsername = (a: UserSummary, b: UserSummary): number =>
  a.username.toLowerCase().localeCompare(b.username.toLowerCase()) || a.id.localeCompare(b.id);

interface DeviceRecord {
  userId: string;
  tokenHash: string;
  userAgent: string;
  ip: string;
  createdAt: Date;
  lastSeenAt: Date;
}

/** Volatile store for tests and for running without a database. */
export class MemoryStore implements MessageStore {
  private readonly users = new Map<string, UserSummary>();
  private readonly devices = new Map<string, DeviceRecord>();
  private readonly messages: ChatMessage[] = [];
  private nextMessageId = 1;

  init(): Promise<void> {
    return Promise.resolve();
  }

  registerDevice(input: NewDevice): Promise<{ user: UserSummary; deviceId: string }> {
    const userId = randomUUID();
    const deviceId = randomUUID();
    const user: UserSummary = { id: userId, username: input.username, tag: tagFor(userId) };
    const now = new Date();
    this.users.set(userId, user);
    this.devices.set(deviceId, {
      userId,
      tokenHash: input.tokenHash,
      userAgent: input.userAgent,
      ip: input.ip,
      createdAt: now,
      lastSeenAt: now,
    });
    return Promise.resolve({ user, deviceId });
  }

  authenticate(deviceId: string, tokenHash: string): Promise<UserSummary | null> {
    const device = this.devices.get(deviceId);
    if (!device || device.tokenHash !== tokenHash) return Promise.resolve(null);
    device.lastSeenAt = new Date();
    return Promise.resolve(this.users.get(device.userId) ?? null);
  }

  touchDevice(deviceId: string): Promise<void> {
    const device = this.devices.get(deviceId);
    if (device) device.lastSeenAt = new Date();
    return Promise.resolve();
  }

  getUser(id: string): Promise<UserSummary | null> {
    return Promise.resolve(this.users.get(id) ?? null);
  }

  searchUsers(query: string, excludeId: string, limit: number): Promise<UserSummary[]> {
    const needle = query.toLowerCase();
    const found = [...this.users.values()]
      .filter((u) => u.id !== excludeId && u.username.toLowerCase().includes(needle))
      .sort(byUsername)
      .slice(0, limit);
    return Promise.resolve(found);
  }

  addMessage(message: NewMessage): Promise<ChatMessage> {
    const sender = this.users.get(message.senderId);
    if (!sender) return Promise.reject(new Error('Unknown sender'));
    const stored: ChatMessage = {
      id: String(this.nextMessageId++),
      sender,
      recipientId: message.recipientId,
      body: message.body,
      createdAt: new Date().toISOString(),
    };
    this.messages.push(stored);
    return Promise.resolve(stored);
  }

  history(viewerId: string, peerId: string | null, limit: number): Promise<ChatMessage[]> {
    const relevant = this.messages.filter((m) =>
      peerId === null
        ? m.recipientId === null
        : (m.sender.id === viewerId && m.recipientId === peerId) ||
          (m.sender.id === peerId && m.recipientId === viewerId),
    );
    return Promise.resolve(relevant.slice(-limit));
  }

  conversations(userId: string, limit: number): Promise<DirectConversation[]> {
    const latest = new Map<string, ChatMessage>();
    for (const m of this.messages) {
      if (m.recipientId === null) continue;
      const peerId =
        m.sender.id === userId ? m.recipientId : m.recipientId === userId ? m.sender.id : null;
      if (peerId) latest.set(peerId, m);
    }
    const result = [...latest].flatMap(([peerId, last]) => {
      const peer = this.users.get(peerId);
      return peer ? [{ peer, last }] : [];
    });
    return Promise.resolve(
      result.sort((a, b) => Number(b.last.id) - Number(a.last.id)).slice(0, limit),
    );
  }

  ping(): Promise<void> {
    return Promise.resolve();
  }

  close(): Promise<void> {
    return Promise.resolve();
  }
}

/** The small part of a Postgres client the store needs (a pg.Pool adapter, or PGlite in tests). */
export interface Queryable {
  query<R>(text: string, params?: unknown[]): Promise<{ rows: R[] }>;
  end(): Promise<void>;
}

export function createPgPool(connectionString: string): Queryable {
  const pool = new pg.Pool({ connectionString, max: 10 });
  return {
    query: async <R>(text: string, params?: unknown[]) => {
      const result = await pool.query(text, params);
      return { rows: result.rows as unknown as R[] };
    },
    end: () => pool.end(),
  };
}

interface UserRow {
  id: string;
  username: string;
}

interface MessageRow {
  id: string;
  sender_id: string;
  sender_name: string;
  recipient_id: string | null;
  body: string;
  created_at: Date;
}

const toUser = (row: UserRow): UserSummary => ({
  id: row.id,
  username: row.username,
  tag: tagFor(row.id),
});

const toMessage = (row: MessageRow): ChatMessage => ({
  id: row.id,
  sender: toUser({ id: row.sender_id, username: row.sender_name }),
  recipientId: row.recipient_id,
  body: row.body,
  createdAt: row.created_at.toISOString(),
});

/** Columns of a message `m` joined with its sender `u`. */
const MESSAGE_COLUMNS = `
  m.id::text AS id, m.sender_id::text AS sender_id, u.username AS sender_name,
  m.recipient_id::text AS recipient_id, m.body, m.created_at`;

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
     id         UUID        PRIMARY KEY,
     username   TEXT        NOT NULL,
     created_at TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,
  `CREATE INDEX IF NOT EXISTS users_username_idx ON users (lower(username))`,
  // UNIQUE (user_id): a user owns exactly one device, so one account cannot be used on two phones.
  `CREATE TABLE IF NOT EXISTS devices (
     id           UUID        PRIMARY KEY,
     user_id      UUID        NOT NULL UNIQUE REFERENCES users (id) ON DELETE CASCADE,
     token_hash   TEXT        NOT NULL,
     user_agent   TEXT        NOT NULL DEFAULT '',
     ip           TEXT        NOT NULL DEFAULT '',
     created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
     last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,
  // recipient_id NULL = General group chat
  `CREATE TABLE IF NOT EXISTS messages (
     id           BIGSERIAL   PRIMARY KEY,
     sender_id    UUID        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
     recipient_id UUID                 REFERENCES users (id) ON DELETE CASCADE,
     body         TEXT        NOT NULL,
     created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,
  `CREATE INDEX IF NOT EXISTS messages_general_idx ON messages (id DESC) WHERE recipient_id IS NULL`,
  `CREATE INDEX IF NOT EXISTS messages_pair_idx ON messages (sender_id, recipient_id, id DESC)`,
  `CREATE INDEX IF NOT EXISTS messages_recipient_idx ON messages (recipient_id, id DESC)`,
];

export class PgStore implements MessageStore {
  constructor(private readonly db: Queryable) {}

  async init(): Promise<void> {
    // The database container can report "started" before it accepts connections.
    for (let attempt = 1; ; attempt++) {
      try {
        await this.db.query('SELECT 1');
        break;
      } catch (err) {
        if (attempt >= 10) throw err;
        await sleep(1000);
      }
    }
    for (const statement of SCHEMA) await this.db.query(statement);
  }

  async registerDevice(input: NewDevice): Promise<{ user: UserSummary; deviceId: string }> {
    const userId = randomUUID();
    const deviceId = randomUUID();
    // One statement, so the user and its device are created together or not at all.
    await this.db.query(
      `WITH u AS (INSERT INTO users (id, username) VALUES ($1::uuid, $2) RETURNING id)
       INSERT INTO devices (id, user_id, token_hash, user_agent, ip)
       SELECT $3::uuid, u.id, $4, $5, $6 FROM u`,
      [userId, input.username, deviceId, input.tokenHash, input.userAgent, input.ip],
    );
    return { user: { id: userId, username: input.username, tag: tagFor(userId) }, deviceId };
  }

  async authenticate(deviceId: string, tokenHash: string): Promise<UserSummary | null> {
    const { rows } = await this.db.query<UserRow>(
      `UPDATE devices d SET last_seen_at = now()
       FROM users u
       WHERE d.id = $1::uuid AND d.token_hash = $2 AND u.id = d.user_id
       RETURNING u.id::text AS id, u.username`,
      [deviceId, tokenHash],
    );
    const row = rows[0];
    return row ? toUser(row) : null;
  }

  async touchDevice(deviceId: string): Promise<void> {
    await this.db.query('UPDATE devices SET last_seen_at = now() WHERE id = $1::uuid', [deviceId]);
  }

  async getUser(id: string): Promise<UserSummary | null> {
    const { rows } = await this.db.query<UserRow>(
      'SELECT id::text AS id, username FROM users WHERE id = $1::uuid',
      [id],
    );
    const row = rows[0];
    return row ? toUser(row) : null;
  }

  async searchUsers(query: string, excludeId: string, limit: number): Promise<UserSummary[]> {
    const pattern = `%${query.replace(/[\\%_]/g, '\\$&')}%`;
    const { rows } = await this.db.query<UserRow>(
      `SELECT id::text AS id, username FROM users
       WHERE id <> $1::uuid AND username ILIKE $2 ESCAPE '\\'
       ORDER BY lower(username), id
       LIMIT $3`,
      [excludeId, pattern, limit],
    );
    return rows.map(toUser);
  }

  async addMessage(message: NewMessage): Promise<ChatMessage> {
    const { rows } = await this.db.query<MessageRow>(
      `WITH m AS (
         INSERT INTO messages (sender_id, recipient_id, body)
         VALUES ($1::uuid, $2::uuid, $3) RETURNING *
       )
       SELECT ${MESSAGE_COLUMNS} FROM m JOIN users u ON u.id = m.sender_id`,
      [message.senderId, message.recipientId, message.body],
    );
    const row = rows[0];
    if (!row) throw new Error('INSERT returned no row');
    return toMessage(row);
  }

  async history(viewerId: string, peerId: string | null, limit: number): Promise<ChatMessage[]> {
    const { rows } =
      peerId === null
        ? await this.db.query<MessageRow>(
            `SELECT ${MESSAGE_COLUMNS} FROM messages m JOIN users u ON u.id = m.sender_id
             WHERE m.recipient_id IS NULL
             ORDER BY m.id DESC LIMIT $1`,
            [limit],
          )
        : await this.db.query<MessageRow>(
            `SELECT ${MESSAGE_COLUMNS} FROM messages m JOIN users u ON u.id = m.sender_id
             WHERE (m.sender_id = $1::uuid AND m.recipient_id = $2::uuid)
                OR (m.sender_id = $2::uuid AND m.recipient_id = $1::uuid)
             ORDER BY m.id DESC LIMIT $3`,
            [viewerId, peerId, limit],
          );
    return rows.reverse().map(toMessage);
  }

  async conversations(userId: string, limit: number): Promise<DirectConversation[]> {
    const { rows } = await this.db.query<MessageRow & { peer_name: string; peer_id: string }>(
      `SELECT * FROM (
         SELECT DISTINCT ON (m.peer_id)
                m.peer_id::text AS peer_id, pu.username AS peer_name,
                m.id::text AS id, m.id AS sort_id, m.sender_id::text AS sender_id,
                su.username AS sender_name, m.recipient_id::text AS recipient_id,
                m.body, m.created_at
         FROM (
           SELECT *, CASE WHEN sender_id = $1::uuid THEN recipient_id ELSE sender_id END AS peer_id
           FROM messages
           WHERE recipient_id IS NOT NULL AND (sender_id = $1::uuid OR recipient_id = $1::uuid)
         ) m
         JOIN users su ON su.id = m.sender_id
         JOIN users pu ON pu.id = m.peer_id
         ORDER BY m.peer_id, m.id DESC
       ) latest
       ORDER BY sort_id DESC
       LIMIT $2`,
      [userId, limit],
    );
    return rows.map((row) => ({
      peer: toUser({ id: row.peer_id, username: row.peer_name }),
      last: toMessage(row),
    }));
  }

  async ping(): Promise<void> {
    await this.db.query('SELECT 1');
  }

  async close(): Promise<void> {
    await this.db.end();
  }
}
