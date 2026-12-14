import { useCallback, useEffect, useReducer, useRef } from 'react';
import {
  GENERAL,
  groupIdFromKey,
  groupKey,
  type ChatMessage,
  type Credentials,
  type DirectConversation,
  type GroupSummary,
  type UserSummary,
} from '@chat/shared';
import {
  clearCredentials,
  createSocket,
  loadCredentials,
  saveCredentials,
  type ChatSocket,
} from './socket';

export type Status = 'connecting' | 'auth' | 'ready' | 'replaced';

interface State {
  status: Status;
  connected: boolean;
  me: UserSummary | null;
  error: string | null;
  /** GENERAL, the id of the user we are chatting with, or `group:<id>` for a group chat. */
  activeKey: string;
  activePeer: UserSummary | null;
  messages: Record<string, ChatMessage[]>;
  conversations: Record<string, DirectConversation>;
  /** User-created group chats, by group id. */
  groups: Record<string, GroupSummary>;
  unread: Record<string, number>;
}

type Action =
  | { type: 'connected'; connected: boolean }
  | { type: 'status'; status: Status }
  | { type: 'ready'; me: UserSummary }
  | { type: 'error'; error: string | null }
  | { type: 'conversations'; list: DirectConversation[] }
  | { type: 'groups'; list: GroupSummary[] }
  | { type: 'group'; group: GroupSummary }
  | { type: 'history'; key: string; messages: ChatMessage[] }
  | { type: 'message'; message: ChatMessage }
  | { type: 'open'; key: string; peer: UserSummary | null }
  | { type: 'reset' };

const initialState: State = {
  status: 'connecting',
  connected: false,
  me: null,
  error: null,
  activeKey: GENERAL,
  activePeer: null,
  messages: {},
  conversations: {},
  groups: {},
  unread: {},
};

function reducer(state: State, action: Action): State {
  switch (action.type) {
    case 'reset':
      return initialState;
    case 'connected':
      return { ...state, connected: action.connected };
    case 'status':
      return { ...state, status: action.status };
    case 'ready':
      return { ...state, status: 'ready', me: action.me, error: null };
    case 'error':
      return { ...state, error: action.error };
    case 'conversations':
      return {
        ...state,
        conversations: Object.fromEntries(action.list.map((c) => [c.peer.id, c])),
      };
    case 'groups':
      return { ...state, groups: Object.fromEntries(action.list.map((g) => [g.id, g])) };
    case 'group':
      return { ...state, groups: { ...state.groups, [action.group.id]: action.group } };
    case 'history':
      return { ...state, messages: { ...state.messages, [action.key]: action.messages } };
    case 'open':
      return {
        ...state,
        activeKey: action.key,
        activePeer: action.peer,
        unread: { ...state.unread, [action.key]: 0 },
        error: null,
      };
    case 'message': {
      const { message } = action;
      const { me } = state;
      if (!me) return state;

      const mine = message.sender.id === me.id;
      // Which chat does this belong to? A group, General, or the other person of a direct chat.
      const key = message.groupId
        ? groupKey(message.groupId)
        : message.recipientId === null
          ? GENERAL
          : mine
            ? message.recipientId
            : message.sender.id;
      const existing = state.messages[key] ?? [];
      if (existing.some((m) => m.id === message.id)) return state; // already have it (ack + broadcast)

      const isDirect = !message.groupId && message.recipientId !== null;
      const peer = isDirect
        ? mine
          ? (state.conversations[key]?.peer ??
            (state.activePeer?.id === key ? state.activePeer : null))
          : message.sender
        : null;
      const group = message.groupId ? state.groups[message.groupId] : undefined;

      return {
        ...state,
        messages: { ...state.messages, [key]: [...existing, message] },
        conversations:
          isDirect && peer
            ? { ...state.conversations, [key]: { peer, last: message } }
            : state.conversations,
        groups:
          group && message.groupId
            ? { ...state.groups, [message.groupId]: { ...group, last: message } }
            : state.groups,
        unread:
          key !== state.activeKey && !mine
            ? { ...state.unread, [key]: (state.unread[key] ?? 0) + 1 }
            : state.unread,
      };
    }
  }
}

