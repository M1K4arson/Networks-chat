import { z } from 'zod';

export const LIMITS = {
  username: 24,
  message: 2000,
  history: 50,
  search: 20,
  conversations: 50,
  password: 128,
  lookup: 10,
  /** Long enough to paste a full user id (UUID) into the search box. */
  userQuery: 36,
  groupName: 40,
  groupMembers: 50,
  groups: 50,
} as const;

/** Client-side key of the group chat that every registered user can read and write. */
export const GENERAL = 'general';

/** Client-side keys of user-created group chats look like `group:<group id>`. */
export const GROUP_PREFIX = 'group:';
export const groupKey = (groupId: string): string => `${GROUP_PREFIX}${groupId}`;
/** The group id inside a client-side key, or null when the key is General or a direct chat. */
export const groupIdFromKey = (key: string): string | null =>
  key.startsWith(GROUP_PREFIX) ? key.slice(GROUP_PREFIX.length) : null;

export const usernameSchema = z.string().trim().min(1, 'Pick a name').max(LIMITS.username);
export const messageBodySchema = z.string().trim().min(1).max(LIMITS.message);

export const passwordSchema = z
  .string()
  .min(8, 'Use at least 8 characters')
  .max(LIMITS.password, 'Use at most 128 characters');

/** A user id, or null for the General group chat. */
export const peerIdSchema = z.uuid().nullable();

export const registerPayloadSchema = z.object({
  username: usernameSchema,
  password: passwordSchema,
});
export const loginPayloadSchema = z.object({
  userId: z.uuid(),
  password: z.string().min(1).max(LIMITS.password),
});
export const lookupPayloadSchema = z.object({
  query: z.string().trim().min(1).max(LIMITS.username),
});

/** Matches usernames, and also user ids / #tags, so the query may be as long as an id. */
export const searchPayloadSchema = z.object({ query: z.string().trim().max(LIMITS.userQuery) });
/** `groupId` is set (with `peerId: null`) for a user-created group chat. */
export const historyPayloadSchema = z.object({
  peerId: peerIdSchema,
  groupId: z.uuid().optional(),
});
export const sendPayloadSchema = z.object({
  peerId: peerIdSchema,
  groupId: z.uuid().optional(),
  body: messageBodySchema,
});
export const createGroupPayloadSchema = z.object({
  /** May be empty: the server then names the group after its members. */
  name: z.string().trim().max(LIMITS.groupName, `Use at most ${LIMITS.groupName} characters`),
  /** The people to add; the creator is always included automatically. */
  memberIds: z
    .array(z.uuid())
    .min(1, 'Pick at least one person')
    .max(LIMITS.groupMembers, `A group can have at most ${LIMITS.groupMembers} people`),
});

/** What a logged-in browser presents when it connects: its session token. */
export const credentialsSchema = z.object({
  token: z.string().regex(/^[0-9a-f]{64}$/),
});

export type RegisterPayload = z.infer<typeof registerPayloadSchema>;
export type LoginPayload = z.infer<typeof loginPayloadSchema>;
export type LookupPayload = z.infer<typeof lookupPayloadSchema>;
export type SearchPayload = z.infer<typeof searchPayloadSchema>;
export type HistoryPayload = z.infer<typeof historyPayloadSchema>;
export type SendPayload = z.infer<typeof sendPayloadSchema>;
export type CreateGroupPayload = z.infer<typeof createGroupPayloadSchema>;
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
  /** Id of the receiving user, or null for General and for user-created groups. */
  recipientId: string | null;
  /** Id of the user-created group this message belongs to, or null (General / direct chat). */
  groupId: string | null;
  body: string;
  /** ISO 8601 timestamp */
  createdAt: string;
}

export interface DirectConversation {
  peer: UserSummary;
  last: ChatMessage;
}

export interface GroupSummary {
  id: string;
  name: string;
  /** Id of the user who created the group. */
  createdBy: string;
  /** ISO 8601 timestamp */
  createdAt: string;
  /** Everyone in the group, the creator included. */
  members: UserSummary[];
  last: ChatMessage | null;
}

export type Ack<T> = ({ ok: true } & T) | { ok: false; error: string };

export interface ServerToClientEvents {
  /** The connection is authenticated; sent right after (re)connecting with valid credentials. */
  'session:ready': (user: UserSummary) => void;
  /** The same user connected from somewhere else; this connection is about to be closed. */
  'session:replaced': () => void;
  'message:new': (message: ChatMessage) => void;
  /** Someone added you to a new group chat. */
  'group:new': (group: GroupSummary) => void;
}

export interface ClientToServerEvents {
  'user:register': (
    payload: RegisterPayload,
    ack: (res: Ack<{ user: UserSummary; credentials: Credentials }>) => void,
  ) => void;
  'user:login': (
    payload: LoginPayload,
    ack: (res: Ack<{ user: UserSummary; credentials: Credentials }>) => void,
  ) => void;
  /** Find accounts by name before logging in (allowed without being signed in). */
  'accounts:lookup': (
    payload: LookupPayload,
    ack: (res: Ack<{ users: UserSummary[] }>) => void,
  ) => void;
  'session:logout': (ack: (res: Ack<object>) => void) => void;
  'users:search': (
    payload: SearchPayload,
    ack: (res: Ack<{ users: UserSummary[] }>) => void,
  ) => void;
  'conversations:list': (ack: (res: Ack<{ conversations: DirectConversation[] }>) => void) => void;
  'groups:create': (
    payload: CreateGroupPayload,
    ack: (res: Ack<{ group: GroupSummary }>) => void,
  ) => void;
  'groups:list': (ack: (res: Ack<{ groups: GroupSummary[] }>) => void) => void;
  'history:get': (
    payload: HistoryPayload,
    ack: (res: Ack<{ messages: ChatMessage[] }>) => void,
  ) => void;
  'message:send': (payload: SendPayload, ack: (res: Ack<{ message: ChatMessage }>) => void) => void;
}
