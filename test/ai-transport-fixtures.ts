// Synthetic local fixtures only. No production keys, DNS or provider requests.
import * as http from 'node:http';
import * as https from 'node:https';
import * as net from 'node:net';
import type { AddressInfo } from 'node:net';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ipaddr from 'ipaddr.js';
import { syntheticAiSummary, testConfig } from './config-fixture';
import type { AiProxy } from '../scripts/ai-summary-config.cjs';
import {
  AI_LIMITS,
  type FrozenRoute,
  type SendPermit,
} from '../src/ai-summary/types';

export const AI_FIXTURE_TEXT = 'Саммаризация прошла успешно. ВСЁ ОХУИТЕЛЬНО!';
export const AI_FIXTURE_INPUT = JSON.stringify([
  'cards-counts-v2',
  [['column', 'Плюсы', 0]],
  [['card', '2026-11-26T00:00:00.123456Z', 'Полезная идея', 'column', null]],
  [['card', 2, 1]],
]);
export function fixtureRoute(
  baseUrl: string,
  provider: FrozenRoute['provider'] = 'openai-compatible',
  overrides: Partial<FrozenRoute> = {},
): FrozenRoute {
  return {
    source: 'server_default',
    provider,
    model:
      provider === 'cloudflare-workers-ai' ? '@cf/test/model' : 'fixture-model',
    baseUrl,
    authMode:
      provider === 'anthropic'
        ? 'api_key'
        : baseUrl.startsWith('http:')
          ? 'none'
          : 'bearer',
    transportMode: 'direct',
    apiTrustProfile: 'public',
    credentialGeneration: '0',
    budgetScope: 'b'.repeat(64),
    fingerprint: 'a'.repeat(64),
    configFingerprint: 'c'.repeat(64),
    profileRevision: '0',
    limits: { ...AI_LIMITS, attemptTimeoutSeconds: 2 },
    ...(provider === 'openai-compatible'
      ? { requestProfile: { tokenParameter: 'max_tokens' as const } }
      : {}),
    ...overrides,
  };
}
export function fixturePermit(route: FrozenRoute, proxy?: AiProxy): SendPermit {
  return {
    jobId: '11111111-1111-4111-8111-111111111111',
    workerId: '22222222-2222-4222-8222-222222222222',
    fence: '1',
    input: AI_FIXTURE_INPUT,
    route,
    credentials: {
      ...(route.authMode === 'none' ? {} : { apiKey: 'synthetic-api-key' }),
      ...(proxy ? { proxy } : {}),
    },
    deadlineAt: new Date(Date.now() + 86400000).toISOString(),
  };
}
export function fixtureTransportConfig(
  baseUrl: string,
  proxy: AiProxy | null = null,
  ca?: { api: string | Buffer; proxy?: string | Buffer },
) {
  const raw = syntheticAiSummary(),
    url = new URL(baseUrl);
  const settings = testConfig({
    ai: {
      summary: {
        ...raw,
        default: { ...raw.default, baseUrl },
        proxy,
        trustProfiles: {
          public: { systemRoots: true },
          ...(proxy ? { [proxy.trustProfile]: { systemRoots: true } } : {}),
        },
        egress: {
          requireProxy: false,
          rules: [
            {
              id: 'fixture',
              endpointOrigin: url.origin,
              basePath: url.pathname,
              allowPublicAddresses: false,
              allowedCidrs: ['127.0.0.1/32', '::1/128'],
            },
          ],
        },
      },
    },
  }).ai!.summary;
  return {
    ...settings,
    trustProfiles: {
      ...settings.trustProfiles,
      ...(ca ? { public: { systemRoots: false, ca: [String(ca.api)] } } : {}),
      ...(proxy && ca?.proxy
        ? {
            [proxy.trustProfile]: {
              systemRoots: false,
              ca: [String(ca.proxy)],
            },
          }
        : {}),
    },
  };
}
export const latch = () => {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { wait, release };
};
export type FixtureTls = { key: string | Buffer; cert: string | Buffer };
export async function generateTransportTls() {
  const directory = await fs.mkdtemp(join(tmpdir(), 'ai-transport-certs-'));
  const openssl = promisify(execFile);
  const run = async (...args: string[]) => {
    await openssl('openssl', args, { maxBuffer: 1024 * 1024 });
  };
  try {
    for (const name of ['api', 'proxy']) {
      const caKey = join(directory, `${name}-ca.key`),
        ca = join(directory, `${name}-ca.pem`),
        key = join(directory, `${name}-key.pem`),
        csr = join(directory, `${name}.csr`),
        extensions = join(directory, `${name}-extensions.cnf`);
      await run(
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-keyout',
        caKey,
        '-out',
        ca,
        '-days',
        '3650',
        '-subj',
        `/CN=Synthetic ${name} test CA`,
        '-addext',
        'basicConstraints=critical,CA:TRUE',
      );
      await run(
        'req',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-keyout',
        key,
        '-out',
        csr,
        '-subj',
        `/CN=${name}.test`,
      );
      const san =
        name === 'api'
          ? 'DNS:provider.test,DNS:api.cloudflare.com,DNS:api.anthropic.com,IP:127.0.0.1,IP:::1'
          : 'DNS:proxy.test,IP:127.0.0.1,IP:::1';
      const leaf = `basicConstraints=CA:FALSE\nkeyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=${san}\n`;
      await fs.writeFile(extensions, leaf);
      await run(
        'x509',
        '-req',
        '-in',
        csr,
        '-CA',
        ca,
        '-CAkey',
        caKey,
        '-CAserial',
        join(directory, `${name}.srl`),
        '-CAcreateserial',
        '-out',
        join(directory, `${name}-cert.pem`),
        '-days',
        '3650',
        '-extfile',
        extensions,
      );
      if (name === 'api') {
        await fs.mkdir(join(directory, 'issued'));
        await fs.writeFile(join(directory, 'index'), '');
        await fs.writeFile(join(directory, 'serial'), '10\n');
        const config = join(directory, 'expired.cnf');
        await fs.writeFile(
          config,
          `[ca]\ndefault_ca=test\n[test]\ndatabase=${join(directory, 'index')}\nnew_certs_dir=${join(directory, 'issued')}\nserial=${join(directory, 'serial')}\ncertificate=${ca}\nprivate_key=${caKey}\ndefault_md=sha256\npolicy=any\n[any]\ncommonName=supplied\n[leaf]\n${leaf}`,
        );
        await run(
          'ca',
          '-batch',
          '-config',
          config,
          '-in',
          csr,
          '-out',
          join(directory, 'api-expired.pem'),
          '-startdate',
          '20200101000000Z',
          '-enddate',
          '20210101000000Z',
          '-extensions',
          'leaf',
          '-notext',
        );
      }
    }
    return {
      api: {
        key: await fs.readFile(join(directory, 'api-key.pem')),
        cert: await fs.readFile(join(directory, 'api-cert.pem')),
      },
      proxy: {
        key: await fs.readFile(join(directory, 'proxy-key.pem')),
        cert: await fs.readFile(join(directory, 'proxy-cert.pem')),
      },
      expired: {
        key: await fs.readFile(join(directory, 'api-key.pem')),
        cert: await fs.readFile(join(directory, 'api-expired.pem')),
      },
      apiCa: await fs.readFile(join(directory, 'api-ca.pem'), 'utf8'),
      proxyCa: await fs.readFile(join(directory, 'proxy-ca.pem'), 'utf8'),
    };
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}
export type ProviderReply = {
  status?: number;
  body?: unknown;
  raw?: Buffer;
  headers?: Record<string, string>;
  gate?: Promise<void>;
  drop?: boolean;
  partial?: Buffer;
};
export type ProviderCapture = {
  method: string;
  path: string;
  host: string;
  headers: Record<string, string | string[] | undefined>;
  body: unknown;
  authMatches: boolean;
  at: number;
};
export function maskedHeaders(headers: http.IncomingHttpHeaders) {
  return Object.fromEntries(
    Object.entries(headers).map(([key, value]) => [
      key,
      /authorization|api-key|cookie/i.test(key) ? '[REDACTED]' : value,
    ]),
  );
}
async function listen(server: net.Server, hostname = '127.0.0.1') {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, hostname, () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
  return (server.address() as AddressInfo).port;
}
function track(server: net.Server) {
  const sockets = new Set<net.Socket>();
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.once('close', () => sockets.delete(socket));
  });
  return {
    sockets,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    },
  };
}
export function protocolSuccess(
  provider: 'openai-compatible' | 'anthropic' | 'cloudflare-workers-ai',
  text = AI_FIXTURE_TEXT,
): unknown {
  if (provider === 'anthropic')
    return {
      type: 'message',
      role: 'assistant',
      content: [{ type: 'text', text }],
      stop_reason: 'end_turn',
    };
  if (provider === 'cloudflare-workers-ai')
    return {
      success: true,
      errors: [],
      messages: [],
      result: { response: text, usage: { completion_tokens: 40 } },
    };
  return {
    choices: [
      {
        index: 0,
        finish_reason: 'stop',
        message: { role: 'assistant', content: text },
      },
    ],
  };
}
export async function localProvider(
  options: {
    tls?: FixtureTls;
    hostname?: string;
    provider?: 'openai-compatible' | 'anthropic' | 'cloudflare-workers-ai';
    expectedApiKey?: string;
  } = {},
) {
  const captured: ProviderCapture[] = [],
    replies: ProviderReply[] = [],
    waiters: { count: number; resolve: () => void }[] = [];
  const handler: http.RequestListener = (req, res) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (part: Buffer) => {
      size += part.length;
      if (size > 3 * 1024 * 1024) req.destroy();
      else chunks.push(part);
    });
    req.on('error', () => {});
    req.on('end', () => {
      let body: unknown;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        body = '[INVALID JSON]';
      }
      captured.push({
        method: req.method ?? '',
        path: req.url ?? '',
        host: req.headers.host ?? '',
        headers: maskedHeaders(req.headers),
        body,
        at: performance.now(),
        authMatches:
          options.expectedApiKey === undefined
            ? !req.headers.authorization && !req.headers['x-api-key']
            : req.headers.authorization ===
                `Bearer ${options.expectedApiKey}` ||
              req.headers['x-api-key'] === options.expectedApiKey,
      });
      for (const waiter of waiters.splice(0))
        if (captured.length >= waiter.count) waiter.resolve();
        else waiters.push(waiter);
      const reply = replies.shift() ?? {
        body: protocolSuccess(options.provider ?? 'openai-compatible'),
      };
      void (async () => {
        await reply.gate;
        if (req.socket.destroyed) return;
        if (reply.drop) {
          req.socket.destroy();
          return;
        }
        res.writeHead(reply.status ?? 200, {
          'Content-Type': 'application/json',
          ...reply.headers,
        });
        if (reply.partial) {
          res.write(reply.partial);
          res.socket?.destroy();
          return;
        }
        res.end(
          reply.raw ??
            Buffer.from(
              JSON.stringify(
                reply.body ??
                  protocolSuccess(options.provider ?? 'openai-compatible'),
              ),
            ),
        );
      })().catch(() => res.destroy());
    });
  };
  const server = options.tls
      ? https.createServer(options.tls, handler)
      : http.createServer(handler),
    owned = track(server),
    port = await listen(server, options.hostname);
  return {
    server,
    port,
    captured,
    reply: (value: ProviderReply) => replies.push(value),
    waitFor: (count: number) =>
      captured.length >= count
        ? Promise.resolve()
        : new Promise<void>((resolve) => waiters.push({ count, resolve })),
    close: owned.close,
    sockets: owned.sockets,
  };
}

