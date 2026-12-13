import { useState } from 'react';
import { displayName, GENERAL } from '@chat/shared';
import { ChatPane } from './components/ChatPane';
import { RegisterForm } from './components/RegisterForm';
import { Sidebar } from './components/Sidebar';
import { useChat } from './useChat';

export function App() {
  const chat = useChat();
  // On phones only one pane fits at a time: the chat list or the open chat.
  const [chatOpen, setChatOpen] = useState(false);

  if (chat.status === 'register') {
    return <RegisterForm error={chat.error} onRegister={chat.register} />;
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
  const title = isGeneral ? 'General' : chat.activePeer ? displayName(chat.activePeer) : 'Chat';
  const conversations = Object.values(chat.conversations).sort(
    (a, b) => Number(b.last.id) - Number(a.last.id),
  );

  return (
    <div className={chatOpen ? 'app show-chat' : 'app'}>
      <Sidebar
        me={chat.me}
        connected={chat.connected}
        conversations={conversations}
        unread={chat.unread}
        activeKey={chat.activeKey}
        onSearch={chat.search}
        onOpen={(key, peer) => {
          chat.open(key, peer);
          setChatOpen(true);
        }}
      />
      <ChatPane
        title={title}
        subtitle={isGeneral ? 'Everyone' : 'Direct message'}
        me={chat.me}
        messages={chat.messages[chat.activeKey] ?? []}
        isGroup={isGeneral}
        connected={chat.connected}
        error={chat.error}
        onSend={chat.send}
        onBack={() => setChatOpen(false)}
      />
    </div>
  );
}
