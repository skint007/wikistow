// The sheet of a tree's page, folder, or the space's top (#1241), and the
// screens its actions open, as the space's own screen (#1501) and a
// folder's own screen both show it.
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import type { FolderId, SpaceId } from '@wikistow/contracts';
import { useCallback, useMemo, useState } from 'react';
import type { Action, RunAction } from '../manage';
import { closed, opened, type Turn } from '../sheet-turns';
import { ManageSheet, type Target } from './ManageSheet';
import type { ExtraItem } from './NodeSheet';
import { runsUnseen } from './place-menu';
import type { PagesParams, PagesTools } from './PagesTab';
import { shareTitle } from './ShareScreen';

/** What the sheet is open on, and an action chosen for it already: kept together, so it is never done to another. */
type SheetAt = { target: Target; start?: Action };

/**
 * The sheet of a tree's screen, one at a time. What is chosen in a menu
 * while an action chosen before still runs, unseen, goes next (`sheet-turns.ts`).
 */
export function useTreeSheet(): {
  sheetOpen: (SheetAt & { id: number }) | null;
  openSheet: (at: Target | null, start?: Action) => void;
  closeSheet: () => void;
} {
  const [turn, setTurn] = useState<Turn<SheetAt> | null>(null);
  const openSheet = useCallback((target: Target | null, start?: Action) => {
    if (!target) return;
    const at = { target, ...(start && { start }) };
    setTurn((now) => opened(now, at, (each) => runsUnseen(each.start)));
  }, []);
  // The one drawn now: closed again as it goes, it takes nothing from the next.
  const id = turn?.id ?? null;
  const closeSheet = useCallback(() => id !== null && setTurn((now) => closed(now, id)), [id]);
  const sheetOpen = useMemo(() => turn && { id: turn.id, ...turn.at }, [turn]);
  return { sheetOpen, openSheet, closeSheet };
}

export function TreeSheet({
  tools,
  navigation,
  spaceId,
  target,
  extra,
  start,
  filtered,
  close,
  done,
}: {
  tools: PagesTools;
  navigation: Pick<NativeStackNavigationProp<PagesParams>, 'push'>;
  spaceId: SpaceId;
  target: Target;
  extra?: readonly ExtraItem[];
  /** Chosen already, in iOS's header menu (`NodeSheet`). */
  start?: Action | undefined;
  /** A row's sheet while **Filter pages** hides the rows around it (#1245). */
  filtered: boolean;
  close: () => void;
  /** An action ran to its end, as a Delete, which the screen may follow by leaving. */
  done?: (action: RunAction) => void;
}) {
  return (
    <ManageSheet
      tools={tools}
      target={target}
      {...(extra && { extra })}
      start={start}
      close={close}
      filtered={filtered}
      moveTo={(acting, copy) => navigation.push('Move', { ...acting, ...(copy && { copy }) })}
      restyle={(acting) =>
        navigation.push('FolderLook', { spaceId, folderId: acting.id as FolderId })
      }
      share={(acting) =>
        navigation.push('Share', {
          spaceId,
          rootId: acting.id as FolderId,
          title: shareTitle(tools.words, acting.name),
        })
      }
      // Export… and Import… for a folder, or the space at its top (#1273).
      transfer={(action, acting, top) => {
        const folder = top ? {} : { folderId: acting.id as FolderId };
        if (action === 'export')
          navigation.push('Export', { spaceId, ...folder, name: acting.name });
        else
          navigation.push('Import', {
            spaceId,
            folderId: top ? null : (acting.id as FolderId),
            name: acting.name,
          });
      }}
      {...(done && { done })}
    />
  );
}
