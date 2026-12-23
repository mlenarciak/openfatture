/** A printable courtesy copy. The only resources available to the renderer are its bundled fonts.
 * Input values only become text. In particular no customer field becomes a link, image or PDF command. */
import pdfMake from 'pdfmake/build/pdfmake.js';
import fonts from 'pdfmake/build/vfs_fonts.js';
import type { Content, ContentText, CustomTableLayout, TDocumentDefinitions, TableCell } from 'pdfmake/interfaces';
import { condizioniPagamentoList, modalitaPagamentoList } from '@openfatture/domain/codes';
import type { PdfRequest } from '../src/contract.js';
import { parties, type PartyCard } from './parties.js';

// Use the self-contained build in the offline worker. No network, local file resolution or runtime font path.
pdfMake.addVirtualFileSystem(fonts);
pdfMake.setUrlAccessPolicy(() => false);

const INK = '#1c1834', GRAY = '#524f65', ACCENT = '#5025b6', RULE = '#dfddea', LIGHT = '#f2effc';
const WARN = '#882e14';
const TEST = 'TEST – documento non valido ai fini fiscali';
const PRO_FORMA = 'Pro forma – documento non valido ai fini fiscali';
const layout: CustomTableLayout = {
  hLineWidth: i => i === 0 ? 0 : 0.6, hLineColor: () => RULE, vLineWidth: () => 0,
  paddingLeft: () => 7, paddingRight: () => 7, paddingTop: () => 7, paddingBottom: () => 7,
};
const labels = {
  draft: ['Bozza senza numero', 'Unnumbered draft'],
  finalized: ['Finalizzata', 'Finalized'],
  submitting: ['Invio allo SdI in corso', 'Sending to SdI'],
  submitted: ['In attesa di esito SdI', 'Awaiting SdI outcome'],
  delivered: ['Consegnata', 'Delivered'],
  not_delivered: ['Mancata consegna', 'Not delivered'],
  rejected: ['Scartata dallo SdI', 'Rejected by SdI'],
  transmission_failed: ['Invio non riuscito', 'Transmission failed'],
} as const;

// Work directly on decimal strings. The source amounts already include every rounding and derived line.
function decimal(value: string, english: boolean, min = 0) {
  if (!/^-?\d+(?:\.\d+)?$/.test(value)) throw new Error('Invalid invoice decimal');
  const [whole, cents = ''] = value.split('.');
  const fraction = cents.replace(/0+$/, '').padEnd(min, '0');
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g, english ? ',' : '.') + (fraction ? (english ? '.' : ',') + fraction : '');
}
function date(value: string, english: boolean) {
  const [year, month, day] = value.split('-');
  return english ? day + ' ' + 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ')[Number(month) - 1] + ' ' + year : day + '/' + month + '/' + year;
}
const wrap = (value: string, size = 27) => value.replace(new RegExp('\\S{' + size + '}(?=\\S)', 'gu'), '$&\u200b');
const note = (text: string): Content => ({ text: wrap(text, 60), fontSize: 8.5, lineHeight: 1.24, color: GRAY, margin: [0, 3, 0, 0] });
const eyebrow = (text: string): Content => ({ text: text.toUpperCase(), fontSize: 8, characterSpacing: 0.8, color: ACCENT, bold: true, margin: [0, 0, 0, 5] });
const numeric = (text: string, width: number, bold = false): ContentText => ({
  text, alignment: 'right', bold, noWrap: true, fontSize: Math.min(9.5, width / (text.length * 0.57)),
});

