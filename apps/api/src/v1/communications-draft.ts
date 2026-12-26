import type { CompanyAccess } from './auth.js';
import { canonical } from './canonical.js';
import { notFound } from './collections-balance.js';
import { author, changed, inspectMessage } from './communications-preview.js';
import { draft, type Message } from './communications-schema.js';
import { checkKind, readMessage } from './communications-store.js';
import { ProblemError } from './errors/problem.js';
import { sha256 } from './invoice-files.js';
import { issuedPdf, type PdfOptions } from './invoice-pdf.js';

const crlf = '\r\n';
const encoded = (data: Buffer) => data.toString('base64').match(/.{1,76}/g)!.join(crlf);

/** Fold between RFC 2047 encoded words, never inside a Unicode character. Even the first line fits in 78 characters. */
function subject(value: string) {
  const words: string[] = [];
  let chunk = '';
  for (const point of value) {
    if (Buffer.byteLength(chunk + point) > 42) {
      words.push(chunk);
      chunk = '';
    }
    chunk += point;
  }
  words.push(chunk);
  return words.map(word => '=?UTF-8?B?' + Buffer.from(word).toString('base64') + '?=').join(crlf + ' ');
}

/** An unsent draft. The user's client supplies the From, Reply-To and date. No user-provided headers or remote content. */
export function eml(row: Message, pdf?: { name: string; bytes: Buffer }) {
  const { content, id } = row;
  if (!row.livemode || row.status !== 'prepared' || content.attach_pdf !== !!pdf ||
      !/^msg_[0-9A-HJKMNP-TV-Z]{26}$/.test(id) || !/^[A-Za-z0-9_+.'%-]+@[A-Za-z0-9.-]+$/.test(content.recipient) ||
      /[\p{Cc}\p{Cf}]/u.test(content.subject) || (pdf && !/^[\w.-]+\.pdf$/.test(pdf.name))) throw changed();
  const boundary = 'Mixed-' + id;
  const lines = [
    'X-Unsent: 1', 'To: ' + content.recipient, 'Subject: ' + subject(content.subject), 'MIME-Version: 1.0',
    ...(pdf ? ['Content-Type: multipart/mixed; boundary="' + boundary + '"', '', '--' + boundary] : []),
    'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '',
    encoded(Buffer.from(content.body.replace(/\r\n?|\n/g, crlf))),
    ...(pdf ? ['--' + boundary, 'Content-Type: application/pdf', 'Content-Disposition: attachment; filename="' + pdf.name + '"',
      'Content-Transfer-Encoding: base64', '', encoded(pdf.bytes), '--' + boundary + '--'] : []), '',
  ];
  const value = lines.join(crlf);
  if (Buffer.byteLength(JSON.stringify(value)) > 5_960_000) throw new ProblemError('payload_too_large');
  return draft.parse({ object: 'communication_draft', id, company: row.company, invoice: row.invoice, livemode: true,
    file_name: id + '.eml', bytes: Buffer.byteLength(value), sha256: sha256(value),
    attachment_sha256: pdf ? sha256(pdf.bytes) : null, eml: value });
}

export async function makeDraft(options: PdfOptions, resolve: (refresh: boolean) => Promise<CompanyAccess>, invoice: string, id: string) {
  async function review(refresh: boolean) {
    const access = await resolve(refresh);
    if (access.mode !== 'live') throw notFound();
    const { data, token } = await readMessage(options.storage, access.scope, invoice, id);
    checkKind(access, data.kind);
    if (canonical(author(access)) !== canonical(data.actor)) throw new ProblemError('permission_denied');
    if (data.status !== 'prepared') throw changed();
    const { kind, language } = data;
    const inspected = await inspectMessage(options.storage, access, invoice, { kind, language }, options.now(), data);
    if (inspected.data.review_token !== token || canonical(inspected.data.content) !== canonical(data.content)) throw changed();
    return { data, token, scope: access.scope, record: inspected.record };
  }
  const first = await review(false);
  const pdf = first.data.content.attach_pdf ? await issuedPdf(options, first.scope, first.record, first.data.language) : undefined;
  // Rendering can span a complaint, access change, midnight in Rome or a payment. Re-read all guards before responding.
  const current = await review(true);
  if (first.token !== current.token) throw changed();
  return eml(current.data, pdf);
}
