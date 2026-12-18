/**
 * npm run deploy:prod -- --help
 *
 * The only production deploy path (plan §8.0). `plan` synthesizes infra/cdk.out/prod from
 * infra/deploy/prod.context.json, saves the deployed templates and `cdk diff` (diff.txt) and runs the preflight
 * guard, for every profile stack or only the --stacks selection. `deploy` runs from origin/main, re-checks that
 * the commit, the profile, the frozen assembly and the re-read diff are unchanged, applies the approval rules and
 * gates, then runs `cdk deploy` on that assembly for the planned stacks only (never hotswap).
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { isatty } from 'node:tty';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { contextArguments, loadDeployProfile, PROFILE_MARKER, profileDigest, redact, type DeployProfile } from '../infra/src/deploy-profile.js';
import { GATED_CONTEXT_METADATA, OWNER_GATED_CONTEXT_KEYS, stackRole } from '../infra/src/protected.js';
import { dependencyProblems, ingressImportProblems, stackDependencies } from '../infra/src/stack-graph.js';
import { checkBaseline } from './baseline.js';
import { awsCli, awsReader, gateProblems, unstableStatus, type AwsReader } from './deploy/aws.js';
import { peerPinCheck } from './deploy/peer-pins.js';
import { approvalClass, approvalFlags, decide, runPreflight, type CfnTemplate, type PreflightReport, type StackState } from './deploy/preflight.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PROFILE = 'infra/deploy/prod.context.json';
/** Under infra/cdk.out/: ignored by Git and excluded from the SdI gateway image build context (sdi-gateway-stack.ts). */
export const DEFAULT_OUT = 'infra/cdk.out/prod';
/** Files the tooling writes into the assembly directory; the assembly digest skips them. */
const OUTPUTS = new Set(['deployed', 'diff.txt', 'preflight.json', 'recheck']);
const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const readJson = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
const indent = (text: string) => text.split('\n').map(line => `    ${line}`).join('\n');

export interface CdkResult { status: number | null; stdout: string; stderr: string }
/** Everything the command touches outside its own files; tests replace it (no AWS, no real CDK deploy). */
export interface DeployIo {
  root: string;
  env: NodeJS.ProcessEnv;
  aws(region: string): AwsReader;
  /** Runs the CDK CLI in infra/; `capture` returns its output instead of streaming it to the terminal. */
  cdk(args: string[], env: NodeJS.ProcessEnv, capture: boolean): CdkResult;
  build(): void;
  /** One line typed at an interactive terminal; undefined when stdin or stdout is not a TTY. */
  ask(question: string): string | undefined;
  log(line: string): void;
  /** The clock of the plan-time pin check (default: the system clock). */
  now?(): Date;
}

export function usage(root = repoRoot): string {
  let variables = '  (see infra/deploy/prod.context.json environmentContext)';
  try {
    const sources = Object.entries<{ variable: string; required: boolean }>(readJson(path.join(root, PROFILE)).environmentContext ?? {});
    variables = sources.map(([key, source]) => `  ${source.variable.padEnd(32)}${key}${source.required ? ' (required)' : ' (optional)'}`).join('\n');
  } catch { /* the usage text never depends on a readable profile */ }
  return `Usage: npm run deploy:prod -- [plan] [--stacks <list>] [--skip-build] [--out <dir>]
       npm run deploy:prod -- deploy (--reviewed <sha256> | --owner-approved <sha256> [--allow-domain-change]) [--out <dir>]

Deploys the checked-in production profile ${PROFILE}; see infra/README.md#production-deploy-profile-and-preflight.

  plan (default)  Build, cdk synth --strict, save the deployed templates and diff.txt, run the preflight.
                  Reads AWS only. Needs a clean tree that does not lag origin/main.
  deploy          Deploy exactly the saved plan: from origin/main, same commit, same environment, approved diff sha256.

Plan options
  --stacks <list>         Comma-separated roles or stack names (Data, Identity, App, SdiTest). Default: every profile stack.
  --skip-build            Reuse the existing build outputs. For review only: such a plan cannot be deployed.
Deploy options
  --reviewed <sha256>     App-only diff approved by a reviewer (agents may run this).
  --owner-approved <sha256>
                          Owner-gated diff: Data, Identity, SdiTest, DNS, Cognito, privileged IAM, custom resources.
                          Needs the owner at an interactive terminal.
  --allow-domain-change   With --owner-approved, for a domain-context change.
Both
  --out <dir>             Assembly directory, relative to the repository root (default ${DEFAULT_OUT}).
                          Inside the repository it must be under infra/cdk.out/.
  -h, --help              Show this text.

Environment (plan and deploy must run with the same credentials and the same values)
  AWS_PROFILE (or other AWS credentials) for the profile's account
${variables}
`;
}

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

