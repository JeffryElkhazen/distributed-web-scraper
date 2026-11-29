import type { UserRole } from '@scraper/shared';
import type { QueryExecutor } from '../client.js';

export interface UserRecord {
  readonly id: string;
  readonly email: string;
  readonly password_hash: string;
  readonly role: UserRole;
  readonly created_at: string;
}

export async function upsertUser(
  db: QueryExecutor,
  input: { readonly email: string; readonly passwordHash: string; readonly role: UserRole },
): Promise<UserRecord> {
  const result = await db.query<UserRecord>(
    `INSERT INTO users (email, password_hash, role)
     VALUES ($1, $2, $3)
     ON CONFLICT (email) DO UPDATE
       SET password_hash = EXCLUDED.password_hash,
           role = EXCLUDED.role
     RETURNING *`,
    [input.email.toLowerCase().trim(), input.passwordHash, input.role],
  );
  const row = result.rows[0];
  if (!row) {
    throw new Error(`Failed to upsert user ${input.email}`);
  }
  return Object.freeze({ ...row });
}

export async function findUserByEmail(
  db: QueryExecutor,
  email: string,
): Promise<UserRecord | null> {
  const result = await db.query<UserRecord>('SELECT * FROM users WHERE email = $1', [
    email.toLowerCase().trim(),
  ]);
  const row = result.rows[0];
  return row ? Object.freeze({ ...row }) : null;
}
