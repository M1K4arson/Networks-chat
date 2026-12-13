import { useState, type FormEvent } from 'react';
import { LIMITS, usernameSchema } from '@chat/shared';

interface Props {
  /** Connection-level error from the hook. */
  error: string | null;
  /** Resolves with an error message, or null when registration worked. */
  onRegister: (username: string) => Promise<string | null>;
}

export function RegisterForm({ error, onRegister }: Props) {
  const [username, setUsername] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const parsed = usernameSchema.safeParse(username);
    if (!parsed.success) {
      setProblem(parsed.error.issues[0]?.message ?? 'Check your name');
      return;
    }
    setProblem(null);
    setBusy(true);
    void onRegister(parsed.data).then((failure) => {
      if (failure) {
        setProblem(failure);
        setBusy(false);
      }
    });
  };

  const shownError = problem ?? error;

  return (
    <main className="join">
      <form className="card" onSubmit={handleSubmit}>
        <h1>Welcome</h1>
        <p className="muted">
          Pick a name. This device gets its own ID, and other people can find you by your name.
        </p>
        <label>
          Your name
          <input
            value={username}
            maxLength={LIMITS.username}
            autoFocus
            autoComplete="nickname"
            onChange={(e) => setUsername(e.target.value)}
          />
        </label>
        {shownError && (
          <p className="error" role="alert">
            {shownError}
          </p>
        )}
        <button type="submit" disabled={busy}>
          {busy ? 'Creating…' : 'Continue'}
        </button>
      </form>
    </main>
  );
}
