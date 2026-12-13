import { useEffect, useRef } from 'react';
import type { ChatMessage } from '@chat/shared';

interface Props {
  messages: ChatMessage[];
  /** Id (not username) of the current user: two people can share a username. */
  meId: string;
  showAuthors: boolean;
}

const timeFormat = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });

export function MessageList({ messages, meId, showAuthors }: Props) {
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [messages.length]);

  if (messages.length === 0) {
    return <p className="empty">No messages yet. Say hello!</p>;
  }

  return (
    <ol className="messages">
      {messages.map((m) => {
        const mine = m.sender.id === meId;
        return (
          <li key={m.id} className={mine ? 'bubble mine' : 'bubble'}>
            {showAuthors && !mine && (
              <span className="author">
                {m.sender.username} <span className="tag">#{m.sender.tag}</span>
              </span>
            )}
            <p>{m.body}</p>
            <time dateTime={m.createdAt}>{timeFormat.format(new Date(m.createdAt))}</time>
          </li>
        );
      })}
      <div ref={endRef} />
    </ol>
  );
}
