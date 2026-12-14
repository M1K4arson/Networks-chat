import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import pg from 'pg';
import {
  tagFor,
  type ChatMessage,
  type DirectConversation,
  type GroupSummary,
  type UserSummary,
} from '@chat/shared';

export interface NewUser {
  username: string;
  /** scrypt hash from password.ts. The password itself is never stored. */
  passwordHash: string;
}

export interface NewSession {
  userId: string;
  /** SHA-256 of the session token. The token itself is never stored. */
  tokenHash: string;
  userAgent: string;
  ip: string;
  expiresAt: Date;
}

export interface NewMessage {
  senderId: string;
  /** null = General, or a user-created group when `groupId` is set */
  recipientId: string | null;
  /** The user-created group the message belongs to, if any. */
  groupId?: string | null;
  body: string;
}

export interface NewGroup {
  creatorId: string;
  name: string;
  /** The other members. The creator is always added, whether or not it is listed here. */
  memberIds: string[];
}

/** Storage boundary: swap the implementation without touching the socket layer. */
export interface MessageStore {
  init(): Promise<void>;
  /** Creates an account. Usernames may repeat; the generated id never does. */
  createUser(input: NewUser): Promise<UserSummary>;
  /** The stored password hash, or null when no such user exists. */
  getPasswordHash(userId: string): Promise<string | null>;
  createSession(input: NewSession): Promise<void>;
  /** The owner of a live (unexpired) session, recording the visit; null otherwise. */
  authenticate(tokenHash: string): Promise<UserSummary | null>;
  deleteSession(tokenHash: string): Promise<void>;
  /** Logs a user out everywhere. */
  deleteUserSessions(userId: string): Promise<void>;
  getUser(id: string): Promise<UserSummary | null>;
  /**
   * Case-insensitive substring search on usernames, excluding `excludeId` when given.
   * A query that looks like (the start of) a user id, optionally prefixed with "#", matches ids too.
   */
  searchUsers(query: string, excludeId: string | null, limit: number): Promise<UserSummary[]>;
  addMessage(message: NewMessage): Promise<ChatMessage>;
  /**
   * Newest `limit` messages, oldest first, of: a user-created group (when `groupId` is given),
   * General (peerId null), or the chat between two users.
   */
  history(
    viewerId: string,
    peerId: string | null,
    limit: number,
    groupId?: string | null,
  ): Promise<ChatMessage[]>;
  /** The user's direct chats, most recently active first. */
  conversations(userId: string, limit: number): Promise<DirectConversation[]>;
  /** Creates a group chat; the creator is a member too. */
  createGroup(input: NewGroup): Promise<GroupSummary>;
  getGroup(groupId: string): Promise<GroupSummary | null>;
  /** Ids of everyone in the group; empty when the group does not exist. */
  groupMemberIds(groupId: string): Promise<string[]>;
  /** The groups the user belongs to, most recently active first. */
  groups(userId: string, limit: number): Promise<GroupSummary[]>;
  /** Throws when the backing store is unreachable (used by the health check). */
  ping(): Promise<void>;
  close(): Promise<void>;
}

const byUsername = (a: UserSummary, b: UserSummary): number =>
  a.username.toLowerCase().localeCompare(b.username.toLowerCase()) || a.id.localeCompare(b.id);

const byActivity = (a: GroupSummary, b: GroupSummary): number =>
  (b.last?.createdAt ?? b.createdAt).localeCompare(a.last?.createdAt ?? a.createdAt);

