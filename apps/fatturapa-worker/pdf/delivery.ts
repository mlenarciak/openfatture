import type { Content, TDocumentDefinitions, TableCell } from 'pdfmake/interfaces';
import type { ItalianAddress } from '@openfatture/domain';
import type { DeliveryPdfRequest } from '../src/contract.js';
import { ACCENT, GRAY, INK, LIGHT, RULE, WARN, date, decimal, eyebrow as label, layout, numeric, printDocument, wrap } from './document.js';

function address(value: ItalianAddress) {
  return [value.street, value.street_number].filter(Boolean).join(' ') + '\n' +
    [value.postal_code, value.city, '(' + value.province + ')', value.country].join(' ');
}
const eyebrow = (text: string) => label(text, 0);
const line = (text: string): Content => ({ text: wrap(text, 21), color: GRAY, margin: [0, 3, 0, 0], fontSize: 9 });
const bar = (width = 515): Content => ({ canvas: [{ type: 'line', x1: 0, y1: 0, x2: width, y2: 0, lineWidth: 0.7, lineColor: RULE }] });

/** Every page identifies the shipment and its state. No price, internal attachment or link is printed. */
export function deliveryDefinition(input: DeliveryPdfRequest): TDocumentDefinitions {
  const { status, issuer, buyer, shipping, number, reference } = input;
  const en = input.locale === 'en', test = input.mode === 'test';
  const l = (it: string, english: string) => en ? english : it;
  const title = l('Documento di trasporto', 'Delivery note');
  const day = date(input.date, en);
  const state = {
    draft: l('BOZZA · SENZA NUMERO', 'DRAFT · UNNUMBERED'),
    cancelled: l('ANNULLATO', 'CANCELLED'),
    issued: l('Emesso', 'Issued'),
    dispatched: l('Partenza registrata', 'Dispatch recorded'),
  }[status];
  const inactive = status === 'draft' || status === 'cancelled';
  const caution = test || inactive;
  const stamp = test ? 'TEST' : inactive ? state : '';
  const warning = l('Non usare per il trasporto', 'Do not use for transport');
  const id = number ?? l('Senza numero', 'Unnumbered');
  const flag = (test ? 'TEST   /   ' : '') + state;
  function business(label: string, party: DeliveryPdfRequest['buyer'], rea?: DeliveryPdfRequest['issuer']['rea']): Content {
    const details = [
      l('P. IVA ', 'VAT ') + party.vat_number,
      party.tax_code && l('C.F. ', 'Tax code ') + party.tax_code,
    ].filter(Boolean).join('   ·   ');
    const register = rea ? [
      'REA ' + rea.office + ' ' + rea.number,
      rea.share_capital && l('Cap. soc. ', 'Capital ') + decimal(rea.share_capital, en, 2) + ' €',
      rea.sole_shareholder === 'SU' && l('Socio unico', 'Sole shareholder'),
      rea.liquidation_status === 'LS' && l('In liquidazione', 'In liquidation'),
    ].filter(Boolean).join('   ·   ') : '';
    return { stack: [
      eyebrow(label), { text: wrap(party.name, 18), fontSize: 12, bold: true }, line(address(party.address)), line(details),
      ...(register ? [line(register)] : []),
    ] };
  }
  const trip = [
    l('Vendita', 'Sale'),
    { seller: l('Trasporto a cura del cedente', 'Seller transport'), buyer: l('Trasporto a cura del cliente', 'Buyer transport'),
      carrier: l('Trasporto con vettore', 'Via carrier') }[shipping.transport_by],
    shipping.freight && (shipping.freight === 'collect' ? l('Porto assegnato', 'Freight collect') : l('Porto franco', 'Prepaid freight')),
  ].filter(Boolean).join('   ·   ');
  const start = shipping.starts_at ? day + '  ' + new Intl.DateTimeFormat('it-IT', {
    timeZone: 'Europe/Rome', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).format(new Date(shipping.starts_at)) + l('  (Roma)', '  (Rome)') : '____ / ____ / ________     ____ : ____';
  const packing = [l('Colli ', 'Packages ') + shipping.packages, shipping.weight_kg && decimal(shipping.weight_kg, en) + ' kg'].filter(Boolean).join('   ·   ');
  const labels = ['#', l('Merce', 'Goods'), l('Unità', 'Unit'), l('Quantità', 'Quantity')];
  const headings: TableCell[] = labels.map((text, i) => ({
    text, color: ACCENT, fontSize: 8.5, bold: true, fillColor: LIGHT, alignment: i === 3 ? 'right' : 'left',
  }));
  const items = input.lines.map(({ description, unit, quantity, item_code }, index): TableCell[] => [
    { text: String(index + 1), color: GRAY, fontSize: 9 },
    { stack: [{ text: wrap(description, 28) }, ...(item_code ? [{ text: wrap(item_code, 28), margin: [0, 3, 0, 0] as [number, number, number, number], fontSize: 8, color: GRAY }] : [])] },
    { text: wrap(unit, 5), fontSize: 9 }, numeric(decimal(quantity, en), 97, true),
  ]);
  const signatures = [l('Cedente', 'Seller'), l('Vettore o conducente', 'Carrier or driver'), l('Destinatario', 'Recipient')];
  const content: Content[] = [
    { columns: [
      { stack: [eyebrow(title), { text: id, fontSize: 22, bold: true }] },
      { stack: [eyebrow(l('Data', 'Date')), { text: day, fontSize: 16, bold: true }], width: 'auto', alignment: 'right' },
    ] },
    { text: l('Riferimento  ', 'Reference  ') + wrap(reference, 42), color: GRAY, margin: [0, 5, 0, 18] },
    { columns: [business(l('Cedente', 'Seller'), issuer, issuer.rea), business(l('Cessionario', 'Buyer'), buyer)], columnGap: 24 },
    { margin: [0, 15, 0, 15], stack: [bar()] },
    { columns: [
      { stack: [
        eyebrow(l('Luogo di consegna', 'Ship to')), { text: wrap(address(shipping.destination), 19), bold: true, fontSize: 11 },
        { stack: [eyebrow(l('Inizio trasporto', 'Transport starts'))], margin: [0, 13, 0, 0] }, { text: start },
      ] },
      { stack: [
        eyebrow(l('Trasporto', 'Transport')), { text: trip }, line(packing), line(shipping.appearance),
      ] },
    ], columnGap: 24 },
    ...(shipping.carrier ? [{ stack: [business(l('Vettore', 'Carrier'), shipping.carrier)], margin: [0, 13, 0, 0] as [number, number, number, number] }] : []),
    { margin: [0, 18, 0, 0], layout, table: { widths: [15, '*', 50, 97], headerRows: 1, keepWithHeaderRows: 1, dontBreakRows: true, body: [headings, ...items] } },
    { unbreakable: true, margin: [0, 20, 0, 0], stack: [
      eyebrow(l('Firme per la consegna', 'Handover signatures')),
      { columns: signatures.map(text => ({ stack: [bar(152), line(text)] })), columnGap: 25, margin: [0, 36, 0, 0] },
      { text: l('Data e ora di ricezione', 'Date and time received') + '    ____ / ____ / ________     ____ : ____', color: GRAY, margin: [0, 17, 0, 0] },
    ] },
  ];
  return {
    pageSize: 'A4', pageMargins: [40, 69, 40, 65], compress: true, content,
    info: { title: flag + '  ·  ' + title + '  ·  ' + id, creationDate: new Date(input.updated), creator: 'OpenFatture', producer: 'OpenFatture' },
    defaultStyle: { font: 'Roboto', fontSize: 9.5, color: INK, lineHeight: 1.12 },
    ...(caution ? { watermark: { text: stamp, color: ACCENT, opacity: 0.1, angle: -42, bold: true, fontSize: stamp.length > 12 ? 36 : 74 } } : {}),
    header: () => ({ margin: [40, 26, 40, 0], stack: [
      { columns: [
        { text: 'DDT   /   ' + id + '   ·   ' + day, bold: true, color: ACCENT, fontSize: 9 },
        { text: flag, color: caution ? WARN : GRAY, width: 'auto', fontSize: 9, bold: true },
      ], margin: [0, 0, 0, 9] },
      bar(),
    ] }),
    footer: (page, count) => ({ margin: [40, 8, 40, 0], stack: [
      bar(),
      { columns: [
        { text: caution ? flag + '   ·   ' + warning : title + '   ·   ' + id, color: caution ? WARN : GRAY, bold: caution, fontSize: 8.5 },
        { text: l('Pagina ', 'Page ') + page + ' / ' + count, width: 'auto', color: ACCENT, bold: true, fontSize: 8.5 },
      ], margin: [0, 8, 0, 4] },
      { text: l('Dati SHA-256  ', 'Terms SHA-256  ') + input.terms_sha256 + '     ·     v' + input.revision, color: GRAY, fontSize: 7.5 },
    ] }),
  };
}

export const renderDelivery = (input: DeliveryPdfRequest) => printDocument(deliveryDefinition(input));
