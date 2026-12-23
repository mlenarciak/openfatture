import {
  applyPercentage, decimalToUnits, lineTotal, percentageSchema, quantitySchema, todayInRome,
  unitPriceSchema, validateCodiceFiscale,
} from '@openfatture/domain';
import {
  childAt, childrenOf, hasTestModeMarker, localName, located, parseFileName, parseXml, referenceSource, schemaIds,
  textAt, validateInvoiceXml, type Located,
} from '@openfatture/fatturapa';
import { hasLateProcessingInstruction } from '../../apps/api/src/sdi/soap.js';
import { canonical, Hold, requireEvidence, saleSchema, vatBand, type OpenEvidence, type Sale } from './legacy-model.js';

function buyerOf(header: Located): unknown {
  const party = childAt(header, 'CessionarioCommittente');
  const buyer = childAt(party, 'DatiAnagrafici');
  const vat = childAt(buyer, 'IdFiscaleIVA');
  const tax_code = textAt(buyer, 'CodiceFiscale');
  requireEvidence(textAt(party, 'Sede', 'Nazione') === 'IT' && !childAt(party, 'StabileOrganizzazione')
    && !childAt(party, 'RappresentanteFiscale'), 'unsupported_role');
  if (vat) {
    requireEvidence(textAt(vat, 'IdPaese') === 'IT', 'unsupported_role');
    return { type: 'it_business', vat_number: textAt(vat, 'IdCodice'), ...(tax_code ? { tax_code } : {}) };
  }
  const cf = validateCodiceFiscale(tax_code);
  requireEvidence(cf.valid, 'buyer_mismatch');
  const name = childAt(buyer, 'Anagrafica');
  if (cf.kind === 'entity') {
    requireEvidence(textAt(name, 'Denominazione'), 'unsupported_role');
    return { type: 'it_entity', tax_code };
  }
  requireEvidence(textAt(name, 'Nome') && textAt(name, 'Cognome'), 'unsupported_role');
  return { type: 'it_individual', tax_code };
}

const cents = (value: unknown) => decimalToUnits(value, 'amount');
const category = (rate: string, nature?: string) => JSON.stringify([rate, nature ?? null]);

