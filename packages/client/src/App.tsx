import { useState } from 'react';
import { displayName, GENERAL, groupIdFromKey } from '@chat/shared';
import { ChatPane } from './components/ChatPane';
import { AuthForm } from './components/AuthForm';
import { Sidebar } from './components/Sidebar';
import { useChat } from './useChat';

export function App() {
  const chat = useChat();
  // On phones only one pane fits at a time: the chat list or the open chat.
  const [chatOpen, setChatOpen] = useState(false);

  if (chat.status === 'auth') {
    return (
      <AuthForm
        error={chat.error}
        onRegister={chat.register}
        onLogin={chat.login}
        onLookup={chat.lookup}
      />
    );
  }

  if (chat.status === 'replaced') {
    return (
      <main className="join">
        <div className="card">
          <h1>Signed in somewhere else</h1>
          <p className="muted">
            This account was opened in another tab or device. Only one connection is allowed at a
            time.
          </p>
          <button type="button" onClick={chat.takeOver}>
            Use it here instead
          </button>
        </div>
      </main>
    );
  }

  if (chat.status !== 'ready' || !chat.me) {
    return (
      <main className="join">
        <p className="muted">{chat.error ?? 'Connecting…'}</p>
      </main>
    );
  }

  const isGeneral = chat.activeKey === GENERAL;
  const activeGroupId = groupIdFromKey(chat.activeKey);
  const activeGroup = activeGroupId ? chat.groups[activeGroupId] : undefined;

  const title = isGeneral
    ? 'General'
    : activeGroupId
      ? (activeGroup?.name ?? 'Group')
      : chat.activePeer
        ? displayName(chat.activePeer)
        : 'Chat';
  const subtitle = isGeneral
    ? 'Everyone'
    : activeGroupId
      ? (activeGroup?.members.map(displayName).join(', ') ?? 'Group chat')
      : 'Direct message';

  const conversations = Object.values(chat.conversations).sort(
    (a, b) => Number(b.last.id) - Number(a.last.id),
  );
  const groups = Object.values(chat.groups).sort((a, b) =>
    (b.last?.createdAt ?? b.createdAt).localeCompare(a.last?.createdAt ?? a.createdAt),
  );

  return (
    <div className={chatOpen ? 'app show-chat' : 'app'}>
      <Sidebar
        me={chat.me}
        connected={chat.connected}
        conversations={conversations}
        groups={groups}
        unread={chat.unread}
        activeKey={chat.activeKey}
        onSearch={chat.search}
        onOpen={(key, peer) => {
          chat.open(key, peer);
          setChatOpen(true);
        }}
        onCreateGroup={async (name, memberIds) => {
          const error = await chat.createGroup(name, memberIds);
          if (!error) setChatOpen(true);
          return error;
        }}
        onLogout={() => {
          setChatOpen(false);
          chat.logout();
        }}
      />
      <ChatPane
        title={title}
        subtitle={subtitle}
        me={chat.me}
        messages={chat.messages[chat.activeKey] ?? []}
        isGroup={isGeneral || activeGroupId !== null}
        connected={chat.connected}
        error={chat.error}
        onSend={chat.send}
        onBack={() => setChatOpen(false)}
      />
    </div>
  );
}