/**
 * The assembly directory. Inside the repository only infra/cdk.out/<name> is allowed: anything else would
 * dirty the working tree that deploys must match. (The SdI gateway image context is an allowlist, so the
 * assembly is never staged into it either.)
 */
export function resolveOutDir(root: string, requested: string = DEFAULT_OUT): string {
  const out = path.resolve(root, requested);
  const inside = (parent: string, child: string) => { const relative = path.relative(parent, child); return !relative.startsWith('..') && !path.isAbsolute(relative); };
  if (inside(out, root)) throw new Error(`--out ${requested} contains the repository`);
  const parts = path.relative(root, out).split(path.sep);
  if (inside(root, out) && !(parts.length >= 3 && parts[0] === 'infra' && parts[1] === 'cdk.out')) {
    throw new Error(`--out ${requested}: inside the repository the assembly must be under infra/cdk.out/ (ignored by Git, excluded from the SdI image build context), for example ${DEFAULT_OUT}`);
  }
  return out;
}

function parseSelection(value: string | undefined, profile: DeployProfile): string[] | undefined {
  if (value === undefined) return undefined;
  const valid = profile.stacks.map(name => stackRole(name)).join(', ');
  const chosen = value.split(',').map(item => item.trim()).filter(Boolean).map(item => {
    const name = profile.stacks.find(stack => stack === item || stackRole(stack)?.toLowerCase() === item.toLowerCase());
    if (!name) throw new Error(`--stacks: ${item} is not a stack of the deploy profile (valid: ${valid}, or the full stack names)`);
    return name;
  });
  if (!chosen.length) throw new Error(`--stacks needs at least one of ${valid}`);
  return profile.stacks.filter(name => chosen.includes(name));
}

function cdkEnv(io: DeployIo, profile: DeployProfile): NodeJS.ProcessEnv {
  // The CDK CLI replaces CDK_DEFAULT_REGION with the SDK Region, so the SDK Region is pinned to the profile too.
  return { ...io.env, AWS_REGION: profile.region, AWS_DEFAULT_REGION: profile.region, CDK_DEFAULT_ACCOUNT: profile.account, CDK_DEFAULT_REGION: profile.region, CDK_DISABLE_CLI_TELEMETRY: 'true', FORCE_COLOR: '0' };
}

type Artifact = { type: string; environment?: string; dependencies?: string[]; properties?: { templateFile?: string; terminationProtection?: boolean } };

function stackArtifacts(out: string): Array<[string, Artifact]> {
  return Object.entries<Artifact>(readJson(path.join(out, 'manifest.json')).artifacts ?? {}).filter(([, artifact]) => artifact.type === 'aws:cloudformation:stack');
}

