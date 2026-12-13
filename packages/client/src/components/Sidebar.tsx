import { useEffect, useState } from 'react';
import {
  displayName,
  GENERAL,
  LIMITS,
  type DirectConversation,
  type UserSummary,
} from '@chat/shared';
import { usingXmpp } from '../socket';

interface Props {
  me: UserSummary;
  connected: boolean;
  conversations: DirectConversation[];
  unread: Record<string, number>;
  activeKey: string;
  /** Must be a stable function (the hook wraps it in useCallback). */
  onSearch: (query: string) => Promise<UserSummary[]>;
  onOpen: (key: string, peer: UserSummary | null) => void;
}

export function Sidebar({
  me,
  connected,
  conversations,
  unread,
  activeKey,
  onSearch,
  onOpen,
}: Props) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<UserSummary[]>([]);
  const searching = query.trim() !== '';

  // Debounced search: wait for a pause in typing, and ignore answers to outdated queries.
  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed === '') return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void onSearch(trimmed).then((users) => {
        if (!cancelled) setResults(users);
      });
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, onSearch]);

  const open = (key: string, peer: UserSummary | null) => {
    setQuery('');
    onOpen(key, peer);
  };

  return (
    <aside className="sidebar">
      <header>
        <div>
          <h1>Chats</h1>
          <small>{displayName(me)}</small>
          <small>
            {' · '}
            <a href={usingXmpp ? '/' : '/?protocol=xmpp'}>
              {usingXmpp ? 'XMPP' : 'Socket.IO'} (switch)
            </a>
          </small>
        </div>
        <span className={connected ? 'pill ok' : 'pill warn'}>
          {connected ? 'Online' : 'Offline'}
        </span>
      </header>

      <input
        type="search"
        value={query}
        placeholder="Find people by name"
        aria-label="Search users"
        maxLength={LIMITS.username}
        onChange={(e) => setQuery(e.target.value)}
      />

      <ul className="chat-list">
        {searching && results.length === 0 && <li className="empty-row">No users found</li>}
        {searching &&
          results.map((user) => (
            <li key={user.id}>
              <button type="button" className="row" onClick={() => open(user.id, user)}>
                {displayName(user)}
              </button>
            </li>
          ))}

        {!searching && (
          <li>
            <button
              type="button"
              className={activeKey === GENERAL ? 'row active' : 'row'}
              onClick={() => open(GENERAL, null)}
            >
              <span>General</span>
              <small>Everyone</small>
              {(unread[GENERAL] ?? 0) > 0 && <span className="badge">{unread[GENERAL]}</span>}
            </button>
          </li>
        )}
        {!searching &&
          conversations.map(({ peer, last }) => (
            <li key={peer.id}>
              <button
                type="button"
                className={activeKey === peer.id ? 'row active' : 'row'}
                onClick={() => open(peer.id, peer)}
              >
                <span>{displayName(peer)}</span>
                <small>{last.body.slice(0, 24)}</small>
                {(unread[peer.id] ?? 0) > 0 && <span className="badge">{unread[peer.id]}</span>}
              </button>
            </li>
          ))}
      </ul>
    </aside>
  );
}