type ProxyCapture = {
  target: string;
  authMatches: boolean;
  headers?: Record<string, string | string[] | undefined>;
  remoteDns?: boolean;
};
function loopback(value: string) {
  try {
    const ip = ipaddr.process(value);
    return ip.range() === 'loopback';
  } catch {
    return false;
  }
}
function targetParts(
  authority: string,
): { hostname: string; port: number } | null {
  const match = /^(?:\[([^\]]+)\]|([^:]+)):(\d+)$/.exec(authority);
  if (!match) return null;
  const hostname = match[1] ?? match[2],
    port = Number(match[3]);
  return loopback(hostname) && port > 0 && port <= 65535
    ? { hostname, port }
    : null;
}
export async function localConnectProxy(
  options: {
    tls?: FixtureTls;
    auth?: { username: string; password: string };
    status?: number;
    gate?: Promise<void>;
  } = {},
) {
  const captured: ProxyCapture[] = [],
    outgoing = new Set<net.Socket>();
  let ordinaryRequests = 0;
  const handler: http.RequestListener = (_req, res) => {
    ordinaryRequests++;
    res.writeHead(400).end();
  };
  const server = options.tls
      ? https.createServer(options.tls, handler)
      : http.createServer(handler),
    owned = track(server);
  server.on('connect', (req, client, head) => {
    const expected = options.auth
      ? `Basic ${Buffer.from(`${options.auth.username}:${options.auth.password}`).toString('base64')}`
      : undefined;
    const authMatches = req.headers['proxy-authorization'] === expected;
    captured.push({
      target: req.url ?? '',
      authMatches,
      headers: maskedHeaders(req.headers),
    });
    void (async () => {
      await options.gate;
      if (client.destroyed) return;
      const target = targetParts(req.url ?? '');
      if (!authMatches || !target || options.status) {
        client.end(
          `HTTP/1.1 ${!authMatches ? 407 : (options.status ?? 403)} Rejected\r\nContent-Length: 0\r\n\r\n`,
        );
        return;
      }
      const remote = net.connect({ host: target.hostname, port: target.port });
      outgoing.add(remote);
      remote.on('error', () => client.destroy());
      remote.once('close', () => outgoing.delete(remote));
      client.once('close', () => remote.destroy());
      remote.once('connect', () => {
        if (client.destroyed) {
          remote.destroy();
          return;
        }
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length) remote.write(head);
        client.pipe(remote);
        remote.pipe(client);
      });
    })().catch(() => client.destroy());
  });
  const port = await listen(server);
  return {
    server,
    port,
    captured,
    get ordinaryRequests() {
      return ordinaryRequests;
    },
    close: async () => {
      for (const s of outgoing) s.destroy();
      await owned.close();
    },
    sockets: owned.sockets,
  };
}

