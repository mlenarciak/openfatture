/** Produce a private, minimal review file. No network, credentials, mutations or XML in the output. */
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { todayInRome } from '@openfatture/domain';
import { evidence, checksum, issuerDigest, validReport } from '../../apps/api/src/v1/numbering-report.js';
import { audit, handover } from './handover.js';
import { readManifest, verifyDirectory } from './audit.js';

export async function prepareOpenings(args: string[], now = new Date()) {
  const [file, xml, company, mode, option] = args;
  if (!file || !xml || !company || !/^cmp_[0-9A-HJKMNP-TV-Z]{26}$/.test(company) ||
      !['live', 'test'].includes(mode ?? '') || args.length > 5 || (option !== undefined && option !== '--plain-fv')) {
    return { exit: 2, result: { status: 'invalid_arguments', usage: 'prepare-openings.ts MANIFEST XML_DIR COMPANY test|live [--plain-fv]' } };
  }
  try {
    const input = handover.parse(readManifest(resolve(file)));
    const report = await audit(input, { now, verifyXml: verifyDirectory(resolve(xml)), allowDefaultSeries: option === '--plain-fv' });
    if (report.status !== 'review' || !report.numbering_series.length || report.numbering_series.length > 100) {
      return { exit: 1, result: { status: 'blocked', by_reason: report.by_reason, candidates: report.numbering_series.length } };
    }
    const livemode = mode === 'live';
    const payload = {
      object: 'register_handover.v1', company, livemode, source: 'aruba', numbering: 'annual', evidence: report.evidence,
      issuer_sha256: issuerDigest(company, livemode, input.company_vat), manifest_sha256: checksum(input),
      counts: report.counts, numbering_series: report.numbering_series,
    };
    const result = evidence.parse({ ...payload, report_sha256: checksum(payload) });
    if (!validReport(result, company, livemode, input.company_vat, todayInRome(now))) throw Error();
    return { exit: 0, result };
  } catch {
    return { exit: 2, result: { status: 'invalid_or_unreadable_input' } };
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { result, exit } = await prepareOpenings(process.argv.slice(2));
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  process.exitCode = exit;
}
