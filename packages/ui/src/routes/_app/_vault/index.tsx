import { spaceOperations } from '@wikistow/client';
import { structureRoutes } from '@wikistow/contracts';
import { createFileRoute, redirect } from '@tanstack/react-router';
import { quietApi } from '../../../api';
import { connection } from '../../../data/connection';
import { spaceOrderQuery, spacesQuery } from '../../../data/queries';
import { i18n, textLocale } from '../../../i18n';
import { vaultStore } from '../../../vault/store';

/**
 * Home opens the first space, creating "Personal" if there is none yet. The
 * home space, which the list always puts first, is known from the order
 * alone: the list, which opens every space's name, loads with the space
 * opened rather than before it (#943). Offline, or sent home from the home
 * space as gone, it goes by the list.
 */
export const Route = createFileRoute('/_app/_vault/')({
  beforeLoad: async ({ context, location }) => {
    const vault = vaultStore.get();
    if (vault.status !== 'unlocked') return;
    // From the server only: failing, or offline, home goes by the list, as
    // it did before. What's kept may name a home space it kept nothing of.
    // Quietly: a proxy's error here mustn't take the app offline, which
    // would send the list's read to what's kept, perhaps nothing yet.
    const homeId = connection.get().online
      ? await quietApi
          .call(structureRoutes.spaceOrder)
          .then((order) => order.homeId)
          .catch(() => null)
      : null;
    // Not the home space just left as gone: the list leaves out a space
    // whose name the server can't serve, and opens the first it lists.
    if (homeId && location.state.leftSpace !== homeId)
      throw redirect({ to: '/s/$spaceId', params: { spaceId: homeId } });
    let spaces = await context.queryClient.fetchQuery(spacesQuery(vault.ctx));
    if (spaces.length === 0) {
      // Named in the language shown (English under the pseudo-language); it is
      // the person's own name from then on.
      await spaceOperations.createSpace(vault.ctx, {
        name: i18n.t('space.personal', { ns: 'routes', lng: textLocale() }),
        emoji: '🏠',
      });
      // It is the home space now, which the rail may have asked about already.
      void context.queryClient.invalidateQueries({ queryKey: spaceOrderQuery(vault.ctx).queryKey });
      spaces = await context.queryClient.fetchQuery({ ...spacesQuery(vault.ctx), staleTime: 0 });
    }
    const [first] = spaces;
    if (first) throw redirect({ to: '/s/$spaceId', params: { spaceId: first.id } });
  },
});