/** Saves the deployed templates and the redacted per-stack diff into `evidence`, then runs the preflight. */
function analyse(io: DeployIo, out: string, evidence: string, profile: DeployProfile, aws: AwsReader, selection?: string[]) {
  const manifest = readJson(path.join(out, 'manifest.json'));
  const artifacts = stackArtifacts(out);
  const after: Record<string, CfnTemplate> = Object.fromEntries(artifacts.map(([name, artifact]) => [name, readJson(path.join(out, artifact.properties!.templateFile!))]));
  const protection = Object.fromEntries(artifacts.map(([name, artifact]) => [name, artifact.properties?.terminationProtection === true]));
  const names = selection ?? [...new Set([...profile.stacks, ...Object.keys(after)])];
  mkdirSync(path.join(evidence, 'deployed'), { recursive: true });
  const deployed = Object.fromEntries(names.map(name => [name, aws.deployedStack(name)]));
  let diffText = '';
  for (const name of names) {
    const file = path.join(evidence, 'deployed', `${name}.template.json`);
    writeFileSync(file, `${JSON.stringify(deployed[name]?.template ?? {}, null, 1)}\n`);
    if (!after[name]) { diffText += `Stack ${name}\nNOT SYNTHESIZED: the profile lists this stack but the assembly does not contain it\n\n`; continue; }
    const result = io.cdk(['diff', name, '--exclusively', '--app', out, '--template', file, '--no-color', '--no-notices'], cdkEnv(io, profile), true);
    if (result.status !== 0) throw new Error(`cdk diff ${name} failed:\n${result.stderr}`);
    let section = stackDiffSection(`${result.stdout}\n${result.stderr}`);
    // `cdk diff` does not show termination protection, but `cdk deploy` applies it.
    const stack = deployed[name];
    if (stack && stack.terminationProtection !== protection[name]) section += `Termination protection: ${stack.terminationProtection} → ${protection[name]}\n`;
    diffText += `${section}\n`;
  }
  diffText = redact(diffText, profile);
  writeFileSync(path.join(evidence, 'diff.txt'), diffText);
  const importers = Object.fromEntries(names.flatMap(name => Object.values(deployed[name]?.template.Outputs ?? {}))
    .map(output => output.Export?.Name).filter((name): name is string => typeof name === 'string').map(name => [name, aws.listImports(name)]));
  // A --stacks plan also reads the stacks the selection depends on, so it never assumes they are deployed and current.
  const graph = stackDependencies(manifest, after);
  const needed = new Set<string>();
  const visit = (name: string) => { for (const dependency of graph.get(name) ?? []) if (!needed.has(dependency)) { needed.add(dependency); visit(dependency); } };
  names.forEach(visit);
  const dependencyStacks = selection ? [...needed].filter(name => !names.includes(name)).map(name => ({ name, deployed: aws.deployedStack(name) })) : [];
  const dependencies: StackState[] | undefined = selection && dependencyStacks.map(({ name, deployed: stack }) => ({ name, before: stack?.template ?? null, after: after[name] ?? null }));
  // Gated keys recorded by a stack outside the selection are checked when that stack is planned.
  const recordedElsewhere = (key: string) => Object.entries(after).some(([name, template]) => !names.includes(name) && String(template.Metadata?.[GATED_CONTEXT_METADATA]?.[key]) === profile.context[key]);
  const gatedContext = Object.fromEntries(OWNER_GATED_CONTEXT_KEYS.filter(key => key in profile.context && !recordedElsewhere(key)).map(key => [key, profile.context[key]]));
  const report = runPreflight({
    stacks: names.map(name => ({ name, before: deployed[name]?.template ?? null, after: after[name] ?? null, ...(deployed[name] ? { terminationProtection: { before: deployed[name]!.terminationProtection, after: protection[name] ?? false } } : {}) })),
    diffText, importers, gatedContext, dependencies, domainName: names.some(name => name.endsWith('-App')) ? profile.context.domainName : undefined,
    dependencyProblems: [...dependencyProblems(graph), ...ingressImportProblems(after)],
  });
  // A stack the selection depends on is mid-update or failed: its template may already be the new one (PR-18 review).
  for (const { name, deployed: stack } of dependencyStacks) {
    if (stack && unstableStatus(stack.status)) {
      report.findings.push({ severity: 'blocked', rule: 'stack-status', stack: name, message: `the selection depends on this stack, which is ${stack.status}; ${/_FAILED$|^ROLLBACK_COMPLETE$/.test(stack.status) ? 'it will not recover by itself: stop and ask the owner' : 'wait for a stable state'}` });
    }
  }
  const now = io.now?.() ?? new Date();
  for (const name of names) {
    // The SdI TEST pin list against the clock and the deployed list: synthesis itself stays clock-independent.
    const pins = peerPinCheck(name, deployed[name]?.template ?? null, after[name] ?? null, now);
    report.findings.push(...pins.findings);
    if (pins.notices.length) (report.notices ??= []).push(...pins.notices);
    if (!profile.stacks.includes(name)) report.findings.push({ severity: 'blocked', rule: 'profile-stacks', stack: name, message: 'synthesized but not listed in the deploy profile' });
    if (!after[name] && !deployed[name]) report.findings.push({ severity: 'blocked', rule: 'profile-stacks', stack: name, message: 'listed in the deploy profile but neither synthesized nor deployed' });
    const status = deployed[name]?.status;
    if (status && unstableStatus(status)) {
      report.findings.push({ severity: 'blocked', rule: 'stack-status', stack: name, message: status === 'ROLLBACK_COMPLETE'
        ? 'stack is ROLLBACK_COMPLETE: its first create failed, and CloudFormation can only delete it. Read its events, then follow infra/README.md#mail-identity (A failed first deploy)'
        : `stack is ${status}; wait for a stable state` });
    }
    for (const conflict of creationConflicts(deployed[name]?.template ?? null, after[name], aws)) report.findings.push({ severity: 'blocked', stack: name, ...conflict });
  }
  report.appOnly &&= report.findings.length === 0;
  return { report, diffSha: sha256(diffText) };
}

