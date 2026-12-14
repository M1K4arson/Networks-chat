import { io, type Socket } from 'socket.io-client';
import {
  credentialsSchema,
  type ClientToServerEvents,
  type Credentials,
  type ServerToClientEvents,
} from '@chat/shared';

export type ChatSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

const STORAGE_KEY = 'chat:credentials';

/** The device id + secret the server gave this browser on first use. */
export function loadCredentials(): Credentials | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = credentialsSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null; // storage can be blocked (private mode, strict settings)
  }
}

export function saveCredentials(credentials: Credentials): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(credentials));
  } catch {
    // Without storage this device becomes a new user after every reload.
  }
}

export function clearCredentials(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}

/** Connects to the page's own origin; Vite (dev) or Express (prod) routes /socket.io to the API. */
export function createSocket(credentials: Credentials | null): ChatSocket {
  return io({ autoConnect: false, auth: credentials ?? {} });
}
