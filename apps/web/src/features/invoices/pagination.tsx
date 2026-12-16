import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight } from 'lucide-react';
import { useI18n } from '@/i18n';
import { Button } from '@/components/ui/button';

/** Cursors belong to their exact filter set. A filtered page can be empty and still have a successor. */
export function usePages(filters: string) {
  const [history, setHistory] = useState<{ filters: string; cursors: string[] }>({ filters, cursors: [] });
  const stack = history.filters === filters ? history.cursors : [];
  const top = useRef<HTMLDivElement>(null);
  useEffect(() => { setHistory({ filters, cursors: [] }); }, [filters]);
  function move(cursors: string[]) {
    setHistory({ filters, cursors });
    top.current?.focus();
  }
  return {
    top, index: stack.length + 1, cursor: stack.at(-1),
    previous: () => move(stack.slice(0, -1)), next: (cursor: string) => move([...stack, cursor]), reset: () => setHistory({ filters, cursors: [] }),
  };
}

export function Pager({ pages, next }: { pages: ReturnType<typeof usePages>; next?: string | null }) {
  const { t } = useI18n();
  if (pages.index === 1 && !next) return null;
  return <div className="list-pages">
    <Button type="button" variant="outline" size="sm" disabled={pages.index === 1} onClick={pages.previous}><ArrowLeft data-icon="inline-start" aria-hidden="true" />{t('workspace.prev')}</Button>
    <span role="status">{t('workspace.page', { number: pages.index })}</span>
    <Button type="button" variant="outline" size="sm" disabled={!next} onClick={() => { if (next) pages.next(next); }}>{t('workspace.next')}<ArrowRight data-icon="inline-end" aria-hidden="true" /></Button>
  </div>;
}
