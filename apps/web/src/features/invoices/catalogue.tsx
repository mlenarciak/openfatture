import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BookOpen, BookmarkPlus, Check, LoaderCircle, Pencil, Plus } from 'lucide-react';
import type { components } from '@/api/v1-schema';
import { unwrap, v1 } from '@/api/v1-client';
import { TextField } from '@/components/form-fields';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { errorMessage, useI18n } from '@/i18n';
import { keys, newLine, type LineDraft } from './model';
import { AmountField, formatAmount, fromValue } from './money';
import { Pager, usePages } from './pagination';
import { Failure, Pending } from './routes';

type Product = components['schemas']['Product'];

/** Store only the description and unit price. Neither a customer nor a quantity belongs to the catalogue. */
export function SaveLine({ company, line, label }: { company: string; line: LineDraft; label: string }) {
  const i18n = useI18n();
  const { t } = i18n;
  const cache = useQueryClient();
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState('');
  const [failure, setFailure] = useState('');
  const name = line.description.trim();
  const price = line.price.value;
  const key = JSON.stringify([name, price]);
  if (!name || !price || price.startsWith('-')) return null;
  const done = saved === key;
  async function save() {
    if (!price || saving || done) return;
    setSaving(true); setFailure('');
    try {
      await unwrap(v1().POST('/v1/products', { body: { name, unit_price: price } }));
      void cache.invalidateQueries({ queryKey: keys.products(company) });
      setSaved(key);
    } catch (error) { setFailure(errorMessage(error, i18n)); }
    finally { setSaving(false); }
  }
  const Icon = done ? Check : saving ? LoaderCircle : BookmarkPlus;
  return <div>
    <Button type="button" variant="ghost" size="sm" onClick={() => void save()} disabled={saving || done}>
      <Icon className={saving ? 'spin' : undefined} aria-hidden="true" data-icon="inline-start" />
      {t(done ? 'catalogue.saved' : 'catalogue.save')}<span className="sr-only"> {label}</span>
    </Button>
    {failure && <p role="alert" className="form-failure">{failure}</p>}
  </div>;
}

/** Catalogue entries are shortcuts. Inserting a line takes a copy, so editing the entry never reprices a draft. */
export function Catalogue({ company, insert, onChange }: { company: string; insert: (line: LineDraft) => void; onChange: () => void }) {
  const { t, locale } = useI18n();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<Product>();
  const [notice, setNotice] = useState('');
  const pages = usePages(company);
  const cache = useQueryClient();
  const busy = useRef(false);
  const inserted = useRef(false);
  const products = useQuery({
    queryKey: [...keys.products(company), pages.cursor], enabled: open,
    queryFn: () => unwrap(v1().GET('/v1/products', { params: { query: { limit: 8, cursor: pages.cursor } } })),
  });
  const choose = (item: Product) => {
    inserted.current = true;
    setOpen(false);
    insert({ ...newLine(locale), description: item.name, price: fromValue(item.unit_price, locale, 'price') });
  };
  return <Dialog open={open} onOpenChange={value => {
    if (busy.current) return;
    setOpen(value); setEditing(undefined); setNotice('');
    if (value) { inserted.current = false; pages.reset(); }
  }}>
    <DialogTrigger asChild><Button type="button" variant="outline"><BookOpen data-icon="inline-start" aria-hidden="true" />{t('catalogue.open')}</Button></DialogTrigger>
    <DialogContent className="catalogue-dialog" onCloseAutoFocus={event => {
      if (inserted.current) event.preventDefault();
    }}>
      <DialogHeader>
        <DialogTitle>{t(editing ? 'catalogue.edit' : 'catalogue.title')}</DialogTitle>
        <DialogDescription>{t('catalogue.lead')}</DialogDescription>
      </DialogHeader>
      {editing ? <ProductEditor item={editing} onBusy={value => { busy.current = value; }} onClose={message => {
        if (message) { onChange(); void cache.invalidateQueries({ queryKey: keys.products(company) }); }
        setEditing(undefined); setNotice(message ?? '');
        requestAnimationFrame(() => pages.top.current?.focus());
      }} /> : <div ref={pages.top} tabIndex={-1} aria-busy={products.isFetching}>
        {notice && <p role="status">{notice}</p>}
        {products.isPending ? <Pending /> : products.error ? <Failure error={products.error} retry={() => void products.refetch()} /> : <>
          {products.data.data.length ? <ul>{products.data.data.map(item => <li key={item.id}>
            <div><strong>{item.name}</strong><p className="money">{formatAmount(item.unit_price, locale, 'price')} €</p></div>
            <div className="flex flex-wrap gap-2">
              {!item.unit_price.startsWith('-') && <Button type="button" size="sm" variant="outline" onClick={() => choose(item)}>
                <Plus data-icon="inline-start" aria-hidden="true" />{t('catalogue.insert')}<span className="sr-only"> {item.name}</span>
              </Button>}
              <Button type="button" size="sm" variant="ghost" onClick={() => { setEditing(item); setNotice(''); }}>
                <Pencil data-icon="inline-start" aria-hidden="true" />{t('catalogue.edit')}<span className="sr-only"> {item.name}</span>
              </Button>
            </div>
          </li>)}</ul> : <p>{t('catalogue.empty')}</p>}
          <Pager pages={pages} next={products.data.next_cursor} />
        </>}
      </div>}
    </DialogContent>
  </Dialog>;
}

