import { useEffect, useState, type FormEvent } from 'react';
import {
  displayName,
  LIMITS,
  passwordSchema,
  usernameSchema,
  type UserSummary,
} from '@chat/shared';

type Mode = 'login' | 'register';

interface Props {
  /** Connection-level error from the hook. */
  error: string | null;
  /** Each action resolves with an error message, or null when it worked. */
  onRegister: (username: string, password: string) => Promise<string | null>;
  onLogin: (userId: string, password: string) => Promise<string | null>;
  onLookup: (query: string) => Promise<UserSummary[]>;
}

export function AuthForm({ error, onRegister, onLogin, onLookup }: Props) {
  const [mode, setMode] = useState<Mode>('login');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const changeMode = (next: Mode) => {
    setMode(next);
    setProblem(null);
  };

  /** Runs a register/login call and shows its error. On success the app moves on and this unmounts. */
  const submit = (action: () => Promise<string | null>) => {
    setProblem(null);
    setBusy(true);
    void action().then((failure) => {
      if (failure) {
        setProblem(failure);
        setBusy(false);
      }
    });
  };

  const shownError = problem ?? error;

  return (
    <main className="join">
      <div className="card">
        <div className="tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'login'}
            className={mode === 'login' ? 'tab active' : 'tab'}
            onClick={() => changeMode('login')}
          >
            Log in
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'register'}
            className={mode === 'register' ? 'tab active' : 'tab'}
            onClick={() => changeMode('register')}
          >
            Create account
          </button>
        </div>

        {mode === 'login' ? (
          <LoginFields
            busy={busy}
            onLookup={onLookup}
            onSubmit={(userId, password) => submit(() => onLogin(userId, password))}
          />
        ) : (
          <RegisterFields
            busy={busy}
            onInvalid={setProblem}
            onSubmit={(username, password) => submit(() => onRegister(username, password))}
          />
        )}

        {shownError && (
          <p className="error" role="alert">
            {shownError}
          </p>
        )}
      </div>
    </main>
  );
}

interface LoginProps {
  busy: boolean;
  onLookup: (query: string) => Promise<UserSummary[]>;
  onSubmit: (userId: string, password: string) => void;
}

/** Step 1: find and select your account. Step 2: enter its password. */
function LoginFields({ busy, onLookup, onSubmit }: LoginProps) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<UserSummary[]>([]);
  const [selected, setSelected] = useState<UserSummary | null>(null);
  const [password, setPassword] = useState('');

  // Debounced lookup: wait for a pause in typing and ignore answers to outdated queries.
  useEffect(() => {
    const trimmed = query.trim();
    if (selected || trimmed === '') return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void onLookup(trimmed).then((users) => {
        if (!cancelled) setResults(users);
      });
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, selected, onLookup]);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (selected && password !== '') onSubmit(selected.id, password);
  };

  if (!selected) {
    const searching = query.trim() !== '';
    return (
      <div className="stack">
        <label>
          Find your account
          <input
            type="search"
            value={query}
            maxLength={LIMITS.username}
            placeholder="Start typing your name"
            autoFocus
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <ul className="chat-list">
          {searching && results.length === 0 && <li className="empty-row">No accounts found</li>}
          {searching &&
            results.map((user) => (
              <li key={user.id}>
                <button
                  type="button"
                  className="row"
                  onClick={() => {
                    setSelected(user);
                    setPassword('');
                  }}
                >
                  {displayName(user)}
                </button>
              </li>
            ))}
        </ul>
        <p className="hint">
          The #code after a name is the account's unique ID. Pick the one that is yours.
        </p>
      </div>
    );
  }

  return (
    <form className="stack" onSubmit={handleSubmit}>
      <div className="chosen">
        <span>{displayName(selected)}</span>
        <button type="button" className="secondary" onClick={() => setSelected(null)}>
          Change
        </button>
      </div>
      <label>
        Password
        <input
          type="password"
          value={password}
          maxLength={LIMITS.password}
          autoComplete="current-password"
          autoFocus
          onChange={(e) => setPassword(e.target.value)}
        />
      </label>
      <button type="submit" disabled={busy || password === ''}>
        {busy ? 'Logging in…' : 'Log in'}
      </button>
    </form>
  );
}

interface RegisterProps {
  busy: boolean;
  onInvalid: (message: string) => void;
  onSubmit: (username: string, password: string) => void;
}

function RegisterFields({ busy, onInvalid, onSubmit }: RegisterProps) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const name = usernameSchema.safeParse(username);
    if (!name.success) {
      onInvalid(name.error.issues[0]?.message ?? 'Check your name');
      return;
    }
    const secret = passwordSchema.safeParse(password);
    if (!secret.success) {
      onInvalid(secret.error.issues[0]?.message ?? 'Check your password');
      return;
    }
    if (password !== confirm) {
      onInvalid('Passwords do not match');
      return;
    }
    onSubmit(name.data, secret.data);
  };

  return (
    <form className="stack" onSubmit={handleSubmit}>
      <label>
        Your name
        <input
          value={username}
          maxLength={LIMITS.username}
          autoComplete="username"
          autoFocus
          onChange={(e) => setUsername(e.target.value)}
        />
      </label>
      <label>
        Password
        <input
          type="password"
          value={password}
          maxLength={LIMITS.password}
          autoComplete="new-password"
          onChange={(e) => setPassword(e.target.value)}
        />
      </label>
      <label>
        Repeat password
        <input
          type="password"
          value={confirm}
          maxLength={LIMITS.password}
          autoComplete="new-password"
          onChange={(e) => setConfirm(e.target.value)}
        />
      </label>
      <p className="hint">
        At least 8 characters. There is no password reset, so keep it somewhere safe.
      </p>
      <button type="submit" disabled={busy}>
        {busy ? 'Creating…' : 'Create account'}
      </button>
    </form>
  );
}