/** Looks like the start of a user id (hex digits and dashes), so it is matched against ids too. */
const ID_QUERY = /^[0-9a-f-]{4,36}$/;
const idNeedle = (query: string): string | null => {
  const needle = query.toLowerCase().replace(/^#/, '');
  return ID_QUERY.test(needle) ? needle : null;
};

interface SessionRecord {
  userId: string;
  userAgent: string;
  ip: string;
  createdAt: Date;
  lastSeenAt: Date;
  expiresAt: Date;
}

interface GroupRecord {
  id: string;
  name: string;
  createdBy: string;
  createdAt: string;
  memberIds: string[];
}

/** Volatile store for tests and for running without a database. */
export class MemoryStore implements MessageStore {
  private readonly users = new Map<string, UserSummary>();
  private readonly passwordHashes = new Map<string, string>();
  private readonly sessions = new Map<string, SessionRecord>();
  private readonly groupRecords = new Map<string, GroupRecord>();
  private readonly messages: ChatMessage[] = [];
  private nextMessageId = 1;

  init(): Promise<void> {
    return Promise.resolve();
  }

  createUser(input: NewUser): Promise<UserSummary> {
    const id = randomUUID();
    const user: UserSummary = { id, username: input.username, tag: tagFor(id) };
    this.users.set(id, user);
    this.passwordHashes.set(id, input.passwordHash);
    return Promise.resolve(user);
  }

  getPasswordHash(userId: string): Promise<string | null> {
    return Promise.resolve(this.passwordHashes.get(userId) ?? null);
  }

  createSession(input: NewSession): Promise<void> {
    const now = new Date();
    this.sessions.set(input.tokenHash, {
      userId: input.userId,
      userAgent: input.userAgent,
      ip: input.ip,
      createdAt: now,
      lastSeenAt: now,
      expiresAt: input.expiresAt,
    });
    return Promise.resolve();
  }

  authenticate(tokenHash: string): Promise<UserSummary | null> {
    const session = this.sessions.get(tokenHash);
    if (!session) return Promise.resolve(null);
    if (session.expiresAt.getTime() <= Date.now()) {
      this.sessions.delete(tokenHash);
      return Promise.resolve(null);
    }
    session.lastSeenAt = new Date();
    return Promise.resolve(this.users.get(session.userId) ?? null);
  }

  deleteSession(tokenHash: string): Promise<void> {
    this.sessions.delete(tokenHash);
    return Promise.resolve();
  }

  deleteUserSessions(userId: string): Promise<void> {
    for (const [hash, session] of this.sessions) {
      if (session.userId === userId) this.sessions.delete(hash);
    }
    return Promise.resolve();
  }

  getUser(id: string): Promise<UserSummary | null> {
    return Promise.resolve(this.users.get(id) ?? null);
  }

  searchUsers(query: string, excludeId: string | null, limit: number): Promise<UserSummary[]> {
    const needle = query.toLowerCase();
    const idPrefix = idNeedle(query);
    const found = [...this.users.values()]
      .filter(
        (u) =>
          (excludeId === null || u.id !== excludeId) &&
          (u.username.toLowerCase().includes(needle) ||
            (idPrefix !== null && u.id.startsWith(idPrefix))),
      )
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
      groupId: message.groupId ?? null,
      body: message.body,
      createdAt: new Date().toISOString(),
    };
    this.messages.push(stored);
    return Promise.resolve(stored);
  }

  history(
    viewerId: string,
    peerId: string | null,
    limit: number,
    groupId: string | null = null,
  ): Promise<ChatMessage[]> {
    const relevant = this.messages.filter((m) => {
      if (groupId !== null) return m.groupId === groupId;
      if (peerId === null) return m.recipientId === null && m.groupId === null;
      return (
        (m.sender.id === viewerId && m.recipientId === peerId) ||
        (m.sender.id === peerId && m.recipientId === viewerId)
      );
    });
    return Promise.resolve(relevant.slice(-limit));
  }

  conversations(userId: string, limit: number): Promise<DirectConversation[]> {
    const latest = new Map<string, ChatMessage>();
    for (const m of this.messages) {
      if (m.recipientId === null) continue; // General and groups are not direct chats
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

  createGroup(input: NewGroup): Promise<GroupSummary> {
    const id = randomUUID();
    this.groupRecords.set(id, {
      id,
      name: input.name,
      createdBy: input.creatorId,
      createdAt: new Date().toISOString(),
      memberIds: [...new Set([input.creatorId, ...input.memberIds])],
    });
    return this.getGroup(id).then((group) => {
      if (!group) throw new Error('Group vanished');
      return group;
    });
  }

  getGroup(groupId: string): Promise<GroupSummary | null> {
    const record = this.groupRecords.get(groupId);
    if (!record) return Promise.resolve(null);
    const members = record.memberIds
      .flatMap((id) => {
        const user = this.users.get(id);
        return user ? [user] : [];
      })
      .sort(byUsername);
    const last = [...this.messages].reverse().find((m) => m.groupId === groupId) ?? null;
    return Promise.resolve({
      id: record.id,
      name: record.name,
      createdBy: record.createdBy,
      createdAt: record.createdAt,
      members,
      last,
    });
  }

  groupMemberIds(groupId: string): Promise<string[]> {
    return Promise.resolve(this.groupRecords.get(groupId)?.memberIds ?? []);
  }

  async groups(userId: string, limit: number): Promise<GroupSummary[]> {
    const found: GroupSummary[] = [];
    for (const record of this.groupRecords.values()) {
      if (!record.memberIds.includes(userId)) continue;
      const group = await this.getGroup(record.id);
      if (group) found.push(group);
    }
    return found.sort(byActivity).slice(0, limit);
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
  group_id?: string | null;
  body: string;
  created_at: Date;
}

interface GroupRow {
  id: string;
  name: string;
  created_by: string;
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
  groupId: row.group_id ?? null,
  body: row.body,
  createdAt: row.created_at.toISOString(),
});

/** Columns of a message `m` joined with its sender `u`. */
const MESSAGE_COLUMNS = `
  m.id::text AS id, m.sender_id::text AS sender_id, u.username AS sender_name,
  m.recipient_id::text AS recipient_id, m.group_id::text AS group_id, m.body, m.created_at`;

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
     id            UUID        PRIMARY KEY,
     username      TEXT        NOT NULL,
     password_hash TEXT        NOT NULL,
     created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,
  `CREATE INDEX IF NOT EXISTS users_username_idx ON users (lower(username))`,
  // A session is one logged-in browser. It records the user agent and IP for the record,
  // but it is not an identity: the account is.
  `CREATE TABLE IF NOT EXISTS sessions (
     token_hash   TEXT        PRIMARY KEY,
     user_id      UUID        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
     user_agent   TEXT        NOT NULL DEFAULT '',
     ip           TEXT        NOT NULL DEFAULT '',
     created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
     last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     expires_at   TIMESTAMPTZ NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions (user_id)`,
  // recipient_id NULL AND group_id NULL = General group chat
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
  // User-created group chats. Messages of a group have group_id set (and recipient_id NULL).
  `CREATE TABLE IF NOT EXISTS groups (
     id         UUID        PRIMARY KEY,
     name       TEXT        NOT NULL,
     created_by UUID        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
     created_at TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,
  `CREATE TABLE IF NOT EXISTS group_members (
     group_id UUID NOT NULL REFERENCES groups (id) ON DELETE CASCADE,
     user_id  UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
     PRIMARY KEY (group_id, user_id)
   )`,
  `CREATE INDEX IF NOT EXISTS group_members_user_idx ON group_members (user_id)`,
  // Upgrades databases created before groups existed.
  `ALTER TABLE messages ADD COLUMN IF NOT EXISTS group_id UUID REFERENCES groups (id) ON DELETE CASCADE`,
  `CREATE INDEX IF NOT EXISTS messages_group_idx ON messages (group_id, id DESC) WHERE group_id IS NOT NULL`,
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

  async createUser(input: NewUser): Promise<UserSummary> {
    const id = randomUUID();
    await this.db.query(
      'INSERT INTO users (id, username, password_hash) VALUES ($1::uuid, $2, $3)',
      [id, input.username, input.passwordHash],
    );
    return { id, username: input.username, tag: tagFor(id) };
  }

  async getPasswordHash(userId: string): Promise<string | null> {
    const { rows } = await this.db.query<{ password_hash: string }>(
      'SELECT password_hash FROM users WHERE id = $1::uuid',
      [userId],
    );
    return rows[0]?.password_hash ?? null;
  }

  async createSession(input: NewSession): Promise<void> {
    await this.db.query(
      `INSERT INTO sessions (token_hash, user_id, user_agent, ip, expires_at)
       VALUES ($1, $2::uuid, $3, $4, $5::timestamptz)`,
      [input.tokenHash, input.userId, input.userAgent, input.ip, input.expiresAt.toISOString()],
    );
  }

  async authenticate(tokenHash: string): Promise<UserSummary | null> {
    const { rows } = await this.db.query<UserRow>(
      `UPDATE sessions s SET last_seen_at = now()
       FROM users u
       WHERE s.token_hash = $1 AND s.expires_at > now() AND u.id = s.user_id
       RETURNING u.id::text AS id, u.username`,
      [tokenHash],
    );
    const row = rows[0];
    return row ? toUser(row) : null;
  }

  async deleteSession(tokenHash: string): Promise<void> {
    await this.db.query('DELETE FROM sessions WHERE token_hash = $1', [tokenHash]);
  }

  async deleteUserSessions(userId: string): Promise<void> {
    await this.db.query('DELETE FROM sessions WHERE user_id = $1::uuid', [userId]);
  }

  async getUser(id: string): Promise<UserSummary | null> {
    const { rows } = await this.db.query<UserRow>(
      'SELECT id::text AS id, username FROM users WHERE id = $1::uuid',
      [id],
    );
    const row = rows[0];
    return row ? toUser(row) : null;
  }

  async searchUsers(
    query: string,
    excludeId: string | null,
    limit: number,
  ): Promise<UserSummary[]> {
    const pattern = `%${query.replace(/[\\%_]/g, '\\$&')}%`;
    // Only hex digits and dashes can get here, so no LIKE escaping is needed.
    const idPrefix = idNeedle(query);
    const { rows } = await this.db.query<UserRow>(
      `SELECT id::text AS id, username FROM users
       WHERE ($1::uuid IS NULL OR id <> $1::uuid)
         AND (username ILIKE $2 ESCAPE '\\' OR ($4::text IS NOT NULL AND id::text LIKE $4::text))
       ORDER BY lower(username), id
       LIMIT $3`,
      [excludeId, pattern, limit, idPrefix === null ? null : `${idPrefix}%`],
    );
    return rows.map(toUser);
  }

  async addMessage(message: NewMessage): Promise<ChatMessage> {
    const { rows } = await this.db.query<MessageRow>(
      `WITH m AS (
         INSERT INTO messages (sender_id, recipient_id, group_id, body)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4) RETURNING *
       )
       SELECT ${MESSAGE_COLUMNS} FROM m JOIN users u ON u.id = m.sender_id`,
      [message.senderId, message.recipientId, message.groupId ?? null, message.body],
    );
    const row = rows[0];
    if (!row) throw new Error('INSERT returned no row');
    return toMessage(row);
  }

  async history(
    viewerId: string,
    peerId: string | null,
    limit: number,
    groupId: string | null = null,
  ): Promise<ChatMessage[]> {
    let rows: MessageRow[];
    if (groupId !== null) {
      ({ rows } = await this.db.query<MessageRow>(
        `SELECT ${MESSAGE_COLUMNS} FROM messages m JOIN users u ON u.id = m.sender_id
         WHERE m.group_id = $1::uuid
         ORDER BY m.id DESC LIMIT $2`,
        [groupId, limit],
      ));
    } else if (peerId === null) {
      ({ rows } = await this.db.query<MessageRow>(
        `SELECT ${MESSAGE_COLUMNS} FROM messages m JOIN users u ON u.id = m.sender_id
         WHERE m.recipient_id IS NULL AND m.group_id IS NULL
         ORDER BY m.id DESC LIMIT $1`,
        [limit],
      ));
    } else {
      ({ rows } = await this.db.query<MessageRow>(
        `SELECT ${MESSAGE_COLUMNS} FROM messages m JOIN users u ON u.id = m.sender_id
         WHERE (m.sender_id = $1::uuid AND m.recipient_id = $2::uuid)
            OR (m.sender_id = $2::uuid AND m.recipient_id = $1::uuid)
         ORDER BY m.id DESC LIMIT $3`,
        [viewerId, peerId, limit],
      ));
    }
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

  async createGroup(input: NewGroup): Promise<GroupSummary> {
    const id = randomUUID();
    const memberIds = [...new Set([input.creatorId, ...input.memberIds])];
    const values = memberIds.map((_, i) => `($1::uuid, $${i + 4}::uuid)`).join(', ');
    // One statement, so the group and its members are created together or not at all.
    await this.db.query(
      `WITH g AS (
         INSERT INTO groups (id, name, created_by) VALUES ($1::uuid, $2, $3::uuid) RETURNING id
       )
       INSERT INTO group_members (group_id, user_id) VALUES ${values}`,
      [id, input.name, input.creatorId, ...memberIds],
    );
    const group = await this.getGroup(id);
    if (!group) throw new Error('INSERT returned no group');
    return group;
  }

  async getGroup(groupId: string): Promise<GroupSummary | null> {
    const { rows } = await this.db.query<GroupRow>(
      `SELECT id::text AS id, name, created_by::text AS created_by, created_at
       FROM groups WHERE id = $1::uuid`,
      [groupId],
    );
    const group = rows[0];
    if (!group) return null;

    const members = await this.db.query<UserRow>(
      `SELECT u.id::text AS id, u.username
       FROM group_members gm JOIN users u ON u.id = gm.user_id
       WHERE gm.group_id = $1::uuid
       ORDER BY lower(u.username), u.id`,
      [groupId],
    );
    const latest = await this.db.query<MessageRow>(
      `SELECT ${MESSAGE_COLUMNS} FROM messages m JOIN users u ON u.id = m.sender_id
       WHERE m.group_id = $1::uuid
       ORDER BY m.id DESC LIMIT 1`,
      [groupId],
    );
    const last = latest.rows[0];
    return {
      id: group.id,
      name: group.name,
      createdBy: group.created_by,
      createdAt: group.created_at.toISOString(),
      members: members.rows.map(toUser),
      last: last ? toMessage(last) : null,
    };
  }

  async groupMemberIds(groupId: string): Promise<string[]> {
    const { rows } = await this.db.query<{ user_id: string }>(
      'SELECT user_id::text AS user_id FROM group_members WHERE group_id = $1::uuid',
      [groupId],
    );
    return rows.map((row) => row.user_id);
  }

  async groups(userId: string, limit: number): Promise<GroupSummary[]> {
    const { rows } = await this.db.query<{ id: string }>(
      `SELECT g.id::text AS id
       FROM groups g
       JOIN group_members gm ON gm.group_id = g.id AND gm.user_id = $1::uuid
       ORDER BY COALESCE((SELECT max(m.id) FROM messages m WHERE m.group_id = g.id), 0) DESC,
                g.created_at DESC
       LIMIT $2`,
      [userId, limit],
    );
    const found: GroupSummary[] = [];
    for (const row of rows) {
      const group = await this.getGroup(row.id);
      if (group) found.push(group);
    }
    return found;
  }

  async ping(): Promise<void> {
    await this.db.query('SELECT 1');
  }

  async close(): Promise<void> {
    await this.db.end();
  }
}