function ProductEditor({ item, onBusy, onClose }: { item: Product; onBusy: (busy: boolean) => void; onClose: (message?: string) => void }) {
  const i18n = useI18n();
  const { t, locale } = i18n;
  const [name, setName] = useState(item.name);
  const [price, setPrice] = useState(() => fromValue(item.unit_price, locale, 'price'));
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const [deleting, setDeleting] = useState(false);
  const params = { path: { id: item.id } };
  const changed = name.trim() !== item.name || price.value !== item.unit_price;
  async function commit() {
    if (busy) return;
    setBusy(true); onBusy(true); setFailure('');
    try {
      if (deleting) await unwrap(v1().DELETE('/v1/products/{id}', { params }));
      else {
        const body = { ...(name.trim() !== item.name ? { name: name.trim() } : {}), ...(price.value !== item.unit_price ? { unit_price: price.value } : {}) };
        await unwrap(v1().PATCH('/v1/products/{id}', { params, body }));
      }
      onClose(t(deleting ? 'catalogue.removed' : 'catalogue.updated'));
    } catch (error) { setFailure(errorMessage(error, i18n)); }
    finally { onBusy(false); setBusy(false); }
  }
  const refused = busy || (!deleting && (!changed || !price.value || !name.trim()));
  return <form className="grid gap-4" onSubmit={event => { event.preventDefault(); if (!refused) void commit(); }}>
    {deleting ? <p>{t('catalogue.confirm', { name: item.name })}</p> : <>
      <TextField autoFocus label={t('invoices.editor.line.description')} value={name} onChange={event => setName(event.target.value)} disabled={busy} />
      <AmountField kind="price" label={t('invoices.editor.line.price')} amount={price} onAmount={setPrice} disabled={busy}
        error={!price.value && price.text ? t('invoices.editor.errors.price.invalid') : undefined} />
    </>}
    {failure && <p role="alert" className="form-failure">{failure}</p>}
    <div className="flex flex-wrap gap-2">
      <Button type="button" variant="outline" disabled={busy} onClick={() => deleting ? setDeleting(false) : onClose()}>{t('common.cancel')}</Button>
      {!deleting && <Button type="button" variant="ghost" disabled={busy} onClick={() => setDeleting(true)}>{t('catalogue.remove')}</Button>}
      <Button type="submit" variant={deleting ? 'destructive' : 'default'} disabled={refused}>
        {busy && <LoaderCircle className="spin" data-icon="inline-start" aria-hidden="true" />}{t(deleting ? 'catalogue.remove' : 'customers.form.update')}
      </Button>
    </div>
  </form>;
}
