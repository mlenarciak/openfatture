import { parsePeerPins, peerPinActive, splitPeerPinList } from '../../apps/sdi-gateway/src/peer-pins.js';
import { GATED_CONTEXT_METADATA } from '../../infra/src/protected.js';
import type { CfnTemplate, Finding } from './preflight.js';

/** Check the clock during planning. Synthesis remains reproducible across rotation dates. */
export interface PeerPinCheck { findings: Finding[]; notices: string[] }

function receiver(template: CfnTemplate | null, setting: string): { pins?: string; desiredCount: number } {
  const resources = Object.entries(template?.Resources ?? {});
  for (const [id, resource] of resources) {
    if (resource.Type !== 'AWS::ECS::TaskDefinition') continue;
    for (const container of resource.Properties?.ContainerDefinitions ?? []) {
      const pin = container.Environment?.find((variable: { Name: string }) => variable.Name === setting);
      if (!pin) continue;
      const services = resources.filter(([, entry]) => entry.Type === 'AWS::ECS::Service');
      const service = services.find(([, entry]) => entry.Properties?.TaskDefinition?.Ref === id)
        ?? (services.length === 1 && !services[0]![1].Properties?.TaskDefinition ? services[0] : undefined);
      const count = service?.[1].Properties?.DesiredCount;
      return { pins: typeof pin.Value === 'string' ? pin.Value : '', desiredCount: typeof count === 'number' ? count : 1 };
    }
  }
  return { desiredCount: 0 };
}

export function peerPinCheck(stack: string, before: CfnTemplate | null, after: CfnTemplate | null, now: Date): PeerPinCheck {
  const result: PeerPinCheck = { findings: [], notices: [] };
  const block = (message: string) => result.findings.push({ severity: 'blocked', rule: 'sdi-peer-pins', stack, message });
  for (const production of [false, true]) {
    const setting = production ? 'SDI_PROD_PEER_SHA256' : 'SDI_TEST_PEER_SHA256';
    const name = production ? 'sdiProdPeerSha256' : 'sdiTestPeerSha256';
    const planned = receiver(after, setting);
    if (planned.pins === undefined) continue;
    let pins;
    try { pins = parsePeerPins(splitPeerPinList(planned.pins), name); } catch (error) { block((error as Error).message); continue; }
    if (production && (!pins.length || pins.some(pin => !pin.notAfter))) block(name + ' requires dated pins');
    let deployed = new Set<string>();
    try { deployed = new Set(parsePeerPins(splitPeerPinList(receiver(before, setting).pins ?? ''), 'deployed ' + setting).map(pin => pin.sha256)); } catch { /* Treat every entry as new. */ }
    const guide = production ? 'infra/SDI-PRODUCTION.md#rotation' : 'infra/SDI-TEST-GATEWAY.md#rotating-the-sdi-test-peer-pin';
    pins.forEach((pin, index) => {
      if (peerPinActive(pin, now.getTime())) return;
      if (deployed.has(pin.sha256)) result.notices.push(`${name} entry ${index + 1} is past its notAfter and no longer authorizes its certificate: retire it in a reviewed PR (${guide})`);
      else block(`${name} entry ${index + 1} is new in this plan but already past its notAfter: check its date against the certificate's validUntil`);
    });
    if (planned.desiredCount > 0 && !pins.some(pin => peerPinActive(pin, now.getTime()))) {
      block(production
        ? 'no sdiProdPeerSha256 entry is active now: rotate the production SdI peer before deployment'
        : 'no sdiTestPeerSha256 entry is active now, so the running receiver would refuse every SdI TEST delivery while its health check stays green: add the replacement pin, or set sdiReceiverDesiredCount to "0"');
    }
  }
  const production = after?.Metadata?.[GATED_CONTEXT_METADATA];
  if (production?.sdiProduction === true) {
    try {
      const clients = parsePeerPins(splitPeerPinList(String(production.sdiClientSha256 ?? '')), 'sdiClientSha256');
      if (clients.length !== 1 || !clients[0]!.notAfter || !peerPinActive(clients[0]!, now.getTime())) block('sdiClientSha256 requires one active dated production client certificate');
    } catch (error) { block((error as Error).message); }
  }
  return result;
}