class FixtureReader {
  private bytes = Buffer.alloc(0);
  private wake: (() => void) | undefined;
  private closed = false;
  private readonly data = (part: Buffer) => {
    this.bytes = Buffer.concat([this.bytes, part]);
    this.wake?.();
  };
  private readonly end = () => {
    this.closed = true;
    this.wake?.();
  };
  constructor(private readonly socket: net.Socket) {
    socket.on('data', this.data);
    socket.once('close', this.end);
  }
  async read(n: number) {
    while (this.bytes.length < n) {
      if (this.closed) throw new Error('Fixture socket closed');
      await new Promise<void>((resolve) => {
        this.wake = resolve;
      });
    }
    const value = this.bytes.subarray(0, n);
    this.bytes = this.bytes.subarray(n);
    return value;
  }
  release() {
    this.socket.removeListener('data', this.data);
    this.socket.removeListener('close', this.end);
    const value = this.bytes;
    this.bytes = Buffer.alloc(0);
    return value;
  }
}
export async function localSocksProxy(
  options: {
    auth?: { username: string; password: string };
    gate?: Promise<void>;
    reject?: boolean;
  } = {},
) {
  const captured: ProxyCapture[] = [],
    outgoing = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    const reader = new FixtureReader(socket);
    void (async () => {
      const greeting = await reader.read(2),
        methods = await reader.read(greeting[1]);
      const method = options.auth ? 2 : 0;
      if (greeting[0] !== 5 || !methods.includes(method)) {
        socket.end(Buffer.from([5, 255]));
        return;
      }
      socket.write(Buffer.from([5, method]));
      let authMatches = true;
      if (method === 2) {
        const start = await reader.read(2),
          username = (await reader.read(start[1])).toString('utf8'),
          n = (await reader.read(1))[0],
          password = (await reader.read(n)).toString('utf8');
        authMatches =
          start[0] === 1 &&
          username === options.auth!.username &&
          password === options.auth!.password;
        socket.write(Buffer.from([1, authMatches ? 0 : 1]));
        if (!authMatches) {
          captured.push({ target: '', authMatches });
          socket.end();
          return;
        }
      }
      const start = await reader.read(4);
      let address: string,
        remoteDns = false;
      if (start[3] === 1) address = [...(await reader.read(4))].join('.');
      else if (start[3] === 4) {
        const b = await reader.read(16);
        address = ipaddr.fromByteArray([...b]).toString();
      } else if (start[3] === 3) {
        address = (await reader.read((await reader.read(1))[0])).toString(
          'ascii',
        );
        remoteDns = true;
      } else {
        socket.destroy();
        return;
      }
      const port = (await reader.read(2)).readUInt16BE(0);
      captured.push({ target: `${address}:${port}`, authMatches, remoteDns });
      await options.gate;
      if (socket.destroyed) return;
      if (
        start[0] !== 5 ||
        start[1] !== 1 ||
        remoteDns ||
        !loopback(address) ||
        options.reject
      ) {
        socket.end(Buffer.from([5, 2, 0, 1, 0, 0, 0, 0, 0, 0]));
        return;
      }
      const remote = net.connect({ host: address, port });
      outgoing.add(remote);
      remote.on('error', () => socket.destroy());
      remote.once('close', () => outgoing.delete(remote));
      socket.once('close', () => remote.destroy());
      remote.once('connect', () => {
        if (socket.destroyed) {
          remote.destroy();
          return;
        }
        socket.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
        const head = reader.release();
        if (head.length) remote.write(head);
        socket.pipe(remote);
        remote.pipe(socket);
      });
    })().catch(() => socket.destroy());
  });
  const owned = track(server),
    port = await listen(server);
  return {
    server,
    port,
    captured,
    close: async () => {
      for (const s of outgoing) s.destroy();
      await owned.close();
    },
    sockets: owned.sockets,
  };
}
