// The sheet of a tree's page, folder, or the space's top (#1241), and the
// screens its actions open, as the space's own screen (#1501) and a
// folder's own screen both show it.
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import type { FolderId, SpaceId } from '@wikistow/contracts';
import type { Action, RunAction } from '../manage';
import { ManageSheet, type Target } from './ManageSheet';
import type { ExtraItem } from './NodeSheet';
import type { PagesParams, PagesTools } from './PagesTab';
import { shareTitle } from './ShareScreen';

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
