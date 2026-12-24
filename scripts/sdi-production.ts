/** Production operator checks. Never accepts an invoice or performs a fiscal transmission. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { LambdaClient } from '@aws-sdk/client-lambda';
import { S3Client } from '@aws-sdk/client-s3';
import { SQSClient } from '@aws-sdk/client-sqs';
import { SdiLedger } from '../apps/api/src/repo/sdi-direct.js';
import { reviewInbox } from '../apps/api/src/review-files.js';
import { askReviewer, decideCase, download, expireCases, listCases } from './sdi-production/vat-review.js';
import { SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { DynamoKV } from '@openfatture/storage/dynamo';
import { ACCOUNT_ID, COMPANY_ID, changeDirectBinding, eligibleIdentity, Repository, tenantScope } from '../apps/api/src/repo/index.js';
import { checkProductionTls } from '../apps/api/src/sdi/transport.js';
import { PROTECTED_RESOURCES } from '../infra/src/protected.js';
import { askTerminal } from './deploy-prod.js';
import { awsCli, awsReader } from './deploy/aws.js';
import { custody, production, receiverHealth, incomingTargets, recoveryTargets, REGION, workerHealth, type Profile } from './sdi-production/channel.js';
import { checkedIdentity, ensure, initializeEmptySecret, OperatorError, privateText } from './sdi-production/identity.js';
import { checkTarget, readChecklist, readReference, writeChecklist } from './sdi-production/personal.js';
import { inspectHeld } from './sdi-production/held.js';
import { incomingInbox, incomingReview, recoverIncoming } from './sdi-production/incoming.js';
import { caseHistory, caseReview, incomingBacklog, incomingCases, reviewIncomingCase } from './sdi-production/incoming-cases.js';
import { receiptReview, recoverReceipt } from './sdi-production/recovery.js';

const help = [
  'npm run sdi:production -- status',
  'npm run sdi:production -- tls-local --certificate /path/client.pem --private-key /path/client.key',
  'npm run sdi:production -- bootstrap --certificate /path/client.pem --private-key /path/client.key',
  'npm run sdi:production -- verify',
  'npm run sdi:production -- held --day YYYY-MM-DD  (read-only, UTC)',
  'npm run sdi:production -- incoming --day YYYY-MM-DD  (read-only, UTC)',
  'npm run sdi:production -- incoming-cases --day YYYY-MM-DD  (read-only, UTC)',
  'npm run sdi:production -- incoming-backlog  (read-only, assigned work only)',
  'npm run sdi:production -- incoming-history --day YYYY-MM-DD --arrival <arrival-digest>',
  'npm run sdi:production -- preview-case --review /secure/case.json',
  'npm run sdi:production -- update-case --review /secure/case.json --confirm <preview-digest>',
  'npm run sdi:production -- preview-incoming --review /secure/incoming.json',
  'npm run sdi:production -- recover-incoming --review /secure/incoming.json --confirm <preview-digest>',
  'npm run sdi:production -- preview-receipt --review /secure/receipt.json',
  'npm run sdi:production -- recover-receipt --review /secure/receipt.json --confirm <preview-digest>',
  'npm run sdi:production -- company --account acct_… --company cmp_…',
  'npm run sdi:production -- list-reviews --out /secure/empty-directory',
  'npm run sdi:production -- review-vat --reference /secure/case.json --out /secure/proposal.json',
  'npm run sdi:production -- expire-reviews',
  'npm run sdi:production -- prepare-personal --reference /secure/reference.json --out /secure/checklist.json',
  'npm run sdi:production -- check-personal --checklist /secure/checklist.json',
  'npm run sdi:production -- binding --review /path/review.json',
  'AWS writes require update-case, recover-incoming, recover-receipt, bootstrap, review-vat, expire-reviews or binding. Only binding changes the SdI mandate. See infra/SDI-PRODUCTION.md.',
].join('\n');

export const bindingReview = z.strictObject({
  account: z.string().regex(ACCOUNT_ID), company: z.string().regex(COMPANY_ID),
  action: z.enum(['activate', 'suspend', 'resume']),
  vat: z.string().regex(/^\d{11}$/), taxCode: z.string().regex(/^(?:[A-Z0-9]{16}|\d{11})$/),
  companyVersion: z.int().positive(), profileVersion: z.int().positive(),
  evidenceSha256: z.string().regex(/^[a-f0-9]{64}$/),
});

export function argumentsFor(argv: string[]) {
  const { positionals, values } = parseArgs({ args: argv, strict: true, allowPositionals: true, options: {
    certificate: { type: 'string' }, 'private-key': { type: 'string' }, account: { type: 'string' },
    reference: { type: 'string' }, out: { type: 'string' }, checklist: { type: 'string' },
    confirm: { type: 'string' }, arrival: { type: 'string' },
    company: { type: 'string' }, review: { type: 'string' }, day: { type: 'string' }, help: { type: 'boolean' },
  } });
  if (values.help) return { command: 'help' as const, values };
  const command = positionals[0] ?? 'status';
  const required = new Map([
    ['incoming-cases', ['day']], ['incoming-backlog', []], ['incoming-history', ['day', 'arrival']],
    ['preview-case', ['review']], ['update-case', ['review', 'confirm']],
    ['incoming', ['day']], ['preview-incoming', ['review']], ['recover-incoming', ['review', 'confirm']],
    ['preview-receipt', ['review']], ['recover-receipt', ['review', 'confirm']],
    ['status', []], ['verify', []], ['held', ['day']], ['company', ['account', 'company']], ['binding', ['review']],
    ['list-reviews', ['out']], ['review-vat', ['reference', 'out']], ['expire-reviews', []],
    ['prepare-personal', ['reference', 'out']], ['check-personal', ['checklist']],
    ['bootstrap', ['certificate', 'private-key']], ['tls-local', ['certificate', 'private-key']],
  ]).get(command);
  ensure(positionals.length <= 1 && required && required.length === Object.keys(values).length && required.every(key => Object.hasOwn(values, key)), help);
  if (command === 'incoming-history') ensure(/^[a-f0-9]{64}$/.test(values.arrival!), 'Expected the arrival digest');
  if (command === 'update-case' || command === 'recover-receipt' || command === 'recover-incoming') ensure(/^[a-f0-9]{64}$/.test(values.confirm!), 'Expected the exact preview digest');
  return { command, values };
}

async function main(args: string[]) {
  const { command, values } = argumentsFor(args);
  if (command === 'help') return console.log(help);
  const profile: Profile = JSON.parse(readFileSync(new URL('../infra/deploy/prod.context.json', import.meta.url), 'utf8'));
  const transmitter = String(profile.context.sdiTransmitter);
  const identity = () => checkedIdentity(values.certificate!, values['private-key']!, transmitter, String(profile.context.sdiClientSha256));
  if (command === 'tls-local') {
    const { token, secret } = identity();
    return console.log(JSON.stringify(await checkProductionTls({ ...process.env, SDI_TRANSMITTER: transmitter, SDI_CLIENT_SHA256: token,
      SDI_DIRECT_ENABLED: 'true', SDI_STAGE: 'prod' }, secret)));
  }
  ensure(!Object.keys(process.env).some(k => k.startsWith('AWS_ENDPOINT_URL') || k === 'AWS_CA_BUNDLE')
    && !process.env.NODE_TLS_REJECT_UNAUTHORIZED && !process.env.SSLKEYLOGFILE, 'Use an unmodified AWS endpoint and trust configuration');
  process.env.AWS_IGNORE_CONFIGURED_ENDPOINT_URLS = 'true';
  const run = awsCli(REGION, 'aws');
  const { app, ingress, status } = production(run, profile);
  const sdk = { region: REGION, maxAttempts: 1 };
  if (command === 'held') {
    ensure(status.receiver && ingress.ProductionInboxBucket, 'Production receiver is unavailable');
    const client = new S3Client(sdk);
    try { return console.log(JSON.stringify(await inspectHeld(client, profile, ingress.ProductionInboxBucket, values.day!))); }
    finally { client.destroy(); }
  }
  if (command === 'status') {
    const credentials = status.sender && custody(run, profile, app).ready;
    return console.log(JSON.stringify({ ...status, clientInstalled: credentials }));
  }
  if (command === 'bootstrap') {
    const info = custody(run, profile, app);
    const client = new SecretsManagerClient(sdk);
    try { await initializeEmptySecret(client, info.arn, info.versions, identity()); }
    finally { client.destroy(); }
    return console.log('Initial client installed. Run verify before activating a company.');
  }
  const verify = async () => {
    ensure(status.receiver && status.sender && status.receipts, 'Production stacks do not yet expose the channel');
    ensure(custody(run, profile, app).ready, 'Production client has not been installed');
    const receiver = receiverHealth(run, profile, ingress, app);
    const client = new LambdaClient(sdk);
    try { return { ...receiver, ...await workerHealth(client, app) }; }
    finally { client.destroy(); }
  };
  if (command === 'verify') {
    const result = await verify();
    console.log(JSON.stringify(result));
    ensure(result.deadLetters === 0, 'Inspect pending production dead letters before redrive');
    return;
  }
  const followUp = command === 'preview-case' || command === 'update-case'
    ? caseReview.parse(JSON.parse(privateText(values.review!))) : undefined;
  const incoming = command === 'preview-incoming' || command === 'recover-incoming'
    ? incomingReview.parse(JSON.parse(privateText(values.review!))) : undefined;
  const recovery = command === 'preview-receipt' || command === 'recover-receipt'
    ? receiptReview.parse(JSON.parse(privateText(values.review!))) : undefined;
  const review = command === 'binding' ? bindingReview.parse(JSON.parse(privateText(values.review!))) : undefined;
  const checklist = command === 'check-personal' ? readChecklist(values.checklist!) : undefined;
  const reference = command === 'prepare-personal' ? readReference(values.reference!) : checklist?.reference;
  const target = reference ?? review ?? recovery ?? values;
  const documentCommand = ['list-reviews', 'review-vat', 'expire-reviews'].includes(command);
  const forIntake = !!incoming || !!followUp || ['incoming', 'incoming-cases', 'incoming-backlog', 'incoming-history'].includes(command);
  const scope = documentCommand || forIntake ? undefined : tenantScope({ account: target.account!, company: target.company!, mode: 'live' });
  const logical = PROTECTED_RESOURCES.find(r => r.id === 'Ledger')!.deployedLogicalId!;
  const table = awsReader(run).physicalId('Openfatture-prod-Data', logical);
  ensure(/^Openfatture-prod-Data-Ledger[A-Za-z0-9_-]+$/.test(table), 'Unexpected Ledger resource');
  const client = new DynamoDBClient(sdk);
  const kv = new DynamoKV({ client, table });
  const repo = new Repository(kv);
  try {
    if (command === 'incoming-backlog') return console.log(JSON.stringify(await incomingBacklog(profile, kv)));
    if (command === 'incoming-history') return console.log(JSON.stringify(await caseHistory(profile, kv, values.day!, values.arrival!)));
    if (forIntake) {
      ensure(status.receiver && status.receipts, 'Production receipt processing is unavailable');
      const target = incomingTargets(run, profile, ingress, app, table);
      const s3 = new S3Client(sdk);
      const sqs = command === 'recover-incoming' ? new SQSClient(sdk) : undefined;
      try {
        if (followUp) {
          const outcome = await reviewIncomingCase(profile, target, followUp, awsReader(run).caller().arn, { s3, kv, repo }, values.confirm);
          return console.log(JSON.stringify(outcome));
        }
        if (command === 'incoming-cases') return console.log(JSON.stringify(await incomingCases(profile, target, values.day!, { s3, kv, repo })));
        const result = incoming ? await recoverIncoming(profile, target, incoming, { s3, kv, repo, ...(sqs ? { sqs } : {}) }, values.confirm)
          : await incomingInbox(profile, target, values.day!, { s3, kv, repo });
        return console.log(JSON.stringify(result));
      } finally { s3.destroy(); sqs?.destroy(); }
    }
    if (recovery) {
      ensure(status.receiver && status.receipts, 'Production receipt processing is unavailable');
      const target = recoveryTargets(run, profile, ingress, app, table);
      const s3 = new S3Client(sdk), lambda = new LambdaClient(sdk), sqs = new SQSClient(sdk);
      try {
        const result = await recoverReceipt(profile, target, recovery, { s3, lambda, sqs, kv, ledger: new SdiLedger(kv) }, values.confirm);
        return console.log(JSON.stringify(result));
      } finally { s3.destroy(); lambda.destroy(); sqs.destroy(); }
    }
    if (!scope) {
      const bucket = app.VatReviewInboxName;
      ensure(profile.context.reviewUploads === true && bucket && /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket),
        'The protected production verification inbox is not enabled');
      if (command === 'list-reviews') return console.log(JSON.stringify({ cases: await listCases(kv, repo, values.out!, new Date()) }));
      const s3 = new S3Client(sdk);
      try {
        const inbox = reviewInbox(bucket, s3);
        if (command === 'expire-reviews') {
          ensure(askTerminal('Clear overdue evidence only. Type "expire" > ') === 'expire', 'Expiry cancelled');
          return console.log(JSON.stringify(await expireCases(kv, repo, inbox, new Date())));
        }
        ensure(command === 'review-vat', 'Unknown command');
        const result = await decideCase(repo, inbox, {
          file: values.reference!, out: values.out!, operatorArn: awsReader(run).caller().arn,
          read: download(s3, bucket, profile.account), ask: askReviewer, now: () => new Date(),
        });
        console.log(JSON.stringify({ ...result, activated: false }));
        if (!result.erased) console.warn('Evidence deletion deferred to the private inbox lifecycle. Do not retry the decision.');
        return;
      } finally { s3.destroy(); }
    }
    const [company, fiscal] = await Promise.all([repo.company(scope), repo.profile(scope)]);
    ensure(company && fiscal, 'Company and live profile not found in the named account');
    if (reference) {
      checkTarget(reference, scope, company, fiscal, checklist?.companyVersion);
      if (checklist) {
        return console.log(JSON.stringify({ reviewFileConsistent: true, companyVersion: company.version,
          profileVersion: fiscal.version, evidenceSha256: checklist.evidenceSha256, activated: false }));
      }
      writeChecklist(values.out!, reference, company.version);
      return console.log('Private blank checklist created. Complete the independent ownership and mandate review. No activation performed.');
    }
    if (!review) return console.log(JSON.stringify({
      liveStatus: company.live_status, verified: company.vat_verification.state === 'verified',
      eligible: eligibleIdentity(scope, company, fiscal), activeBinding: !!await repo.directBinding(scope),
      companyVersion: company.version, profileVersion: fiscal.version,
    }));
    if (review.action !== 'suspend') await verify();
    const confirmation = review.action + ' ' + scope.company;
    ensure(askTerminal('Confirm reviewed SdICoop mandate by typing "' + confirmation + '" > ') === confirmation, 'Binding change cancelled');
    await changeDirectBinding(repo, scope, review);
    console.log('Reviewed binding change committed with audit record.');
  } finally { client.destroy(); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => {
    // Even AWS and OpenSSL errors can contain credential material. No error object or request input goes to logs.
    console.error(error instanceof OperatorError ? error.message : 'Production check failed. Verify the AWS session, input files, profile and permissions.');
    process.exitCode = 1;
  });
}
