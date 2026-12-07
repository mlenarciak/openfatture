#!/usr/bin/env node
/** `npm run sdi:test-inbox`: what the SdI TEST receiver stored, read-only (AWS CLI, caller's credentials, e.g. AWS_PROFILE=dlt). */
import { parseArgs } from 'node:util';
import { awsS3Reader, INBOX, readInbox } from './sdi-test/inbox.js';

const USAGE = `Usage: AWS_PROFILE=dlt npm run sdi:test-inbox -- [--since <ISO date>] [--details] [--json]
  [--bucket ${INBOX.bucket}] [--prefix ${INBOX.prefix}] [--region ${INBOX.region}] [--profile <name>]
  Read-only: s3api list-objects-v2 and s3 cp … - through the AWS CLI (OPENFATTURE_AWS_CLI: its absolute path, if not on PATH).`;

async function main(argv: string[]): Promise<number> {
  const { values } = parseArgs({ args: argv, strict: true, options: {
    since: { type: 'string' }, details: { type: 'boolean' }, json: { type: 'boolean' }, bucket: { type: 'string' }, prefix: { type: 'string' },
    region: { type: 'string' }, profile: { type: 'string' }, help: { type: 'boolean' },
  } });
  if (values.help) { console.log(USAGE); return 0; }
  const since = values.since ? new Date(values.since) : undefined;
  if (since && Number.isNaN(since.getTime())) throw new Error('--since must be an ISO date or date-time');
  const prefix = values.prefix ?? INBOX.prefix;
  if (!/^test\/[A-Za-z0-9_-]+\/$/.test(prefix)) throw new Error('--prefix must be test/<provider context>/');
  const reader = awsS3Reader({ bucket: values.bucket ?? INBOX.bucket, region: values.region ?? INBOX.region, profile: values.profile });
  const { rows, incomplete } = await readInbox(reader, { prefix, since: since?.toISOString(), details: values.details });
  if (values.json) console.log(JSON.stringify({ rows, incomplete }, null, 2));
  else {
    for (const row of rows) {
      const extra = [row.invoice ? `for ${row.invoice}` : '', row.errors ? `errors ${row.errors.join(',')}` : ''].filter(Boolean).join('  ');
      console.log(`${row.time}  ${row.message.padEnd(38)}  IdSdI ${row.identificativoSdI.padEnd(12)}  ${row.files.join(' + ')}${extra ? `  ${extra}` : ''}`);
    }
    console.log(`${rows.length} stored deliveries${incomplete ? `, ${incomplete} incomplete (parts stored without a manifest: never acknowledged)` : ''}.`);
  }
  return 0;
}

main(process.argv.slice(2)).then(code => { process.exitCode = code; }, (error: unknown) => {
  const stderr = (error as { stderr?: Buffer }).stderr?.toString().trim();
  console.error(stderr || (error instanceof Error ? error.message : String(error)));
  process.exitCode = 2;
});