/**
 * Resources the plan would create that already exist outside CloudFormation (read-only checks): an SES identity of the
 * same name, or a Route 53 record set of the same name and type. Their create would fail with AlreadyExists and leave a
 * first deploy in ROLLBACK_COMPLETE, so the plan blocks instead.
 */
export function creationConflicts(before: CfnTemplate | null, after: CfnTemplate | undefined, aws: AwsReader): Array<{ rule: string; logicalId: string; message: string }> {
  const conflicts: Array<{ rule: string; logicalId: string; message: string }> = [];
  for (const [logicalId, resource] of Object.entries(after?.Resources ?? {})) {
    if (before?.Resources?.[logicalId]) continue;
    const props = resource.Properties ?? {};
    if (resource.Type === 'AWS::SES::EmailIdentity' && typeof props.EmailIdentity === 'string' && aws.emailIdentity(props.EmailIdentity)) {
      conflicts.push({ rule: 'ses-identity-exists', logicalId, message: `SES already has the identity ${props.EmailIdentity} outside this stack, so the create would fail (AlreadyExists). See infra/README.md#mail-identity (A failed first deploy)` });
    }
    if (resource.Type === 'AWS::Route53::RecordSet' && [props.HostedZoneId, props.Name, props.Type].every(value => typeof value === 'string') && aws.recordSetExists(props.HostedZoneId, props.Name, props.Type)) {
      conflicts.push({ rule: 'dns-record-exists', logicalId, message: `Route 53 already has a ${props.Type} record at ${props.Name}, which this stack would create, so the create would fail. Move its values into the stack and delete it first (infra/README.md#mail-identity)` });
    }
  }
  return conflicts;
}

function printReport(io: DeployIo, label: string, file: string, report: PreflightReport, diffSha: string) {
  io.log(`\n${label}: ${path.relative(io.root, file)}\nsha256: ${diffSha}`);
  io.log(`Changed stacks: ${report.changedStacks.join(', ') || 'none'}${report.appOnly ? ' (App-only: agent-deployable after review)' : ''}`);
  for (const finding of report.findings) io.log(`  [${finding.severity}] ${finding.rule} ${finding.stack}${finding.logicalId ? `/${finding.logicalId}` : ''}: ${finding.message}`);
  for (const gate of report.gates) io.log(`  [gate] ${gate.kind} ${gate.stack}`);
  for (const notice of report.notices ?? []) io.log(`  [notice] ${notice}`);
}

/** The next step, derived from the same approval class decide() applies. Returns the exit code of the plan. */
function nextStep(io: DeployIo, report: PreflightReport, diffSha: string, profile: DeployProfile): number {
  const kind = approvalClass(report);
  if (kind === 'blocked') { io.log('\nPreflight FAILED: this diff cannot be deployed.'); return 1; }
  if (kind === 'nothing') { io.log('\nNo differences: nothing to deploy.'); return 0; }
  const environment = profile.environment.map(source => `${source.variable} ${source.set ? 'set to the same value' : 'unset'}`).join(', ');
  io.log('\nAttach diff.txt and this summary to the PR.');
  io.log(`${kind === 'reviewed' ? 'After a reviewer approves the saved diff, deploy it' : 'Only the owner may deploy this, at an interactive terminal,'} from origin/main once the PR is merged`);
  io.log(`(plan again on main first: an identical diff keeps this sha256), with the same AWS account${environment ? ` and ${environment}` : ''}:`);
  io.log(`  npm run deploy:prod -- deploy ${approvalFlags(kind, diffSha).join(' ')}`);
  return 0;
}

/** Owner-gated deploys need the owner's identity (when the profile names it) and a human at a terminal. */
function confirmOwner(io: DeployIo, profile: DeployProfile, callerArn: string, report: PreflightReport, diffSha: string) {
  if (profile.ownerPrincipalArns && !profile.ownerPrincipalArns.some(prefix => callerArn.startsWith(prefix))) {
    throw new Error(`owner-gated deploy refused: the caller ${callerArn} is not one of the profile's ownerPrincipalArns`);
  }
  const phrase = `deploy ${diffSha.slice(0, 12)}`;
  const answer = io.ask(`\nOwner-gated deploy of ${report.changedStacks.join(', ')}. Type "${phrase}" to continue: `);
  if (answer === undefined) throw new Error('owner-gated deploy refused: it needs the owner at an interactive terminal (stdin and stdout must be a TTY). Agents never run owner-gated deploys.');
  if (answer !== phrase) throw new Error('owner-gated deploy refused: the confirmation did not match. Nothing was deployed.');
}

