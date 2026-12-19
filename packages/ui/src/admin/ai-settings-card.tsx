import { modelsKey, modelsRequest } from '@wikistow/client/ai-models';
import { queryOptions, useMutation, useQueryClient } from '@tanstack/react-query';
import { adminRoutes, type aiRoutes } from '@wikistow/contracts';
import { RefreshCw } from 'lucide-react';
import { useId, useRef, useState, type ReactNode } from 'react';
import type { z } from 'zod';
import { FormMessage } from '@/components/layout/auth-card';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Combobox } from '@/components/ui/combobox';
import { Label } from '@/components/ui/label';
import { Picker, type PickerOption } from '@/components/ui/picker';
import { api } from '../api';
import { aiStatusQuery } from '../ai/session';
import { useReauth } from '../auth/reauth';
import { errorMessage } from '../errors';
import {
  FromEnvironment,
  SecretField,
  secretFrom,
  secretValue,
  TextField,
  type Secret,
} from './fields';
import { useT } from '../i18n';
import { shellText } from '../lib/shell-text';

type Ai = z.output<typeof adminRoutes.AdminAiSettings>;
type Field = Ai['environment'][number];

export const aiSettingsQuery = queryOptions({
  queryKey: ['admin', 'ai-settings'],
  queryFn: () => api.call(adminRoutes.getAiSettings),
});

const styles = (): readonly PickerOption<aiRoutes.AiStyle>[] => [
  { value: 'openai', label: shellText('admin.ai.openai') },
  { value: 'anthropic', label: 'Anthropic' },
];

const BASE_URLS: Record<aiRoutes.AiStyle, string> = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com',
};

const VARIABLES: Record<Field, string> = {
  style: 'AI_API_STYLE',
  baseUrl: 'AI_BASE_URL',
  apiKey: 'AI_API_KEY',
  model: 'AI_MODEL',
  maxOutputTokens: 'AI_MAX_OUTPUT_TOKENS',
  requestsPerMinute: 'AI_REQUESTS_PER_MINUTE',
};

/** A failed check in an administrator's words, with the provider's own if it gave any. */
function checkFailure(code: aiRoutes.AiProviderFailure, detail: string | undefined) {
  const failure = shellText(`admin.ai.failure.${code === 'too-long' ? 'failed' : code}`);
  return detail ? `${failure} ${shellText('admin.ai.providerSaid', { detail })}` : failure;
}

/** A whole number of at least 1, null when empty, or undefined when it isn't one. */
function count(text: string): number | null | undefined {
  if (text.trim() === '') return null;
  const value = Number(text);
  return Number.isInteger(value) && value >= 1 && value <= 1_000_000 ? value : undefined;
}

/**
 * The AI provider people's assistants use. Fields an `AI_*` variable sets
 * are read-only; the key is write-only. The model field lists the
 * provider's models, fetched by the server with the form's style, base URL
 * and key, once it's focused or on Refresh; any name can still be typed.
 * Save and Check connection use what the form holds now.
 */
