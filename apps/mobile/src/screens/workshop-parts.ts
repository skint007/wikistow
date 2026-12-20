// What the workshop's screens share (#1272): the drafts' query key, how a
// request signs the phone out when the session ended, and how a failure
// is said.
import type { QueryClient } from '@tanstack/react-query';
import { ApiError } from '@wikistow/client/api';
import { pluginMessage } from '../plugin-settings';
import type { Words } from '../words';
import type { PagesTools } from './PagesTab';
import { Asset } from 'expo-asset';
import { File } from 'expo-file-system';

/** The SDK reference the workshop's model reads, built by `apps/mobile-editor` as text. */
const REFERENCE = require('../../assets/editor/workshop-reference.txt') as number;

let referenceText: Promise<string> | null = null;
/** The SDK's guide, host interface and theme tokens, read once from the app's files. */
export function workshopReference(): Promise<string> {
  referenceText ??= (async () => {
    const asset = Asset.fromModule(REFERENCE);
    await asset.downloadAsync();
    if (!asset.localUri) throw new Error('The SDK reference is missing');
    return new File(asset.localUri).text();
  })();
  referenceText.catch(() => {
    referenceText = null;
  });
  return referenceText;
}

/** The person's drafts, most recently changed first, as the web's `draftsQuery`. */
export const DRAFTS_KEY = ['plugin-drafts'];

/** Whether `error` is the server saying the session ended. */
export const ended = (error: unknown) =>
  error instanceof ApiError && error.code === 'unauthenticated';

/**
 * Run `send`, and sign the phone out if the server says the session ended,
 * as the assistant's and the plugins' screens do.
 */
export async function signedIn<T>(tools: PagesTools, send: () => Promise<T>): Promise<T> {
  try {
    return await send();
  } catch (error) {
    if (ended(error)) tools.signedOut();
    throw error;
  }
}

/** What went wrong, in the phone's words where it has them, else as the workshop said it. */
export function workshopMessage(words: Words, error: unknown): string {
  const said = pluginMessage(words, error);
  if (said !== words.authErrors.generic || error instanceof ApiError) return said;
  return error instanceof Error && error.message ? error.message : said;
}

/**
 * Read `queryKey` afresh after a change: a read still on its way from
 * before the change is cancelled first, so its older answer can't land
 * after the change and stand for what the server has now.
 */
export async function afresh(
  queries: QueryClient,
  queryKey: readonly unknown[],
  exact = false,
): Promise<void> {
  await queries.cancelQueries({ queryKey, exact });
  await queries.invalidateQueries({ queryKey, exact });
}