export function useChat() {
  const [state, dispatch] = useReducer(reducer, initialState);
  const socketRef = useRef<ChatSocket | null>(null);
  const hasCredentialsRef = useRef(false);
  // Mirrors state.activeKey so socket callbacks always see the current chat.
  const activeKeyRef = useRef(GENERAL);

  useEffect(() => {
    activeKeyRef.current = state.activeKey;
  }, [state.activeKey]);

  const fetchHistory = useCallback((key: string) => {
    const groupId = groupIdFromKey(key);
    const target = groupId ? { peerId: null, groupId } : { peerId: key === GENERAL ? null : key };
    socketRef.current?.emit('history:get', target, (res) => {
      if (res.ok) dispatch({ type: 'history', key, messages: res.messages });
      else dispatch({ type: 'error', error: res.error });
    });
  }, []);

  useEffect(() => {
    const credentials = loadCredentials();
    hasCredentialsRef.current = credentials !== null;
    const socket = createSocket(credentials);
    socketRef.current = socket;

    socket.on('connect', () => {
      dispatch({ type: 'connected', connected: true });
      // Anonymous connection: the only thing left to do is log in or create an account.
      if (!hasCredentialsRef.current) dispatch({ type: 'status', status: 'auth' });
    });
    socket.on('disconnect', () => dispatch({ type: 'connected', connected: false }));
    socket.on('connect_error', (err) => {
      if (err.message === 'INVALID_CREDENTIALS') {
        // The server does not know this device (database reset, stale storage): start over.
        clearCredentials();
        hasCredentialsRef.current = false;
        socket.auth = {};
        socket.connect();
      } else {
        dispatch({ type: 'error', error: 'Cannot reach the server' });
      }
    });
    socket.on('session:ready', (me) => {
      dispatch({ type: 'ready', me });
      socket.emit('conversations:list', (res) => {
        if (res.ok) dispatch({ type: 'conversations', list: res.conversations });
      });
      socket.emit('groups:list', (res) => {
        if (res.ok) dispatch({ type: 'groups', list: res.groups });
      });
      fetchHistory(activeKeyRef.current); // also refreshes after a reconnect
    });
    socket.on('session:replaced', () => dispatch({ type: 'status', status: 'replaced' }));
    socket.on('message:new', (message) => dispatch({ type: 'message', message }));
    socket.on('group:new', (group) => dispatch({ type: 'group', group }));

    socket.connect();
    return () => {
      socket.disconnect();
      socketRef.current = null;
    };
  }, [fetchHistory]);

  /** Stores a new session and reconnects as that account. */
  const startSession = useCallback((credentials: Credentials) => {
    const socket = socketRef.current;
    if (!socket) return;
    saveCredentials(credentials);
    hasCredentialsRef.current = true;
    socket.auth = credentials;
    dispatch({ type: 'status', status: 'connecting' });
    socket.disconnect().connect(); // reconnect, this time with the session token
  }, []);

  /** Each of these resolves with an error message, or null on success. */
  const register = useCallback(
    async (username: string, password: string): Promise<string | null> => {
      const socket = socketRef.current;
      if (!socket) return 'Not connected';
      const res = await socket.emitWithAck('user:register', { username, password });
      if (!res.ok) return res.error;
      startSession(res.credentials);
      return null;
    },
    [startSession],
  );

  const login = useCallback(
    async (userId: string, password: string): Promise<string | null> => {
      const socket = socketRef.current;
      if (!socket) return 'Not connected';
      const res = await socket.emitWithAck('user:login', { userId, password });
      if (!res.ok) return res.error;
      startSession(res.credentials);
      return null;
    },
    [startSession],
  );

  /** Accounts matching a name, for the login screen. */
  const lookup = useCallback(async (query: string): Promise<UserSummary[]> => {
    const socket = socketRef.current;
    if (!socket) return [];
    const res = await socket.emitWithAck('accounts:lookup', { query });
    return res.ok ? res.users : [];
  }, []);

  const logout = useCallback(() => {
    const socket = socketRef.current;
    if (!socket) return;
    socket.emit('session:logout', () => {
      clearCredentials();
      hasCredentialsRef.current = false;
      socket.auth = {};
      dispatch({ type: 'reset' });
      socket.disconnect().connect(); // back to an anonymous connection
    });
  }, []);

  const open = useCallback(
    (key: string, peer: UserSummary | null = null) => {
      dispatch({ type: 'open', key, peer });
      fetchHistory(key);
    },
    [fetchHistory],
  );

  const search = useCallback(async (query: string): Promise<UserSummary[]> => {
    const socket = socketRef.current;
    if (!socket) return [];
    const res = await socket.emitWithAck('users:search', { query });
    return res.ok ? res.users : [];
  }, []);

  /** Creates a group with the picked people and opens it. Resolves with an error message, or null. */
  const createGroup = useCallback(
    async (name: string, memberIds: string[]): Promise<string | null> => {
      const socket = socketRef.current;
      if (!socket) return 'Not connected';
      const res = await socket.emitWithAck('groups:create', { name, memberIds });
      if (!res.ok) return res.error;
      dispatch({ type: 'group', group: res.group });
      dispatch({ type: 'open', key: groupKey(res.group.id), peer: null });
      return null;
    },
    [],
  );

  const send = useCallback((body: string) => {
    const key = activeKeyRef.current;
    const groupId = groupIdFromKey(key);
    const target = groupId ? { peerId: null, groupId } : { peerId: key === GENERAL ? null : key };
    socketRef.current?.emit('message:send', { ...target, body }, (res) => {
      if (res.ok) dispatch({ type: 'message', message: res.message });
      else dispatch({ type: 'error', error: res.error });
    });
  }, []);

  /** Another tab or device took over this account; connect again and take it back. */
  const takeOver = useCallback(() => {
    dispatch({ type: 'status', status: 'connecting' });
    socketRef.current?.connect();
  }, []);

  return { ...state, register, login, lookup, logout, open, search, createGroup, send, takeOver };
}