export function AiSettingsCard({ ai }: { ai: Ai }) {
  const { t } = useT('shell');
  const id = useId();
  const queryClient = useQueryClient();
  const withReauth = useReauth();
  const fixed = (field: Field) => ai.environment.includes(field);
  const [style, setStyle] = useState(ai.style);
  const [baseUrl, setBaseUrl] = useState(ai.baseUrl ?? '');
  const [apiKey, setApiKey] = useState<Secret>(secretFrom(ai.apiKeySaved));
  const [model, setModel] = useState(ai.model ?? '');
  const [maxOutputTokens, setMaxOutputTokens] = useState(String(ai.maxOutputTokens ?? ''));
  const [requestsPerMinute, setRequestsPerMinute] = useState(String(ai.requestsPerMinute ?? ''));
  const [message, setMessage] = useState<{ tone: 'error' | 'notice'; text: ReactNode } | null>(
    null,
  );

  const urlInvalid = baseUrl.trim() !== '' && !/^https?:\/\/[^\s/]+/i.test(baseUrl.trim());
  const tokens = count(maxOutputTokens);
  const perMinute = count(requestsPerMinute);
  const invalid = urlInvalid || tokens === undefined || perMinute === undefined;

  /** The form's values; the server ignores fields the environment sets. */
  const form = () => ({
    style,
    baseUrl: baseUrl.trim() || null,
    apiKey: secretValue(apiKey),
    model: model.trim() || null,
    maxOutputTokens: tokens,
    requestsPerMinute: perMinute,
  });

  const models = useMutation({
    mutationFn: (body: z.input<typeof adminRoutes.listAiModels.body>) =>
      withReauth(() => api.call(adminRoutes.listAiModels, { body })),
  });
  // What the list shown was fetched for, so focusing again doesn't refetch it.
  const listedFor = useRef<string | null>(null);
  const canList = (fixed('style') || style !== null) && (fixed('baseUrl') || baseUrl.trim() !== '');
  function listModels(again = false) {
    const body = modelsRequest(
      { style, baseUrl, apiKey: secretValue(apiKey) },
      { style: fixed('style'), baseUrl: fixed('baseUrl') },
    );
    if (!body) return;
    const key = modelsKey(body);
    if (!again && key === listedFor.current) return;
    listedFor.current = key;
    models.mutate(body);
  }
  const listing = models.data;
  const modelStatus = models.isPending ? (
    t('admin.ai.gettingModels')
  ) : listing && !listing.ok ? (
    <span className="text-destructive">
      {listing.reason} {t('admin.ai.typeModel')}
    </span>
  ) : models.error ? (
    <span className="text-destructive">{errorMessage(models.error)}</span>
  ) : !canList ? (
    t('admin.ai.chooseToList')
  ) : null;

  const save = useMutation({
    mutationFn: () => withReauth(() => api.call(adminRoutes.updateAiSettings, { body: form() })),
    onMutate: () => setMessage(null),
    onSuccess: (saved) => {
      queryClient.setQueryData(aiSettingsQuery.queryKey, saved);
      // What the rest of the app shows: the assistant, Agents, Settings.
      void queryClient.invalidateQueries({ queryKey: aiStatusQuery.queryKey });
      setApiKey(secretFrom(saved.apiKeySaved));
      setMessage({ tone: 'notice', text: t('admin.ai.saved') });
    },
    onError: (caught) => setMessage({ tone: 'error', text: errorMessage(caught) }),
  });
  const check = useMutation({
    mutationFn: () => withReauth(() => api.call(adminRoutes.checkAi, { body: form() })),
    onMutate: () => setMessage(null),
    onSuccess: (result) =>
      setMessage(
        result.ok
          ? { tone: 'notice', text: t('admin.ai.connected') }
          : { tone: 'error', text: checkFailure(result.code, result.detail) },
      ),
    onError: (caught) => setMessage({ tone: 'error', text: errorMessage(caught) }),
  });
  const busy = save.isPending || check.isPending;

  return (
    <Card className="rounded-card shadow-card">
      <CardHeader>
        <CardTitle className="text-lg font-extrabold">{t('admin.ai.title')}</CardTitle>
        <CardDescription>{ai.enabled ? t('admin.ai.on') : t('admin.ai.off')}</CardDescription>
      </CardHeader>
      <CardContent>
        <form
          className="grid max-w-md gap-4"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (!invalid) save.mutate();
          }}
        >
          {fixed('style') ? (
            <FromEnvironment label={t('admin.ai.style')} variable={VARIABLES.style} />
          ) : (
            <div className="grid gap-2">
              <Label htmlFor={`${id}-style`}>{t('admin.ai.style')}</Label>
              <Picker
                id={`${id}-style`}
                label={t('admin.ai.style')}
                value={style}
                options={styles()}
                onChange={setStyle}
              />
            </div>
          )}
          {fixed('baseUrl') ? (
            <FromEnvironment label={t('admin.ai.baseUrl')} variable={VARIABLES.baseUrl} />
          ) : (
            <TextField
              id={`${id}-base-url`}
              label={t('admin.ai.baseUrl')}
              value={baseUrl}
              onChange={setBaseUrl}
              placeholder={BASE_URLS[style ?? 'openai']}
              error={urlInvalid ? t('admin.ai.urlInvalid') : undefined}
            />
          )}
          {fixed('apiKey') ? (
            <FromEnvironment label={t('admin.ai.apiKey')} variable={VARIABLES.apiKey} />
          ) : (
            <SecretField
              id={`${id}-api-key`}
              label={t('admin.ai.apiKey')}
              saved={ai.apiKeySaved}
              value={apiKey}
              onChange={setApiKey}
            />
          )}
          {fixed('model') ? (
            <FromEnvironment label={t('admin.ai.model')} variable={VARIABLES.model} />
          ) : (
            <div className="grid gap-2">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor={`${id}-model`}>{t('admin.ai.model')}</Label>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={!canList || urlInvalid || models.isPending}
                  onClick={() => listModels(true)}
                >
                  <RefreshCw aria-hidden />
                  {t('admin.ai.refresh')}
                </Button>
              </div>
              <Combobox
                id={`${id}-model`}
                value={model}
                onChange={setModel}
                options={
                  listing?.ok
                    ? listing.models.map(({ id, name }) => ({ value: id, label: name }))
                    : undefined
                }
                onFocus={() => listModels()}
                counted={(count, matched) =>
                  matched === null
                    ? t('admin.ai.models', { count })
                    : t('admin.ai.modelsMatched', { count, matched })
                }
                status={
                  <p className="text-sm text-muted-foreground">
                    {modelStatus ?? t('admin.ai.toolCalls')}
                  </p>
                }
              />
            </div>
          )}
          <div className="grid grid-cols-2 gap-3">
            {fixed('maxOutputTokens') ? (
              <FromEnvironment
                label={t('admin.ai.longestReply')}
                variable={VARIABLES.maxOutputTokens}
              />
            ) : (
              <TextField
                id={`${id}-tokens`}
                label={t('admin.ai.longestReplyTokens')}
                value={maxOutputTokens}
                onChange={setMaxOutputTokens}
                placeholder="4096"
                inputMode="numeric"
                error={tokens === undefined ? t('admin.ai.wholeNumber') : undefined}
              />
            )}
            {fixed('requestsPerMinute') ? (
              <FromEnvironment
                label={t('admin.ai.perMinute')}
                variable={VARIABLES.requestsPerMinute}
              />
            ) : (
              <TextField
                id={`${id}-per-minute`}
                label={t('admin.ai.perMinutePerson')}
                value={requestsPerMinute}
                onChange={setRequestsPerMinute}
                placeholder="30"
                inputMode="numeric"
                error={perMinute === undefined ? t('admin.ai.wholeNumber') : undefined}
              />
            )}
          </div>
          {message && <FormMessage tone={message.tone}>{message.text}</FormMessage>}
          <div className="flex flex-wrap gap-2">
            <Button
              type="submit"
              disabled={busy || ai.environment.length === adminRoutes.AiField.options.length}
            >
              {t('admin.ai.save')}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={busy || invalid}
              onClick={() => check.mutate()}
            >
              {t('admin.ai.check')}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
