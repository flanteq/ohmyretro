import type { AiSummaryConfig } from '../../scripts/ai-summary-config.cjs';
import { AiSummaryError } from './errors';
import {
  abortCheck,
  addressAllowed,
  pinAddress,
  transportPolicy,
  type ResolveAddresses,
} from './transport-policy';
import type { TransportRoute } from './types';
import type { ConnectionPlan } from './transport';

/** Shared pinned connection proof for inference POST and catalogue GET. */
export async function prepareConnection(
  config: AiSummaryConfig,
  route: TransportRoute,
  endpoint: URL,
  signal: AbortSignal,
  resolve?: ResolveAddresses,
): Promise<ConnectionPlan> {
  const { grant, proxy } = transportPolicy(config, route, endpoint);
  let onAbort: (() => void) | undefined;
  try {
    const [target, proxyPin] = await Promise.race([
      Promise.all([
        pinAddress(endpoint.hostname, grant, signal, resolve),
        proxy
          ? pinAddress(
              proxy.host,
              proxy.auth && proxy.type !== 'https'
                ? { ...proxy, allowPublicAddresses: false }
                : proxy,
              signal,
              resolve,
            )
          : Promise.resolve(null),
      ]),
      new Promise<never>((_, reject) => {
        onAbort = () => reject(new AiSummaryError('AI_UNAVAILABLE'));
        signal.addEventListener('abort', onAbort, { once: true });
        if (signal.aborted) onAbort();
      }),
    ]);
    abortCheck(signal);
    // Plaintext endpoint and authenticated proxy hops require CIDR proof,
    // independently of the public-address switch.
    if (
      endpoint.protocol === 'http:' &&
      (!addressAllowed(target.address, {
        allowPublicAddresses: false,
        allowedCidrs: grant.allowedCidrs,
      }) ||
        addressAllowed(target.address, {
          allowPublicAddresses: true,
          allowedCidrs: [],
        }))
    )
      throw new AiSummaryError('AI_TRANSPORT_FORBIDDEN');
    if (
      proxy?.auth &&
      proxy.type !== 'https' &&
      (!proxyPin ||
        !addressAllowed(proxyPin.address, {
          allowPublicAddresses: false,
          allowedCidrs: proxy.allowedCidrs,
        }))
    )
      throw new AiSummaryError('AI_TRANSPORT_FORBIDDEN');
    const apiTrust = config.trustProfiles[route.apiTrustProfile],
      proxyTrust = proxy ? config.trustProfiles[proxy.trustProfile] : null;
    if (
      !apiTrust ||
      (!apiTrust.systemRoots && !apiTrust.ca?.length) ||
      (proxy &&
        (!proxyTrust || (!proxyTrust.systemRoots && !proxyTrust.ca?.length)))
    )
      throw new AiSummaryError('AI_ROUTE_UNAVAILABLE');
    return { endpoint, target, proxy, proxyPin, apiTrust, proxyTrust };
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort);
  }
}
