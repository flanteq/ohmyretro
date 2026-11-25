import { APP_CONFIG, type AppConfig } from '../../config/app-config';
import {
  HttpException,
  Inject,
  Injectable,
  Optional,
  OnModuleDestroy,
} from '@nestjs/common';
import { Worker } from 'node:worker_threads';
import { join } from 'node:path';
import type { AuthUser } from '../../auth/auth.context';
import { ExportRepository } from './export.repository';
import {
  assertExportActive,
  BoardReport,
  EXPORT_LIMITS,
  ExportOptions,
} from './export.types';
import { renderMarkdown } from './report-render';

export class ExportBusyError extends HttpException {
  constructor(readonly retryAfterMs = 1000) {
    super({ message: 'EXPORT_BUSY', retryAfterMs }, 429);
  }
}
@Injectable()
export class ExportService implements OnModuleDestroy {
  private occupied = false;
  private stopping = false;
  private readonly workers = new Set<Worker>();
  private readonly attempts = new Map<string, number[]>();
  private readonly scopes = new Map<AbortController, () => void>();
  private shutdown?: Promise<void>;
  readonly timeZone: string;
  constructor(
    readonly repository: ExportRepository,
    @Optional() @Inject(APP_CONFIG) config?: AppConfig,
  ) {
    this.timeZone = config?.app.displayTimeZone ?? 'UTC';
  }

  registerScope(controller: AbortController, close: () => void) {
    if (this.stopping) throw new Error('EXPORT_UNAVAILABLE');
    this.scopes.set(controller, close);
    return () => this.scopes.delete(controller);
  }

  acquire() {
    if (this.stopping) throw new Error('EXPORT_UNAVAILABLE');
    if (this.occupied) throw new ExportBusyError();
    this.occupied = true;
    let released = false;
    return () => {
      if (!released) {
        released = true;
        this.occupied = false;
      }
    };
  }

  accept(user: AuthUser) {
    if (this.stopping) throw new Error('EXPORT_UNAVAILABLE');
    const now = Date.now();
    for (const [actor, times] of this.attempts)
      if (!times.some((time) => time > now - 60000))
        this.attempts.delete(actor);
    const times = (this.attempts.get(user.sub) ?? []).filter(
      (time) => time > now - 60000,
    );
    if (times.length >= 3)
      throw new ExportBusyError(Math.max(1, times[0] + 60000 - now));
    if (!times.length && this.attempts.size >= 50000)
      throw new ExportBusyError();
    times.push(now);
    this.attempts.set(user.sub, times);
  }

  async render(
    report: BoardReport,
    options: ExportOptions,
    signal: AbortSignal,
    timeZone = this.timeZone,
  ): Promise<Buffer> {
    if (this.stopping) throw new Error('EXPORT_UNAVAILABLE');
    assertExportActive(signal);
    if (options.format === 'markdown')
      return renderMarkdown(report, options, timeZone);
    return this.renderPdf(report, options, signal, timeZone);
  }

  private async renderPdf(
    report: BoardReport,
    options: ExportOptions,
    signal: AbortSignal,
    timeZone: string,
  ): Promise<Buffer> {
    const worker = new Worker(join(__dirname, 'pdf.worker.js'), {
      workerData: { report, options, timeZone },
      resourceLimits: { maxOldGenerationSizeMb: EXPORT_LIMITS.workerHeapMb },
    });
    this.workers.add(worker);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let abort: (() => void) | undefined;
    try {
      return await new Promise<Buffer>((resolve, reject) => {
        let done = false;
        const finish = (error?: Error, bytes?: Buffer) => {
          if (done) return;
          done = true;
          if (error) reject(error);
          else resolve(bytes!);
        };
        abort = () =>
          finish(
            signal.reason instanceof Error
              ? signal.reason
              : new Error('EXPORT_UNAVAILABLE'),
          );
        signal.addEventListener('abort', abort, { once: true });
        timer = setTimeout(
          () => finish(new Error('EXPORT_TIMEOUT')),
          EXPORT_LIMITS.renderMs,
        );
        worker.once('error', () => finish(new Error('EXPORT_UNAVAILABLE')));
        worker.once('exit', () => finish(new Error('EXPORT_UNAVAILABLE')));
        worker.once('message', (message: unknown) => {
          if (!message || typeof message !== 'object')
            return finish(new Error('EXPORT_UNAVAILABLE'));
          const value = message as { error?: unknown; bytes?: unknown };
          if (value.error === 'EXPORT_TOO_LARGE')
            return finish(new Error('EXPORT_TOO_LARGE'));
          if (
            !(value.bytes instanceof Uint8Array) ||
            value.bytes.byteLength > EXPORT_LIMITS.outputBytes
          )
            return finish(new Error('EXPORT_UNAVAILABLE'));
          finish(
            undefined,
            Buffer.from(
              value.bytes.buffer,
              value.bytes.byteOffset,
              value.bytes.byteLength,
            ),
          );
        });
        if (signal.aborted) abort();
      });
    } finally {
      clearTimeout(timer);
      if (abort) signal.removeEventListener('abort', abort);
      await worker.terminate();
      this.workers.delete(worker);
    }
  }

  onModuleDestroy() {
    if (this.shutdown) return this.shutdown;
    this.stopping = true;
    for (const [controller, close] of Array.from(this.scopes)) {
      controller.abort(new Error('EXPORT_UNAVAILABLE'));
      close();
    }
    this.scopes.clear();
    this.occupied = false;
    this.attempts.clear();
    this.shutdown = Promise.allSettled(
      Array.from(this.workers, (worker) => worker.terminate()),
    ).then(() => {
      this.workers.clear();
    });
    return this.shutdown;
  }
}
