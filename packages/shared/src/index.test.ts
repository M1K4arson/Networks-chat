import { describe, expect, it } from 'vitest';
import {
  credentialsSchema,
  displayName,
  LIMITS,
  loginPayloadSchema,
  passwordSchema,
  registerPayloadSchema,
  sendPayloadSchema,
  tagFor,
} from './index';

const ID = '3f2b8a10-5c7d-4e6f-8a9b-0c1d2e3f4a5b';

describe('registerPayloadSchema', () => {
  it('trims the username but keeps the password exactly as typed', () => {
    expect(registerPayloadSchema.parse({ username: '  Ada ', password: ' secret pass ' })).toEqual({
      username: 'Ada',
      password: ' secret pass ',
    });
  });

  it('rejects empty and oversized usernames', () => {
    const password = 'long enough';
    expect(registerPayloadSchema.safeParse({ username: '   ', password }).success).toBe(false);
    expect(
      registerPayloadSchema.safeParse({ username: 'x'.repeat(LIMITS.username + 1), password })
        .success,
    ).toBe(false);
  });
});

describe('passwordSchema', () => {
  it('requires 8 to 128 characters', () => {
    expect(passwordSchema.safeParse('short').success).toBe(false);
    expect(passwordSchema.safeParse('x'.repeat(8)).success).toBe(true);
    expect(passwordSchema.safeParse('x'.repeat(LIMITS.password + 1)).success).toBe(false);
  });
});

describe('loginPayloadSchema', () => {
  it('needs an account id and a non-empty password', () => {
    expect(loginPayloadSchema.safeParse({ userId: ID, password: 'x' }).success).toBe(true);
    expect(loginPayloadSchema.safeParse({ userId: 'nope', password: 'x' }).success).toBe(false);
    expect(loginPayloadSchema.safeParse({ userId: ID, password: '' }).success).toBe(false);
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
  it('requires a 64 character hex session token', () => {
    expect(credentialsSchema.safeParse({ token: 'a'.repeat(64) }).success).toBe(true);
    expect(credentialsSchema.safeParse({ token: 'short' }).success).toBe(false);
  });
});

describe('user display', () => {
  it('derives a short tag from the id', () => {
    expect(tagFor(ID)).toBe('3f2b');
    expect(displayName({ id: ID, username: 'alex', tag: tagFor(ID) })).toBe('alex #3f2b');
  });
});
