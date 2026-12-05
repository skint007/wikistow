import { Check, Copy } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { useT } from '../i18n';

/** Copies a code block's text, as written, showing a check for a moment once it's copied. */
export function CopyCode({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const { t } = useT('page');
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <Button
      type="button"
      size="icon-xs"
      variant="ghost"
      aria-label={copied ? t('copyCode.copied') : t('copyCode.copy')}
      data-hint={t('copyCode.copy')}
      onClick={() => void navigator.clipboard.writeText(text).then(() => setCopied(true))}
    >
      {copied ? <Check strokeWidth={1.75} /> : <Copy strokeWidth={1.75} />}
    </Button>
  );
}
