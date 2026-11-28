import { Inject, Injectable } from '@nestjs/common';
import type { CookieOptions, Request } from 'express';
import type { IncomingMessage } from 'node:http';
import { BlockList, isIP } from 'node:net';
import { APP_CONFIG, type AppConfig } from '../config/app-config';
import { logicalPath } from '../config/app-path';

@Injectable()
export class SecuritySettings {
  readonly limits = {
    maxConcurrentBoards: 0,
    maxUsersPerBoard: 0,
    sockets: 5000,
    socketReserve: 64,
    socketsPerSession: 16,
    replacementTimeoutMs: 5000,
    uploads: 8,
    uploadsPerActor: 2,
    uploadTimeoutMs: 30000,
  };
  readonly origins: Set<string>;
  readonly jwtSecret: string;
  private readonly proxies = new BlockList();
  readonly secure: boolean;
  constructor(@Inject(APP_CONFIG) readonly config: AppConfig) {
    this.jwtSecret = config.auth.jwtSecret;
    this.limits.maxConcurrentBoards = config.boards.maxConcurrent;
    this.limits.maxUsersPerBoard = config.boards.maxConnectionsPerBoard;
    this.origins = new Set(config.app.publicOrigins);
    this.secure = [...this.origins].every((value) =>
      value.startsWith('https://'),
    );
    for (const value of config.app.trustedProxyCidrs) {
      const parts = value.split('/');
      const [address, prefix] = parts;
      const version = isIP(address);
      if (
        parts.length > 2 ||
        !version ||
        (prefix !== undefined &&
          (!/^\d+$/.test(prefix) ||
            Number(prefix) === 0 ||
            Number(prefix) > (version === 4 ? 32 : 128)))
      )
        throw new Error('APP_TRUSTED_PROXY_CIDRS_INVALID');
      if (prefix === undefined)
        this.proxies.addAddress(address, version === 4 ? 'ipv4' : 'ipv6');
      else
        this.proxies.addSubnet(
          address,
          Number(prefix),
          version === 4 ? 'ipv4' : 'ipv6',
        );
    }
  }
  trusted = (address: string) => {
    const ip = address.startsWith('::ffff:') ? address.slice(7) : address;
    return (
      !!isIP(ip) && this.proxies.check(ip, isIP(ip) === 4 ? 'ipv4' : 'ipv6')
    );
  };
  allowed(origin: unknown): boolean {
    return typeof origin === 'string' && this.origins.has(origin);
  }
  ip(req: Pick<Request, 'socket' | 'headers'>): string {
    const remote = req.socket.remoteAddress || 'unknown';
    const forwarded = req.headers['x-forwarded-for'];
    if (!this.trusted(remote) || typeof forwarded !== 'string') return remote;
    // Walk from the actual peer through only explicitly trusted hops.
    let current = remote;
    for (const value of forwarded.split(',').reverse()) {
      if (!this.trusted(current)) break;
      if (!isIP(value.trim())) return remote;
      current = value.trim();
    }
    return current;
  }
  engineAllowed(req: IncomingMessage): boolean {
    if (this.config.app.basePath) {
      const path = logicalPath(this.config.app.basePath, req.url || '/');
      if (path !== '/socket.io/' && path !== '/socket.io') return false;
    }
    if (req.headers.origin !== undefined)
      return this.allowed(req.headers.origin);
    if (req.method !== 'GET' || req.headers.upgrade) return false;
    const url = new URL(req.url || '/', 'http://engine.invalid');
    if (url.searchParams.get('transport') !== 'polling') return false;
    const directTls = !!(
      req.socket as typeof req.socket & { encrypted?: boolean }
    ).encrypted;
    let protocol = directTls ? 'https' : 'http';
    if (this.trusted(req.socket.remoteAddress || '')) {
      const forwarded = req.headers['x-forwarded-proto'];
      if (forwarded !== undefined) {
        if (forwarded !== 'http' && forwarded !== 'https') return false;
        protocol = forwarded;
      }
    }
    const target = `${protocol}://${req.headers.host || ''}`;
    if (!this.origins.has(target)) return false;
    const site = req.headers['sec-fetch-site'],
      mode = req.headers['sec-fetch-mode'],
      dest = req.headers['sec-fetch-dest'];
    if (site !== undefined || mode !== undefined || dest !== undefined)
      return site === 'same-origin' && mode === 'cors' && dest === 'empty';
    try {
      return (
        typeof req.headers.referer === 'string' &&
        new URL(req.headers.referer).origin === target
      );
    } catch {
      return false;
    }
  }
  cookie(expires?: Date): CookieOptions {
    return {
      httpOnly: true,
      sameSite: 'lax',
      secure: this.secure,
      path: '/',
      ...(expires ? { expires } : {}),
    };
  }
}
