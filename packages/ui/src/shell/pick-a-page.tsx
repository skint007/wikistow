import { useT } from '../i18n';

/** What a space shows with no page open, the app's own `space.home`. */
export function PickAPage() {
  const { t } = useT('shell');
  return (
    <section className="grid h-full place-items-center rounded-card bg-card p-8 text-center shadow-card">
      <div className="grid max-w-sm gap-2">
        <h1 className="text-xl font-extrabold">{t('pickAPage.title')}</h1>
        <p className="text-sm text-muted-foreground">{t('pickAPage.note')}</p>
      </div>
    </section>
  );
}
