import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { App, aws_ecs as ecs, aws_lambda as lambda } from 'aws-cdk-lib';
import { compileVerifier } from '../../src/sdi-workers.js';
import { buildOpenfattureApp } from '../../src/build-app.js';
import { loadDeployProfile, PROFILE_MARKER, profileDigest } from '../../src/deploy-profile.js';
import { siteFixture } from './site.js';

export const profileFile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../deploy/prod.context.json');
const tmp = (prefix: string) => mkdtempSync(path.join(os.tmpdir(), `openfatture-${prefix}-`));

/** Synthetic public SdI readiness metadata (the real file stays on the operator's workstation). */
export function syntheticReadinessFile(): string {
  const file = path.join(tmp('readiness'), 'readiness.json');
  writeFileSync(file, JSON.stringify({
    environment: 'test', certificate: { status: 'received', keyMatch: 'verified', clientCommonName: 'SYNTHETIC CLIENT', serverCommonName: 'sdi.openfatture.com', validFrom: '2026-11-12T00:00:00Z', validUntil: '2029-11-11T00:00:00Z' },
    peerTrust: 'pending', endpoint: { status: 'planned', paths: { receiving: '/test/RicezioneFatture', notifications: '/test/TrasmissioneFatture' } },
    interoperability: 'not_performed', production: { enabled: false },
  }));
  return file;
}

/** The private profile values, synthetic: a readiness file and a reserved-domain alarms address. */
export const syntheticProfileEnv = () => ({ OPENFATTURE_SDI_READINESS_FILE: syntheticReadinessFile(), OPENFATTURE_ALARM_EMAIL: 'alarms@example.invalid' });
/** Inline handler code: offline tests never bundle the API, ops or fatturapa worker Lambdas. */
export const inlineCode = () => lambda.Code.fromInline('exports.handler=async()=>({statusCode:200,body:"ok"})');

export interface SynthOptions {
  /** Assembly directory (default: a fresh temporary directory). */
  outdir?: string;
  /** Stage the real SdI gateway Docker build context instead of a registry image (no Docker build runs). */
  realSdiImage?: boolean;
  /** Context values that replace the committed profile's, through a temporary copy of the profile. */
  context?: Record<string, string | boolean | undefined>;
}

/** Model the deployment before the production service. */
export const TEST_ONLY = { sdiProduction: undefined, sdiTransmitter: undefined, sdiClientSha256: undefined, sdiProdPeerSha256: undefined, sdiRecipientCode: undefined };
let javaClasses: string | undefined;
function signatureAsset() {
  if (!javaClasses) { javaClasses = tmp('signature'); compileVerifier(javaClasses); }
  return lambda.Code.fromAsset(javaClasses);
}

/** Synthesizes every stack from the production profile offline, reusing the compiled signature verifier. */
export function synthProfile(mutate?: (stacks: ReturnType<typeof buildOpenfattureApp>) => void, options: SynthOptions = {}) {
  const profileEnv = syntheticProfileEnv();
  let file = profileFile;
  if (options.context) {
    const raw = JSON.parse(readFileSync(profileFile, 'utf8'));
    file = path.join(tmp('profile'), 'prod.context.json');
    writeFileSync(file, JSON.stringify({ ...raw, context: { ...raw.context, ...options.context } }));
  }
  const profile = loadDeployProfile(file, profileEnv);
  const app = new App({ outdir: options.outdir ?? tmp('profile-synth'), context: { ...profile.context, [PROFILE_MARKER]: profileDigest(profile) } });
  const site = siteFixture('profile-web');
  const stacks = buildOpenfattureApp(app, { account: profile.account, region: profile.region }, {
    ...site, apiCode: inlineCode(), opsCode: inlineCode(), triggerCode: inlineCode(), workerCode: inlineCode(), eventsCode: inlineCode(), verifierCode: signatureAsset(), profileEnv, profileFile: file,
    sdiContainerImage: options.realSdiImage ? undefined : ecs.ContainerImage.fromRegistry(`example.invalid/sdi-gateway@sha256:${'c'.repeat(64)}`),
  });
  mutate?.(stacks);
  const assembly = app.synth();
  const templates = Object.fromEntries(assembly.stacks.map(stack => [stack.stackName, stack.template]));
  return { profile, assembly, templates };
}

/** The SdiTest container asset of a synthesized assembly: its source hash and staged build context. */
export function sdiImageAsset(outdir: string) {
  const assets = JSON.parse(readFileSync(path.join(outdir, 'Openfatture-prod-SdiTest.assets.json'), 'utf8'));
  const [hash, image] = Object.entries<any>(assets.dockerImages)[0]!;
  return { hash, context: path.join(outdir, image.source.directory) };
}
