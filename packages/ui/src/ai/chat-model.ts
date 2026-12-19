import type { TFunction } from 'i18next';
import { toolActivityOf } from '@wikistow/client/assistant';

export { foldDiff, lineDiff, toolResults, type DiffLine } from '@wikistow/client/assistant';

/**
 * What a tool call did, in a few words, for the chat's activity lines, in
 * the language shown: "Searched for “soup”". A tool the catalog doesn't
 * know shows its name.
 */
export function toolActivity(t: TFunction<'settings'>, name: string, input: unknown): string {
  const activity = toolActivityOf(name, input);
  if (!activity) return name;
  const { tool, unnamed, values } = activity;
  return unnamed ? t(`chat.toolUnnamed.${tool as 'read_file'}`) : t(`chat.tool.${tool}`, values);
}