function validateAmounts(lines: Located[], sale: Sale): void {
  const difference = new Map<string, bigint>();
  function adjust(key: string, amount: bigint) { difference.set(key, (difference.get(key) ?? 0n) + amount); }
  const codes = new Set<string>();
  const norms = new Set<string>();
  let gross = 0n;
  try {
    for (const line of lines) {
      requireEvidence(!childAt(line, 'Ritenuta'), 'unsupported_invoice');
      const rate = percentageSchema.parse(textAt(line, 'AliquotaIVA'));
      const nature = textAt(line, 'Natura');
      const discounts = childrenOf(line, 'ScontoMaggiorazione').map(item => {
        requireEvidence(textAt(item, 'Tipo') === 'SC', 'unsupported_invoice');
        const percent = percentageSchema.optional().parse(textAt(item, 'Percentuale'));
        const amount = unitPriceSchema.optional().parse(textAt(item, 'Importo'));
        requireEvidence((amount === undefined) !== (percent === undefined), 'unsupported_invoice');
        return { percent, amount };
      });
      const calculated = lineTotal({
        unit_price: unitPriceSchema.parse(textAt(line, 'PrezzoUnitario')),
        quantity: quantitySchema.optional().parse(textAt(line, 'Quantita')), discounts,
      });
      requireEvidence(cents(calculated) === cents(textAt(line, 'PrezzoTotale')), 'amount_mismatch');
      adjust(category(rate, nature), cents(calculated));
    }
    for (const band of sale.vat_bands) {
      const rate = decimalToUnits(band.rate, 'percentage');
      requireEvidence((rate === 0n) === !!band.nature && (!band.nature || band.legal_reference?.trim()), 'unsupported_vat');
      if (band.nature) codes.add(band.nature);
      if (sale.tax_regime !== 'RF01') requireEvidence(rate === 0n, 'unsupported_vat');
      const group = category(band.rate, band.nature);
      const norm = JSON.stringify([group, band.legal_reference ?? null, band.esigibilita ?? null]);
      requireEvidence(!norms.has(norm) && difference.has(group), 'unsupported_vat');
      norms.add(norm);
      requireEvidence(cents(applyPercentage(band.taxable_amount, band.rate)) === cents(band.vat_amount), 'amount_mismatch');
      adjust(group, -cents(band.taxable_amount));
      gross += cents(band.taxable_amount) + cents(band.vat_amount);
    }
    requireEvidence([...difference.values()].every(value => value === 0n)
      && gross > 0n && gross === cents(sale.document_total), 'amount_mismatch');
  } catch (error) { throw error instanceof Hold ? error : new Hold('amount_mismatch'); }

  // This is a support boundary for comparison, never a choice of VAT treatment for the issuer.
  const only = (...supported: string[]) => [...codes].every(nature => supported.includes(nature));
  const n1 = sale.vat_bands.filter(band => band.nature === 'N1');
  const possibleRecharge = n1.length === 1 && sale.stamp_amount === '2.00' && n1[0]!.taxable_amount === '2.00';
  if (sale.tax_regime === 'RF11') {
    const margin = codes.has('N5') && only('N5', 'N2.2', 'N1')
      && (!codes.has('N1') || (codes.has('N2.2') && possibleRecharge))
      && (!sale.stamp_amount || codes.has('N2.2'));
    const nonTaxable = codes.has('N3.6') && only('N3.6', 'N1');
    requireEvidence(margin || nonTaxable, 'unsupported_vat');
  } else if (sale.tax_regime === 'RF18') {
    requireEvidence(codes.has('N4') && only('N4', 'N1'), 'unsupported_vat');
    if (codes.has('N1')) requireEvidence(possibleRecharge, 'unsupported_vat');
  } else requireEvidence(only('N1', 'N2.2', 'N3.6', 'N4'), 'unsupported_vat');
}

