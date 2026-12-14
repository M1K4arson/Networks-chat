import { createHash, randomBytes } from 'node:crypto';
import type { Server } from 'socket.io';
import {
  createGroupPayloadSchema,
  credentialsSchema,
  historyPayloadSchema,
  LIMITS,
  loginPayloadSchema,
  lookupPayloadSchema,
  registerPayloadSchema,
  searchPayloadSchema,
  sendPayloadSchema,
  type ClientToServerEvents,
  type Credentials,
  type ServerToClientEvents,
  type UserSummary,
} from '@chat/shared';
import type { Logger } from './logger';
import { dummyHash, hashPassword, verifyPassword } from './password';
import type { MessageStore } from './store';

export interface SocketData {
  /** Set only on connections that presented a valid session token. */
  user?: UserSummary;
  /** Hash of that token, so the session can be deleted on logout. */
  tokenHash?: string;
}

export type ChatIoServer = Server<
  ClientToServerEvents,
  ServerToClientEvents,
  Record<string, never>,
  SocketData
>;

const GENERAL_ROOM = 'general';
const userRoom = (userId: string): string => `user:${userId}`;
const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex');

/** Sliding-window limiter: at most `limit` calls per `windowMs`. */
function createLimiter(limit: number, windowMs: number) {
  let hits: number[] = [];
  return (): boolean => {
    const now = Date.now();
    hits = hits.filter((t) => now - t < windowMs);
    if (hits.length >= limit) return false;
    hits.push(now);
    return true;
  };
}

