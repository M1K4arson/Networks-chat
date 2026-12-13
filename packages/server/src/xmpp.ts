/**
 * Second application-layer protocol: a small subset of XMPP over WebSocket (RFC 7395) on /xmpp.
 * It shares the store with Socket.IO, so users on either protocol can chat with each other.
 * History, conversation list and the message echo are our own simplifications, not full XMPP.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Server as HttpServer } from 'node:http';
import {
  credentialsSchema,
  historyPayloadSchema,
  LIMITS,
  registerPayloadSchema,
  searchPayloadSchema,
  sendPayloadSchema,
  type ChatMessage,
  type UserSummary,
} from '@chat/shared';
import { createElement as xml, parse, type Element } from 'ltx';
import { WebSocketServer, type WebSocket } from 'ws';
import type { Logger } from './logger';
import type { ChatIoServer } from './socket';
import type { MessageStore } from './store';

const DOMAIN = 'chat.local';
const GROUP_JID = `general@conference.${DOMAIN}`;
const NS = {
  framing: 'urn:ietf:params:xml:ns:xmpp-framing',
  sasl: 'urn:ietf:params:xml:ns:xmpp-sasl',
  bind: 'urn:ietf:params:xml:ns:xmpp-bind',
  search: 'jabber:iq:search',
  history: 'urn:chat:history',
  conversations: 'urn:chat:conversations',
  register: 'jabber:iq:register',
  nick: 'http://jabber.org/protocol/nick',
};

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');
const jid = (userId: string): string => `${userId}@${DOMAIN}`;
// XML 1.0 forbids these characters; one of them would make the browser reject the whole stanza.
// eslint-disable-next-line no-control-regex
const clean = (text: string): string => text.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');

function messageStanza(m: ChatMessage): Element {
  const group = m.recipientId === null;
  const stanza = xml('message', {
    xmlns: 'jabber:client',
    id: m.id,
    type: group ? 'groupchat' : 'chat',
    from: group ? `${GROUP_JID}/${m.sender.id}` : jid(m.sender.id),
    to: m.recipientId === null ? GROUP_JID : jid(m.recipientId),
  });
  stanza.c('body').t(clean(m.body));
  stanza.c('nick', { xmlns: 'http://jabber.org/protocol/nick' }).t(clean(m.sender.username));
  stanza.c('delay', { xmlns: 'urn:xmpp:delay', stamp: m.createdAt });
  return stanza;
}

const userItem = (user: UserSummary): Element =>
  xml('item', { jid: jid(user.id), nick: clean(user.username) });

export function attachXmpp(
  httpServer: HttpServer,
  io: ChatIoServer,
  store: MessageStore,
  logger: Logger,
): () => void {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });
  const online = new Map<WebSocket, UserSummary>();

  // TEMPORARY: logs in with the device id + token. Replace with verifyLogin(username, password).
  const checkLogin = async (name: string, secret: string): Promise<UserSummary | null> => {
    const parsed = credentialsSchema.safeParse({ deviceId: name, token: secret });
    if (!parsed.success) return null;
    return store.authenticate(parsed.data.deviceId, sha256(parsed.data.token));
  };

  const deliver = (m: ChatMessage): void => {
    const text = messageStanza(m).toString();
    for (const [ws, user] of online) {
      const mine = m.recipientId === null || [m.recipientId, m.sender.id].includes(user.id);
      if (mine) ws.send(text);
    }
  };

  // Every saved message, from either protocol, also reaches XMPP clients.
  const add = store.addMessage.bind(store);
  store.addMessage = async (input) => {
    const saved = await add(input);
    deliver(saved);
    return saved;
  };

  function handle(ws: WebSocket): void {
    let user: UserSummary | null = null;
    let sent: number[] = [];
    let alive = true;
    const send = (stanza: Element): void => ws.send(stanza.toString());

    // Drop dead phones quickly: no pong within one interval means gone.
    const heartbeat = setInterval(() => {
      if (!alive) return ws.terminate();
      alive = false;
      ws.ping();
    }, 4000);
    ws.on('pong', () => (alive = true));

    const fail = (stanza: Element, reason: string): void => {
      const reply = xml(stanza.getName(), {
        xmlns: 'jabber:client',
        type: 'error',
        id: stanza.attrs.id ?? '',
      });
      reply.c('error', { type: 'modify' }).c('text').t(reason);
      send(reply);
    };

    // Same identity as Socket.IO's user:register, so one saved key works on both protocols.
    let registrations = 0;
    async function onRegister(stanza: Element): Promise<void> {
      const query = stanza.getChild('query');
      const parsed = registerPayloadSchema.safeParse({
        username: query?.getChildText('username') ?? '',
      });
      if (!parsed.success) return fail(stanza, 'Pick a name');
      if (++registrations > 5) return fail(stanza, 'Too many attempts');
      const token = randomBytes(32).toString('hex');
      const { deviceId } = await store.registerDevice({
        username: parsed.data.username,
        tokenHash: sha256(token),
        userAgent: '',
        ip: '',
      });
      const result = xml('iq', {
        xmlns: 'jabber:client',
        type: 'result',
        id: stanza.attrs.id ?? '',
      });
      const reply = result.c('query', { xmlns: NS.register });
      reply.c('deviceid').t(deviceId);
      reply.c('token').t(token);
      send(result);
    }

    async function onMessage(stanza: Element, me: UserSummary): Promise<void> {
      const to = stanza.attrs.to ?? '';
      const parsed = sendPayloadSchema.safeParse({
        peerId: to === GROUP_JID ? null : to.split('@')[0],
        body: stanza.getChildText('body'),
      });
      if (!parsed.success) return fail(stanza, 'Invalid message');
      const { peerId, body } = parsed.data;
      if (peerId === me.id) return fail(stanza, 'You cannot message yourself');
      if (peerId !== null && !(await store.getUser(peerId))) return fail(stanza, 'User not found');
      const now = Date.now();
      sent = sent.filter((t) => now - t < 5000);
      if (sent.length >= 30) return fail(stanza, 'You are sending messages too fast');
      sent.push(now);

      const saved = await store.addMessage({ senderId: me.id, recipientId: peerId, body });
      // Room names match socket.ts.
      io.to(peerId === null ? 'general' : [`user:${peerId}`, `user:${me.id}`]).emit(
        'message:new',
        saved,
      );
    }

    async function onIq(stanza: Element, me: UserSummary): Promise<void> {
      const result = xml('iq', {
        xmlns: 'jabber:client',
        type: 'result',
        id: stanza.attrs.id ?? '',
      });

      if (stanza.getChild('bind')) {
        result
          .c('bind', { xmlns: NS.bind })
          .c('jid')
          .t(`${jid(me.id)}/${randomUUID()}`);
        result.c('nick', { xmlns: NS.nick }).t(clean(me.username));
        online.set(ws, me); // from now on this client receives live messages
        return send(result);
      }

      if (stanza.getChild('ping')) return send(result);

      const query = stanza.getChild('query');
      const ns = query?.attrs.xmlns;
      if (query && ns === NS.history) {
        const withId = query.attrs.with;
        const parsed = historyPayloadSchema.safeParse({
          peerId: withId === 'general' ? null : withId,
        });
        if (!parsed.success) return fail(stanza, 'Invalid request');
        const list = result.c('query', { xmlns: ns });
        for (const m of await store.history(me.id, parsed.data.peerId, LIMITS.history)) {
          list.cnode(messageStanza(m));
        }
        return send(result);
      }
      if (query && ns === NS.search) {
        const parsed = searchPayloadSchema.safeParse({ query: query.getChildText('nick') ?? '' });
        if (!parsed.success) return fail(stanza, 'Invalid search');
        const list = result.c('query', { xmlns: ns });
        for (const u of await store.searchUsers(parsed.data.query, me.id, LIMITS.search)) {
          list.cnode(userItem(u));
        }
        return send(result);
      }
      if (ns === NS.conversations) {
        const list = result.c('query', { xmlns: ns });
        for (const c of await store.conversations(me.id, LIMITS.conversations)) {
          list.cnode(userItem(c.peer)).cnode(messageStanza(c.last));
        }
        return send(result);
      }
      fail(stanza, 'Unsupported request');
    }

    async function onStanza(stanza: Element): Promise<void> {
      const name = stanza.getName();
      if (name === 'open') {
        send(xml('open', { xmlns: NS.framing, from: DOMAIN, id: randomUUID(), version: '1.0' }));
        const features = xml('stream:features', {
          'xmlns:stream': 'http://etherx.jabber.org/streams',
        });
        if (user) features.c('bind', { xmlns: NS.bind });
        else features.c('mechanisms', { xmlns: NS.sasl }).c('mechanism').t('PLAIN');
        return send(features);
      }
      if (name === 'close') {
        send(xml('close', { xmlns: NS.framing }));
        return ws.close();
      }
      if (name === 'auth') {
        // SASL PLAIN: base64 of "\0username\0password"
        const [, login = '', secret = ''] = Buffer.from(stanza.text(), 'base64')
          .toString('utf8')
          .split('\0');
        user = await checkLogin(login, secret);
        if (user) return send(xml('success', { xmlns: NS.sasl }));
        const failure = xml('failure', { xmlns: NS.sasl });
        failure.c('not-authorized');
        return send(failure);
      }
      if (!user && name === 'iq' && stanza.getChild('query')?.attrs.xmlns === NS.register) {
        return onRegister(stanza);
      }
      if (!user) return ws.close(1008, 'Not signed in');
      if (name === 'message') return onMessage(stanza, user);
      if (name === 'iq') return onIq(stanza, user);
    }

    // One stanza at a time, so messages keep the order they were sent in.
    let queue = Promise.resolve();
    ws.on('message', (data: Buffer) => {
      queue = queue
        .then(() => onStanza(parse(data.toString('utf8'))))
        .catch((err: unknown) => {
          logger.warn({ err }, 'xmpp stanza failed');
          ws.close(1011, 'Bad stanza');
        });
    });
    ws.on('error', (err) => logger.warn({ err }, 'xmpp socket error'));
    ws.on('close', () => {
      clearInterval(heartbeat);
      online.delete(ws);
    });
  }

  httpServer.on('upgrade', (req, socket, head) => {
    if (req.url?.split('?')[0] !== '/xmpp') return; // /socket.io is handled by Socket.IO
    wss.handleUpgrade(req, socket, head, handle);
  });

  return () => {
    for (const ws of wss.clients) ws.terminate();
  };
}
