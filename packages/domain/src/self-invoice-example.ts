/** The isolated renderer reserves TEST-AF/0 for previews and adds a sequence to
 * each exercise. Only the number and its neutral progressive (last ten alphanumerics)
 * may differ from the approved example. This transforms our exact marked output
 * for byte comparison. It is not a parser for arbitrary input. */
export function unnumberExample(xml: string, number: string) {
  if (!/^TEST-AF\/[1-9]\d{0,8}$/.test(number)) return;
  const progressive = number.replace(/[^A-Za-z0-9]/g, '').slice(-10);
  const marker = '<ProgressivoInvio>' + progressive + '</ProgressivoInvio>';
  const label = '<Numero>' + number + '</Numero>';
  if (!xml.includes(marker) || !xml.includes(label)) return;
  return xml.replace(marker, '<ProgressivoInvio>TESTAF0</ProgressivoInvio>').replace(label, '<Numero>TEST-AF/0</Numero>');
}
