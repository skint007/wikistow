// You → AI assistant (#1274), as the web's Settings row
// (`packages/ui/src/ai/ai-settings.tsx`): the server's AI provider, model
// and host, which whoever runs the server sets up (Administration →
// Settings), a check of the connection, and where a conversation goes.
import { useMutation, useQuery } from '@tanstack/react-query';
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

export function AiSettingsSection({ tools, you }: { tools: PagesTools; you: YouTools }) {
  const { data, error, dataUpdatedAt } = useQuery(aiStatusOptions(tools));
  // Drawn afresh when the server's answer is read again, as after Administration
  // saved the provider: a check of the one before says nothing of it.
  return <AiRow key={dataUpdatedAt} tools={tools} you={you} data={data} error={error} />;
}

function AiRow({
  tools,
  you,
  data,
  error,
}: {
  tools: PagesTools;
  you: YouTools;
  data: z.output<typeof aiRoutes.AiStatus> | undefined;
  error: unknown;
}) {
  const parts = useParts();
  const { words, library } = tools;
  const w = words.assistant;
  // Through a client that waits as long as Administration's check (`ADMIN_WAIT_MS`): the
  // server waits for the provider, which may take longer than other requests' deadline.
  const api = useMemo(() => adminApi(you.security.session, you.security.send), [you]);
  const check = useMutation({
    mutationFn: () =>
      api.call(aiRoutes.check).catch((error: unknown) => {
        if (endedSession(error)) tools.signedOut();
        throw error;
      }),
  });
  const lib = library.assistant;
  return (
    <SettingsSection title={w.settingsTitle} testID="ai-settings">
      {error ? (
        <SettingRow
          testID="ai-provider"
          name={w.settingsTitle}
          state={w.statusFailed}
          openLabel={words.security.open}
          closeLabel={words.security.close}
        />
      ) : !data ? null : !data.enabled ? (
        <SettingRow
          testID="ai-provider"
          name={w.settingsOff}
          state={w.settingsOffState}
          openLabel={words.security.open}
          closeLabel={words.security.close}
        />
      ) : (
        <SettingRow
          testID="ai-provider"
          name={data.style === 'anthropic' ? w.styleAnthropic : w.styleOpenai}
          state={filled(w.settingsState, {
            model: data.model,
            host: data.host,
            tokens: data.maxOutputTokens.toLocaleString(),
          })}
          openLabel={words.security.open}
          closeLabel={words.security.close}
        >
          <View style={parts.stack}>
            {check.isPending && <Hint>{w.checking}</Hint>}
            {check.data?.ok && !check.isPending && (
              <Notice testID="ai-connected">{w.connected}</Notice>
            )}
            {check.data && !check.data.ok && !check.isPending && (
              <Problem>
                {failureText(
                  w,
                  check.data.code,
                  lib.failureDetail(check.data.code, check.data.detail),
                )}
              </Problem>
            )}
            {check.error && <Problem>{words.authErrors.generic}</Problem>}
            <Button
              testID="ai-check"
              quiet
              label={w.check}
              busy={check.isPending}
              onPress={() => check.mutate()}
            />
            <Line muted>{filled(w.disclosureWhere, { host: data.host })}</Line>
            <Line muted>{w.disclosureKept}</Line>
          </View>
        </SettingRow>
      )}
    </SettingsSection>
  );
}
