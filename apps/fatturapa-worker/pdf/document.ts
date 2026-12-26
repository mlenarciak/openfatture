import type { Content, ContentText, CustomTableLayout, TDocumentDefinitions } from 'pdfmake/interfaces';
import pdfMake from 'pdfmake/build/pdfmake.js';
import fonts from 'pdfmake/build/vfs_fonts.js';

// Use the self-contained build in the offline worker. No network, local file resolution or runtime font path.
pdfMake.addVirtualFileSystem(fonts);
pdfMake.setUrlAccessPolicy(() => false);

export const INK = '#1c1834', GRAY = '#524f65', ACCENT = '#5025b6', RULE = '#dfddea', LIGHT = '#f2effc';
export const WARN = '#882e14';
export const layout: CustomTableLayout = {
  hLineWidth: i => i === 0 ? 0 : 0.6, hLineColor: () => RULE, vLineWidth: () => 0,
  paddingLeft: () => 7, paddingRight: () => 7, paddingTop: () => 7, paddingBottom: () => 7,
};
// Work directly on decimal strings. The source amounts already include every rounding and derived line.
export function decimal(value: string, english: boolean, min = 0) {
  if (!/^-?\d+(?:\.\d+)?$/.test(value)) throw new Error('Invalid invoice decimal');
  const [whole, cents = ''] = value.split('.');
  const fraction = cents.replace(/0+$/, '').padEnd(min, '0');
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g, english ? ',' : '.') + (fraction ? (english ? '.' : ',') + fraction : '');
}
export function date(value: string, english: boolean) {
  const [year, month, day] = value.split('-');
  return english ? day + ' ' + 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ')[Number(month) - 1] + ' ' + year : day + '/' + month + '/' + year;
}
export const wrap = (value: string, size = 27) => value.replace(new RegExp('\\S{' + size + '}(?=\\S)', 'gu'), '$&\u200b');
export const eyebrow = (text: string, characterSpacing = 0.8): Content => ({ text: text.toUpperCase(), fontSize: 8, characterSpacing, color: ACCENT, bold: true, margin: [0, 0, 0, 5] });
export const numeric = (text: string, width: number, bold = false): ContentText => ({
  text, alignment: 'right', bold, noWrap: true, fontSize: Math.min(9.5, width / (text.length * 0.57)),
});


export async function printDocument(spec: TDocumentDefinitions): Promise<Buffer> {
  return Buffer.from(await pdfMake.createPdf(spec, { unbreakableOverflow: 'allowBreak' }).getBuffer());
}
