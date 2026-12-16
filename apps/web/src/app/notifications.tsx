import { useCallback, useEffect, useRef, useState } from 'react';
import { CircleCheck, CircleX, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n';
import './notifications.css';

type Notice = { id: number; message: string; error: boolean };

/** The demo and legacy workspace publish plain success and error messages. Keep them inside the
 * active workspace. No global queue, stored messages or separate theme listener. */
export function useNotifications() {
  const count = useRef(0);
  const [items, setItems] = useState<Notice[]>([]);
  const notify = useCallback((message: string, error = false) => {
    const item = { id: ++count.current, message, error };
    setItems(current => [...current.slice(-2), item]);
  }, []);
  const dismiss = useCallback((id: number) => setItems(current => current.filter(item => item.id !== id)), []);
  return { items, notify, dismiss };
}

export function Notifications({ items, dismiss }: ReturnType<typeof useNotifications>) {
  const { t } = useI18n();
  const region = useRef<HTMLElement>(null);
  const previous = useRef<HTMLElement | null>(null);
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  // Removing the focused or hovered button can omit its blur / leave event. The next notice still needs a timer.
  useEffect(() => {
    if (!items.length) { setFocus(false); setHover(false); }
  }, [items.length]);
  useEffect(() => {
    function focusLatest(event: KeyboardEvent) {
      if (!event.altKey || event.code !== 'KeyT' || event.defaultPrevented) return;
      const button = region.current?.querySelector<HTMLButtonElement>('button');
      if (!button) return;
      event.preventDefault();
      if (document.activeElement instanceof HTMLElement && !region.current?.contains(document.activeElement)) {
        previous.current = document.activeElement;
      }
      button.focus();
    }
    window.addEventListener('keydown', focusLatest);
    return () => window.removeEventListener('keydown', focusLatest);
  }, []);
  return <section ref={region} className="notices" aria-keyshortcuts="Alt+T" aria-label={t('common.notifications')}
    onPointerEnter={() => setHover(true)} onPointerLeave={() => setHover(false)}
    onFocus={() => setFocus(true)} onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) setFocus(false);
    }} onKeyDown={event => {
      if (event.key === 'Escape' && items.length) {
        dismiss(items[items.length - 1]!.id);
        previous.current?.focus();
      }
    }}>
    {items.map(item => <Message key={item.id} item={item} paused={hover || focus} dismiss={dismiss} />)}
  </section>;
}

function Message({ item, paused, dismiss }: { item: Notice; paused: boolean; dismiss: (id: number) => void }) {
  const { t } = useI18n();
  useEffect(() => {
    if (paused || item.error) return;
    const timer = setTimeout(() => dismiss(item.id), 6000);
    return () => clearTimeout(timer);
  }, [paused, item, dismiss]);
  const Icon = item.error ? CircleX : CircleCheck;
  return <div className="notice" role={item.error ? 'alert' : 'status'}>
    <Icon size={18} aria-hidden="true" />
    <span>{item.message}</span>
    <Button size="icon-sm" variant="ghost" aria-label={t('common.closeNotification')} onClick={() => dismiss(item.id)}>
      <X aria-hidden="true" />
    </Button>
  </div>;
}
