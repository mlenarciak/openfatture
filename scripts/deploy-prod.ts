/**
 * npm run deploy:prod [-- plan [--stacks App,Data]]   synth, diff and preflight; never changes AWS
 * npm run deploy:prod -- deploy --reviewed <sha>       App-only diff, after review of the saved diff
 * npm run deploy:prod -- deploy --owner-approved <sha> [--allow-domain-change]
 *
 * The only production deploy path (plan §8.0). Plan synthesizes infra/cdk.out.prod from
 * infra/deploy/prod.context.json, saves the deployed templates and `cdk diff` (diff.txt) and runs the
 * preflight guard, for every profile stack or only the --stacks selection. Deploy re-checks that the frozen
 * assembly, the commit and the diff are unchanged, applies the approval rules and gates, then runs
 * `cdk deploy` on that assembly for the planned stacks only (never hotswap).
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { contextArguments, loadDeployProfile, redact, type DeployProfile } from '../infra/src/deploy-profile.js';
import { GATED_CONTEXT_METADATA, OWNER_GATED_CONTEXT_KEYS } from '../infra/src/protected.js';
import { dependencyProblems, stackDependencies } from '../infra/src/stack-graph.js';
import { awsCli, awsReader, gateProblems, unstableStatus, type AwsReader } from './deploy/aws.js';
import { decide, runPreflight, type CfnTemplate, type PreflightReport } from './deploy/preflight.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const infra = path.join(root, 'infra');
const cdk = process.env.OPENFATTURE_CDK_CLI ?? path.join(root, 'node_modules/.bin/cdk');
const OUTPUTS = new Set(['deployed', 'diff.txt', 'preflight.json']);
const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const readJson = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const cdkEnv = (profile: DeployProfile) => ({ ...process.env, CDK_DEFAULT_ACCOUNT: profile.account, CDK_DEFAULT_REGION: profile.region, CDK_DISABLE_CLI_TELEMETRY: 'true', FORCE_COLOR: '0' });

/** Digest of the frozen assembly, excluding the files this script writes into it. */
export function assemblyDigest(dir: string): string {
  const hash = createHash('sha256');
  const walk = (relative: string) => {
    for (const name of readdirSync(path.join(dir, relative)).sort()) {
      const file = path.join(relative, name);
      if ((!relative && OUTPUTS.has(name)) || name.endsWith('.lock')) continue;
      if (statSync(path.join(dir, file)).isDirectory()) walk(file);
      else hash.update(`${file}\0`).update(readFileSync(path.join(dir, file))).update('\0');
    }
  };
  walk('');
  return hash.digest('hex');
}

/** Keeps only the deterministic part of `cdk diff` output (the CLI also prints environment notices). */
export function stackDiffSection(output: string): string {
  const lines = output.replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/);
  const start = lines.findIndex(line => line.startsWith('Stack '));
  return start < 0 ? `${output.trim()}\n` : `${lines.slice(start).filter(line => !/Number of stacks with differences/.test(line)).join('\n').trimEnd()}\n`;
}

