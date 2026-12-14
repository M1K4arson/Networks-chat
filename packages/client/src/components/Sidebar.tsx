import { useEffect, useState } from 'react';
import {
  displayName,
  GENERAL,
  groupKey,
  LIMITS,
  type DirectConversation,
  type GroupSummary,
  type UserSummary,
} from '@chat/shared';

interface Props {
  me: UserSummary;
  connected: boolean;
  conversations: DirectConversation[];
  groups: GroupSummary[];
  unread: Record<string, number>;
  activeKey: string;
  /** Must be a stable function (the hook wraps it in useCallback). */
  onSearch: (query: string) => Promise<UserSummary[]>;
  onOpen: (key: string, peer: UserSummary | null) => void;
  /** Resolves with an error message, or null when the group was created. */
  onCreateGroup: (name: string, memberIds: string[]) => Promise<string | null>;
  onLogout: () => void;
}

export function Sidebar({
  me,
  connected,
  conversations,
  groups,
  unread,
  activeKey,
  onSearch,
  onOpen,
  onCreateGroup,
  onLogout,
}: Props) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<UserSummary[]>([]);
  const [creating, setCreating] = useState(false);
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
        </div>
        <div className="header-actions">
          <span className={connected ? 'pill ok' : 'pill warn'}>
            {connected ? 'Online' : 'Offline'}
          </span>
          <button type="button" className="secondary" onClick={onLogout}>
            Log out
          </button>
        </div>
      </header>

      <div className="search-row">
        <input
          type="search"
          value={query}
          placeholder="Find people by name or ID"
          aria-label="Search users"
          maxLength={LIMITS.userQuery}
          onChange={(e) => setQuery(e.target.value)}
        />
        <button type="button" disabled={!connected} onClick={() => setCreating(true)}>
          New group
        </button>
      </div>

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
          groups.map((group) => {
            const key = groupKey(group.id);
            return (
              <li key={key}>
                <button
                  type="button"
                  className={activeKey === key ? 'row active' : 'row'}
                  onClick={() => open(key, null)}
                >
                  <span>{group.name}</span>
                  <small>
                    {group.last ? group.last.body.slice(0, 24) : `${group.members.length} people`}
                  </small>
                  {(unread[key] ?? 0) > 0 && <span className="badge">{unread[key]}</span>}
                </button>
              </li>
            );
          })}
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

      {creating && (
        <GroupCreator
          onSearch={onSearch}
          onCreate={onCreateGroup}
          onClose={() => setCreating(false)}
        />
      )}
    </aside>
  );
}

interface CreatorProps {
  onSearch: (query: string) => Promise<UserSummary[]>;
  onCreate: (name: string, memberIds: string[]) => Promise<string | null>;
  onClose: () => void;
}

/** The "New group" dialog: name it, search people by username / #tag / user id, pick, create. */
function GroupCreator({ onSearch, onCreate, onClose }: CreatorProps) {
  const [name, setName] = useState('');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<UserSummary[]>([]);
  const [selected, setSelected] = useState<UserSummary[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const searching = query.trim() !== '';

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

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const isSelected = (id: string) => selected.some((u) => u.id === id);

  const toggle = (user: UserSummary) => {
    setSelected((current) => {
      if (current.some((u) => u.id === user.id)) return current.filter((u) => u.id !== user.id);
      return current.length >= LIMITS.groupMembers ? current : [...current, user];
    });
  };

  const submit = async () => {
    if (busy || selected.length === 0) return;
    setBusy(true);
    setError(null);
    const failure = await onCreate(
      name,
      selected.map((u) => u.id),
    );
    setBusy(false);
    if (failure) setError(failure);
    else onClose();
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form
        className="card modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-group-title"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <h2 id="new-group-title">New group chat</h2>

        <label>
          Group name (optional)
          <input
            value={name}
            maxLength={LIMITS.groupName}
            placeholder="e.g. Study group"
            onChange={(e) => setName(e.target.value)}
          />
        </label>

        {selected.length > 0 && (
          <ul className="chips" aria-label="People in the group">
            {selected.map((user) => (
              <li key={user.id} className="chip">
                {displayName(user)}
                <button
                  type="button"
                  className="secondary"
                  aria-label={`Remove ${displayName(user)}`}
                  onClick={() => toggle(user)}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        )}

        <input
          type="search"
          value={query}
          placeholder="Search by username, #tag or user ID"
          aria-label="Search people to add"
          maxLength={LIMITS.userQuery}
          onChange={(e) => setQuery(e.target.value)}
        />

        <ul className="picker">
          {!searching && <li className="empty-row">Type to find people to add</li>}
          {searching && results.length === 0 && <li className="empty-row">No users found</li>}
          {searching &&
            results.map((user) => (
              <li key={user.id}>
                <button
                  type="button"
                  className={isSelected(user.id) ? 'row selected' : 'row'}
                  aria-pressed={isSelected(user.id)}
                  title={user.id}
                  onClick={() => toggle(user)}
                >
                  <span>{displayName(user)}</span>
                  <small>{isSelected(user.id) ? 'Added ✓' : ''}</small>
                </button>
              </li>
            ))}
        </ul>

        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}

        <div className="modal-actions">
          <button type="button" className="secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" disabled={busy || selected.length === 0}>
            {busy ? 'Creating…' : `Create group (${selected.length + 1})`}
          </button>
        </div>
      </form>
    </div>
  );
}
