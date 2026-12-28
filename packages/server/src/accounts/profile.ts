import { and, eq, isNull, lt, or } from 'drizzle-orm';
import type { Database } from '../db/client.ts';
import { isUniqueViolation } from '../db/errors.ts';
import { THEMES, USERS_NAME_UNIQUE, users } from '../db/schema/index.ts';
import { AccountError } from './errors.ts';

export type Theme = (typeof THEMES)[number];

/** The theme is an account setting, not content, so it syncs as plain data. */
export async function setTheme(db: Database, accountId: string, theme: Theme): Promise<void> {
  await db.update(users).set({ theme }).where(eq(users.id, accountId));
}

/**
 * The app's language, like the theme, is an account setting kept as plain
 * data. The choice made last wins, by when it was made, whatever order the
 * saves arrive in: one made before the choice kept changes nothing. Answers
 * what the account holds after.
 */
export async function setLanguage(
  db: Database,
  accountId: string,
  language: string,
  chosenAt: Date,
): Promise<{ language: string; chosenAt: Date | null }> {
  await db
    .update(users)
    .set({ language, languageChosenAt: chosenAt })
    .where(
      and(
        eq(users.id, accountId),
        or(isNull(users.languageChosenAt), lt(users.languageChosenAt, chosenAt)),
      ),
    );
  const [kept] = await db
    .select({ language: users.language, chosenAt: users.languageChosenAt })
    .from(users)
    .where(eq(users.id, accountId));
  return kept ?? { language: 'system', chosenAt: null };
}

/**
 * Show the account in the list of people, or leave it out (`listPeople`).
 * The server has to act on it, so it is plain data, as the theme is.
 */
export async function setListed(db: Database, accountId: string, listed: boolean): Promise<void> {
  await db.update(users).set({ listed }).where(eq(users.id, accountId));
}

/**
 * An account name in its stored form: trimmed, with each run of whitespace
 * inside it one space. Names are unique ignoring case (`USERS_NAME_UNIQUE`).
 */
export const normalizeName = (name: string): string => name.trim().replace(/\s+/g, ' ');

/**
 * Run a write that sets an account's name, turning the unique index refusing
 * it into `name-taken`. Two requests for one name at once both reach the
 * index, so exactly one wins.
 */
export const withUniqueName = <T>(write: Promise<T>): Promise<T> =>
  write.catch((error: unknown) => {
    if (isUniqueViolation(error, USERS_NAME_UNIQUE)) throw new AccountError('name-taken');
    throw error;
  });

/**
 * Change an account's own name. It isn't a credential, so no recent sign-in
 * is needed. People who already have the account as a contact keep the name
 * they know it by (protocol section 8.2).
 */
export async function setName(db: Database, accountId: string, name: string): Promise<string> {
  const stored = normalizeName(name);
  await withUniqueName(db.update(users).set({ name: stored }).where(eq(users.id, accountId)));
  return stored;
}
