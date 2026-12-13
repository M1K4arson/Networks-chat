import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { describe, expect, it } from 'vitest';
import { MemoryStore, PgStore, type MessageStore } from './store';

const factories: [string, () => Promise<MessageStore>][] = [
  ['MemoryStore', () => Promise.resolve(new MemoryStore())],
  [
    'PgStore (PGlite)',
    () => {
      const db = new PGlite();
      return Promise.resolve(
        new PgStore({
          query: <R>(text: string, params?: unknown[]) => db.query<R>(text, params),
          end: () => db.close(),
        }),
      );
    },
  ],
];

const device = (username: string) => ({
  username,
  tokenHash: `hash-${username}`,
  userAgent: 'test',
  ip: '127.0.0.1',
});

describe.each(factories)('%s', (_name, create) => {
  const setup = async () => {
    const store = await create();
    await store.init();
    return store;
  };

  it('registers devices and authenticates them by token hash', async () => {
    const store = await setup();
    const { user, deviceId } = await store.registerDevice(device('alex'));

    expect(await store.authenticate(deviceId, 'hash-alex')).toEqual(user);
    expect(await store.authenticate(deviceId, 'wrong')).toBeNull();
    expect(await store.authenticate(randomUUID(), 'hash-alex')).toBeNull();
    await store.close();
  });

  it('allows duplicate usernames and finds users by partial, case-insensitive name', async () => {
    const store = await setup();
    const a = await store.registerDevice(device('alex'));
    const b = await store.registerDevice(device('alex'));
    const c = await store.registerDevice(device('alexa'));
    const z = await store.registerDevice(device('zed'));

    expect(a.user.id).not.toBe(b.user.id);

    const found = await store.searchUsers('ALE', z.user.id, 10);
    expect(found.map((u) => u.id).sort()).toEqual([a.user.id, b.user.id, c.user.id].sort());

    const withoutSelf = await store.searchUsers('alex', a.user.id, 10);
    expect(withoutSelf.map((u) => u.id)).not.toContain(a.user.id);

    expect(await store.searchUsers('%', z.user.id, 10)).toEqual([]);
    await store.close();
  });

  it('keeps General and direct chats separate', async () => {
    const store = await setup();
    const ada = (await store.registerDevice(device('ada'))).user;
    const grace = (await store.registerDevice(device('grace'))).user;
    const linus = (await store.registerDevice(device('linus'))).user;

    await store.addMessage({ senderId: ada.id, recipientId: grace.id, body: 'one' });
    await store.addMessage({ senderId: grace.id, recipientId: ada.id, body: 'two' });
    await store.addMessage({ senderId: ada.id, recipientId: linus.id, body: 'three' });
    await store.addMessage({ senderId: ada.id, recipientId: null, body: 'everyone' });

    const dm = await store.history(ada.id, grace.id, 50);
    expect(dm.map((m) => m.body)).toEqual(['one', 'two']);
    expect(dm[0]?.sender).toEqual(ada);

    const general = await store.history(linus.id, null, 50);
    expect(general.map((m) => m.body)).toEqual(['everyone']);

    const list = await store.conversations(ada.id, 10);
    expect(list.map((c) => [c.peer.id, c.last.body])).toEqual([
      [linus.id, 'three'],
      [grace.id, 'two'],
    ]);
    await store.close();
  });
});
