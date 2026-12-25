import { useMutation, useQuery } from '@tanstack/react-query';
import { aiRoutes } from '@wikistow/contracts';
import { useId, useState } from 'react';
import { FormMessage } from '@/components/layout/auth-card';
import { Button } from '@/components/ui/button';
import { api } from '../api';
import { Trans } from 'react-i18next';
import { errorMessage } from '../errors';
import { formatLocale, useT } from '../i18n';
import { SettingRow } from '../settings/rows';
import { aiFailureText } from './failure';
import { aiStatusQuery } from './session';

/** Where a conversation goes. `host` is the provider's, from `aiStatusQuery`. */
export function AiWhere({ host }: { host: string }) {
  const { t } = useT('settings');
  return (
    <p className="text-sm wrap-anywhere text-muted-foreground">
      <Trans
        t={t}
        i18nKey="ai.disclosure.where"
        components={{ host: <strong className="text-foreground">{host}</strong> }}
      />
    </p>
  );
}

/**
 * Where a conversation goes and how long it lasts, for anyone about to
 * send one. `host` is the provider's, from `aiStatusQuery`.
 */
export function AiDisclosure({ host }: { host: string }) {
  const { t } = useT('settings');
  return (
    <div className="grid gap-1.5 text-sm text-muted-foreground">
      <AiWhere host={host} />
      <p>{t('ai.disclosure.kept')}</p>
    </div>
  );
}

/**
 * Settings' AI assistant row: the server's AI provider, model and host, a
 * connection check, and Where it goes, which shows the disclosure in place.
 */
export function AiSettings() {
  const { t } = useT('settings');
  const { data, error } = useQuery(aiStatusQuery);
  const check = useMutation({ mutationFn: () => api.call(aiRoutes.check) });
  const [disclosed, setDisclosed] = useState(false);
  const disclosure = useId();

  if (error)
    return (
      <SettingRow
        id="ai-provider"
        name={t('sections.ai.title')}
        state={<FormMessage>{errorMessage(error)}</FormMessage>}
      />
    );
  if (!data) return null;
  if (!data.enabled) {
    return (
      <SettingRow id="ai-provider" name={t('ai.settings.off')} state={t('ai.settings.offState')} />
    );
  }
  return (
    <SettingRow
      id="ai-provider"
      name={t(`ai.settings.style.${data.style}`)}
      state={
        <Trans
          t={t}
          i18nKey="ai.settings.state"
          values={{ host: data.host, tokens: data.maxOutputTokens.toLocaleString(formatLocale()) }}
          components={{ model: <span className="font-mono">{data.model}</span> }}
        />
      }
      action={
        <>
          {check.isPending && (
            <span className="text-sm text-muted-foreground">{t('ai.settings.checking')}</span>
          )}
          {check.data?.ok && !check.isPending && (
            <span
              role="status"
              className="rounded-full bg-status-published px-2.5 py-[3px] text-[12.5px] font-bold text-status-published-foreground"
            >
              {t('ai.settings.connected')}
            </span>
          )}
          <Button
            variant="outline"
            size="sm"
            disabled={check.isPending}
            onClick={() => check.mutate()}
          >
            {t('ai.settings.check')}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            aria-expanded={disclosed}
            aria-controls={disclosed ? disclosure : undefined}
            onClick={() => setDisclosed(!disclosed)}
          >
            {t('ai.settings.where')}
          </Button>
        </>
      }
    >
      {check.data && !check.data.ok && !check.isPending && (
        <FormMessage>{aiFailureText(t, check.data.code, check.data.detail)}</FormMessage>
      )}
      {check.error && <FormMessage>{errorMessage(check.error)}</FormMessage>}
      {disclosed && (
        <div id={disclosure}>
          <AiDisclosure host={data.host} />
        </div>
      )}
    </SettingRow>
  );
}
