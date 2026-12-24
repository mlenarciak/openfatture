/**
 * The single list of stateful resources that must never be replaced or deleted (plan §8.0, hard rule 3).
 * The deploy preflight (scripts/deploy/preflight.ts) enforces it; infra/test/protected.test.ts checks it
 * against the synthesized stacks, so renaming a construct ID or dropping a Retain policy fails CI.
 */
export type StackRole = 'Data' | 'Identity' | 'App' | 'SdiTest';

export interface ProtectedResource {
  /** Construct ID directly under the stack. */
  id: string;
  stack: StackRole;
  type: string;
  /** Logical ID in production (pinned by the PR that creates the resource); a different value means the construct path moved. */
  deployedLogicalId?: string;
  /** Not synthesized yet: the PR that introduces it. */
  plannedIn?: string;
  /**
   * Frozen: the resource and everything under its construct (a bucket's policy, for example) must stay exactly as
   * deployed, tags aside. The preflight blocks any other change; unfreezing is a reviewed edit of this list.
   */
  frozen?: { reason: string };
  /**
   * A new Allow statement that names it (or a wildcard that covers it) needs the owner even in an App-only diff:
   * deploy rule 4 of docs/deployment.md, enforced by the preflight rule `protected-data-grant`.
   */
  grantsNeedOwner?: true;
  /**
   * Its fixed physical name, `{stage}` standing for the stage: an ARN or a name carries it rather than the logical ID,
   * so the preflight recognizes the resource by it too (a grant on `Secret.fromSecretCompleteArn(...)`, for example).
   */
  physicalName?: string;
}

export const PROTECTED_RESOURCES: readonly ProtectedResource[] = [
  { id: 'Ledger', stack: 'Data', type: 'AWS::DynamoDB::Table', deployedLogicalId: 'LedgerB7379752' },
  { id: 'DataKey', stack: 'Data', type: 'AWS::KMS::Key', deployedLogicalId: 'DataKey17AFBB84', grantsNeedOwner: true },
  { id: 'Artifacts', stack: 'Data', type: 'AWS::S3::Bucket', deployedLogicalId: 'Artifacts82DD59A1', frozen: { reason: 'it holds the version-pinned SdI TEST trust store and never tenant data (plan §4.9, SEC-11)' }, grantsNeedOwner: true },
  { id: 'Outbox', stack: 'Data', type: 'AWS::SQS::Queue', deployedLogicalId: 'Outbox27BBF20A' },
  { id: 'OutboxDeadLetters', stack: 'Data', type: 'AWS::SQS::Queue', deployedLogicalId: 'OutboxDeadLettersA73F12D9' },
  { id: 'Users', stack: 'Data', type: 'AWS::Cognito::UserPool', deployedLogicalId: 'Users0A0EEA89' },
  { id: 'SesIdentity', stack: 'Identity', type: 'AWS::SES::EmailIdentity', deployedLogicalId: 'SesIdentity3ED17C37' },
  { id: 'UsersV2', stack: 'Identity', type: 'AWS::Cognito::UserPool', deployedLogicalId: 'UsersV2ECFEBCAE' },
  { id: 'Workspace', stack: 'Data', type: 'AWS::S3::Bucket', deployedLogicalId: 'Workspace2F8C78CC' },
  { id: 'FiscalArchive', stack: 'Data', type: 'AWS::S3::Bucket', deployedLogicalId: 'FiscalArchiveF2BE8571', grantsNeedOwner: true },
  { id: 'Backups', stack: 'Data', type: 'AWS::S3::Bucket', deployedLogicalId: 'Backups9A29A52D' },
  { id: 'InboxKey', stack: 'SdiTest', type: 'AWS::KMS::Key', deployedLogicalId: 'InboxKeyE40D268A', grantsNeedOwner: true },
  { id: 'Inbox', stack: 'SdiTest', type: 'AWS::S3::Bucket', deployedLogicalId: 'InboxA8E05DC3', grantsNeedOwner: true },
  { id: 'IngressLogs', stack: 'SdiTest', type: 'AWS::S3::Bucket', deployedLogicalId: 'IngressLogs9E661445', grantsNeedOwner: true },
  { id: 'ProductionInbox', stack: 'SdiTest', type: 'AWS::S3::Bucket', deployedLogicalId: 'ProductionInbox65060886', grantsNeedOwner: true },
  { id: 'ProductionInboxKey', stack: 'SdiTest', type: 'AWS::KMS::Key', deployedLogicalId: 'ProductionInboxKeyF3371838', grantsNeedOwner: true },
  { id: 'ProductionDeadLetters', stack: 'SdiTest', type: 'AWS::SQS::Queue', deployedLogicalId: 'ProductionDeadLetters39134743' },
  { id: 'ProductionReceipts', stack: 'SdiTest', type: 'AWS::SQS::Queue', deployedLogicalId: 'ProductionReceipts63B41EDF' },
  // Retention alone would still allow future releases to strand encrypted endpoints and queued deliveries.
  { id: 'WebhookSigningKey', stack: 'App', type: 'AWS::KMS::Key', deployedLogicalId: 'WebhookSigningKeyA6F91456', grantsNeedOwner: true },
  { id: 'WebhookDeliveries', stack: 'App', type: 'AWS::SQS::Queue', deployedLogicalId: 'WebhookDeliveries34BFFC0D' },
  { id: 'WebhookDeliveriesDeadLetters', stack: 'App', type: 'AWS::SQS::Queue', deployedLogicalId: 'WebhookDeliveriesDeadLettersA6F18856' },
  { id: 'SdiClient', stack: 'App', type: 'AWS::SecretsManager::Secret', deployedLogicalId: 'SdiClientD84B79A8', grantsNeedOwner: true, physicalName: 'openfatture/{stage}/sdicoop-client' },
  // The HMAC key of the IP hashes in acceptance records (PR-24): a new key would leave every stored hash unverifiable,
  // and whoever reads it can reverse an IPv4 hash, so a grant on it needs the owner.
  { id: 'ConsentIpKey', stack: 'App', type: 'AWS::SecretsManager::Secret', deployedLogicalId: 'ConsentIpKey9884D9B9', grantsNeedOwner: true, physicalName: 'openfatture/{stage}/consent-ip-key' },
];