function analyse(out: string, profile: DeployProfile, aws: AwsReader, selection?: string[]) {
  const manifest = readJson(path.join(out, 'manifest.json'));
  const synthesized = Object.entries<any>(manifest.artifacts ?? {}).filter(([, artifact]) => artifact.type === 'aws:cloudformation:stack').map(([name, artifact]) => ({ name, file: path.join(out, artifact.properties.templateFile) }));
  const after: Record<string, CfnTemplate> = Object.fromEntries(synthesized.map(stack => [stack.name, readJson(stack.file)]));
  const names = selection ?? [...new Set([...profile.stacks, ...synthesized.map(stack => stack.name)])];
  mkdirSync(path.join(out, 'deployed'), { recursive: true });
  const deployed = Object.fromEntries(names.map(name => [name, aws.deployedStack(name)]));
  let diffText = '';
  for (const name of names) {
    const file = path.join(out, 'deployed', `${name}.template.json`);
    writeFileSync(file, `${JSON.stringify(deployed[name]?.template ?? {}, null, 1)}\n`);
    if (!after[name]) { diffText += `Stack ${name}\nNOT SYNTHESIZED: the profile lists this stack but the assembly does not contain it\n\n`; continue; }
    const result = spawnSync(cdk, ['diff', name, '--exclusively', '--app', out, '--template', file, '--no-color', '--no-notices'], { cwd: infra, env: cdkEnv(profile), encoding: 'utf8' });
    if (result.status !== 0) throw new Error(`cdk diff ${name} failed:\n${result.stderr}`);
    diffText += `${stackDiffSection(`${result.stdout}\n${result.stderr}`)}\n`;
  }
  diffText = redact(diffText, profile);
  writeFileSync(path.join(out, 'diff.txt'), diffText);
  const importers = Object.fromEntries(names.flatMap(name => Object.values(deployed[name]?.template.Outputs ?? {}))
    .map(output => output.Export?.Name).filter((name): name is string => typeof name === 'string').map(name => [name, aws.listImports(name)]));
  // Gated keys recorded by a stack outside the selection are checked when that stack is planned.
  const recordedElsewhere = (key: string) => Object.entries(after).some(([name, template]) => !names.includes(name) && String(template.Metadata?.[GATED_CONTEXT_METADATA]?.[key]) === profile.context[key]);
  const gatedContext = Object.fromEntries(OWNER_GATED_CONTEXT_KEYS.filter(key => key in profile.context && !recordedElsewhere(key)).map(key => [key, profile.context[key]]));
  const report = runPreflight({
    stacks: names.map(name => ({ name, before: deployed[name]?.template ?? null, after: after[name] ?? null })),
    diffText, importers, gatedContext, domainName: names.some(name => name.endsWith('-App')) ? profile.context.domainName : undefined,
    dependencyProblems: dependencyProblems(stackDependencies(manifest, after)),
  });
  for (const name of names) {
    if (!profile.stacks.includes(name)) report.findings.push({ severity: 'blocked', rule: 'profile-stacks', stack: name, message: 'synthesized but not listed in the deploy profile' });
    if (!after[name] && !deployed[name]) report.findings.push({ severity: 'blocked', rule: 'profile-stacks', stack: name, message: 'listed in the deploy profile but neither synthesized nor deployed' });
    const status = deployed[name]?.status;
    if (status && unstableStatus(status)) report.findings.push({ severity: 'blocked', rule: 'stack-status', stack: name, message: `stack is ${status}; wait for a stable state` });
  }
  report.appOnly &&= report.findings.length === 0;
  return { report, diffSha: sha256(diffText) };
}

