import { describe, expect, it } from 'vitest';
import { hashPassword, verifyPassword } from '../src/auth/password.js';

describe('password hashing (scrypt)', () => {
  it('hashes with a unique salt and verifies matching vs non-matching passwords', async () => {
    const hashA = await hashPassword('secret-pass-123');
    const hashB = await hashPassword('secret-pass-123');

    expect(hashA).not.toBe(hashB);
    expect(await verifyPassword('secret-pass-123', hashA)).toBe(true);
    expect(await verifyPassword('wrong-password', hashA)).toBe(false);
    expect(await verifyPassword('secret-pass-123', 'malformed-hash')).toBe(false);
  });
});
