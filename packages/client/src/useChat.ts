import { useCallback, useEffect, useReducer, useRef } from 'react';
import { GENERAL, type ChatMessage, type DirectConversation, type UserSummary } from '@chat/shared';
import {
  clearCredentials,
  createSocket,
  loadCredentials,
  saveCredentials,
  type ChatSocket,
} from './socket';

export type Status = 'connecting' | 'register' | 'ready' | 'replaced';

interface State {
  status: Status;
  connected: boolean;
  me: UserSummary | null;
  error: string | null;
  /** GENERAL or the id of the user we are chatting with. */
  activeKey: string;
  activePeer: UserSummary | null;
  messages: Record<string, ChatMessage[]>;
  conversations: Record<string, DirectConversation>;
  unread: Record<string, number>;
}

type Action =
  | { type: 'connected'; connected: boolean }
  | { type: 'status'; status: Status }
  | { type: 'ready'; me: UserSummary }
  | { type: 'error'; error: string | null }
  | { type: 'conversations'; list: DirectConversation[] }
  | { type: 'history'; key: string; messages: ChatMessage[] }
  | { type: 'message'; message: ChatMessage }
  | { type: 'open'; key: string; peer: UserSummary | null };

const initialState: State = {
  status: 'connecting',
  connected: false,
  me: null,
  error: null,
  activeKey: GENERAL,
  activePeer: null,
  messages: {},
  conversations: {},
  unread: {},
};

function reducer(state: State, action: Action): State {
  switch (action.type) {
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
      // Which chat does this belong to? General, or the other person of a direct chat.
      const key =
        message.recipientId === null ? GENERAL : mine ? message.recipientId : message.sender.id;
      const existing = state.messages[key] ?? [];
      if (existing.some((m) => m.id === message.id)) return state; // already have it (ack + broadcast)

      const peer = mine
        ? (state.conversations[key]?.peer ??
          (state.activePeer?.id === key ? state.activePeer : null))
        : message.sender;

      return {
        ...state,
        messages: { ...state.messages, [key]: [...existing, message] },
        conversations:
          key !== GENERAL && peer
            ? { ...state.conversations, [key]: { peer, last: message } }
            : state.conversations,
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
    socketRef.current?.emit('history:get', { peerId: key === GENERAL ? null : key }, (res) => {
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
      // Anonymous connection: the only thing left to do is pick a username.
      if (!hasCredentialsRef.current) dispatch({ type: 'status', status: 'register' });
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
      fetchHistory(activeKeyRef.current); // also refreshes after a reconnect
    });
    socket.on('session:replaced', () => dispatch({ type: 'status', status: 'replaced' }));
    socket.on('message:new', (message) => dispatch({ type: 'message', message }));

    socket.connect();
    return () => {
      socket.disconnect();
      socketRef.current = null;
    };
  }, [fetchHistory]);

  /** First use: ask the server for an identity. Resolves with an error message, or null on success. */
  const register = useCallback(async (username: string): Promise<string | null> => {
    const socket = socketRef.current;
    if (!socket) return 'Not connected';
    const res = await socket.emitWithAck('user:register', { username });
    if (!res.ok) return res.error;

    saveCredentials(res.credentials);
    hasCredentialsRef.current = true;
    socket.auth = res.credentials;
    dispatch({ type: 'status', status: 'connecting' });
    socket.disconnect().connect(); // reconnect, this time as that device
    return null;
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

  const send = useCallback((body: string) => {
    const key = activeKeyRef.current;
    socketRef.current?.emit(
      'message:send',
      { peerId: key === GENERAL ? null : key, body },
      (res) => {
        if (res.ok) dispatch({ type: 'message', message: res.message });
        else dispatch({ type: 'error', error: res.error });
      },
    );
  }, []);

  /** Another tab or device took over this account; connect again and take it back. */
  const takeOver = useCallback(() => {
    dispatch({ type: 'status', status: 'connecting' });
    socketRef.current?.connect();
  }, []);

  return { ...state, register, open, search, send, takeOver };
}
