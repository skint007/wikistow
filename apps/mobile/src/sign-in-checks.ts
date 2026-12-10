// What the sign-in leans on that a phone's engine might do differently from
// Node: reading addresses and links (`URL`), and making the verifier. The
// app's checks run this on the phone (`checks.ts`), and `test/sign-in-checks.test.ts`
// holds Node to the same answers.
import { handoffCode } from '@wikistow/client/app-sign-in';
import { base64url, newVerifier, type SignInTools, typedAddress } from './sign-in';

const CODE = 'c'.repeat(43);

/** Each thing that came out wrong. None means all of it reads as it should. */
export function signInProblems(tools: Pick<SignInTools, 'randomBytes' | 'sha256'>): string[] {
  const problems: string[] = [];
  const same = (what: string, found: unknown, expected: unknown) => {
    if (found !== expected) problems.push(`${what}: ${String(found)}, not ${String(expected)}`);
  };

  const addresses: [string, string | null][] = [
    ['wiki.example.com', 'https://wiki.example.com'],
    [' HTTPS://Wiki.Example.com:8443/a/page?x=1#top ', 'https://wiki.example.com:8443'],
    ['http://localhost:3000', 'http://localhost:3000'],
    ['http://wiki.example.com', null],
    ['https://me:secret@wiki.example.com', null],
    ['ftp://wiki.example.com', null],
    ['', null],
  ];
  for (const [typed, expected] of addresses) {
    same(`address "${typed}"`, typedAddress(typed), expected);
  }

  const links: [string, string | null][] = [
    [`wikistow://signed-in?code=${CODE}`, CODE],
    [`wikistow://signed-in/?code=${CODE}`, CODE],
    [`wikistow://signed-in?code=${CODE}&more=1`, null],
    [`wikistow://signed-in?code=${CODE}&code=${CODE}`, null],
    ['wikistow://signed-in?code=short', null],
    [`wikistow://checks?code=${CODE}`, null],
    [`wikistow-beta://signed-in?code=${CODE}`, null],
    [`https://signed-in/?code=${CODE}`, null],
    ['not a link', null],
  ];
  for (const [link, expected] of links) same(`link ${link}`, handoffCode(link), expected);

  same('base64url', base64url(Uint8Array.of(251, 255, 190, 0, 1)), '-_--AAE');
  const { verifier, challenge } = newVerifier(tools);
  same('verifier shape', /^[A-Za-z0-9_-]{43}$/.test(verifier), true);
  same('challenge', challenge, base64url(tools.sha256(new TextEncoder().encode(verifier))));
  same('challenge shape', /^[A-Za-z0-9_-]{43}$/.test(challenge), true);
  // SHA-256 of "abc", the standard's own example.
  same(
    'sha256',
    base64url(tools.sha256(Uint8Array.of(97, 98, 99))),
    'ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0',
  );
  same('a second verifier differs', newVerifier(tools).verifier === verifier, false);
  return problems;
}
