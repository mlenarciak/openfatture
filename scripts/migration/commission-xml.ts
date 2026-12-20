/** Narrow structural and accounting checks for existing CC XML. No inference of applicable VAT or stamp duty. */
import {
  applyPercentage, decimalToUnits, lineTotal, percentageSchema, quantitySchema, todayInRome, unitPriceSchema,
} from '@openfatture/domain';
import {
  childAt, childrenOf, hasTestModeMarker, localName, located, parseFileName, parseXml, referenceSource, schemaIds,
  textAt, validateInvoiceXml, type Located,
} from '@openfatture/fatturapa';
import { hasLateProcessingInstruction } from '../../apps/api/src/sdi/soap.js';
import { bandSchema, check, Hold, type CommissionBatch, type CommissionReview } from './commission-model.js';

function matchParty(node: Located | undefined, expected: CommissionReview['supplier']) {
  const identity = childAt(node, 'DatiAnagrafici');
  const name = childAt(identity, 'Anagrafica');
  check(textAt(node, 'Sede', 'Nazione') === 'IT' && !childAt(node, 'StabileOrganizzazione')
    && !childAt(node, 'RappresentanteFiscale') && textAt(identity, 'IdFiscaleIVA', 'IdPaese') === 'IT'
    && textAt(identity, 'IdFiscaleIVA', 'IdCodice') === expected.vat
    && (textAt(identity, 'CodiceFiscale') ?? null) === expected.tax_code, 'roles');
  check('denomination' in expected ? textAt(name, 'Denominazione') === expected.denomination
    : textAt(name, 'Nome') === expected.first_name && textAt(name, 'Cognome') === expected.last_name, 'roles');
}

function only(node: Located | undefined, ...names: string[]) {
  check(node?.node.children?.every(child => names.includes(localName(child.name))), 'unsupported_xml');
}

const cents = (value: unknown) => decimalToUnits(value, 'amount');
const category = (rate: string, nature: string | null) => JSON.stringify([rate, nature]);

function checkAmounts(body: Located, document: CommissionReview['document']) {
  const general = childAt(body, 'DatiGenerali', 'DatiGeneraliDocumento');
  const goods = childAt(body, 'DatiBeniServizi');
  only(goods, 'DettaglioLinee', 'DatiRiepilogo');
  const bases = new Map<string, bigint>();
  const numbers = new Set<number>();
  let excluded = 0;
  for (const line of childrenOf(goods, 'DettaglioLinee')) {
    only(line, 'NumeroLinea', 'Descrizione', 'Quantita', 'UnitaMisura', 'PrezzoUnitario', 'PrezzoTotale', 'AliquotaIVA', 'Natura');
    const serial = Number(textAt(line, 'NumeroLinea'));
    check(!numbers.has(serial) && serial > 0, 'document');
    numbers.add(serial);
    const amount = lineTotal({
      quantity: quantitySchema.optional().parse(textAt(line, 'Quantita')),
      unit_price: unitPriceSchema.parse(textAt(line, 'PrezzoUnitario')),
    });
    check(cents(amount) > 0n && cents(amount) === cents(textAt(line, 'PrezzoTotale')), 'amount');
    const rate = percentageSchema.parse(textAt(line, 'AliquotaIVA'));
    const nature = textAt(line, 'Natura') ?? null;
    const key = category(rate, nature);
    if (nature === 'N1') excluded++;
    bases.set(key, (bases.get(key) ?? 0n) + cents(amount));
  }

  let total = 0n;
  const bands = childrenOf(goods, 'DatiRiepilogo').map(group => {
    only(group, 'AliquotaIVA', 'Natura', 'ImponibileImporto', 'Imposta', 'EsigibilitaIVA', 'RiferimentoNormativo');
    const parsed = bandSchema.safeParse({
      rate: textAt(group, 'AliquotaIVA'), nature: textAt(group, 'Natura') ?? null,
      taxable_amount: textAt(group, 'ImponibileImporto'), vat_amount: textAt(group, 'Imposta'),
      legal_reference: textAt(group, 'RiferimentoNormativo') ?? null, esigibilita: textAt(group, 'EsigibilitaIVA') ?? null,
    });
    check(parsed.success, 'vat');
    const band = parsed.data;
    const key = category(band.rate, band.nature);
    check((decimalToUnits(band.rate, 'percentage') === 0n) === !!band.nature
      && (!band.nature || band.legal_reference?.trim()), 'vat');
    check(bases.get(key) === cents(band.taxable_amount)
      && applyPercentage(band.taxable_amount, band.rate) === band.vat_amount, 'amount');
    bases.delete(key);
    total += cents(band.taxable_amount) + cents(band.vat_amount);
    return band;
  });
  check(!bases.size && JSON.stringify(bands) === JSON.stringify(document.vat_bands), 'vat');
  // In this subset only an expressly identified, distinct €2 N1 line can represent a recharge.
  const stamp = childAt(general, 'DatiBollo');
  const charged = document.stamp === 'recharged';
  check(document.stamp === 'none' ? !stamp : textAt(stamp, 'BolloVirtuale') === 'SI'
    && textAt(stamp, 'ImportoBollo') === '2.00', 'stamp');
  check(charged ? excluded === 1 && bands.length > 1 && bands.some(row => row.nature === 'N1' && row.taxable_amount === '2.00')
    : excluded === 0, 'stamp');
  check(total === cents(document.total) && textAt(general, 'ImportoTotaleDocumento') === document.total, 'amount');
  const payments = childrenOf(body, 'DatiPagamento');
  if (payments.length) {
    check(payments.length === 1 && childrenOf(payments[0], 'DettaglioPagamento').length === 1
      && textAt(payments[0], 'DettaglioPagamento', 'ImportoPagamento') === document.total, 'amount');
  }
}