/** Runs one command; returns the exit code. Refusals throw. */
export function deployProd(argv: string[], io: DeployIo = processIo()): number {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv, allowPositionals: true, strict: true,
      options: {
        help: { type: 'boolean', short: 'h' }, out: { type: 'string' }, stacks: { type: 'string' }, 'skip-build': { type: 'boolean' },
        reviewed: { type: 'string' }, 'owner-approved': { type: 'string' }, 'allow-domain-change': { type: 'boolean' },
      },
    });
  } catch (error) {
    throw new Error(`${(error as Error).message.split('. ')[0]}. Run npm run deploy:prod -- --help`);
  }
  const { values, positionals } = parsed;
  if (values.help || positionals[0] === 'help') { io.log(usage(io.root)); return 0; }
  const mode = positionals[0] ?? 'plan';
  if (!['plan', 'deploy'].includes(mode) || positionals.length > 1) throw new Error(`unknown command "${positionals.join(' ')}". Run npm run deploy:prod -- --help`);
  const misplaced = mode === 'plan' ? ['reviewed', 'owner-approved', 'allow-domain-change'] : ['stacks', 'skip-build'];
  for (const option of misplaced) {
    if (values[option as keyof typeof values] !== undefined) throw new Error(`--${option} is not a ${mode} option: ${mode === 'plan' ? 'approval flags belong to deploy' : 'deploy uses the stacks and the build of its plan'}. Run npm run deploy:prod -- --help`);
  }

  const { root } = io;
  const out = resolveOutDir(root, values.out);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  try { git('ls-files', '--error-unmatch', PROFILE); } catch { throw new Error(`${PROFILE} must be committed: deploys use the checked-in profile only`); }
  const profile = loadDeployProfile(path.join(root, PROFILE), io.env);
  const profileSha = profileDigest(profile);
  // Plans and deploys match a commit (clean tree) that does not lag origin/main; deploys run from origin/main itself.
  const baseline = checkBaseline(root);
  if (!baseline.ok) throw new Error(`${baseline.problems.join('\n')}\nPlans and deploys must match a commit on top of origin/main.`);
  if (mode === 'deploy' && baseline.head !== baseline.base) {
    throw new Error(`deploys run from origin/main only: HEAD ${baseline.head.slice(0, 12)} is not origin/main ${baseline.base.slice(0, 12)}. Merge the PR, check out the updated main, plan again, then deploy.`);
  }
  const commit = baseline.head;
  const aws = io.aws(profile.region);
  const caller = aws.caller();
  if (caller.account !== profile.account) throw new Error(`credentials are for account ${caller.account}, the profile deploys to ${profile.account}`);
  const env = cdkEnv(io, profile);

  if (mode === 'plan') {
    const selection = parseSelection(values.stacks, profile);
    if (existsSync(out) && !existsSync(path.join(out, 'manifest.json'))) throw new Error(`--out ${out} exists and is not a cloud assembly; refusing to replace it`);
    const skippedBuild = values['skip-build'] === true;
    if (!skippedBuild) io.build();
    rmSync(out, { recursive: true, force: true });
    const synth = io.cdk(['synth', '*', '--strict', '--no-notices', '--quiet', '--output', out, ...contextArguments(profile), '-c', `${PROFILE_MARKER}=${profileSha}`], env, false);
    if (synth.status !== 0) throw new Error(`cdk synth failed (exit ${synth.status})`);
    const environment = `aws://${profile.account}/${profile.region}`;
    for (const [name, artifact] of stackArtifacts(out)) if (artifact.environment !== environment) throw new Error(`${name} was synthesized for ${artifact.environment}, the profile deploys to ${environment}`);
    const assemblySha = assemblyDigest(out);
    const { report, diffSha } = analyse(io, out, out, profile, aws, selection);
    writeFileSync(path.join(out, 'preflight.json'), `${JSON.stringify({ commit, profileSha, assemblySha, diffSha, selection, skippedBuild, report }, null, 2)}\n`);
    printReport(io, 'Saved diff', path.join(out, 'diff.txt'), report, diffSha);
    if (skippedBuild) io.log('\nPlanned with --skip-build: review only, this plan cannot be deployed.');
    return nextStep(io, report, diffSha, profile);
  }

  const recordFile = path.join(out, 'preflight.json');
  if (!existsSync(recordFile)) throw new Error('run the plan first: npm run deploy:prod');
  const record = readJson(recordFile);
  if (record.commit !== commit) throw new Error(`the plan was made at ${record.commit}; HEAD is ${commit}. Plan again.`);
  if (record.skippedBuild) throw new Error('the plan was made with --skip-build, so its assets may not belong to this commit. Plan again without it.');
  if (record.profileSha !== profileSha) {
    throw new Error(`the deploy profile or its environment values changed since the plan: run plan and deploy with the same ${profile.environment.map(source => source.variable).join(' and ')}. Plan again.`);
  }
  if (record.assemblySha !== assemblyDigest(out)) throw new Error(`${out} changed since the plan: deploys use the frozen assembly only. Plan again.`);
  // The re-read evidence goes to recheck/: the approved diff.txt and deployed/ templates stay as reviewed.
  const recheck = path.join(out, 'recheck');
  rmSync(recheck, { recursive: true, force: true });
  const { report, diffSha } = analyse(io, out, recheck, profile, aws, record.selection ?? undefined);
  printReport(io, 'Re-read diff', path.join(recheck, 'diff.txt'), report, diffSha);
  if (diffSha !== record.diffSha) {
    throw new Error(`the deployed state changed since the plan: the planned diff hashes to ${record.diffSha}, the re-read diff to ${diffSha} (compare diff.txt with recheck/diff.txt). Plan again (npm run deploy:prod) and get the new diff approved.`);
  }
  const decision = decide(report, diffSha, { reviewed: values.reviewed, ownerApproved: values['owner-approved'], allowDomainChange: values['allow-domain-change'] === true });
  const problems = [...decision.reasons, ...(decision.reasons.length ? [] : gateProblems(report.gates, aws))];
  if (problems.length) throw new Error(`deploy refused:\n${problems.map(problem => `  - ${problem}`).join('\n')}`);
  if (decision.requireApproval === 'broadening') confirmOwner(io, profile, caller.arn, report, diffSha);
  const args = ['deploy', ...report.changedStacks, '--app', out, '--exclusively', '--method', 'change-set', '--require-approval', decision.requireApproval, '--no-notices', '--outputs-file', path.join(root, 'infra/cdk-outputs.json')];
  io.log(`\ncdk ${args.join(' ')}`);
  const status = io.cdk(args, env, false).status ?? 1;
  // SES verifies the domain after CloudFormation finishes (DKIM can take hours); PR-15 waits for it (plan §4.7).
  if (status === 0 && report.changedStacks.some(name => stackRole(name) === 'Identity')) io.log('\nSES verifies the mail identity asynchronously. Wait for it: npm run mail:check -- --wait 60');
  return status;
}

