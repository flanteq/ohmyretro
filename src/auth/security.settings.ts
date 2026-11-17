import { Injectable, Logger } from '@nestjs/common';
import type { CookieOptions, Request } from 'express';
import type { IncomingMessage } from 'node:http';
import { BlockList, isIP } from 'node:net';

@Injectable()
export class SecuritySettings {
  readonly limits = {
    maxConcurrentBoards: this.capacityLimit('MAX_CONCURRENT_BOARDS', 30),
    maxUsersPerBoard: this.capacityLimit('MAX_USERS_PER_BOARD', 50),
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
  private capacityLimit(name: string, fallback: number) {
    const raw = process.env[name];
    if (raw === undefined) return fallback;
    const value = raw.trim();
    const parsed = Number(value);
    if (/^[0-9]+$/.test(value) && Number.isSafeInteger(parsed) && parsed > 0)
      return parsed;
    new Logger(SecuritySettings.name).warn(
      `${name} invalid; using ${fallback}`,
    );
    return fallback;
  }
  constructor() {
    this.jwtSecret = process.env.JWT_SECRET || '';
    if (!this.jwtSecret) throw new Error('JWT_SECRET_REQUIRED');
    const development = ['test', 'development'].includes(
      process.env.NODE_ENV || '',
    );
    const configured =
      process.env.APP_PUBLIC_ORIGINS ||
      (development ? 'http://localhost:3000' : '');
    this.origins = new Set(
      configured
        .split(',')
        .filter(Boolean)
        .map((value) => {
          const url = new URL(value);
          if (
            url.origin !== value ||
            (!development && url.protocol !== 'https:') ||
            (url.protocol !== 'https:' &&
              !(
                development &&
                url.protocol === 'http:' &&
                ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
              ))
          )
            throw new Error('APP_PUBLIC_ORIGINS_INVALID');
          return value;
        }),
    );
    if (!this.origins.size) throw new Error('APP_PUBLIC_ORIGINS_REQUIRED');
    this.secure = [...this.origins].every((value) =>
      value.startsWith('https://'),
    );
    for (const value of (process.env.APP_TRUSTED_PROXY_CIDRS || '')
      .split(',')
      .filter(Boolean)) {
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
