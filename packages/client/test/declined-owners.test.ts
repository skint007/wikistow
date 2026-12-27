// Which spaces the app warns of after a key is declined (protocol section
// 8.4, An owner's key the person declined): one whose owner statements
// couldn't be read is said to be unchecked, never left out (#1349).
import { ownerRoutes } from '@wikistow/contracts';
import { describe, expect, it } from 'vite-plus/test';
import { ApiError } from '../src/api/client.ts';
import type { IdentityId } from '../src/index.ts';
import { declinedOwnerSpaces } from '../src/operations/follow.ts';
import type { ClientContext } from '../src/operations/session.ts';

const ME = 'me' as IdentityId;
const SAM = 'sam' as IdentityId;
const ALEX = 'alex' as IdentityId;

/** What the server answers about a space: its statements, or why they can't be read. */
type Answers = Record<string, 'names-the-key' | 'names-nobody' | Error>;

/** Sam's key `new` was declined. The record accepts Alex in each space, and Sam's declined key in `accepted`. */
function session(answers: Answers, accepted: string[] = [], owners: IdentityId[] | Error = [SAM]) {
  const call = async (route: unknown, { params }: { params: { spaceId: string } }) => {
    const answer = answers[params.spaceId]!;
    if (route === ownerRoutes.owners) {
      if (owners instanceof Error) throw owners;
      return { owners: owners.map((id) => ({ identity: { id } })) };
    }
    if (answer instanceof Error) throw answer;
    const named = {
      installationId: 'here',
      spaceId: params.spaceId,
      signerId: ALEX,
      owner: { id: SAM, keyHash: 'new' },
    };
    return { statements: answer === 'names-the-key' ? [named] : [] };
  };
  const spaceOwners = Object.keys(answers).map((spaceId) => ({
    spaceId,
    owners: [
      { id: ALEX, keyHash: 'alex' },
      ...(accepted.includes(spaceId) ? [{ id: SAM, keyHash: 'new' }] : []),
    ],
  }));
  return {
    api: { call },
    installationId: 'here',
    identity: { public: { id: ME } },
    contacts: {
      book: { payloads: { shared: { removed: [{ id: SAM, keyHash: 'new' }], spaceOwners } } },
    },
  } as unknown as ClientContext;
}

describe('the spaces a declined key may still own', () => {
  it('says which it couldn’t check, beside those it could', async () => {
    const spaces = await declinedOwnerSpaces(
      session({
        named: 'names-the-key',
        clear: 'names-nobody',
        offline: new ApiError(0, 'network', 'No answer'),
        failing: new ApiError(502, 'unreadable-response', 'Bad Gateway'),
      }),
      SAM,
    );
    expect(spaces.map(({ spaceId, known, unchecked }) => ({ spaceId, known, unchecked }))).toEqual([
      { spaceId: 'named', known: true, unchecked: false },
      { spaceId: 'offline', known: false, unchecked: true },
      { spaceId: 'failing', known: false, unchecked: true },
    ]);
  });

  // Whether or not the record itself lists the key there.
  it.each([[[]], [['garden']]])(
    'keeps what it found of a space that can’t be read again (accepted in %j)',
    async (accepted: string[]) => {
      const failing = new ApiError(502, 'unreadable-response', 'Bad Gateway');
      const first = await declinedOwnerSpaces(
        session({ garden: 'names-the-key', shed: failing }, accepted),
        SAM,
      );
      expect(first.map((space) => space.spaceId)).toEqual(['garden', 'shed']);
      const again = await declinedOwnerSpaces(
        session({ garden: failing, shed: 'names-nobody' }, accepted),
        SAM,
        first,
      );
      expect(again).toEqual([first[0]]);
      expect(again[0]).toMatchObject({ addedBy: [ALEX], known: true });
    },
  );

  it('doesn’t say who owns a space now by what it heard before', async () => {
    const failing = new ApiError(502, 'unreadable-response', 'Bad Gateway');
    // Removed there at first, then added again since.
    const first = await declinedOwnerSpaces(session({ garden: 'names-the-key' }, [], [ME]), SAM);
    expect(first[0]).toMatchObject({ owner: true, stillOwner: false });
    const again = await declinedOwnerSpaces(
      session({ garden: 'names-the-key' }, [], failing),
      SAM,
      first,
    );
    expect(again[0]).toMatchObject({ known: true, owner: null, stillOwner: null });
  });

  it('leaves out a space the server says is gone or closed to this person', async () => {
    const spaces = await declinedOwnerSpaces(
      session({
        gone: new ApiError(404, 'not-found', 'Not found'),
        closed: new ApiError(403, 'forbidden', 'No'),
      }),
      SAM,
    );
    expect(spaces).toEqual([]);
  });

  it('warns of one the record itself accepted the key in, whatever could be read', async () => {
    const offline = new ApiError(0, 'network', 'No answer');
    const [space] = await declinedOwnerSpaces(session({ offline }, ['offline']), SAM);
    expect(space).toMatchObject({ known: false, unchecked: false, stillOwner: true });
  });
});
