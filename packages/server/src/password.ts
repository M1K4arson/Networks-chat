import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto';

interface Cost {
  N: number;
  r: number;
  p: number;
}

const KEY_LENGTH = 64;
/** The cost is written into every stored hash, so it can be raised later without breaking old ones. */
const COST: Cost = { N: 2 ** 15, r: 8, p: 3 };

function derive(password: string, salt: Buffer, cost: Cost, keyLength: number): Promise<Buffer> {
  const options: ScryptOptions = {
    ...cost,
    // Node refuses to use more than 32 MiB unless told otherwise, and N=2^15, r=8 needs about 32 MiB.
    maxmem: 128 * cost.N * cost.r * 2,
  };
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keyLength, options, (err, key) => {
      if (err) reject(err);
      else resolve(key);
    });
  });
}

/** Returns "scrypt$N$r$p$salt$hash" (salt and hash in base64). A new random salt every time. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(password, salt, COST, KEY_LENGTH);
  return ['scrypt', COST.N, COST.r, COST.p, salt.toString('base64'), key.toString('base64')].join(
    '$',
  );
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, n, r, p, salt, hash] = stored.split('$');
  if (scheme !== 'scrypt' || !n || !r || !p || !salt || !hash) return false;
  try {
    const expected = Buffer.from(hash, 'base64');
    const actual = await derive(
      password,
      Buffer.from(salt, 'base64'),
      { N: Number(n), r: Number(r), p: Number(p) },
      expected.length,
    );
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch {
    return false; // malformed parameters
  }
}

let dummy: Promise<string> | undefined;

/** A throwaway hash, so rejecting an unknown account takes as long as rejecting a wrong password. */
export function dummyHash(): Promise<string> {
  dummy ??= hashPassword(randomBytes(16).toString('hex'));
  return dummy;
}