export async function inspectCommission(
  invoice: Buffer, customer: CommissionBatch['customer'], review: CommissionReview, receivedAt: string,
) {
  const { channel, document } = review;
  const file = parseFileName(review.invoice.file_name);
  check(file.valid && file.extension === 'xml', 'container');
  check(file.country === 'IT' && file.id === channel.transmitter, 'channel');
  check(!hasLateProcessingInstruction(invoice), 'invalid_xml');
  const root = await parseXml(invoice).catch(() => { throw new Hold('invalid_xml'); });
  const doc = located(root);
  check(!hasTestModeMarker(root), 'test_material');
  check(localName(root.name) === 'FatturaElettronica' && root.attributes?.versione === 'FPR12'
    && !childAt(doc, 'Signature') && childrenOf(doc, 'FatturaElettronicaBody').length === 1
    && childrenOf(doc, 'FatturaElettronicaHeader').length === 1, 'unsupported_xml');
  const reception_date = todayInRome(new Date(receivedAt));
  const schemas = schemaIds.filter(id => {
    const source = referenceSource(id);
    return source.root === 'FatturaElettronica' && source.reception && source.reception.from <= reception_date
      && (!source.reception.to || reception_date <= source.reception.to);
  });
  check(schemas.length === 1, 'unsupported_xml');
  const report = await validateInvoiceXml(invoice, { schemas, reception_date, file: { name: review.invoice.file_name, size: invoice.length } });
  check(report.valid && report.format === 'FPR12', 'invalid_xml');

  const header = childAt(doc, 'FatturaElettronicaHeader');
  check(textAt(header, 'SoggettoEmittente') === 'CC' && !childAt(header, 'TerzoIntermediarioOSoggettoEmittente')
    && !childAt(header, 'RappresentanteFiscale'), 'roles');
  const supplier = childAt(header, 'CedentePrestatore');
  matchParty(supplier, review.supplier);
  matchParty(childAt(header, 'CessionarioCommittente'), customer);
  check(textAt(supplier, 'DatiAnagrafici', 'RegimeFiscale') === review.supplier_regime, 'roles');
  const route = childAt(header, 'DatiTrasmissione');
  check(textAt(route, 'IdTrasmittente', 'IdPaese') === 'IT'
    && textAt(route, 'IdTrasmittente', 'IdCodice') === channel.transmitter
    && textAt(route, 'ProgressivoInvio') === channel.progressivo_invio
    && textAt(route, 'CodiceDestinatario') === channel.recipient_code
    && !childAt(route, 'PECDestinatario'), 'channel');

  const body = childAt(doc, 'FatturaElettronicaBody')!;
  only(body, 'DatiGenerali', 'DatiBeniServizi', 'DatiPagamento');
  only(childAt(body, 'DatiGenerali'), 'DatiGeneraliDocumento');
  const general = childAt(body, 'DatiGenerali', 'DatiGeneraliDocumento');
  only(general, 'TipoDocumento', 'Divisa', 'Data', 'Numero', 'DatiBollo', 'ImportoTotaleDocumento', 'Causale');
  check(textAt(general, 'TipoDocumento') === document.type && textAt(general, 'Divisa') === document.currency
    && textAt(general, 'Data') === document.date && textAt(general, 'Numero') === document.number
    && document.date <= reception_date, 'document');
  try { checkAmounts(body, document); }
  catch (error) { throw error instanceof Hold ? error : new Hold('amount'); }
}
