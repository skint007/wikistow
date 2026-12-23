// You → AI assistant (#1274), as the web's Settings row
// (`packages/ui/src/ai/ai-settings.tsx`): the server's AI provider, model
// and host, which whoever runs the server sets up (Administration →
// Settings), a check of the connection, and where a conversation goes.
import { useMutation, useMutationState, useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { adminApi } from '../admin';
import type { YouTools } from './YouTab';
import { aiRoutes } from '@wikistow/contracts';
import type { z } from 'zod';
import { View } from 'react-native';
import { failureText } from '../assistant';
import { filled } from '../words';
import { aiStatusOptions, endedSession } from './AssistantScreen';
import type { PagesTools } from './PagesTab';
import { Button, Problem } from './parts';
import { Hint, Notice, SettingRow, SettingsSection } from './settings-parts';
import { Line, useStyles as useParts } from './sharing-parts';

/** The checks of the connection, one at a time. */
const CHECK = ['ai-check'];

export function AiSettingsSection({ tools, you }: { tools: PagesTools; you: YouTools }) {
  const { data, error, dataUpdatedAt } = useQuery(aiStatusOptions(tools));
  // Drawn afresh when the server's answer is read again, as after Administration
  // saved the provider: a check of the one before says nothing of it.
  return (
    <AiRow
      key={dataUpdatedAt}
      tools={tools}
      you={you}
      data={data}
      readAt={dataUpdatedAt}
      error={error}
    />
  );
}

function AiRow({
  tools,
  you,
  data,
  readAt,
  error,
}: {
  tools: PagesTools;
  you: YouTools;
  data: z.output<typeof aiRoutes.AiStatus> | undefined;
  /** When the server's answer was read, which a check is of. */
  readAt: number;
  error: unknown;
}) {
  const parts = useParts();
  const { words, library } = tools;
  const w = words.assistant;
  // Through a client that waits as long as Administration's check (`ADMIN_WAIT_MS`): the
  // server waits for the provider, which may take longer than other requests' deadline.
  const api = useMemo(() => adminApi(you.security.session, you.security.send), [you]);
  const { mutate } = useMutation({
    mutationKey: CHECK,
    mutationFn: (_readAt: number) =>
      api.call(aiRoutes.check).catch((error: unknown) => {
        if (endedSession(error)) tools.signedOut();
        throw error;
      }),
  });
  // Read from the queries' own store, not this screen's: going back while the
  // provider is asked neither loses its answer nor lets it be asked again.
  const checks = useMutationState({
    filters: { mutationKey: CHECK },
    select: ({ state }) => ({
      status: state.status,
      data: state.data as z.output<(typeof aiRoutes.check)['response']> | undefined,
      of: state.variables as number | undefined,
    }),
  });
  const checking = checks.some(({ status }) => status === 'pending');
  const last = checks.at(-1);
  const check = !checking && last?.of === readAt ? last : null;
  const lib = library.assistant;
  const name = !data?.enabled
    ? w.settingsOff
    : data.style === 'anthropic'
      ? w.styleAnthropic
      : w.styleOpenai;
  if (error) return <Problem>{w.statusFailed}</Problem>;
  if (!data) return null;
  return (
    <View style={parts.stack} testID="ai-settings">
      <SettingsSection>
        <SettingRow
          testID="ai-provider"
          name={name}
          state={
            data.enabled
              ? filled(w.settingsState, {
                  model: data.model,
                  host: data.host,
                  tokens: data.maxOutputTokens.toLocaleString(),
                })
              : w.settingsOffState
          }
        />
      </SettingsSection>
      {data.enabled && (
        <>
          {checking && <Hint>{w.checking}</Hint>}
          {check?.data?.ok && <Notice testID="ai-connected">{w.connected}</Notice>}
          {check?.data && !check.data.ok && (
            <Problem>
              {failureText(
                w,
                check.data.code,
                lib.failureDetail(check.data.code, check.data.detail),
              )}
            </Problem>
          )}
          {check?.status === 'error' && <Problem>{words.authErrors.generic}</Problem>}
          <Button
            testID="ai-check"
            quiet
            label={w.check}
            busy={checking}
            onPress={() => mutate(readAt)}
          />
          <Line muted>{filled(w.disclosureWhere, { host: data.host })}</Line>
          <Line muted>{w.disclosureKept}</Line>
        </>
      )}
    </View>
  );
}
