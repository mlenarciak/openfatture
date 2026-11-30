import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { App, aws_ecs as ecs, aws_lambda as lambda } from 'aws-cdk-lib';
import { buildOpenfattureApp } from '../../src/build-app.js';
import { loadDeployProfile, PROFILE_MARKER, profileDigest } from '../../src/deploy-profile.js';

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

export interface SynthOptions {
  /** Assembly directory (default: a fresh temporary directory). */
  outdir?: string;
  /** Stage the real SdI gateway Docker build context instead of a registry image (no Docker build runs). */
  realSdiImage?: boolean;
}

/** Synthesizes every stack from the checked-in production profile, offline (no bundling, Docker or AWS calls). */
export function synthProfile(mutate?: (stacks: ReturnType<typeof buildOpenfattureApp>) => void, options: SynthOptions = {}) {
  const profileEnv = { OPENFATTURE_SDI_READINESS_FILE: syntheticReadinessFile() };
  const profile = loadDeployProfile(profileFile, profileEnv);
  const app = new App({ outdir: options.outdir ?? tmp('profile-synth'), context: { ...profile.context, [PROFILE_MARKER]: profileDigest(profile) } });
  const webDirectory = tmp('profile-web');
  writeFileSync(path.join(webDirectory, 'index.html'), '<!doctype html><title>Openfatture</title>');
  const stacks = buildOpenfattureApp(app, { account: profile.account, region: profile.region }, {
    webDirectory, apiCode: lambda.Code.fromInline('exports.handler=async()=>({statusCode:200,body:"ok"})'), profileEnv,
    sdiContainerImage: options.realSdiImage ? undefined : ecs.ContainerImage.fromRegistry(`example.invalid/sdi-gateway@sha256:${'c'.repeat(64)}`),
  });
  mutate?.(stacks);
  const assembly = app.synth();
  const templates = Object.fromEntries(assembly.stacks.map(stack => [stack.stackName, stack.template]));
  return { profile, assembly, templates };
}
