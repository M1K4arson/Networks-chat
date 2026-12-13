import type { ChatMessage, UserSummary } from '@chat/shared';
import { Composer } from './Composer';
import { MessageList } from './MessageList';

interface Props {
  title: string;
  subtitle: string;
  me: UserSummary;
  messages: ChatMessage[];
  /** True for General: show who wrote each message. */
  isGroup: boolean;
  connected: boolean;
  error: string | null;
  onSend: (body: string) => void;
  /** Phones only: go back to the chat list. */
  onBack: () => void;
}

export function ChatPane({
  title,
  subtitle,
  me,
  messages,
  isGroup,
  connected,
  error,
  onSend,
  onBack,
}: Props) {
  return (
    <section className="chat">
      <header>
        <div className="header-actions">
          <button type="button" className="secondary back" onClick={onBack}>
            Back
          </button>
          <div>
            <h1>{title}</h1>
            <small>{subtitle}</small>
          </div>
        </div>
      </header>
      <MessageList messages={messages} meId={me.id} showAuthors={isGroup} />
      {error && (
        <p className="error banner" role="alert">
          {error}
        </p>
      )}
      <Composer onSend={onSend} disabled={!connected} />
    </section>
  );
}
