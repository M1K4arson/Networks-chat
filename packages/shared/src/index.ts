import { z } from 'zod';

export const LIMITS = {
  username: 24,
  message: 2000,
  history: 50,
  search: 20,
  conversations: 50,
} as const;

/** Client-side key of the group chat that every registered user can read and write. */
export const GENERAL = 'general';

export const usernameSchema = z.string().trim().min(1, 'Pick a name').max(LIMITS.username);
export const messageBodySchema = z.string().trim().min(1).max(LIMITS.message);

/** A user id, or null for the General group chat. */
export const peerIdSchema = z.uuid().nullable();

export const registerPayloadSchema = z.object({ username: usernameSchema });
export const searchPayloadSchema = z.object({ query: z.string().trim().max(LIMITS.username) });
export const historyPayloadSchema = z.object({ peerId: peerIdSchema });
export const sendPayloadSchema = z.object({ peerId: peerIdSchema, body: messageBodySchema });

/** What a device presents when it connects: the id the server gave it plus its secret. */
export const credentialsSchema = z.object({
  deviceId: z.uuid(),
  token: z.string().regex(/^[0-9a-f]{64}$/),
});

export type RegisterPayload = z.infer<typeof registerPayloadSchema>;
export type SearchPayload = z.infer<typeof searchPayloadSchema>;
export type HistoryPayload = z.infer<typeof historyPayloadSchema>;
export type SendPayload = z.infer<typeof sendPayloadSchema>;
export type Credentials = z.infer<typeof credentialsSchema>;

export interface UserSummary {
  /** Unique, permanent id. Usernames are NOT unique, so always identify people by this. */
  id: string;
  username: string;
  /** First 4 characters of the id: tells apart users who picked the same username. */
  tag: string;
}

export const tagFor = (id: string): string => id.replace(/-/g, '').slice(0, 4);
export const displayName = (user: UserSummary): string => `${user.username} #${user.tag}`;

export interface ChatMessage {
  id: string;
  sender: UserSummary;
  /** Id of the receiving user, or null when the message belongs to the General group chat. */
  recipientId: string | null;
  body: string;
  /** ISO 8601 timestamp */
  createdAt: string;
}

export interface DirectConversation {
  peer: UserSummary;
  last: ChatMessage;
}

export type Ack<T> = ({ ok: true } & T) | { ok: false; error: string };

export interface ServerToClientEvents {
  /** The connection is authenticated; sent right after (re)connecting with valid credentials. */
  'session:ready': (user: UserSummary) => void;
  /** The same user connected from somewhere else; this connection is about to be closed. */
  'session:replaced': () => void;
  'message:new': (message: ChatMessage) => void;
}

export interface ClientToServerEvents {
  'user:register': (
    payload: RegisterPayload,
    ack: (res: Ack<{ user: UserSummary; credentials: Credentials }>) => void,
  ) => void;
  'users:search': (
    payload: SearchPayload,
    ack: (res: Ack<{ users: UserSummary[] }>) => void,
  ) => void;
  'conversations:list': (ack: (res: Ack<{ conversations: DirectConversation[] }>) => void) => void;
  'history:get': (
    payload: HistoryPayload,
    ack: (res: Ack<{ messages: ChatMessage[] }>) => void,
  ) => void;
  'message:send': (payload: SendPayload, ack: (res: Ack<{ message: ChatMessage }>) => void) => void;
}
