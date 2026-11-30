/**
 * SEC-05: the reserved concurrency of every OpenFatture function, summed over every synthesized stack. A function is
 * keyed by `<stack>/<logical ID>`: logical IDs omit the stack name, so the same construct path in two stacks (a
 * `Worker` in Identity and in App) must count twice.
 */
type Templates = Record<string, { Resources?: Record<string, { Type: string; Properties?: Record<string, any> }> }>;

/** CDK's own deploy-time providers, by their exact generated IDs: the asset deployer and the default security group restriction. */
export const CDK_PROVIDER_IDS = [
  /^CustomCDKBucketDeployment8693BB64968944B69AAFB0CC9EB8756C[0-9A-F]{8}$/,
  /^CustomVpcRestrictDefaultSGCustomResourceProviderHandler[0-9A-F]{8}$/,
];

export function reservedConcurrency(templates: Templates) {
  const functions = Object.entries(templates).flatMap(([stack, template]) => Object.entries(template.Resources ?? {})
    .filter(([, resource]) => resource.Type === 'AWS::Lambda::Function')
    .map(([id, resource]) => ({ key: `${stack}/${id}`, id, reserved: resource.Properties?.ReservedConcurrentExecutions as unknown })));
  const total = functions.reduce((sum, fn) => sum + (typeof fn.reserved === 'number' ? fn.reserved : 0), 0);
  const unreserved = functions.filter(fn => typeof fn.reserved !== 'number' && !CDK_PROVIDER_IDS.some(pattern => pattern.test(fn.id))).map(fn => fn.key);
  return { functions, total, unreserved };
}

/** Every SEC-05 violation, as messages: the total over the ceiling, and any non-provider function without a numeric reservation. */
export function reservedConcurrencyViolations(templates: Templates, ceiling: number): string[] {
  const { total, unreserved } = reservedConcurrency(templates);
  return [
    ...(total > ceiling ? [`reserved concurrency ${total} exceeds ${ceiling}`] : []),
    ...unreserved.map(key => `${key} needs reserved concurrency (plan §4.9)`),
  ];
}