function summary(report: PreflightReport, diffSha: string, out: string) {
  console.log(`\nSaved diff: ${path.relative(root, path.join(out, 'diff.txt'))}\nsha256: ${diffSha}`);
  console.log(`Changed stacks: ${report.changedStacks.join(', ') || 'none'}${report.appOnly ? ' (App-only: agent-deployable after review)' : ''}`);
  for (const finding of report.findings) console.log(`  [${finding.severity}] ${finding.rule} ${finding.stack}${finding.logicalId ? `/${finding.logicalId}` : ''}: ${finding.message}`);
  for (const gate of report.gates) console.log(`  [gate] ${gate.kind} ${gate.stack}`);
}

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      profile: { type: 'string', default: path.join(infra, 'deploy/prod.context.json') },
      out: { type: 'string', default: path.join(infra, 'cdk.out.prod') },
      reviewed: { type: 'string' }, 'owner-approved': { type: 'string' },
      'allow-domain-change': { type: 'boolean', default: false }, 'skip-build': { type: 'boolean', default: false },
      stacks: { type: 'string' },
    },
  });
  const mode = positionals[0] ?? 'plan';
  if (!['plan', 'deploy'].includes(mode) || positionals.length > 1) throw new Error('usage: deploy-prod.ts [plan | deploy --reviewed <sha> | deploy --owner-approved <sha> [--allow-domain-change]]');
  const out = path.resolve(values.out!);
  const profile = loadDeployProfile(values.profile!);
  const profileSha = sha256(redact(contextArguments(profile).join('\n'), profile));
  if (git('status', '--porcelain')) throw new Error('commit or remove local changes first: plans and deploys must match a commit');
  const commit = git('rev-parse', 'HEAD');
  const aws = awsReader(awsCli(profile.region));
  const account = aws.callerAccount();
  if (account !== profile.account) throw new Error(`credentials are for account ${account}, the profile deploys to ${profile.account}`);

  if (mode === 'plan') {
    const selection = values.stacks?.split(',').map(role => `Openfatture-${profile.stage}-${role.trim()}`);
    for (const name of selection ?? []) if (!profile.stacks.includes(name)) throw new Error(`--stacks: ${name} is not a stack of the deploy profile`);
    if (existsSync(out) && !existsSync(path.join(out, 'manifest.json'))) throw new Error(`--out ${out} exists and is not a cloud assembly; refusing to replace it`);
    if (!values['skip-build']) execFileSync('npm', ['run', 'build'], { cwd: root, stdio: 'inherit' });
    rmSync(out, { recursive: true, force: true });
    execFileSync(cdk, ['synth', '*', '--strict', '--no-notices', '--quiet', '--output', out, ...contextArguments(profile)], { cwd: infra, env: cdkEnv(profile), stdio: ['ignore', 'ignore', 'inherit'] });
    const assemblySha = assemblyDigest(out);
    const { report, diffSha } = analyse(out, profile, aws, selection);
    writeFileSync(path.join(out, 'preflight.json'), `${JSON.stringify({ commit, profileSha, assemblySha, diffSha, selection, report }, null, 2)}\n`);
    summary(report, diffSha, out);
    if (report.findings.some(finding => finding.severity === 'blocked')) { console.error('\nPreflight FAILED: this diff cannot be deployed.'); process.exitCode = 1; return; }
    console.log(`\nAttach diff.txt and this summary to the PR. After approval: npm run deploy:prod -- deploy ${report.appOnly ? '--reviewed' : '--owner-approved'} ${diffSha}`);
    return;
  }

  const recordFile = path.join(out, 'preflight.json');
  if (!existsSync(recordFile)) throw new Error('run the plan first: npm run deploy:prod');
  const record = readJson(recordFile);
  if (record.commit !== commit) throw new Error(`the plan was made at ${record.commit}; HEAD is ${commit}. Plan again.`);
  if (record.profileSha !== profileSha) throw new Error('the deploy profile or its environment values changed since the plan. Plan again.');
  if (record.assemblySha !== assemblyDigest(out)) throw new Error(`${out} changed since the plan: deploys use the frozen assembly only. Plan again.`);
  const { report, diffSha } = analyse(out, profile, aws, record.selection);
  summary(report, diffSha, out);
  if (diffSha !== record.diffSha) throw new Error('the deployed state changed since the plan (diff differs). Plan again and get the new diff approved.');
  const decision = decide(report, diffSha, { reviewed: values.reviewed, ownerApproved: values['owner-approved'], allowDomainChange: values['allow-domain-change'] });
  const problems = [...decision.reasons, ...(decision.reasons.length ? [] : gateProblems(report.gates, aws))];
  if (problems.length) { for (const problem of problems) console.error(`  - ${problem}`); throw new Error('deploy refused'); }
  const args = ['deploy', ...report.changedStacks, '--app', out, '--exclusively', '--method', 'change-set', '--require-approval', decision.requireApproval, '--no-notices', '--outputs-file', path.join(infra, 'cdk-outputs.json')];
  console.log(`\ncdk ${args.join(' ')}`);
  const result = spawnSync(cdk, args, { cwd: infra, env: cdkEnv(profile), stdio: 'inherit' });
  process.exitCode = result.status ?? 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(); } catch (error) { console.error(`deploy:prod: ${(error as Error).message}`); process.exitCode = 1; }
}