export function registerSocketHandlers(
  io: ChatIoServer,
  store: MessageStore,
  logger: Logger,
): void {
  const SESSION_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;
  const MAX_FAILED_LOGINS = 5;
  const LOCKOUT_MS = 15 * 60 * 1000;
  const failedLogins = new Map<string, { count: number; lockedUntil: number }>();

  const isLockedOut = (userId: string): boolean =>
    (failedLogins.get(userId)?.lockedUntil ?? 0) > Date.now();

  const recordFailedLogin = (userId: string): void => {
    const entry = failedLogins.get(userId) ?? { count: 0, lockedUntil: 0 };
    entry.count += 1;
    if (entry.count >= MAX_FAILED_LOGINS) {
      entry.count = 0;
      entry.lockedUntil = Date.now() + LOCKOUT_MS;
    }
    failedLogins.set(userId, entry);
  };

  /** Logging in replaces every earlier session of the account, then starts a new one. */
  const issueSession = async (
    user: UserSummary,
    userAgent: string,
    ip: string,
  ): Promise<Credentials> => {
    await store.deleteUserSessions(user.id);
    const token = randomBytes(32).toString('hex');
    await store.createSession({
      userId: user.id,
      tokenHash: hashToken(token),
      userAgent,
      ip,
      expiresAt: new Date(Date.now() + SESSION_LIFETIME_MS),
    });
    return { token };
  };

  // Handshake: a client either connects anonymously (only allowed to register, log in or look
  // up accounts) or presents a session token. Bad tokens are refused so the client can start over.
  io.use((socket, next) => {
    const auth = socket.handshake.auth as Record<string, unknown>;
    if (Object.keys(auth).length === 0) {
      next();
      return;
    }
    const credentials = credentialsSchema.safeParse(auth);
    if (!credentials.success) {
      next(new Error('INVALID_CREDENTIALS'));
      return;
    }
    const tokenHash = hashToken(credentials.data.token);
    store
      .authenticate(tokenHash)
      .then((user) => {
        if (!user) {
          next(new Error('INVALID_CREDENTIALS'));
          return;
        }
        socket.data.user = user;
        socket.data.tokenHash = tokenHash;
        next();
      })
      .catch((err: unknown) => {
        logger.error({ err }, 'authentication failed');
        next(new Error('SERVER_ERROR'));
      });
  });

  io.on('connection', (socket) => {
    const log = logger.child({ socketId: socket.id, userId: socket.data.user?.id });
    const allowSend = createLimiter(10, 5000);
    const allowAuth = createLimiter(5, 60_000); // register + login attempts per connection
    const allowLookup = createLimiter(30, 60_000);
    const allowCreateGroup = createLimiter(5, 60_000);
    const userAgent = (socket.handshake.headers['user-agent'] ?? '').slice(0, 255);
    log.debug('client connected');

    // Socket.IO ignores the promise returned by a handler, so surface failures ourselves.
    const run = (task: () => Promise<void>): void => {
      task().catch((err: unknown) => log.error({ err }, 'socket handler failed'));
    };

    const { user } = socket.data;
    if (user) {
      run(async () => {
        // One live session per user: a newer connection replaces any older one.
        for (const other of await io.in(userRoom(user.id)).fetchSockets()) {
          other.emit('session:replaced');
          other.disconnect(true);
        }
        await socket.join([userRoom(user.id), GENERAL_ROOM]);
        socket.emit('session:ready', user);
      });
    }

    socket.on('user:register', (payload, ack) => {
      run(async () => {
        if (socket.data.user) {
          ack({ ok: false, error: 'You are already signed in' });
          return;
        }
        if (!allowAuth()) {
          ack({ ok: false, error: 'Too many attempts, wait a minute' });
          return;
        }
        const parsed = registerPayloadSchema.safeParse(payload);
        if (!parsed.success) {
          ack({
            ok: false,
            error: parsed.error.issues[0]?.message ?? 'Invalid username or password',
          });
          return;
        }

        const created = await store.createUser({
          username: parsed.data.username,
          passwordHash: await hashPassword(parsed.data.password),
        });
        const credentials = await issueSession(created, userAgent, socket.handshake.address);
        log.info({ userId: created.id }, 'account created');
        ack({ ok: true, user: created, credentials });
      });
    });

    socket.on('user:login', (payload, ack) => {
      run(async () => {
        if (socket.data.user) {
          ack({ ok: false, error: 'You are already signed in' });
          return;
        }
        if (!allowAuth()) {
          ack({ ok: false, error: 'Too many attempts, wait a minute' });
          return;
        }
        const parsed = loginPayloadSchema.safeParse(payload);
        if (!parsed.success) {
          ack({ ok: false, error: 'Choose an account and enter its password' });
          return;
        }
        const { userId, password } = parsed.data;
        if (isLockedOut(userId)) {
          ack({ ok: false, error: 'Too many failed attempts. Try again in a few minutes.' });
          return;
        }

        const storedHash = await store.getPasswordHash(userId);
        // Always do the expensive hashing, so an unknown account is not faster to reject.
        const valid = await verifyPassword(password, storedHash ?? (await dummyHash()));
        const found = valid && storedHash ? await store.getUser(userId) : null;
        if (!found) {
          if (storedHash) recordFailedLogin(userId);
          ack({ ok: false, error: 'Incorrect password' });
          return;
        }

        failedLogins.delete(userId);
        const credentials = await issueSession(found, userAgent, socket.handshake.address);
        log.info({ userId }, 'logged in');
        ack({ ok: true, user: found, credentials });
      });
    });

    // Works without being signed in: the login screen needs it to list accounts to pick from.
    socket.on('accounts:lookup', (payload, ack) => {
      run(async () => {
        if (!allowLookup()) {
          ack({ ok: false, error: 'Slow down a little' });
          return;
        }
        const parsed = lookupPayloadSchema.safeParse(payload);
        if (!parsed.success) {
          ack({ ok: false, error: 'Type part of a name' });
          return;
        }
        ack({ ok: true, users: await store.searchUsers(parsed.data.query, null, LIMITS.lookup) });
      });
    });

    socket.on('session:logout', (ack) => {
      run(async () => {
        const { tokenHash } = socket.data;
        if (!tokenHash) {
          ack({ ok: false, error: 'Not signed in' });
          return;
        }
        await store.deleteSession(tokenHash);
        ack({ ok: true });
        socket.disconnect(true);
      });
    });

    socket.on('users:search', (payload, ack) => {
      run(async () => {
        const me = socket.data.user;
        const parsed = searchPayloadSchema.safeParse(payload);
        if (!me || !parsed.success) {
          ack({ ok: false, error: me ? 'Invalid search' : 'Not signed in' });
          return;
        }
        ack({ ok: true, users: await store.searchUsers(parsed.data.query, me.id, LIMITS.search) });
      });
    });

    socket.on('conversations:list', (ack) => {
      run(async () => {
        const me = socket.data.user;
        if (!me) {
          ack({ ok: false, error: 'Not signed in' });
          return;
        }
        ack({ ok: true, conversations: await store.conversations(me.id, LIMITS.conversations) });
      });
    });

    socket.on('groups:list', (ack) => {
      run(async () => {
        const me = socket.data.user;
        if (!me) {
          ack({ ok: false, error: 'Not signed in' });
          return;
        }
        ack({ ok: true, groups: await store.groups(me.id, LIMITS.groups) });
      });
    });

    socket.on('groups:create', (payload, ack) => {
      run(async () => {
        const me = socket.data.user;
        if (!me) {
          ack({ ok: false, error: 'Not signed in' });
          return;
        }
        const parsed = createGroupPayloadSchema.safeParse(payload);
        if (!parsed.success) {
          ack({ ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid group' });
          return;
        }
        if (!allowCreateGroup()) {
          ack({ ok: false, error: 'You are creating groups too fast' });
          return;
        }

        // Every member must be an existing account. Duplicates and yourself are ignored.
        const memberIds = [...new Set(parsed.data.memberIds)].filter((id) => id !== me.id);
        if (memberIds.length === 0) {
          ack({ ok: false, error: 'Pick at least one other person' });
          return;
        }
        const members: UserSummary[] = [];
        for (const id of memberIds) {
          const member = await store.getUser(id);
          if (!member) {
            ack({ ok: false, error: 'One of the selected users no longer exists' });
            return;
          }
          members.push(member);
        }

        const name =
          parsed.data.name ||
          [me, ...members]
            .map((u) => u.username)
            .join(', ')
            .slice(0, LIMITS.groupName);

        const group = await store.createGroup({ creatorId: me.id, name, memberIds });
        log.info({ groupId: group.id, members: group.members.length }, 'group created');

        // The creator gets the group from the ack; everyone else is told it exists.
        io.to(memberIds.map(userRoom)).emit('group:new', group);
        ack({ ok: true, group });
      });
    });

    socket.on('history:get', (payload, ack) => {
      run(async () => {
        const me = socket.data.user;
        const parsed = historyPayloadSchema.safeParse(payload);
        if (!me || !parsed.success) {
          ack({ ok: false, error: me ? 'Invalid request' : 'Not signed in' });
          return;
        }
        const { peerId, groupId } = parsed.data;
        if (groupId !== undefined) {
          if (peerId !== null) {
            ack({ ok: false, error: 'Invalid request' });
            return;
          }
          if (!(await store.groupMemberIds(groupId)).includes(me.id)) {
            ack({ ok: false, error: 'You are not in this group' });
            return;
          }
        }
        ack({
          ok: true,
          messages: await store.history(me.id, peerId, LIMITS.history, groupId ?? null),
        });
      });
    });

    socket.on('message:send', (payload, ack) => {
      run(async () => {
        const me = socket.data.user;
        if (!me) {
          ack({ ok: false, error: 'Not signed in' });
          return;
        }
        const parsed = sendPayloadSchema.safeParse(payload);
        if (!parsed.success) {
          ack({ ok: false, error: 'Message must be 1-2000 characters' });
          return;
        }
        const { peerId, groupId, body } = parsed.data;

        // Group chats: only members may write, and only members receive the message.
        let groupMemberIds: string[] = [];
        if (groupId !== undefined) {
          if (peerId !== null) {
            ack({ ok: false, error: 'Invalid request' });
            return;
          }
          groupMemberIds = await store.groupMemberIds(groupId);
          if (!groupMemberIds.includes(me.id)) {
            ack({ ok: false, error: 'You are not in this group' });
            return;
          }
        }

        if (peerId === me.id) {
          ack({ ok: false, error: 'You cannot message yourself' });
          return;
        }
        if (peerId !== null && !(await store.getUser(peerId))) {
          ack({ ok: false, error: 'User not found' });
          return;
        }
        if (!allowSend()) {
          ack({ ok: false, error: 'You are sending messages too fast' });
          return;
        }

        const message = await store.addMessage({
          senderId: me.id,
          recipientId: peerId,
          groupId: groupId ?? null,
          body,
        });
        if (groupId !== undefined) io.to(groupMemberIds.map(userRoom)).emit('message:new', message);
        else if (peerId === null) io.to(GENERAL_ROOM).emit('message:new', message);
        else io.to([userRoom(peerId), userRoom(me.id)]).emit('message:new', message);
        ack({ ok: true, message });
      });
    });

    socket.on('disconnect', (reason) => {
      log.debug({ reason }, 'client disconnected');
    });
  });
}
