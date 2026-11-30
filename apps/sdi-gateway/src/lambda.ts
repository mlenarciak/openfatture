import { configFromEnvironment, createGateway, logPeerPinStatus } from './gateway.js';
import { lambdaAdapter } from './lambda-adapter.js';
import { S3InboxStore } from './s3-store.js';
// Retained for smaller test deployments. Fargate/ALB is the full-size deployment target because Lambda events are limited to 6 MB.
// Built while the module loads, like server.ts at boot: a malformed pin list fails the Lambda init, never a request.
const config = configFromEnvironment(process.env);
export const handler = lambdaAdapter(createGateway(new S3InboxStore(process.env.SDI_ARTIFACTS_BUCKET ?? '', process.env.SDI_KMS_KEY_ID ?? ''), config));
logPeerPinStatus(config);
