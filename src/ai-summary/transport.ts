import * as net from 'node:net';
import * as tls from 'node:tls';
import * as http from 'node:http';
import * as https from 'node:https';
import { SocksClient } from 'socks';
import type {
  AiProxy,
  AiTrustProfile,
} from '../../scripts/ai-summary-config.cjs';
import { AI_LIMITS, type ExecutionOutcome } from './types';
import type { PinnedAddress } from './transport-policy';

export class TransportFailure extends Error {
  constructor(
    readonly outcome: Exclude<ExecutionOutcome, { kind: 'success' }>,
  ) {
    super(outcome.code);
  }
}
const permanent = () =>
  new TransportFailure({ kind: 'permanent', code: 'AI_TRANSPORT_FORBIDDEN' });
const temporary = () =>
  new TransportFailure({
    kind: 'definiteRetry',
    code: 'AI_UPSTREAM_TEMPORARY',
    notBefore: '1970-01-01T00:00:00.000Z',
  });
const unknown = () =>
  new TransportFailure({ kind: 'unknown', code: 'AI_DELIVERY_UNKNOWN' });
type Destroyable = {
  destroy(): unknown;
  on(event: 'error', listener: () => void): unknown;
};
export class AttemptResources {
  private readonly resources = new Set<Destroyable>();
  private disposed = false;
  private readonly stop = () => this.dispose();
  constructor(readonly signal: AbortSignal) {
    signal.addEventListener('abort', this.stop, { once: true });
    if (signal.aborted) this.dispose();
  }
  track<T extends Destroyable>(resource: T): T {
    // Destroy during abort may outlive an awaited listener. Never log raw errors.
    resource.on('error', () => {});
    if (this.disposed) resource.destroy();
    else this.resources.add(resource);
    return resource;
  }
  check() {
    if (this.disposed || this.signal.aborted) throw unknown();
  }
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.signal.removeEventListener('abort', this.stop);
    for (const r of this.resources) r.destroy();
    this.resources.clear();
  }
}
function host(url: URL) {
  return url.hostname.replace(/^\[|\]$/g, '');
}
function authority(ip: string, port: number) {
  return `${net.isIP(ip) === 6 ? `[${ip}]` : ip}:${port}`;
}
function expectedAddress(socket: net.Socket, pin: PinnedAddress) {
  const actual = socket.remoteAddress?.replace(/^::ffff:/, '');
  if (actual !== pin.address) throw permanent();
}
function connected(
  socket: net.Socket,
  event: 'connect' | 'secureConnect',
  resources: AttemptResources,
  secure = false,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      socket.removeListener(event, ready);
      socket.removeListener('error', failed);
      socket.removeListener('close', closed);
      resources.signal.removeEventListener('abort', closed);
    };
    const ready = () => {
      cleanup();
      try {
        resources.check();
        resolve();
      } catch (e) {
        reject(e instanceof Error ? e : unknown());
      }
    };
    const failed = () => {
      cleanup();
      reject(secure ? permanent() : temporary());
    };
    const closed = () => {
      cleanup();
      reject(
        resources.signal.aborted
          ? unknown()
          : secure
            ? permanent()
            : temporary(),
      );
    };
    socket.once(event, ready);
    socket.once('error', failed);
    socket.once('close', closed);
    resources.signal.addEventListener('abort', closed, { once: true });
    if (resources.signal.aborted) closed();
  });
}
function tlsOptions(
  expected: string,
  trust: AiTrustProfile,
): tls.ConnectionOptions {
  return {
    rejectUnauthorized: true,
    minVersion: 'TLSv1.2',
    ALPNProtocols: ['http/1.1'],
    ...(net.isIP(expected) ? {} : { servername: expected }),
    ...(trust.ca ? { ca: [...trust.ca] } : {}),
    checkServerIdentity: (_hostname, cert) =>
      tls.checkServerIdentity(expected, cert),
  };
}
async function tcp(
  pin: PinnedAddress,
  port: number,
  resources: AttemptResources,
) {
  resources.check();
  const socket = resources.track(
    net.connect({ host: pin.address, port, family: pin.family }),
  );
  await connected(socket, 'connect', resources);
  expectedAddress(socket, pin);
  return socket;
}
async function upgrade(
  socket: net.Socket,
  hostname: string,
  trust: AiTrustProfile,
  resources: AttemptResources,
) {
  resources.check();
  const secure = resources.track(
    tls.connect({ ...tlsOptions(hostname, trust), socket }),
  );
  await connected(secure, 'secureConnect', resources, true);
  if (!secure.authorized) throw permanent();
  return secure;
}
function proxyAuth(
  proxy: AiProxy,
  frozen: unknown,
): { username: string; password: string } | undefined {
  if (!proxy.auth) return undefined;
  if (!frozen || typeof frozen !== 'object' || !('auth' in frozen))
    throw permanent();
  const auth = frozen.auth;
  if (
    !auth ||
    typeof auth !== 'object' ||
    !('username' in auth) ||
    !('password' in auth) ||
    typeof auth.username !== 'string' ||
    typeof auth.password !== 'string' ||
    [...auth.username, ...auth.password].some(
      (c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127,
    )
  )
    throw permanent();
  if (
    proxy.type === 'socks5' &&
    (Buffer.byteLength(auth.username) > 255 ||
      Buffer.byteLength(auth.password) > 255)
  )
    throw permanent();
  if (proxy.type !== 'socks5' && auth.username.includes(':')) throw permanent();
  return { username: auth.username, password: auth.password };
}
async function connectProxy(
  proxy: AiProxy,
  pin: PinnedAddress,
  target: PinnedAddress,
  port: number,
  trust: AiTrustProfile,
  credentials: unknown,
  resources: AttemptResources,
): Promise<net.Socket> {
  resources.check();
  const auth = proxyAuth(proxy, credentials);
  if (proxy.type === 'socks5') {
    const socket = await tcp(pin, proxy.port, resources);
    try {
      const result = await SocksClient.createConnection({
        command: 'connect',
        proxy: {
          host: pin.address,
          port: proxy.port,
          type: 5,
          ...(auth ? { userId: auth.username, password: auth.password } : {}),
        },
        destination: { host: target.address, port },
        existing_socket: socket,
        timeout: 10000,
      });
      resources.check();
      return resources.track(result.socket);
    } catch (error) {
      if (resources.signal.aborted) throw unknown();
      if (
        error instanceof Error &&
        /auth|authentication|no accepted|not allowed/i.test(error.message)
      )
        throw permanent();
      throw temporary();
    }
  }
  const destination = authority(target.address, port);
  return new Promise((resolve, reject) => {
    const request = resources.track(
      (proxy.type === 'https' ? https : http).request({
        hostname: pin.address,
        port: proxy.port,
        method: 'CONNECT',
        path: destination,
        agent: false,
        maxHeaderSize: 16384,
        ...(proxy.type === 'https' ? tlsOptions(proxy.host, trust) : {}),
        headers: {
          Host: destination,
          ...(auth
            ? {
                'Proxy-Authorization': `Basic ${Buffer.from(`${auth.username}:${auth.password}`, 'utf8').toString('base64')}`,
              }
            : {}),
        },
      }),
    );
    let settled = false;
    const done = (error?: TransportFailure, socket?: net.Socket) => {
      if (settled) return;
      settled = true;
      resources.signal.removeEventListener('abort', aborted);
      if (error) {
        request.destroy();
        reject(error);
      } else resolve(socket!);
    };
    const aborted = () => done(unknown());
    request.once('socket', (socket) => {
      resources.track(socket);
      socket.once('connect', () => {
        try {
          expectedAddress(socket, pin);
        } catch {
          done(permanent());
        }
      });
    });
    request.once('connect', (response, socket, head) => {
      resources.track(socket);
      if (response.statusCode !== 200 || head.length) {
        socket.destroy();
        done(
          response.statusCode === 407 || head.length
            ? permanent()
            : temporary(),
        );
        return;
      }
      done(undefined, socket);
    });
    request.once('response', (response) => {
      response.destroy();
      done(response.statusCode === 407 ? permanent() : temporary());
    });
    request.once('error', (error: NodeJS.ErrnoException) =>
      done(
        proxy.type === 'https' &&
          (error.code?.includes('CERT') ||
            error.code?.startsWith('ERR_TLS') ||
            error.code?.startsWith('UNABLE_') ||
            error.code?.startsWith('DEPTH_'))
          ? permanent()
          : resources.signal.aborted
            ? unknown()
            : temporary(),
      ),
    );
    request.once('close', () => {
      if (!settled) done(resources.signal.aborted ? unknown() : temporary());
    });
    resources.signal.addEventListener('abort', aborted, { once: true });
    if (resources.signal.aborted) aborted();
    else request.end();
  });
}
export type ConnectionPlan = {
  endpoint: URL;
  target: PinnedAddress;
  proxy: AiProxy | null;
  proxyPin: PinnedAddress | null;
  apiTrust: AiTrustProfile;
  proxyTrust: AiTrustProfile | null;
};
export async function openConnection(
  plan: ConnectionPlan,
  proxyCredentials: unknown,
  resources: AttemptResources,
): Promise<net.Socket> {
  const port = Number(
    plan.endpoint.port || (plan.endpoint.protocol === 'https:' ? 443 : 80),
  );
  const socket =
    plan.proxy && plan.proxyPin && plan.proxyTrust
      ? await connectProxy(
          plan.proxy,
          plan.proxyPin,
          plan.target,
          port,
          plan.proxyTrust,
          proxyCredentials,
          resources,
        )
      : await tcp(plan.target, port, resources);
  return plan.endpoint.protocol === 'https:'
    ? upgrade(socket, host(plan.endpoint), plan.apiTrust, resources)
    : socket;
}
export type TransportResponse = {
  status: number;
  body: Buffer;
  headers: { retryAfter?: string; date?: string };
};
async function requestOnce(
  endpoint: URL,
  socket: net.Socket,
  body: Buffer | undefined,
  headers: Record<string, string>,
  resources: AttemptResources,
  method: 'POST' | 'GET',
  target: string,
): Promise<TransportResponse> {
  resources.check();
  const agent =
    endpoint.protocol === 'https:'
      ? new https.Agent({ keepAlive: false, maxSockets: 1 })
      : new http.Agent({ keepAlive: false, maxSockets: 1 });
  // One prepared socket, no new DNS or connector and no cross-route pooling.
  agent.createConnection = () => socket;
  try {
    return await new Promise((resolve, reject) => {
      let settled = false;
      const finish = (error?: TransportFailure, result?: TransportResponse) => {
        if (settled) return;
        settled = true;
        resources.signal.removeEventListener('abort', aborted);
        if (error) {
          request.destroy();
          reject(error);
        } else resolve(result!);
      };
      const aborted = () => finish(unknown());
      const request = resources.track(
        (endpoint.protocol === 'https:' ? https : http).request(
          {
            hostname: host(endpoint),
            port: Number(
              endpoint.port || (endpoint.protocol === 'https:' ? 443 : 80),
            ),
            method,
            path: target,
            agent,
            maxHeaderSize: 16384,
            headers: {
              ...headers,
              Host: endpoint.host,
              ...(body ? { 'Content-Length': String(body.length) } : {}),
              Connection: 'close',
            },
          },
          (response) => {
            const length = response.headers['content-length'];
            const encoding = response.headers['content-encoding'];
            const rawRetry = response.rawHeaders.filter(
              (_, i) =>
                i % 2 === 0 &&
                response.rawHeaders[i].toLowerCase() === 'retry-after',
            );
            if (
              (length !== undefined &&
                (!/^\d+$/.test(length) ||
                  Number(length) > AI_LIMITS.maxResponseBytes)) ||
              (encoding !== undefined &&
                encoding.toLowerCase() !== 'identity') ||
              rawRetry.length > 1
            ) {
              response.destroy();
              finish(
                new TransportFailure({
                  kind: 'permanent',
                  code: 'AI_GENERATION_FAILED',
                }),
              );
              return;
            }
            let size = 0;
            const chunks: Buffer[] = [];
            response.on('data', (chunk: Buffer) => {
              size += chunk.length;
              if (size > AI_LIMITS.maxResponseBytes) {
                finish(
                  new TransportFailure({
                    kind: 'permanent',
                    code: 'AI_GENERATION_FAILED',
                  }),
                );
                response.destroy();
              } else chunks.push(chunk);
            });
            response.once('aborted', () => finish(unknown()));
            response.once('error', () => finish(unknown()));
            response.once('end', () => {
              if (!response.complete) {
                finish(unknown());
                return;
              }
              finish(undefined, {
                status: response.statusCode ?? 0,
                body: Buffer.concat(chunks, size),
                headers: {
                  ...(typeof response.headers['retry-after'] === 'string'
                    ? { retryAfter: response.headers['retry-after'] }
                    : {}),
                  ...(typeof response.headers.date === 'string'
                    ? { date: response.headers.date }
                    : {}),
                },
              });
            });
          },
        ),
      );
      request.once('error', () => finish(unknown()));
      request.once('close', () => {
        if (!settled) finish(unknown());
      });
      resources.signal.addEventListener('abort', aborted, { once: true });
      if (resources.signal.aborted) aborted();
      else request.end(body);
    });
  } finally {
    agent.destroy();
  }
}

/** Existing inference wrapper retains the exact POST wire. */
export function postOnce(
  endpoint: URL,
  socket: net.Socket,
  body: Buffer,
  headers: Record<string, string>,
  resources: AttemptResources,
) {
  return requestOnce(
    endpoint,
    socket,
    body,
    headers,
    resources,
    'POST',
    endpoint.pathname,
  );
}
/** Query is built by bounded provider-specific catalogue adapters, never by the browser. */
export function getOnce(
  endpoint: URL,
  socket: net.Socket,
  query: URLSearchParams,
  headers: Record<string, string>,
  resources: AttemptResources,
) {
  const encoded = query.toString(),
    target = endpoint.pathname + (encoded ? '?' + encoded : '');
  if (endpoint.search || endpoint.hash || Buffer.byteLength(target) > 2048)
    throw permanent();
  return requestOnce(
    endpoint,
    socket,
    undefined,
    headers,
    resources,
    'GET',
    target,
  );
}
