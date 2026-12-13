import { randomUUID } from 'node:crypto';
import { io as connect, type Socket } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type {
  ChatMessage,
  ClientToServerEvents,
  Credentials,
  ServerToClientEvents,
  UserSummary,
} from '@chat/shared';
import { createChatServer, type ChatServer } from './app';
import { loadConfig } from './config';
import { createLogger } from './logger';
import { MemoryStore } from './store';

type Client = Socket<ServerToClientEvents, ClientToServerEvents>;

interface Member {
  client: Client;
  user: UserSummary;
  credentials: Credentials;
}

describe('chat server', () => {
  let server: ChatServer;
  let port: number;
  let sockets: Client[];

  beforeEach(async () => {
    sockets = [];
    const config = loadConfig({ NODE_ENV: 'test' });
    server = createChatServer({ config, logger: createLogger(config), store: new MemoryStore() });
    port = await server.listen(0);
  });

  afterEach(async () => {
    sockets.forEach((s) => s.disconnect());
    await server.close();
  });

  // forceNew: every call must be its own connection, not a shared one.
  const open = (auth: Record<string, unknown> = {}): Client => {
    const client: Client = connect(`http://127.0.0.1:${port}`, {
      transports: ['websocket'],
      forceNew: true,
      auth,
    });
    sockets.push(client);
    return client;
  };

  /** Connects with credentials and resolves once the server confirms the session. */
  const signIn = (credentials: Credentials): Promise<Member> =>
    new Promise((resolve, reject) => {
      const client = open(credentials);
      client.once('session:ready', (user) => resolve({ client, user, credentials }));
      client.once('connect_error', reject);
    });

  /** What a phone does on first use: register anonymously, then reconnect as that device. */
  const signUp = async (username: string): Promise<Member> => {
    const anonymous = open();
    const res = await anonymous.emitWithAck('user:register', { username });
    anonymous.disconnect();
    if (!res.ok) throw new Error(res.error);
    return signIn(res.credentials);
  };

  const nextMessage = (client: Client) =>
    new Promise<ChatMessage>((resolve) => client.once('message:new', resolve));

  it('reports health', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: 'ok' });
  });

  it('gives every device its own id, even for the same username', async () => {
    const first = await signUp('alex');
    const second = await signUp('alex');

    expect(first.user.id).not.toBe(second.user.id);
    expect(first.credentials.deviceId).not.toBe(second.credentials.deviceId);

    const found = await first.client.emitWithAck('users:search', { query: 'ALE' });
    expect(found.ok && found.users).toEqual([second.user]); // finds the other alex, not itself
  });

  it('delivers General messages to every signed-in user', async () => {
    const ada = await signUp('ada');
    const grace = await signUp('grace');

    const received = nextMessage(grace.client);
    const ack = await ada.client.emitWithAck('message:send', { peerId: null, body: 'hello all' });

    expect(ack.ok).toBe(true);
    expect(await received).toMatchObject({
      body: 'hello all',
      recipientId: null,
      sender: { id: ada.user.id },
    });
  });

  it('delivers direct messages only to the two people involved', async () => {
    const ada = await signUp('ada');
    const grace = await signUp('grace');
    const linus = await signUp('linus');

    let leaked = false;
    linus.client.on('message:new', () => (leaked = true));

    const received = nextMessage(grace.client);
    await ada.client.emitWithAck('message:send', { peerId: grace.user.id, body: 'psst' });

    expect((await received).body).toBe('psst');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(leaked).toBe(false);
  });

  it('returns history and the list of direct conversations', async () => {
    const ada = await signUp('ada');
    const grace = await signUp('grace');
    const linus = await signUp('linus');

    await ada.client.emitWithAck('message:send', { peerId: grace.user.id, body: 'one' });
    await grace.client.emitWithAck('message:send', { peerId: ada.user.id, body: 'two' });
    await ada.client.emitWithAck('message:send', { peerId: linus.user.id, body: 'three' });
    await ada.client.emitWithAck('message:send', { peerId: null, body: 'general' });

    const dm = await ada.client.emitWithAck('history:get', { peerId: grace.user.id });
    expect(dm.ok && dm.messages.map((m) => m.body)).toEqual(['one', 'two']);

    const general = await linus.client.emitWithAck('history:get', { peerId: null });
    expect(general.ok && general.messages.map((m) => m.body)).toEqual(['general']);

    const list = await ada.client.emitWithAck('conversations:list');
    expect(list.ok && list.conversations.map((c) => [c.peer.id, c.last.body])).toEqual([
      [linus.user.id, 'three'],
      [grace.user.id, 'two'],
    ]);
  });

  it('lets a device resume and closes the older session of the same user', async () => {
    const first = await signUp('ada');
    const replaced = new Promise<void>((resolve) => first.client.once('session:replaced', resolve));

    const second = await signIn(first.credentials);

    await replaced;
    expect(second.user.id).toBe(first.user.id);
  });

  it('rejects unknown devices', async () => {
    const stranger = open({ deviceId: randomUUID(), token: 'a'.repeat(64) });
    const error = await new Promise<Error>((resolve) => stranger.once('connect_error', resolve));
    expect(error.message).toBe('INVALID_CREDENTIALS');
  });

  it('does not let anonymous clients do anything but register', async () => {
    const anonymous = open();
    const res = await anonymous.emitWithAck('message:send', { peerId: null, body: 'hi' });
    expect(res).toEqual({ ok: false, error: 'Not signed in' });
  });

  it('refuses messages to yourself or to users that do not exist', async () => {
    const ada = await signUp('ada');

    const self = await ada.client.emitWithAck('message:send', { peerId: ada.user.id, body: 'me' });
    expect(self).toEqual({ ok: false, error: 'You cannot message yourself' });

    const ghost = await ada.client.emitWithAck('message:send', { peerId: randomUUID(), body: 'x' });
    expect(ghost).toEqual({ ok: false, error: 'User not found' });
  });
});
