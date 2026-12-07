import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { LoaderCircle, Plus, Search } from 'lucide-react';
import type { Client, ClientInput } from '@openfatture/domain';
import { request } from '@/api';
import { useI18n } from '@/i18n';
import { useWorkspace } from '@/app/workspace';
import { Empty, ErrorNotice, FormError, FormField, Loading, Modal, PageHeader, initials } from '@/components/app-ui';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { FieldGroup } from '@/components/ui/field';

export function Clients() {
  const query = useQuery({ queryKey: ['clients'], queryFn: () => request<Client[]>('/api/clients') });
  const { t } = useI18n();
  const [search, setSearch] = useState('');
  const [creating, setCreating] = useState(false);
  const clients = (query.data ?? []).filter(c => `${c.name} ${c.vatNumber} ${c.email}`.toLowerCase().includes(search.toLowerCase()));
  return <><PageHeader eyebrow={t('clients.eyebrow')} title={t('clients.title')} description={t('clients.description')}><Button className="" onClick={() => setCreating(true)} variant="default"><Plus data-icon="inline-start" />{t('clients.new')}</Button></PageHeader><Card className="panel"><div className="list-toolbar"><h2>{t('clients.heading')} <Badge className="count" variant="outline">{query.data?.length ?? 0}</Badge></h2><label className="search-field"><Search size={17} /><Input aria-label={t('clients.search.label')} value={search} onChange={e => setSearch(e.target.value)} placeholder={t('clients.search.placeholder')} /></label></div>{query.isPending ? <Loading /> : query.error ? <ErrorNotice error={query.error} retry={() => void query.refetch()} /> : clients.length ? <div className="client-grid">{clients.map(client => <article className="client-card" key={client.id}><div className="client-card-top"><span className="client-avatar">{initials(client.name)}</span><span className="client-country">{client.address.country}</span></div><h3>{client.name}</h3><a href={`mailto:${client.email}`}>{client.email}</a><dl><div><dt>{t('clients.card.vatNumber')}</dt><dd>{client.vatNumber}</dd></div><div><dt>{t('clients.card.recipientCode')}</dt><dd>{client.recipientCode}</dd></div><div><dt>{t('clients.card.location')}</dt><dd>{client.address.city} ({client.address.province})</dd></div></dl></article>)}</div> : <Empty title={t('clients.empty.title')} description={t('clients.empty.description')} />}</Card>{creating && <ClientModal onClose={() => setCreating(false)} />}</>;
}

function ClientModal({ onClose }: { onClose: () => void }) {
  const { notify } = useWorkspace();
  const { t } = useI18n();
  const cache = useQueryClient();
  const create = useMutation({
    mutationFn: (body: ClientInput) => request<Client>('/api/clients', { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: async () => { await cache.invalidateQueries(); notify(t('clients.form.added')); onClose(); },
  });
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const field = (name: string) => String(data.get(name) ?? '').trim();
    create.mutate({
      name: field('name'), email: field('email'), vatNumber: field('vatNumber'), recipientCode: field('recipientCode').toUpperCase(),
      ...(field('taxCode') ? { taxCode: field('taxCode').toUpperCase() } : {}),
      address: { street: field('street'), city: field('city'), postalCode: field('postalCode'), province: field('province').toUpperCase(), country: 'IT' },
    });
  }
  return <Modal title={t('clients.form.title')} subtitle={t('clients.form.subtitle')} onClose={onClose}><form onSubmit={submit}><div className="modal-body"><FieldGroup className="form-grid"><FormField label={t('clients.form.name')} className="full-width"><Input name="name" required minLength={2} maxLength={160} placeholder={t('clients.form.namePlaceholder')} /></FormField><FormField label={t('clients.form.email')}><Input name="email" type="email" required placeholder={t('clients.form.emailPlaceholder')} /></FormField><FormField label={t('clients.form.vatNumber')}><Input name="vatNumber" inputMode="numeric" required pattern="[0-9]{11}" placeholder={t('clients.form.vatNumberPlaceholder')} /></FormField><FormField label={t('clients.form.taxCode')}><Input name="taxCode" pattern="[A-Za-z0-9]{11,16}" maxLength={16} /></FormField><FormField label={t('clients.form.recipientCode')}><Input name="recipientCode" required pattern="[A-Za-z0-9]{7}" defaultValue="0000000" maxLength={7} /></FormField><FormField label={t('clients.form.street')} className="full-width"><Input name="street" required placeholder={t('clients.form.streetPlaceholder')} /></FormField><FormField label={t('clients.form.city')}><Input name="city" required /></FormField><FormField label={t('clients.form.postalCode')}><Input name="postalCode" required inputMode="numeric" pattern="[0-9]{5}" /></FormField><FormField label={t('clients.form.province')}><Input name="province" required pattern="[A-Za-z]{2}" maxLength={2} placeholder={t('clients.form.provincePlaceholder')} /></FormField><FormField label={t('clients.form.country')}><Input value={t('clients.form.countryItaly')} disabled /></FormField></FieldGroup><FormError error={create.error} /></div><div className="modal-footer"><Button type="button" className="" onClick={onClose} variant="outline">{t('common.cancel')}</Button><Button className="" disabled={create.isPending} variant="default">{create.isPending ? <LoaderCircle className="spin" size={16} /> : <Plus size={16} />}{t('clients.form.submit')}</Button></div></form></Modal>;
}