/** Protected wherever they appear, whatever their construct ID ("the SES identity", PR-07). */
export const PROTECTED_TYPES: readonly string[] = ['AWS::SES::EmailIdentity'];

/**
 * Context keys whose change needs owner approval (plan §8.0: the sign-up gate, first enablement of a live
 * transport). A stack that consumes one records its value in template metadata under this key, so the
 * preflight can compare the deployed value with the new one.
 */
export const GATED_CONTEXT_METADATA = 'OpenFatture::GatedContext';
export const OWNER_GATED_CONTEXT_KEYS: readonly string[] = ['signupGate', 'arubaEnabled', 'sdiProduction', 'reviewUploads', 'recurringDrafts', 'webhookAlerts'];

/** Allowed dependency direction: Data → Identity → App. The ingress in SdiTest is independent. Only production App may consume its production exports. */
export const STACK_LAYERS: Record<StackRole, number | undefined> = { Data: 0, Identity: 1, App: 2, SdiTest: undefined };

export function stackRole(stackName: string): StackRole | undefined {
  return /^Openfatture-(?:dev|prod)-(Data|Identity|App|SdiTest)$/.exec(stackName)?.[1] as StackRole | undefined;
}

type TemplateResource = { Type?: string; Metadata?: Record<string, unknown> };

/** Finds the protected entry a template resource belongs to, by construct path (or logical ID when path metadata is absent). */
export function protectedEntry(stackName: string, logicalId: string, resource: TemplateResource): ProtectedResource | { id: string; type: string } | undefined {
  const role = stackRole(stackName);
  const path = resource.Metadata?.['aws:cdk:path'];
  const entry = PROTECTED_RESOURCES.find(item => item.stack === role && item.type === resource.Type && (typeof path === 'string'
    ? path === `${stackName}/${item.id}/Resource`
    : new RegExp(`^${item.id}[0-9A-F]{8}$`).test(logicalId)));
  if (entry) return entry;
  if (resource.Type && PROTECTED_TYPES.includes(resource.Type)) return { id: logicalId, type: resource.Type };
  return undefined;
}

/**
 * True when a template resource lies under the construct `constructId` directly below the stack (the construct's own
 * resource or a child such as `Artifacts/Policy`). Matched by construct path, or, when path metadata is absent, by a
 * logical ID that starts with the construct ID (which may also catch an unrelated sibling: the safe direction).
 */
export function underConstruct(stackName: string, logicalId: string, resource: TemplateResource, constructId: string): boolean {
  const path = resource.Metadata?.['aws:cdk:path'];
  return typeof path === 'string' ? path.startsWith(`${stackName}/${constructId}/`) : new RegExp(`^${constructId}(?:[A-Z][A-Za-z0-9]*)?[0-9A-F]{8}$`).test(logicalId);
}

/** The frozen entry a template resource falls under: the protected resource itself or any resource below its construct. */
export function frozenEntry(stackName: string, logicalId: string, resource: TemplateResource): ProtectedResource | undefined {
  const role = stackRole(stackName);
  return PROTECTED_RESOURCES.find(item => item.frozen && item.stack === role && underConstruct(stackName, logicalId, resource, item.id));
}
