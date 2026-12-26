// What the sign-in screen says before a sign-in that may delete what the
// phone keeps (ADR 0009, decision 10). Nothing here names the phone, so it
// runs in Node's tests.
import type { KeptAtSignIn } from './kept';
import { isolated, shown } from './pages';
import { filled, type Words } from './words';

/**
 * Whose pages the phone keeps, and that changes made offline wait to be
 * sent, each null where there is nothing to say. Whose they are unread, any
 * sign-in may delete them, the same account's too, so the warning says so
 * without a name (#1622). Uncounted, it says that, never nothing (#1599).
 */
export function keptWarnings(
  { signIn }: Pick<Words, 'signIn'>,
  { name, notSent }: KeptAtSignIn,
): { keptFor: string | null; notSent: string | null } {
  const named = name ? { name: isolated(shown(name)) } : null;
  const warning = () => {
    if (notSent === 0) return null;
    if (notSent === null) return named ? signIn.notSentUnknown : signIn.notSentUnknownAny;
    return named ? filled(signIn.notSentFor, named) : signIn.notSentAny;
  };
  return { keptFor: named && filled(signIn.keptFor, named), notSent: warning() };
}
