import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { App, aws_lambda as lambda } from 'aws-cdk-lib';
import { buildOpenfattureApp } from '../src/build-app.js';
import { loadDeployProfile, PROFILE_MARKER, profileDigest } from '../src/deploy-profile.js';
import { DEFAULT_OUT, resolveOutDir } from '../../scripts/deploy-prod.js';
import { profileFile, synthProfile, syntheticReadinessFile } from './support/synth-profile.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const env = { account: '509581811464', region: 'eu-south-1' };

test('stage=prod synthesizes only with the checked-in profile and the deploy:prod marker (no hand-typed prod deploys)', () => {
  const profileEnv = { OPENFATTURE_SDI_READINESS_FILE: syntheticReadinessFile() };
  const profile = loadDeployProfile(profileFile, profileEnv);
  const build = (context: Record<string, string>) => buildOpenfattureApp(new App({ context }), env, { profileEnv });
  assert.throws(() => build({ stage: 'prod' }), /stage=prod is synthesized only by `npm run deploy:prod`.*context publicDemo differs/);
  assert.throws(() => build(profile.context), /deployProfileSha marker is missing or stale/, 'the complete context typed by hand still needs deploy:prod');
  assert.throws(() => build({ ...profile.context, publicDemo: 'false', [PROFILE_MARKER]: profileDigest(profile) }), /context publicDemo differs from the profile/);
  assert.throws(() => build({ ...profile.context, sdiOperatorTenantId: 'other', [PROFILE_MARKER]: profileDigest(profile) }), /context sdiOperatorTenantId differs/);
  const webDirectory = mkdtempSync(path.join(os.tmpdir(), 'openfatture-dev-web-'));
  writeFileSync(path.join(webDirectory, 'index.html'), '<!doctype html><title>Openfatture</title>');
  assert.doesNotThrow(() => buildOpenfattureApp(new App({ context: { stage: 'dev' } }), env, { webDirectory, apiCode: lambda.Code.fromInline('exports.handler=async()=>({})') }), 'dev and CI synthesis are unchanged');
});

/** The SdiTest container asset: its source hash and staged build context. */
function sdiImage(outdir: string) {
  const assets = JSON.parse(readFileSync(path.join(outdir, 'Openfatture-prod-SdiTest.assets.json'), 'utf8'));
  const [hash, image] = Object.entries<any>(assets.dockerImages)[0];
  return { hash, context: path.join(outdir, image.source.directory) };
}

test('the deploy:prod assembly directory stays out of the SdI image build context (real Docker asset staging, no build)', () => {
  assert.equal(resolveOutDir(repoRoot), path.join(repoRoot, DEFAULT_OUT));
  // A sibling of the default directory: when the default leaves the excluded tree, this synth recurses into itself.
  const inRepo = `${resolveOutDir(repoRoot)}-test-${process.pid}`;
  const outside = mkdtempSync(path.join(os.tmpdir(), 'openfatture-sdi-asset-'));
  try {
    synthProfile(undefined, { outdir: inRepo, realSdiImage: true });
    synthProfile(undefined, { outdir: outside, realSdiImage: true });
    const staged = sdiImage(inRepo), reference = sdiImage(outside);
    assert.equal(staged.hash, reference.hash, 'the image hash does not depend on the assembly directory or its contents');
    assert.ok(existsSync(path.join(staged.context, 'apps/sdi-gateway/Dockerfile')));
    assert.ok(!existsSync(path.join(staged.context, 'infra/cdk.out')), 'the assembly is not copied into its own image context');
  } finally {
    rmSync(inRepo, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});