/** A line typed at an interactive terminal; undefined when stdin or stdout is not a TTY (an agent, CI, a pipe). */
export function askTerminal(question: string): string | undefined {
  // isatty() instead of process.stdin.isTTY: creating process.stdin would switch fd 0 to non-blocking reads.
  if (!isatty(0) || !isatty(1)) return undefined;
  process.stdout.write(question);
  const byte = Buffer.alloc(1);
  let line = '';
  while (readSync(0, byte, 0, 1, null) === 1 && byte[0] !== 10) line += String.fromCharCode(byte[0]);
  return line.trim();
}

function processIo(): DeployIo {
  const cdkBin = process.env.OPENFATTURE_CDK_CLI ?? path.join(repoRoot, 'node_modules/.bin/cdk');
  return {
    root: repoRoot, env: process.env,
    aws: region => awsReader(awsCli(region)),
    cdk(args, env, capture) {
      const result = spawnSync(cdkBin, args, { cwd: path.join(repoRoot, 'infra'), env, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit' });
      if (result.error) throw result.error;
      return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
    },
    build: () => execFileSync('npm', ['run', 'build'], { cwd: repoRoot, stdio: 'inherit' }),
    ask: askTerminal,
    log: line => console.log(line),
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = deployProd(process.argv.slice(2)); } catch (error) { console.error(`deploy:prod: ${(error as Error).message}`); process.exitCode = 1; }
}
