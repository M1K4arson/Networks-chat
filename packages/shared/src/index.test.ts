import { describe, expect, it } from 'vitest';
import {
  credentialsSchema,
  displayName,
  LIMITS,
  registerPayloadSchema,
  sendPayloadSchema,
  tagFor,
} from './index';

const ID = '3f2b8a10-5c7d-4e6f-8a9b-0c1d2e3f4a5b';

describe('registerPayloadSchema', () => {
  it('trims the username', () => {
    expect(registerPayloadSchema.parse({ username: '  Ada ' })).toEqual({ username: 'Ada' });
  });

  it('rejects empty and oversized usernames', () => {
    expect(registerPayloadSchema.safeParse({ username: '   ' }).success).toBe(false);
    expect(
      registerPayloadSchema.safeParse({ username: 'x'.repeat(LIMITS.username + 1) }).success,
    ).toBe(false);
  });
});

describe('sendPayloadSchema', () => {
  it('accepts General (null peer) and direct messages', () => {
    expect(sendPayloadSchema.parse({ peerId: null, body: ' hi ' })).toEqual({
      peerId: null,
      body: 'hi',
    });
    expect(sendPayloadSchema.safeParse({ peerId: ID, body: 'hi' }).success).toBe(true);
  });

  it('rejects bad peer ids and empty or oversized bodies', () => {
    expect(sendPayloadSchema.safeParse({ peerId: 'general', body: 'hi' }).success).toBe(false);
    expect(sendPayloadSchema.safeParse({ peerId: null, body: '  ' }).success).toBe(false);
    expect(
      sendPayloadSchema.safeParse({ peerId: null, body: 'x'.repeat(LIMITS.message + 1) }).success,
    ).toBe(false);
  });
});

describe('credentialsSchema', () => {
  it('requires a uuid device id and a 64 character hex token', () => {
    expect(credentialsSchema.safeParse({ deviceId: ID, token: 'a'.repeat(64) }).success).toBe(true);
    expect(credentialsSchema.safeParse({ deviceId: ID, token: 'short' }).success).toBe(false);
    expect(credentialsSchema.safeParse({ deviceId: 'nope', token: 'a'.repeat(64) }).success).toBe(
      false,
    );
  });
});

describe('user display', () => {
  it('derives a short tag from the id', () => {
    expect(tagFor(ID)).toBe('3f2b');
    expect(displayName({ id: ID, username: 'alex', tag: tagFor(ID) })).toBe('alex #3f2b');
  });
});
