import { WorkshopChat as WorkshopChatModel } from '@wikistow/client/workshop';
import sdkGuide from '@wikistow/plugin-sdk/README.md?raw';
import hostTypes from '@wikistow/plugin-sdk/src/host.ts?raw';
import themeTokens from '@wikistow/plugin-sdk/src/theme.ts?raw';
import { openAiSession } from '../ai/session';
import { api } from '../api';
import { errorMessage } from '../errors';
import { readPage } from '../plugins/pages';
import { vaultStore } from '../vault/store';
import { Workshop } from './workshop';
import { i18n } from '../i18n';

export type { Keeping, WorkshopTurn } from '@wikistow/client/workshop';

/** What the workshop's conversation says of itself, in the language shown. */
const chatText = i18n.getFixedT(null, 'plugins', 'workshopChat');

const REFERENCE = [
  sdkGuide,
  '--- @wikistow/plugin-sdk host interface (src/host.ts) ---',
  hostTypes,
  '--- Theme tokens (src/theme.ts) ---',
  themeTokens,
].join('\n\n');

/**
 * A conversation that builds a plugin in a workshop (#257) in the web app:
 * the client's (`WorkshopChat`), on the web's workshop, the vault's AI
 * session, and a real page read as Include reads it.
 */
export class WorkshopChat extends WorkshopChatModel {
  declare readonly workshop: Workshop;

  /** `sharedBy` names whoever shared the draft, or is null for the person's own. */
  constructor(draftId: string, sharedBy: string | null = null) {
    super({
      draftId,
      api,
      workshop: (after) => new Workshop(draftId, after, sharedBy),
      openSession: openAiSession,
      reference: () => REFERENCE,
      readPage: async (page) => {
        const vault = vaultStore.get();
        if (vault.status !== 'unlocked') throw new Error('The vault is locked');
        const { version } = await readPage({ id: 'workshop' }, vault.ctx, page as never);
        return version;
      },
      words: {
        tooLong: () => chatText('tooLong'),
        notKept: (why) => chatText('notKept', { why }),
        stillWriting: () => chatText('stillWriting'),
      },
      errorMessage,
    });
  }
}
