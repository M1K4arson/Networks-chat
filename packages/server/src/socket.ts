import { createHash, randomBytes } from 'node:crypto';
import type { Server } from 'socket.io';
import {
  credentialsSchema,
  historyPayloadSchema,
  LIMITS,
  registerPayloadSchema,
  searchPayloadSchema,
  sendPayloadSchema,
  type ClientToServerEvents,
  type ServerToClientEvents,
  type UserSummary,
} from '@chat/shared';
import type { Logger } from './logger';
import type { MessageStore } from './store';

export interface SocketData {
  /** Set only on connections that presented valid device credentials. */
  user?: UserSummary;
  deviceId?: string;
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
  // Handshake: a client either connects anonymously (only allowed to register) or proves
  // which device it is. Wrong credentials are refused so the client can start over.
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
    const { deviceId, token } = credentials.data;
    store
      .authenticate(deviceId, hashToken(token))
      .then((user) => {
        if (!user) {
          next(new Error('INVALID_CREDENTIALS'));
          return;
        }
        socket.data.user = user;
        socket.data.deviceId = deviceId;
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
    const allowRegister = createLimiter(5, 60_000);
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
          ack({ ok: false, error: 'This device is already registered' });
          return;
        }
        if (!allowRegister()) {
          ack({ ok: false, error: 'Too many attempts, wait a minute' });
          return;
        }
        const parsed = registerPayloadSchema.safeParse(payload);
        if (!parsed.success) {
          ack({ ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid username' });
          return;
        }

        const token = randomBytes(32).toString('hex');
        const { user: created, deviceId } = await store.registerDevice({
          username: parsed.data.username,
          tokenHash: hashToken(token),
          userAgent: (socket.handshake.headers['user-agent'] ?? '').slice(0, 255),
          ip: socket.handshake.address,
        });
        log.info({ userId: created.id, deviceId }, 'device registered');
        ack({ ok: true, user: created, credentials: { deviceId, token } });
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

    socket.on('history:get', (payload, ack) => {
      run(async () => {
        const me = socket.data.user;
        const parsed = historyPayloadSchema.safeParse(payload);
        if (!me || !parsed.success) {
          ack({ ok: false, error: me ? 'Invalid request' : 'Not signed in' });
          return;
        }
        ack({ ok: true, messages: await store.history(me.id, parsed.data.peerId, LIMITS.history) });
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
        const { peerId, body } = parsed.data;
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

        const message = await store.addMessage({ senderId: me.id, recipientId: peerId, body });
        if (peerId === null) io.to(GENERAL_ROOM).emit('message:new', message);
        else io.to([userRoom(peerId), userRoom(me.id)]).emit('message:new', message);
        ack({ ok: true, message });
      });
    });

    socket.on('disconnect', (reason) => {
      log.debug({ reason }, 'client disconnected');
      const { deviceId } = socket.data;
      if (deviceId) run(() => store.touchDevice(deviceId));
    });
  });
}
