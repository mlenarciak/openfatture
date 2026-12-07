import path from 'node:path';
import { AssetHashType, DockerImage, Duration, RemovalPolicy, type Stack, aws_iam as iam, aws_kms as kms, aws_lambda as lambda, aws_logs as logs } from 'aws-cdk-lib';
import { bundleWorker, WORKER_ENTRY, WORKER_HANDLER } from '../../apps/fatturapa-worker/src/bundle.js';
import { RESERVED_CONCURRENCY } from './operations.js';

/** The fatturapa worker's size (plan PR-20): libxml2 WebAssembly validation of files up to 5 MB within 30 seconds. */
export const FATTURAPA_WORKER = { memorySize: 1024, timeoutSeconds: 30 } as const;

export interface FatturapaWorkerProps {
  encryptionKey: kms.IKey;
  /** The function that invokes the worker; it gets `lambda:InvokeFunction` on the worker's ARN and nothing else. */
  caller: lambda.Function;
  /** Unit tests supply inline code; deployments bundle apps/fatturapa-worker (`bundleWorker`). */
  code?: lambda.Code;
}

/**
 * The fatturapa worker (plan §3.7, §4.1, §5.1, SEC-12): the Lambda that parses and validates untrusted FatturaPA
 * bytes. Its role has **no data permission at all**: no DynamoDB, no Secrets Manager, no KMS, no S3, only the logs
 * and traces of its basic execution role, so a parser bug cannot reach a tenant's data. The operations that will
 * read or write `Workspace` (PR-23, PR-38, PR-42) add their own prefix-scoped grant, which also needs the DataKey and
 * so the owner (deploy rule 4). The caller passes everything in the invoke payload.
 */
export function fatturapaWorker(scope: Stack, props: FatturapaWorkerProps): lambda.Function {
  // Generated name (Openfatture-<stage>-App-…): the DataKey admits log groups by that prefix (ADR-0027).
  const logGroup = new logs.LogGroup(scope, 'FatturapaWorkerLogs', { retention: logs.RetentionDays.ONE_MONTH, encryptionKey: props.encryptionKey, removalPolicy: RemovalPolicy.RETAIN });
  // The bundle is built locally with the same esbuild options as the bundle test, and hashed by its output, so a
  // change in @openfatture/fatturapa or @openfatture/domain changes the asset. Docker is never used.
  const code = props.code ?? lambda.Code.fromAsset(path.dirname(WORKER_ENTRY), {
    assetHashType: AssetHashType.OUTPUT,
    bundling: { image: DockerImage.fromRegistry('local-bundling-only'), local: { tryBundle: outputDir => { bundleWorker(outputDir); return true; } } },
  });
  const worker = new lambda.Function(scope, 'FatturapaWorker', {
    description: 'OpenFatture fatturapa worker: FatturaPA XSD and SdI-equivalent validation and render checks, with no data access (SEC-12)',
    runtime: lambda.Runtime.NODEJS_24_X, architecture: lambda.Architecture.ARM_64, handler: WORKER_HANDLER, code,
    memorySize: FATTURAPA_WORKER.memorySize, timeout: Duration.seconds(FATTURAPA_WORKER.timeoutSeconds), logGroup,
    tracing: lambda.Tracing.ACTIVE, reservedConcurrentExecutions: RESERVED_CONCURRENCY.fatturapaWorker,
  });
  // The unqualified ARN only: no version or alias wildcard.
  props.caller.addToRolePolicy(new iam.PolicyStatement({ actions: ['lambda:InvokeFunction'], resources: [worker.functionArn] }));
  props.caller.addEnvironment('FATTURAPA_WORKER_FUNCTION', worker.functionArn);
  return worker;
}
