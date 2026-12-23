// Node 22.24+. Keep period-close.mjs and statement-close.mts in this directory. No API credentials or network.
import { readFile, stat } from 'node:fs/promises';
import { verify } from './period-close.mjs';
import { verifyStatementClose } from './statement-close.mts';

async function load(path) {
  const file = await stat(path);
  if (!file.isFile() || file.size > 16 * 1024 * 1024) throw Error();
  return JSON.parse(await readFile(path, 'utf8'));
}

const [monthly, monthlyDigest, statement, digest, ...more] = process.argv.slice(2);
if (!monthly || !statement || more.length || !/^[a-f0-9]{64}$/.test(monthlyDigest ?? '') || !/^[a-f0-9]{64}$/.test(digest ?? '')) {
  console.error('node --experimental-strip-types statement-close.mjs monthly.json MONTHLY_SHA256 statement.json STATEMENT_SHA256');
  process.exitCode = 2;
} else {
  try {
    const close = await load(monthly);
    const report = await load(statement);
    const result = verify(close, monthlyDigest);
    const totals = await verifyStatementClose(close, monthlyDigest, report, digest);
    // Output has no names, bank aliases, invoice numbers, actor IDs, filenames or payment references.
    console.log(JSON.stringify({ period: result.period, through: result.through, livemode: result.livemode,
      period_sha256: monthlyDigest, statement_sha256: digest, bank_coverage_verified: false, totals }, null, 2));
  } catch {
    // Even a parse error could include private data.
    console.error('Check failed. Verify both private files, the two trusted digests and the linked source histories.');
    process.exitCode = 1;
  }
}
