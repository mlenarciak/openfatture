import { parsePeerPins, peerPinActive, splitPeerPinList } from '../../apps/sdi-gateway/src/peer-pins.js';
import type { CfnTemplate, Finding } from './preflight.js';

/**
 * Plan-time check of the SdI TEST peer pin list against the clock and the deployed list (PR-06):
 * - an entry that is new in this plan but already past its `notAfter` is blocked: it is a typo (a wrong year, say),
 *   and it would only show up as 403s once the old pin expires, while the receiver's health check stays green;
 * - a list with no active entry is blocked while the receiver is set to run: add the replacement or scale to zero;
 * - an already deployed entry past its `notAfter` is a notice: retire it in a reviewed PR.
 * Synthesis stays independent of the clock on purpose: a time-based synth check would turn `main` red at an expiry
 * instant and, under `cdk synth --strict`, block every stack's plan. Messages name entry positions, never fingerprints.
 */
export interface PeerPinCheck { findings: Finding[]; notices: string[] }

/** The receiver's pin list (`SDI_TEST_PEER_SHA256`) and desired count in a template; no pin list outside SdiTest. */
function receiver(template: CfnTemplate | null): { pins?: string; desiredCount: number } {
  const resources = Object.values(template?.Resources ?? {});
  const environment = resources.filter(resource => resource.Type === 'AWS::ECS::TaskDefinition')
    .flatMap(resource => resource.Properties?.ContainerDefinitions ?? []).flatMap((container: { Environment?: { Name?: unknown; Value?: unknown }[] }) => container.Environment ?? []);
  const pins = environment.find(variable => variable.Name === 'SDI_TEST_PEER_SHA256')?.Value;
  const count = resources.find(resource => resource.Type === 'AWS::ECS::Service')?.Properties?.DesiredCount;
  return { pins: typeof pins === 'string' ? pins : undefined, desiredCount: typeof count === 'number' ? count : 1 };
}

export function peerPinCheck(stack: string, before: CfnTemplate | null, after: CfnTemplate | null, now: Date): PeerPinCheck {
  const planned = receiver(after);
  const result: PeerPinCheck = { findings: [], notices: [] };
  if (planned.pins === undefined) return result;
  const block = (message: string) => result.findings.push({ severity: 'blocked', rule: 'sdi-peer-pins', stack, message });
  let pins;
  try { pins = parsePeerPins(splitPeerPinList(planned.pins), 'sdiTestPeerSha256'); } catch (error) { block((error as Error).message); return result; }
  let deployed = new Set<string>();
  try { deployed = new Set(parsePeerPins(splitPeerPinList(receiver(before).pins ?? ''), 'deployed SDI_TEST_PEER_SHA256').map(pin => pin.sha256)); } catch { /* an unreadable deployed list: every entry counts as new */ }
  const time = now.getTime();
  pins.forEach((pin, index) => {
    if (peerPinActive(pin, time)) return;
    if (deployed.has(pin.sha256)) result.notices.push(`sdiTestPeerSha256 entry ${index + 1} is past its notAfter and no longer authorizes its certificate: retire it in a reviewed PR (infra/SDI-TEST-GATEWAY.md#rotating-the-sdi-test-peer-pin)`);
    else block(`sdiTestPeerSha256 entry ${index + 1} is new in this plan but already past its notAfter: check its date against the certificate's validUntil`);
  });
  if (planned.desiredCount > 0 && !pins.some(pin => peerPinActive(pin, time))) {
    block(`no sdiTestPeerSha256 entry is active now, so the running receiver would refuse every SdI TEST delivery while its health check stays green: add the replacement pin, or set sdiReceiverDesiredCount to "0"`);
  }
  return result;
}