export async function definition(input: PdfRequest): Promise<TDocumentDefinitions> {
  const { invoice, status, mode, locale } = input;
  const en = locale === 'en', test = mode === 'test', draft = status === 'draft';
  const foreign = invoice.customer_details.type.startsWith('foreign_');
  const l = (it: string, english: string) => en ? english : it;
  const both = (it: string, english: string) => foreign ? it + ' / ' + english : l(it, english);
  const offer = input.status === 'quote' ? input.quote : undefined;
  const number = 'number' in input ? input.number : undefined;
  const title = offer ? both('Preventivo', 'Quote') : draft ? 'Pro forma' : invoice.type === 'credit_note' ? both('Nota di credito', 'Credit note')
    : invoice.type === 'debit_note' ? both('Nota di debito', 'Debit note')
      : invoice.document_type === 'TD24' ? both('Fattura differita', 'Deferred invoice') : both('Fattura', 'Invoice');
  const money = (s: string) => decimal(s, en, 2);
  const euro = (s: string) => en ? '€' + money(s) : money(s) + ' €';
  const pct = (s: string) => decimal(s, en) + '%';
  const when = (s: string) => date(s, en);
  const { seller, buyer } = await parties(input);
  const issued = status === 'delivered' || status === 'not_delivered';
  const failed = status === 'rejected' || status === 'transmission_failed';
  const state = status === 'quote' ? l('Valido fino al ', 'Valid through ') + when(input.quote.valid_until)
    : status === 'delivered' && foreign ? l('Accettata dallo SdI', 'Accepted by SdI') : l(labels[status][0], labels[status][1]);
  const kind = offer ? l('Preventivo · Senza valore fiscale', 'Quote · No fiscal validity') : draft ? l(PRO_FORMA, 'Pro forma – no fiscal validity') : both('Copia di cortesia', 'Courtesy copy');
  const rows: Content[] = [];
  function card(label: string, party: PartyCard): Content {
    const rea = party.rea;
    const legal = rea ? [
      'REA ' + rea.office + ' ' + rea.number, rea.capital && l('Capitale sociale ', 'Share capital ') + euro(rea.capital),
      rea.sole === 'SU' && l('Socio unico', 'Sole shareholder'),
      rea.liquidation === 'LS' && l('In liquidazione', 'In liquidation'),
    ].filter(Boolean).join(' · ') : '';
    return { stack: [
      eyebrow(label),
      { text: wrap(party.name), fontSize: 12, bold: true, lineHeight: 1.07, margin: [0, 0, 0, 4] },
      { text: wrap(party.address) + '\n' + wrap(party.town), color: GRAY, lineHeight: 1.2 },
      ...(party.vat ? [note(l('P. IVA ', 'VAT ID ') + party.vat)] : []),
      ...(party.tax ? [note(l('C.F. ', 'Tax code ') + party.tax)] : []),
      ...(legal ? [note(legal)] : []),
    ] };
  }
  rows.push({
    columns: [
      { text: title, width: '*', fontSize: title.length > 23 ? 19 : 27, bold: true },
      ...(number ? [{ stack: [eyebrow(both('Numero', 'Number')), { text: number, bold: true, fontSize: 13 }], width: 'auto' as const }] : []),
      { stack: [eyebrow(both('Data', 'Date')), { text: when(invoice.date), bold: true, fontSize: 13 }], width: 'auto' },
    ], columnGap: 25, margin: [0, 3, 0, 22],
  });
  if (offer) rows.push({
    columns: [
      { stack: [eyebrow(l('Riferimento', 'Reference')), { text: wrap(offer.reference, 34), bold: true, fontSize: 11 }], width: '*' },
      { stack: [eyebrow(l('Valido fino al', 'Valid through')), { text: when(offer.valid_until), bold: true, fontSize: 11 }], width: 'auto' },
    ], columnGap: 20, margin: [0, 0, 0, 18],
  });
  rows.push({ columns: [card(both('Fornitore', 'Supplier'), seller), card(both('Cliente', 'Customer'), buyer)], columnGap: 28, margin: [0, 0, 0, 12] });
  const related = invoice.related_document;
  if (related) rows.push(note(l('Documento collegato ', 'Related document ') + related.number + ' · ' + when(related.date) +
    (related.sdi_id ? ' · SdI ' + related.sdi_id : '')));
  const ref = invoice.references;
  for (const [label, value] of [[l('Ordine', 'Order'), ref?.purchase_order], [l('Contratto', 'Contract'), ref?.contract],
    [l('Convenzione', 'Agreement'), ref?.agreement]] as const) {
    if (value) rows.push(note([label + ' ' + value.id, value.date && when(value.date), value.cig && 'CIG ' + value.cig, value.cup && 'CUP ' + value.cup].filter(Boolean).join(' · ')));
  }

  for (const delivery of ref?.delivery_notes ?? []) {
    const lines = delivery.lines.length === invoice.lines.length ? l('tutte le righe', 'all lines')
      : (delivery.lines.length === 1 ? l('riga ', 'line ') : l('righe ', 'lines ')) + delivery.lines.join(', ');
    rows.push(note([l('DDT n. ', 'DDT no. ') + delivery.number, when(delivery.date), lines].join(' · ')));
  }

  function table(names: string[], widths: (number | '*')[], body: TableCell[][], numericFrom: number): Content {
    const head: TableCell[] = names.map((value, i) => ({ text: value, alignment: i >= numericFrom ? 'right' : 'left',
      color: ACCENT, bold: true, fillColor: LIGHT, fontSize: 8.5 }));
    return { layout, margin: [0, 9, 0, 5], table: { widths, headerRows: 1, keepWithHeaderRows: 1, dontBreakRows: true, body: [head, ...body] } };
  }
  const lines = invoice.lines.map((line): TableCell[] => {
    const details = [
      line.item_code,
      line.period && when(line.period.from) + ' – ' + when(line.period.to),
      line.discounts?.map(d => l('Sconto ', 'Discount ') + (d.percent !== undefined ? pct(d.percent) : euro(d.amount!))).join(' · '),
    ].filter(Boolean).join(' · ');
    const vat = [pct(line.vat.rate), line.vat.nature].filter(Boolean).join('\n');
    return [
      { stack: [{ text: wrap(line.description, 23), lineHeight: 1.18 }, ...(details ? [{ text: wrap(details, 23), color: GRAY, fontSize: 8, margin: [0, 4, 0, 0] as [number, number, number, number] }] : [])] },
      { stack: [numeric(decimal(line.quantity ?? '1', en), 53), ...(line.unit ? [{ text: line.unit, color: GRAY, fontSize: 8, alignment: 'right' as const }] : [])] },
      numeric(money(line.unit_price), 88), { text: vat, alignment: 'right', fontSize: 8.5 }, numeric(money(line.amount), 86, true),
    ];
  });
  rows.push(table([both('Descrizione', 'Description'), both('Q.tà', 'Qty'), both('Prezzo unit.', 'Unit price'), both('IVA', 'VAT'), both('Importo', 'Amount') + ' · EUR'],
    ['*', 53, 88, 43, 86], lines, 1));
  rows.push(table([both('Riepilogo IVA', 'VAT summary'), both('Imponibile', 'Net') + ' · EUR', both('IVA', 'VAT') + ' · EUR'],
    ['*', 106, 91], invoice.vat_summary.map(vat => [
      { text: wrap([pct(vat.rate), vat.nature, vat.legal_reference, vat.esigibilita && l('Esigibilità ', 'Chargeability ') + vat.esigibilita].filter(Boolean).join(' · '), 33), fontSize: 8.5 },
      numeric(money(vat.taxable_amount), 106), numeric(money(vat.vat_amount), 91),
    ]), 1));

  const t = invoice.totals;
  const pay: Content[] = [eyebrow(offer ? l('Condizioni proposte', 'Proposed terms') : both('Pagamento', 'Payment'))];
  const p = invoice.payment;
  if (p?.method) {
    const method = modalitaPagamentoList.entries.find(item => item.code === p.method);
    pay.push({ text: method ? both(method.label.it, method.label.en) + ' · ' + p.method : p.method, bold: true });
  }
  if (p?.terms) {
    const terms = condizioniPagamentoList.entries.find(item => item.code === p.terms);
    pay.push(note(terms ? both(terms.label.it, terms.label.en) + ' · ' + p.terms : p.terms));
  }
  if (p?.due_date) pay.push({ text: (offer ? l('Pagamento previsto', 'Proposed payment') : both('Scadenza', 'Due')) + '  ' + when(p.due_date), margin: [0, 4, 0, 0] });
  if (!offer && p?.iban) pay.push({ text: 'IBAN  ' + p.iban, margin: [0, 4, 0, 0], fontSize: 9 });
  if (pay.length === 1) pay.push({ text: l('Importi in euro', 'Amounts in euro'), color: GRAY });
  const totals: TableCell[][] = [];
  function total(label: string, value: string) {
    totals.push([{ text: label, color: GRAY, fontSize: 9 }, numeric(euro(value), 103)]);
  }
  total(l('Totale righe', 'Line subtotal'), t.lines);
  if (!/^0(?:\.0+)?$/.test(t.social_security)) total(l('Contributi', 'Contributions'), t.social_security);
  if (!/^0(?:\.0+)?$/.test(t.stamp_duty_recharge)) total(l('Bollo addebitato', 'Stamp duty charged'), t.stamp_duty_recharge);
  total(l('Totale IVA', 'Total VAT'), t.vat);
  total(l('Totale documento', 'Document total'), t.document_total);
  if (!/^0(?:\.0+)?$/.test(t.withholding)) total(l('Ritenute', 'Withholding'), t.withholding);
  const due = offer ? l('Netto previsto', 'Net quote') : invoice.type === 'credit_note' ? both('A credito', 'Credit') : both('Da pagare', 'Amount due');
  totals.push([{ text: due, color: ACCENT, bold: true, fontSize: 11 },
    { text: euro(t.amount_payable), color: ACCENT, bold: true, alignment: 'right', fontSize: euro(t.amount_payable).length > 14 ? 10 : 14, noWrap: true }]);
  rows.push({
    unbreakable: true, margin: [0, 13, 0, 10], columnGap: 18, columns: [
      { stack: pay, width: '*' }, { width: 254, layout: { ...layout, paddingTop: () => 4, paddingBottom: () => 4 },
        table: { widths: ['*', 103], body: totals } },
    ],
  });
  const duty = invoice.stamp_duty;
  const extras: Content[] = [];
  for (const item of invoice.social_security) extras.push(note(
    [l('Contributo', 'Contribution'), item.type, pct(item.rate), l('su', 'on'), euro(item.base), '·', euro(item.amount)].join(' ')));
  for (const item of invoice.withholding_taxes) extras.push(note(
    [l('Ritenuta', 'Withholding'), item.type, pct(item.rate), l('su', 'on'), euro(item.base), '·', euro(item.amount), '·', l('Causale', 'Reason'), item.causale].join(' ')));
  if (duty.applies) extras.push(note([duty.virtual ? l('Imposta di bollo virtuale', 'Virtual stamp duty') : l('Imposta di bollo', 'Stamp duty'),
    euro(duty.amount), duty.charged_to_customer ? l('inclusa nel totale', 'included in total') : l('a carico del fornitore', 'paid by supplier')].join(' · ')));
  for (const item of invoice.altri_dati_gestionali ?? []) extras.push(note(
    [item.type, item.text, item.number && decimal(item.number, en), item.date && when(item.date)].filter(Boolean).join(' · ')));
  for (const item of invoice.notes) extras.push(note(item.text));
  if (!draft && !test && issued && !foreign && (invoice.customer_details.type === 'it_individual' || status === 'not_delivered' || invoice.delivery.channel === 'none')) {
    extras.push(note(l('L’originale elettronico è disponibile nell’area riservata del sito dell’Agenzia delle Entrate.',
      'The original electronic invoice is available in your private area on the Italian Revenue Agency website.')));
  }
  if (extras.length) rows.push({ stack: [eyebrow(l('Diciture e note', 'Notes')), ...extras], margin: [0, 8, 0, 0] });

  if (offer) rows.push({
    unbreakable: true, margin: [0, 12, 0, 0], stack: [
      eyebrow(l('Impronta delle condizioni · SHA-256', 'Offer terms · SHA-256')),
      { text: offer.quote_sha256, fontSize: 8, color: GRAY },
    ],
  });
  const footer = test ? TEST : offer ? l('Preventivo senza valore fiscale · Nessun pagamento richiesto.', 'Quote with no fiscal validity · No payment requested.') : draft ? PRO_FORMA :
    failed ? l('Documento non emesso · Senza valore fiscale', 'Not issued · No fiscal validity') :
      issued ? l('Copia di cortesia · L’originale fiscale è il file XML.', 'Courtesy copy · The original fiscal document is the XML file.') :
        l('Copia di cortesia · Emissione non confermata dallo SdI.', 'Courtesy copy · Issuance not confirmed by SdI.');
  const watermark = test ? TEST : draft ? 'PRO FORMA' : failed ? l('NON EMESSA', 'NOT ISSUED') : undefined;
  return {
    pageSize: 'A4', pageMargins: [40, 74, 40, 62], compress: true,
    info: { creationDate: new Date(input.updated), title: offer ? title + ' ' + offer.reference : draft ? kind : title + ' ' + number, creator: 'OpenFatture', producer: 'OpenFatture' },
    defaultStyle: { font: 'Roboto', fontSize: 9.5, color: INK, lineHeight: 1.12 },
    ...(watermark ? { watermark: { text: watermark, color: failed && !test ? WARN : ACCENT, opacity: 0.1, angle: -42, bold: true, fontSize: test ? 29 : 64 } } : {}),
    header: page => ({
      margin: [40, 27, 40, 0], stack: [
        { columns: [
          { text: (test ? 'TEST  /  ' : '') + kind + (page > 1 && number ? '  ·  ' + number : ''), bold: true, color: ACCENT, fontSize: 9 },
          { text: offer ? state : [invoice.document_type, invoice.tax_regime, state].join('  ·  '), alignment: 'right', width: 'auto', fontSize: 8.5, color: failed ? WARN : GRAY },
        ], columnGap: 10 },
        { canvas: [{ type: 'line', x1: 0, y1: 10, x2: 515, y2: 10, lineWidth: 0.7, lineColor: RULE },
          { type: 'line', x1: 0, y1: 10, x2: 34, y2: 10, lineWidth: 2, lineColor: ACCENT }] },
      ],
    }),
    footer: (page, count) => ({
      margin: [40, 10, 40, 0], stack: [
        { canvas: [{ type: 'line', x1: 0, y1: 0, x2: 515, y2: 0, lineWidth: 0.7, lineColor: RULE }] },
        { columns: [
          { text: footer, fontSize: 8, color: failed ? WARN : GRAY },
          { text: l('Pagina ', 'Page ') + page + ' / ' + count, width: 'auto', bold: true, color: ACCENT, fontSize: 8 },
        ], margin: [0, 9, 0, 0] },
      ],
    }),
    content: rows,
  };
}

export async function renderPdf(request: PdfRequest): Promise<Buffer> {
  const spec = await definition(request);
  return Buffer.from(await pdfMake.createPdf(spec, { unbreakableOverflow: 'allowBreak' }).getBuffer());
}
