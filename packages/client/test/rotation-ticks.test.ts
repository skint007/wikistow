import { describe, expect, it } from 'vite-plus/test';
import { ApiError } from '../src/api/client.ts';
import { chosenTicks, withTicks } from '../src/operations/rotated-shares.ts';
import type { PlannedRotation } from '../src/operations/sharing.ts';

// A planned rotation with just what the ticks read: its share, offers and demotions.
const planned = (
  shareId: string,
  offers: { identityId: string; role: 'reader' | 'editor' }[],
  demoted: string[] = [],
) =>
  ({
    plan: {
      shareId,
      demoted,
      offers: offers.map((o) => ({ ...o, reason: 'old-key', vouched: true })),
    },
  }) as unknown as PlannedRotation;

describe('the ticks of a rotation review', () => {
  it('sends only the offers the plans still make, as the plan allows them', () => {
    const plans = [
      planned('s1', [
        { identityId: 'fern', role: 'editor' },
        { identityId: 'sam', role: 'editor' },
      ]),
      // Sam is made a reader here, so an editor's tick goes as a reader.
      planned('s2', [{ identityId: 'sam', role: 'editor' }], ['sam']),
    ];
    const ticks = new Map([
      [
        's1',
        new Map<string, 'reader' | 'editor'>([
          ['fern', 'editor'],
          ['gone', 'reader'],
        ]),
      ],
      ['s2', new Map<string, 'reader' | 'editor'>([['sam', 'editor']])],
      ['s3', new Map<string, 'reader' | 'editor'>([['ash', 'reader']])],
    ]);
    expect([...chosenTicks(ticks, plans)]).toEqual([
      ['s1', [{ identityId: 'fern', role: 'editor' }]],
      ['s2', [{ identityId: 'sam', role: 'reader' }]],
    ]);
  });

  it('sends what was confirmed with no ticks, and is refused as changed when the plans differ', async () => {
    const confirmed = [planned('s1', [])];
    let asked = 0;
    const again = async () => {
      asked += 1;
      return [];
    };
    await expect(withTicks(confirmed, new Map(), again)).resolves.toBe(confirmed);
    expect(asked).toBe(0);
    const refused = await withTicks(confirmed, new Map(), again, { always: true }).catch(
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(ApiError);
    expect((refused as ApiError).code).toBe('stale-head');
  });
});
