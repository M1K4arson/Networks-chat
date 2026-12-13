import { createHash, randomBytes } from 'node:crypto';
import { parse, type Element } from 'ltx';
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { ClientToServerEvents, ServerToClientEvents } from '@chat/shared';
import { io, type Socket } from 'socket.io-client';
import { WebSocket } from 'ws';
import { createChatServer, type ChatServer } from './app';
import { loadConfig } from './config';
import { createLogger } from './logger';
import { MemoryStore } from './store';

const store = new MemoryStore();
let server: ChatServer;
let port: number;

beforeAll(async () => {
  const config = loadConfig();
  server = createChatServer({ config, logger: createLogger(config), store });
  port = await server.listen(0);
});
afterAll(() => server.close());

async function connect(username: string) {
  const token = randomBytes(32).toString('hex');
  const { user, deviceId } = await store.registerDevice({
    username,
    tokenHash: createHash('sha256').update(token).digest('hex'),
    userAgent: '',
    ip: '',
  });
  const ws = new WebSocket(`ws://localhost:${port}/xmpp`, 'xmpp');
  const inbox: Element[] = [];
  ws.on('message', (d: Buffer) => inbox.push(parse(d.toString())));
  await new Promise((r) => ws.once('open', r));
  const next = async (name: string): Promise<Element> => {
    for (let i = 0; i < 200; i++) {
      const at = inbox.findIndex((s) => s.getName() === name);
      if (at >= 0) return inbox.splice(at, 1)[0] as Element;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error(`no <${name}>`);
  };
  const open = '<open xmlns="urn:ietf:params:xml:ns:xmpp-framing" to="chat.local" version="1.0"/>';
  ws.send(open);
  await next('features');
  const plain = Buffer.from(`\0${deviceId}\0${token}`).toString('base64');
  ws.send(`<auth xmlns="urn:ietf:params:xml:ns:xmpp-sasl" mechanism="PLAIN">${plain}</auth>`);
  await next('success');
  ws.send(open);
  await next('features');
  ws.send('<iq type="set" id="b"><bind xmlns="urn:ietf:params:xml:ns:xmpp-bind"/></iq>');
  await next('iq');
  return { user, ws, next };
}

test('private message arrives exactly as typed and is in history', async () => {
  const a = await connect('a');
  const b = await connect('b');
  const typed = 'مرحبا "q" <x> & {|} \\n \\t\nsecond line';
  const escaped = typed.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  a.ws.send(`<message to="${b.user.id}@chat.local" type="chat"><body>${escaped}</body></message>`);
  expect((await b.next('message')).getChildText('body')).toBe(typed);

  b.ws.send(`<iq type="get" id="h"><query xmlns="urn:chat:history" with="${a.user.id}"/></iq>`);
  const history = (await b.next('iq')).getChild('query')?.getChildren('message') ?? [];
  expect(history.map((m) => m.getChildText('body'))).toEqual([typed]);
  a.ws.close();
  b.ws.close();
});

test('wrong login is refused', async () => {
  const ws = new WebSocket(`ws://localhost:${port}/xmpp`, 'xmpp');
  await new Promise((r) => ws.once('open', r));
  const reply = new Promise<string>((r) => ws.once('message', (d: Buffer) => r(d.toString())));
  ws.send(`<auth mechanism="PLAIN">${Buffer.from('\0x\0y').toString('base64')}</auth>`);
  expect(await reply).toContain('not-authorized');
  ws.close();
});

test('XMPP and Socket.IO users receive each other', async () => {
  const x = await connect('x');
  const phone: Socket<ServerToClientEvents, ClientToServerEvents> = io(`http://localhost:${port}`, {
    transports: ['websocket'],
  });
  const reg = await phone.emitWithAck('user:register', { username: 's' });
  if (!reg.ok) throw new Error(reg.error);
  phone.disconnect();
  const s: Socket<ServerToClientEvents, ClientToServerEvents> = io(`http://localhost:${port}`, {
    transports: ['websocket'],
    auth: reg.credentials,
  });
  await new Promise((r) => s.once('session:ready', r));

  const got = new Promise<{ body: string }>((r) => s.once('message:new', r));
  x.ws.send(`<message to="${reg.user.id}@chat.local" type="chat"><body>from xmpp</body></message>`);
  expect((await got).body).toBe('from xmpp');
  await x.next('message'); // own echo

  await s.emitWithAck('message:send', { peerId: x.user.id, body: 'from socket' });
  expect((await x.next('message')).getChildText('body')).toBe('from socket');
  s.disconnect();
  x.ws.close();
});
