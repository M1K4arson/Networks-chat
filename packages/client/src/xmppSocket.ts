/**
 * XMPP over WebSocket, shaped like the Socket.IO client so useChat works unchanged with either.
 * Talks to packages/server/src/xmpp.ts.
 */
import { tagFor, type ChatMessage, type Credentials, type UserSummary } from '@chat/shared';
import type { ChatSocket } from './socket';

const DOMAIN = 'chat.local';
const GROUP_JID = `general@conference.${DOMAIN}`;

type Callback = (res: unknown) => void;

const escape = (text: string): string =>
  text
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const children = (el: Element, name: string): Element[] =>
  Array.from(el.childNodes).filter(
    (n): n is Element => n.nodeType === 1 && (n as Element).localName === name,
  );
const child = (el: Element | undefined, name: string): Element | undefined =>
  el && children(el, name)[0];
const textOf = (el: Element, name: string): string => child(el, name)?.textContent ?? '';
const attr = (el: Element, name: string): string => el.getAttribute(name) ?? '';

const toUser = (id: string, username: string): UserSummary => ({ id, username, tag: tagFor(id) });
const userFromItem = (item: Element): UserSummary =>
  toUser(attr(item, 'jid').split('@')[0] ?? '', attr(item, 'nick'));

function toMessage(el: Element): ChatMessage {
  const group = attr(el, 'type') === 'groupchat';
  const from = attr(el, 'from');
  const senderId = (group ? from.split('/')[1] : from.split('@')[0]) ?? '';
  const delay = child(el, 'delay');
  return {
    id: attr(el, 'id'),
    sender: toUser(senderId, textOf(el, 'nick')),
    recipientId: group ? null : (attr(el, 'to').split('@')[0] ?? ''),
    body: textOf(el, 'body'),
    createdAt: delay ? attr(delay, 'stamp') : new Date().toISOString(),
  };
}

