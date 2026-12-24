import { formatDecimal } from '@openfatture/domain/money';
import { Badge } from '@/components/ui/badge';
import { useI18n } from '@/i18n';
import type { Purchase, Terms } from './foreign-model';
import { euro } from './money';

export function Treatment({ type }: { type: Terms['assessment']['document_type'] }) {
  const { t } = useI18n();
  return <Badge variant={type ? 'outline' : 'secondary'} data-foreign={type ?? 'outside'}>
    {type ? t('foreign.draft', { type }) : t('foreign.excluded')}
  </Badge>;
}

export function Review({ terms }: { terms: Terms }) {
  const { t, date, locale } = useI18n();
  const { purchase, assessment: a, buyer } = terms;
  const { original, supplier, operation_on, lines } = purchase;
  const { identity: { name, vat_number }, seat } = buyer;
  const address = (value: typeof supplier.address) => [
    [value.street, value.street_number].filter(Boolean).join(' '),
    [value.postal_code, value.city].filter(Boolean).join(' '), value.country,
  ].join(' · ');
  const rate = (text: string) => formatDecimal(text, locale) + '%';
  return <>
    <div className="trade-parties foreign-amounts">
      <div><span>{t('foreign.cost')}</span><strong>{euro(a.supplier_amount, locale)}</strong></div>
      <div><span>{t('foreign.tax')}</span><strong>{euro(a.tax, locale)}</strong></div>
      {a.document_total && <div><span>{t('foreign.total')}</span><strong>{euro(a.document_total, locale)}</strong></div>}
      <div><span>{t('foreign.revenue')}</span><strong>{euro(a.revenue_effect, locale)}</strong></div>
    </div>
    <div className="trade-grid">
      <section className="trade-work foreign-main">
        <h2>{t('foreign.parties')}</h2>
        <div className="trade-parties">
          <div>
            <span>{t('foreign.supplier')}</span>
            <strong>{supplier.name}</strong>
            <span>{supplier.address.country} · {supplier.tax_id} · {supplier.tax_regime}</span>
            <span>{address(supplier.address)}</span>
          </div>
          <div>
            <span>{t('foreign.buyer')}</span>
            <strong>{name.denomination ?? [name.first_name, name.last_name].join(' ')}</strong>
            <span>{vat_number} · {buyer.tax_regime}</span>
            <span>{address(seat)}</span>
          </div>
        </div>
        <h2>{t('foreign.lines')}</h2>
        <ol className="foreign-lines">
          {lines.map((line, i) => <li key={i}>
            <span>{line.description}</span>
            <span>{rate(line.vat_rate)}</span>
            <strong>{euro(line.amount, locale)}</strong>
          </li>)}
        </ol>
        <div className="foreign-tax">
          {a.summaries.map(row => <div key={row.vat_rate}>
            <strong>{row.nature ?? rate(row.vat_rate)}</strong>
            <span>{row.nature ? t('foreign.cost') : t('foreign.net')} {euro(row.amount, locale)}</span>
            <span>{t('foreign.tax')} {euro(row.tax, locale)}</span>
          </div>)}
        </div>
        {a.tax !== '0.00' && <p>{t('foreign.separate')}</p>}
      </section>
      <div className="trade-work">
        <section className="trade-sheet foreign-original">
          <h2>{t('foreign.purchase')} · {original.number}</h2>
          <dl>
            <div><dt>{t('foreign.issued')}</dt><dd>{date(original.date, 'numeric')}</dd></div>
            <div><dt>{t('foreign.received')}</dt><dd>{date(original.received_on, 'numeric')}</dd></div>
            <div><dt>{t('foreign.operation')}</dt><dd>{date(operation_on, 'numeric')}</dd></div>
          </dl>
        </section>
        <section className="trade-sheet foreign-original">
          <h2>{t('foreign.treatment')}</h2>
          <strong>{t(`foreign.kinds.${purchase.kind}`)}</strong>
          {a.document_type && a.date_basis && a.document_date && a.reporting_target ? <>
            <dl>
              <div><dt>{t('foreign.proposed')}</dt><dd>{date(a.document_date, 'numeric')}</dd></div>
              <div><dt>{t('foreign.plan')}</dt><dd>{date(a.reporting_target, 'numeric')}</dd></div>
            </dl>
            <p>{t(`foreign.basis.${a.date_basis}`)} {t('foreign.planHint')}</p>
          </> : a.outside_limit && <p>{t('foreign.limit', { limit: euro(a.outside_limit, locale) })}</p>}
          {a.limit_source?.startsWith('https://') && <a href={a.limit_source} target="_blank" rel="noreferrer">{t('foreign.law')}</a>}
        </section>
      </div>
    </div>
  </>;
}

export function Evidence({ terms, source }: { terms: Terms; source?: Purchase }) {
  const { t, date } = useI18n();
  return <details className="trade-sheet foreign-evidence">
    <summary>{t('foreign.evidence')}</summary>
    {source && <p>{t('foreign.recorded', { date: date(source.reviewed_on, 'long') })} · {source.recorded.actor.id}</p>}
    {source && <p>{t('foreign.confirmed')}</p>}
    <dl>
      {source && <div><dt>{t('foreign.sourceId')}</dt><dd>{source.id}</dd></div>}
      {source?.self_invoice && <div><dt>{t('foreign.draftId')}</dt><dd>{source.self_invoice}</dd></div>}
      <div><dt>{t('foreign.rules')}</dt><dd>{terms.assessment.rules_version}</dd></div>
      <div><dt>{t('foreign.originalFile')} · {t('foreign.sha')}</dt><dd><code>{terms.purchase.original.sha256}</code></dd></div>
      <div><dt>{t('foreign.digest')} · {t('foreign.sha')}</dt><dd><code>{terms.review_sha256}</code></dd></div>
      {terms.example && <div>
        <dt>{t('foreign.xml')} · {terms.example.number} · {t('foreign.sha')}</dt>
        <dd><code>{terms.example.sha256}</code></dd>
        <dd>{terms.example.schemas.join(' · ')}</dd>
      </div>}
    </dl>
  </details>;
}
