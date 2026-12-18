import { STACK_LAYERS, stackRole } from './protected.js';

/** The parts of a cloud assembly manifest (cdk.out/manifest.json) the dependency check reads. */
export interface AssemblyManifest {
  artifacts?: Record<string, { type: string; dependencies?: string[] }>;
}
type Template = { Outputs?: Record<string, { Export?: { Name?: unknown } }> };

/** Stack → stacks it depends on: manifest dependencies plus every `Fn::ImportValue` of another stack's export. */
export function stackDependencies(manifest: AssemblyManifest, templates: Record<string, unknown> = {}): Map<string, Set<string>> {
  const artifacts = Object.entries(manifest.artifacts ?? {}).filter(([, artifact]) => artifact.type === 'aws:cloudformation:stack');
  const names = new Set(artifacts.map(([id]) => id));
  const graph = new Map(artifacts.map(([id, artifact]) => [id, new Set((artifact.dependencies ?? []).filter(dep => names.has(dep)))]));
  const exporter = new Map<string, string>();
  for (const [stack, template] of Object.entries(templates)) {
    for (const output of Object.values((template as Template).Outputs ?? {})) if (typeof output.Export?.Name === 'string') exporter.set(output.Export.Name, stack);
  }
  for (const [stack, template] of Object.entries(templates)) {
    for (const name of importedExports(template)) {
      const source = exporter.get(name);
      if (source && source !== stack) (graph.get(stack) ?? graph.set(stack, new Set()).get(stack)!).add(source);
    }
  }
  return graph;
}

/** Export names a template imports (string literal `Fn::ImportValue` arguments). */
export function importedExports(value: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(value)) for (const item of value) importedExports(item, found);
  else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      if (key === 'Fn::ImportValue' && typeof item === 'string') found.add(item);
      else importedExports(item, found);
    }
  }
  return found;
}

/** Only production data and the shared listener metric may cross the ingress boundary. */
export function ingressImportProblems(templates: Record<string, unknown>): string[] {
  const issues: string[] = [];
  for (const [stack, template] of Object.entries(templates)) {
    for (const name of importedExports(template)) {
      if (!name.startsWith('Openfatture-prod-SdiTest:')) continue;
      if (stack !== 'Openfatture-prod-App' || !/^Openfatture-prod-SdiTest:ExportsOutput(?:Ref(?:ProductionInbox|IngressMutualTls)[A-F0-9]{16}|FnGetAtt(?:(?:ProductionInbox(?:Key)?|ProductionReceipts)[A-F0-9]{8}Arn|Production(?:DeadLetters|Receipts)[A-F0-9]{8}QueueName|IngressMutualTlsProductionSoapOnlyGroup[A-F0-9]{8}TargetGroupFullName)[A-F0-9]{8})$/.test(name)) {
        issues.push(stack + ' cannot import an unapproved SdI ingress resource');
      }
    }
  }
  return issues;
}

/** Cycles and edges against the Data → Identity → App order (ARCH-01). An empty list means the graph is safe. */
export function dependencyProblems(graph: Map<string, Set<string>>): string[] {
  const problems: string[] = [];
  for (const [stack, deps] of graph) {
    for (const dep of deps) {
      const from = stackRole(stack), to = stackRole(dep);
      const fromLayer = from && STACK_LAYERS[from], toLayer = to && STACK_LAYERS[to];
      // Production receipt processing consumes only the production ingress exports. No reverse edge or TEST access.
      if (stack === 'Openfatture-prod-App' && dep === 'Openfatture-prod-SdiTest') continue;
      if (fromLayer === undefined || toLayer === undefined || toLayer >= fromLayer) problems.push(`${stack} must not depend on ${dep} (allowed order: Data → Identity → App; SdiTest stands alone)`);
    }
  }
  const state = new Map<string, 'visiting' | 'done'>();
  const visit = (stack: string, path: string[]) => {
    if (state.get(stack) === 'done') return;
    if (state.get(stack) === 'visiting') { problems.push(`cross-stack cycle: ${[...path.slice(path.indexOf(stack)), stack].join(' → ')}`); return; }
    state.set(stack, 'visiting');
    for (const dep of graph.get(stack) ?? []) visit(dep, [...path, stack]);
    state.set(stack, 'done');
  };
  for (const stack of graph.keys()) visit(stack, []);
  return problems;
}