export function createXmppSocket(credentials: Credentials | null): ChatSocket {
  const listeners = new Map<string, (arg?: unknown) => void>();
  const pending = new Map<string, (stanza: Element) => void>();
  let ws: WebSocket | null = null;
  let timers: number[] = [];
  let wanted = false;
  let counter = 0;
  let lastHeard = 0;

  const fire = (event: string, arg?: unknown): void => listeners.get(event)?.(arg);
  const send = (xml: string): void => {
    if (ws?.readyState === WebSocket.OPEN) ws.send(xml);
  };

  const iq = (type: 'get' | 'set', payload: string, done: (reply: Element) => void): void => {
    const id = `c${++counter}`;
    pending.set(id, done);
    send(`<iq xmlns="jabber:client" type="${type}" id="${id}">${payload}</iq>`);
  };

  // Forget the current connection at once: a dead phone link can take minutes to close by itself.
  const drop = (): void => {
    if (!ws) return;
    ws.onmessage = ws.onclose = null;
    ws.close();
    ws = null;
    timers.forEach(clearTimeout);
    timers = [];
    pending.clear();
    api.connected = false;
    fire('disconnect');
  };

  const retry = (): void => {
    drop();
    if (wanted) timers.push(window.setTimeout(connect, 1000));
  };

  const ready = (): void => {
    api.connected = true;
    lastHeard = Date.now();
    timers.push(
      window.setInterval(() => {
        if (Date.now() - lastHeard > 9000) return retry();
        iq('get', '<ping xmlns="urn:xmpp:ping"/>', () => {});
      }, 3000),
    );
    fire('connect');
  };

  function connect(): void {
    drop();
    wanted = true;
    let signedIn = false;
    const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
    const socket = new WebSocket(`${scheme}://${location.host}/xmpp`, 'xmpp');
    ws = socket;
    const open = (): void =>
      send(`<open xmlns="urn:ietf:params:xml:ns:xmpp-framing" to="${DOMAIN}" version="1.0"/>`);

    socket.onopen = open;
    socket.onclose = retry;
    socket.onmessage = (event: MessageEvent<string>) => {
      lastHeard = Date.now();
      const el = new DOMParser().parseFromString(event.data, 'application/xml').documentElement;
      const id = attr(el, 'id');

      switch (el.localName) {
        case 'features':
          if (child(el, 'bind')) {
            iq('set', '<bind xmlns="urn:ietf:params:xml:ns:xmpp-bind"/>', (reply) => {
              const bound = child(reply, 'bind');
              const userId = bound ? textOf(bound, 'jid').split('@')[0] : '';
              ready();
              fire('session:ready', toUser(userId ?? '', textOf(reply, 'nick')));
            });
          } else if (!api.auth.deviceId) {
            ready(); // no key yet: useChat shows the register screen
          } else if (!signedIn) {
            const plain = btoa(`\0${api.auth.deviceId}\0${api.auth.token}`);
            send(
              `<auth xmlns="urn:ietf:params:xml:ns:xmpp-sasl" mechanism="PLAIN">${plain}</auth>`,
            );
          }
          break;
        case 'success':
          signedIn = true;
          open(); // XMPP restarts the stream after login
          break;
        case 'failure':
          wanted = false;
          fire('connect_error', new Error('INVALID_CREDENTIALS'));
          break;
        case 'message': {
          if (attr(el, 'type') !== 'error') return fire('message:new', toMessage(el));
          pending.get(id)?.(el);
          pending.delete(id);
          break;
        }
        case 'iq': {
          const done = pending.get(id);
          pending.delete(id);
          done?.(el);
          break;
        }
      }
    };
  }

  // Phones report airplane mode through these events, long before the socket itself notices.
  window.addEventListener('offline', () => wanted && drop());
  window.addEventListener('online', () => wanted && connect());

  const failed = (reply: Element): { ok: false; error: string } | null => {
    if (attr(reply, 'type') !== 'error') return null;
    const error = child(reply, 'error');
    return { ok: false, error: (error && textOf(error, 'text')) || 'Request failed' };
  };

  /** Turns the app's Socket.IO style events into XMPP stanzas. */
  function emit(event: string, ...args: unknown[]): void {
    const done = args[args.length - 1] as Callback;
    const payload = args[0] as {
      peerId: string | null;
      body: string;
      query: string;
      username: string;
    };
    const request = (type: 'get' | 'set', xml: string, read: (reply: Element) => object): void =>
      iq(type, xml, (reply) => done(failed(reply) ?? { ok: true, ...read(reply) }));
    const items = (reply: Element): Element[] => {
      const query = child(reply, 'query');
      return query ? children(query, 'item') : [];
    };

    if (event === 'message:send') {
      const id = `c${++counter}`;
      const to = payload.peerId === null ? GROUP_JID : `${payload.peerId}@${DOMAIN}`;
      const type = payload.peerId === null ? 'groupchat' : 'chat';
      // Success shows up as the server's echo (message:new); only errors answer with this id.
      pending.set(id, (reply) => done(failed(reply)));
      send(
        `<message xmlns="jabber:client" to="${to}" type="${type}" id="${id}"><body>${escape(payload.body)}</body></message>`,
      );
    } else if (event === 'history:get') {
      request(
        'get',
        `<query xmlns="urn:chat:history" with="${payload.peerId ?? 'general'}"/>`,
        (reply) => {
          const query = child(reply, 'query');
          return { messages: query ? children(query, 'message').map(toMessage) : [] };
        },
      );
    } else if (event === 'conversations:list') {
      request('get', '<query xmlns="urn:chat:conversations"/>', (reply) => ({
        conversations: items(reply).flatMap((item) => {
          const last = child(item, 'message');
          return last ? [{ peer: userFromItem(item), last: toMessage(last) }] : [];
        }),
      }));
    } else if (event === 'users:search') {
      request(
        'get',
        `<query xmlns="jabber:iq:search"><nick>${escape(payload.query)}</nick></query>`,
        (reply) => ({ users: items(reply).map(userFromItem) }),
      );
    } else if (event === 'user:register') {
      request(
        'set',
        `<query xmlns="jabber:iq:register"><username>${escape(payload.username)}</username></query>`,
        (reply) => {
          const query = child(reply, 'query');
          return {
            credentials: {
              deviceId: query ? textOf(query, 'deviceid') : '',
              token: query ? textOf(query, 'token') : '',
            },
          };
        },
      );
    }
  }

  const api = {
    auth: (credentials ?? {}) as Partial<Credentials>,
    connected: false,
    on(event: string, listener: (arg?: unknown) => void) {
      listeners.set(event, listener);
      return api;
    },
    connect() {
      connect();
      return api;
    },
    disconnect() {
      wanted = false;
      drop();
      return api;
    },
    emit,
    emitWithAck: (event: string, payload: unknown) =>
      new Promise((resolve) => emit(event, payload, resolve)),
  };

  // useChat only uses the members above.
  return api as unknown as ChatSocket;
}