export async function inspectSale(pair: OpenEvidence): Promise<Sale> {
  const { invoice, register, provider } = pair;
  const name = parseFileName(provider.invoice.file_name);
  requireEvidence(name.valid && name.extension === 'xml', 'unsupported_container');
  requireEvidence(!hasLateProcessingInstruction(invoice), 'invalid_invoice');
  const root = await parseXml(invoice).catch(() => { throw new Hold('invalid_invoice'); });
  const doc = located(root);
  requireEvidence(localName(root.name) === 'FatturaElettronica' && root.attributes?.versione === 'FPR12'
    && !hasTestModeMarker(root) && !childAt(doc, 'Signature'), 'unsupported_invoice');
  const bodies = childrenOf(doc, 'FatturaElettronicaBody');
  const header = childAt(doc, 'FatturaElettronicaHeader');
  requireEvidence(header && bodies.length === 1 && childrenOf(doc, 'FatturaElettronicaHeader').length === 1, 'unsupported_invoice');
  const reception_date = todayInRome(new Date(provider.sdi_received_at));
  const schemas = schemaIds.filter(id => {
    const source = referenceSource(id);
    return source.root === 'FatturaElettronica' && source.reception && source.reception.from <= reception_date
      && (!source.reception.to || reception_date <= source.reception.to);
  });
  requireEvidence(schemas.length === 1, 'unsupported_invoice');
  const validated = await validateInvoiceXml(invoice, {
    schemas, reception_date, file: { name: provider.invoice.file_name, size: invoice.length },
  });
  requireEvidence(validated.valid && validated.format === 'FPR12', 'invalid_invoice');
  requireEvidence(!childAt(header, 'SoggettoEmittente') && !childAt(header, 'TerzoIntermediarioOSoggettoEmittente')
    && !childAt(header, 'RappresentanteFiscale') && !childAt(header, 'CedentePrestatore', 'StabileOrganizzazione')
    && textAt(header, 'CedentePrestatore', 'Sede', 'Nazione') === 'IT', 'unsupported_role');
  const seller = childAt(header, 'CedentePrestatore', 'DatiAnagrafici');
  // A former service may be IdTrasmittente. Ownership always follows CedentePrestatore.
  requireEvidence(textAt(seller, 'IdFiscaleIVA', 'IdPaese') === 'IT'
    && textAt(seller, 'IdFiscaleIVA', 'IdCodice') === register.scope.issuer_vat
    && textAt(seller, 'CodiceFiscale') === register.scope.issuer_tax_code, 'issuer_mismatch');
  const buyer = buyerOf(header);
  requireEvidence(canonical(buyer) === canonical(register.sale.buyer), 'buyer_mismatch');
  const gen = childAt(bodies[0], 'DatiGenerali', 'DatiGeneraliDocumento');
  const number = textAt(gen, 'Numero');
  requireEvidence(number && !/(^|[^A-Z])PP($|[^A-Z])/i.test(number), 'unsupported_role');
  for (const field of ['Art73', 'DatiRitenuta', 'DatiCassaPrevidenziale', 'ScontoMaggiorazione', 'Arrotondamento']) {
    requireEvidence(!childAt(gen, field), 'unsupported_invoice');
  }
  const stamp = childAt(gen, 'DatiBollo');
  const goods = childAt(bodies[0], 'DatiBeniServizi');
  const lines = childrenOf(goods, 'DettaglioLinee');
  const markers = lines.flatMap(line => childrenOf(line, 'AltriDatiGestionali'))
    .map(item => textAt(item, 'TipoDato')).filter(type => /^NB[123]$/i.test(type?.trim() ?? ''));
  if (markers.length) requireEvidence(markers.length === 1 && markers[0] === 'NB1'
    && textAt(seller, 'RegimeFiscale') === 'RF18' && !stamp, 'unsupported_vat');
  const vat_bands = childrenOf(goods, 'DatiRiepilogo').map(group => {
    requireEvidence(!childAt(group, 'Arrotondamento') && !childAt(group, 'SpeseAccessorie'), 'unsupported_invoice');
    const band = vatBand.safeParse({
      rate: textAt(group, 'AliquotaIVA'), nature: textAt(group, 'Natura'),
      legal_reference: textAt(group, 'RiferimentoNormativo'), esigibilita: textAt(group, 'EsigibilitaIVA'),
      taxable_amount: textAt(group, 'ImponibileImporto'), vat_amount: textAt(group, 'Imposta'),
    });
    requireEvidence(band.success, 'unsupported_vat');
    return Object.fromEntries(Object.entries(band.data).filter(([, value]) => value !== undefined));
  });
  const parsed = saleSchema.safeParse({
    buyer, date: textAt(gen, 'Data'), number, document_type: textAt(gen, 'TipoDocumento'),
    tax_regime: textAt(seller, 'RegimeFiscale'), currency: textAt(gen, 'Divisa'), vat_bands,
    document_total: textAt(gen, 'ImportoTotaleDocumento'),
    stamp_amount: stamp ? textAt(stamp, 'ImportoBollo') : null, ...(markers.length ? { insurance_marker: 'NB1' } : {}),
  });
  requireEvidence(parsed.success, 'unsupported_invoice');
  const sale = parsed.data;
  requireEvidence(sale.tax_regime === 'RF01' || sale.document_type === 'TD01', 'unsupported_invoice');
  requireEvidence(Number(sale.date.slice(0, 4)) === register.scope.year && sale.date <= reception_date, 'scope_mismatch');
  validateAmounts(lines, sale);
  requireEvidence(canonical(sale) === canonical(register.sale), 'register_mismatch');
  return sale;
}
