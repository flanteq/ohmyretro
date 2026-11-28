import { isIP } from 'node:net';
import { Resolver } from 'node:dns/promises';
import ipaddr from 'ipaddr.js';
import type {
  AiEgressRule,
  AiSummaryConfig,
} from '../../scripts/ai-summary-config.cjs';
import { AiSummaryError } from './errors';
import type { TransportRoute } from './types';

export type AddressGrant = {
  allowPublicAddresses: boolean;
  allowedCidrs: readonly string[];
};
export type PinnedAddress = { address: string; family: 4 | 6 };
export type ResolveAddresses = (
  hostname: string,
  signal: AbortSignal,
) => Promise<readonly string[]>;

export function abortCheck(signal: AbortSignal) {
  if (signal.aborted) throw new AiSummaryError('AI_UNAVAILABLE');
}
function normalized(value: string) {
  if (!isIP(value)) throw new AiSummaryError('AI_ENDPOINT_FORBIDDEN');
  const parsed = ipaddr.parse(value);
  return parsed.kind() === 'ipv6' &&
    (parsed as ipaddr.IPv6).isIPv4MappedAddress()
    ? (parsed as ipaddr.IPv6).toIPv4Address()
    : parsed;
}
function matches(address: ipaddr.IPv4 | ipaddr.IPv6, range: string) {
  try {
    let [network, bits] = ipaddr.parseCIDR(range);
    if (
      network.kind() === 'ipv6' &&
      (network as ipaddr.IPv6).isIPv4MappedAddress()
    ) {
      if (bits < 96) return false;
      network = (network as ipaddr.IPv6).toIPv4Address();
      bits -= 96;
    }
    if (network.kind() !== address.kind()) return false;
    const a = address.toByteArray(),
      b = network.toByteArray();
    for (let i = 0; bits > 0; i++, bits -= 8) {
      const mask = bits >= 8 ? 255 : (255 << (8 - bits)) & 255;
      if ((a[i] & mask) !== (b[i] & mask)) return false;
    }
    return true;
  } catch {
    return false;
  }
}
export function addressAllowed(value: string, grant: AddressGrant): boolean {
  let address: ipaddr.IPv4 | ipaddr.IPv6;
  try {
    address = normalized(value);
  } catch {
    return false;
  }
  const canonical = address.toString();
  if (['100.100.100.200', '168.63.129.16', 'fd00:ec2::254'].includes(canonical))
    return false;
  const range = address.range();
  if (
    ![
      'unicast',
      'private',
      'loopback',
      'uniqueLocal',
      'carrierGradeNat',
    ].includes(range)
  )
    return false;
  if (grant.allowPublicAddresses && range === 'unicast') return true;
  return grant.allowedCidrs.some((cidr) => matches(address, cidr));
}
export function endpointGrant(
  config: AiSummaryConfig,
  endpoint: URL,
): AiEgressRule {
  if (
    !['http:', 'https:'].includes(endpoint.protocol) ||
    endpoint.username ||
    endpoint.password ||
    endpoint.search ||
    endpoint.hash ||
    /[\\%\s]/.test(endpoint.href) ||
    endpoint.pathname.includes('//')
  )
    throw new AiSummaryError('AI_ENDPOINT_FORBIDDEN');
  const grant = config.egress.rules.find((rule) => {
    const base = rule.basePath.replace(/\/$/, '') || '/';
    return (
      rule.endpointOrigin === endpoint.origin &&
      (base === '/' ||
        endpoint.pathname === base ||
        endpoint.pathname.startsWith(`${base}/`))
    );
  });
  if (!grant) throw new AiSummaryError('AI_ENDPOINT_FORBIDDEN');
  return grant;
}
export const resolveAddresses: ResolveAddresses = async (hostname, signal) => {
  abortCheck(signal);
  const resolver = new Resolver({ timeout: 3000, tries: 1 });
  const cancel = () => resolver.cancel();
  signal.addEventListener('abort', cancel, { once: true });
  try {
    const results = await Promise.allSettled([
      resolver.resolve4(hostname),
      resolver.resolve6(hostname),
    ]);
    abortCheck(signal);
    const values: string[] = [];
    for (const r of results) {
      if (r.status === 'fulfilled') values.push(...r.value);
      else {
        const reason: unknown = r.reason;
        const code =
          reason && typeof reason === 'object' && 'code' in reason
            ? reason.code
            : undefined;
        if (code !== 'ENODATA' && code !== 'ENOTFOUND')
          throw new AiSummaryError('AI_UNAVAILABLE');
      }
    }
    if (!values.length || values.length > 16)
      throw new AiSummaryError('AI_ENDPOINT_FORBIDDEN');
    return values;
  } finally {
    signal.removeEventListener('abort', cancel);
    resolver.cancel();
  }
};
export async function pinAddress(
  hostname: string,
  grant: AddressGrant,
  signal: AbortSignal,
  resolve: ResolveAddresses = resolveAddresses,
): Promise<PinnedAddress> {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (
    !host ||
    host.endsWith('.') ||
    host.includes('%') ||
    [
      'metadata',
      'metadata.google.internal',
      'instance-data',
      'instance-data.ec2.internal',
      'metadata.azure.internal',
    ].includes(host)
  )
    throw new AiSummaryError('AI_ENDPOINT_FORBIDDEN');
  abortCheck(signal);
  const answers = isIP(host) ? [host] : await resolve(host, signal);
  abortCheck(signal);
  if (
    !answers.length ||
    answers.length > 16 ||
    answers.some((ip) => !addressAllowed(ip, grant))
  )
    throw new AiSummaryError('AI_ENDPOINT_FORBIDDEN');
  const address = normalized(answers[0]).toString();
  return { address, family: isIP(address) as 4 | 6 };
}
export function transportPolicy(
  config: AiSummaryConfig,
  route: TransportRoute,
  endpoint: URL,
) {
  const grant = endpointGrant(config, endpoint);
  if (route.transportMode === 'direct' && config.egress.requireProxy)
    throw new AiSummaryError('AI_TRANSPORT_FORBIDDEN');
  if (
    endpoint.protocol === 'http:' &&
    (route.authMode !== 'none' || !grant.allowedCidrs.length)
  )
    throw new AiSummaryError('AI_TRANSPORT_FORBIDDEN');
  if (!config.trustProfiles[route.apiTrustProfile])
    throw new AiSummaryError('AI_ROUTE_UNAVAILABLE');
  const proxy = route.transportMode === 'global_proxy' ? config.proxy : null;
  if (route.transportMode === 'global_proxy' && !proxy)
    throw new AiSummaryError('AI_TRANSPORT_FORBIDDEN');
  if (proxy) {
    if (!proxy.allowPublicAddresses && !proxy.allowedCidrs.length)
      throw new AiSummaryError('AI_TRANSPORT_FORBIDDEN');
    if (
      proxy.auth &&
      proxy.type !== 'https' &&
      (!proxy.allowInsecureAuth || !proxy.allowedCidrs.length)
    )
      throw new AiSummaryError('AI_TRANSPORT_FORBIDDEN');
    if (
      proxy.type === 'socks5' &&
      proxy.auth &&
      (Buffer.byteLength(proxy.auth.username) > 255 ||
        Buffer.byteLength(proxy.auth.password) > 255)
    )
      throw new AiSummaryError('AI_CREDENTIAL_INVALID');
  }
  return { grant, proxy };
}
