import {
  diagnosticCode,
  elapsed,
  logAiDiagnostic,
  responseShape,
} from './logging';
import { createHash } from 'node:crypto';
import type { AiSummaryConfig } from '../../scripts/ai-summary-config.cjs';
import { AiSummaryError } from './errors';
import {
  adapterHeaders,
  adapterRequest,
  adapterResponse,
  type AdapterRequest,
} from './adapters';
import {
  abortCheck,
  transportPolicy,
  type ResolveAddresses,
} from './transport-policy';
import {
  AttemptResources,
  openConnection,
  postOnce,
  TransportFailure,
  type ConnectionPlan,
} from './transport';
import type {
  ExecutionOutcome,
  ExecutorPreparation,
  FrozenRoute,
  SendPermit,
  SummaryExecutor,
} from './types';
import { assertSafeTransportDiagnostics } from './diagnostics';
import { prepareConnection } from './catalog.transport';

class NativePreparation implements ExecutorPreparation {
  disposed = false;
  used = false;
  constructor(
    readonly owner: NativeSummaryExecutor,
    readonly route: string,
    readonly digest: string,
    readonly request: AdapterRequest,
    readonly connection: ConnectionPlan,
    readonly deadline: number,
  ) {}
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.request.body.fill(0);
  }
}
export class NativeSummaryExecutor implements SummaryExecutor {
  constructor(
    private readonly config: AiSummaryConfig,
    private readonly resolve?: ResolveAddresses,
  ) {
    assertSafeTransportDiagnostics();
  }
  async preflight(
    route: FrozenRoute,
    input: string,
    signal?: AbortSignal,
  ): Promise<ExecutorPreparation> {
    if (!this.config.enabled) throw new AiSummaryError('AI_DISABLED');
    const abort = new AbortController(),
      stop = () => abort.abort();
    signal?.addEventListener('abort', stop, { once: true });
    if (signal?.aborted) abort.abort();
    const deadline =
      performance.now() + route.limits.attemptTimeoutSeconds * 1000;
    const timer = setTimeout(
      stop,
      Math.min(10000, route.limits.attemptTimeoutSeconds * 1000),
    );
    let request: AdapterRequest | undefined;
    try {
      abortCheck(abort.signal);
      request = adapterRequest(route, input);
      const { grant } = transportPolicy(this.config, route, request.endpoint);
      if (
        route.provider === 'openai-compatible' &&
        (route.requestProfile?.tokenParameter ?? 'max_tokens') !==
          grant.chatTokenParameter
      )
        throw new AiSummaryError('AI_ROUTE_UNAVAILABLE');
      const connection = await prepareConnection(
        this.config,
        route,
        request.endpoint,
        abort.signal,
        this.resolve,
      );
      return new NativePreparation(
        this,
        route.fingerprint,
        createHash('sha256').update(input).digest('hex'),
        request,
        connection,
        deadline,
      );
    } catch (error) {
      request?.body.fill(0);
      throw error;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      abort.abort();
    }
  }
  async execute(
    permit: SendPermit,
    signal: AbortSignal,
    preparation?: ExecutorPreparation,
  ): Promise<ExecutionOutcome> {
    const started = performance.now();
    if (
      !(preparation instanceof NativePreparation) ||
      preparation.owner !== this ||
      preparation.disposed ||
      preparation.used ||
      preparation.route !== permit.route.fingerprint ||
      preparation.digest !==
        createHash('sha256').update(permit.input).digest('hex')
    )
      return { kind: 'permanent', code: 'AI_GENERATION_FAILED' };
    preparation.used = true;
    const abort = new AbortController(),
      stop = () => abort.abort();
    signal.addEventListener('abort', stop, { once: true });
    if (signal.aborted || performance.now() >= preparation.deadline)
      abort.abort();
    const timer = setTimeout(
      stop,
      Math.max(0, preparation.deadline - performance.now()),
    );
    const resources = new AttemptResources(abort.signal);
    try {
      resources.check();
      const socket = await openConnection(
        preparation.connection,
        permit.credentials.proxy,
        resources,
      );
      resources.check();
      const headers = adapterHeaders(permit.route, permit.credentials.apiKey);
      const response = await postOnce(
        preparation.request.endpoint,
        socket,
        preparation.request.body,
        headers,
        resources,
      );
      const outcome = adapterResponse(
        permit.route,
        response.status,
        response.body,
        response.headers,
      );
      logAiDiagnostic({
        event: 'ai_provider_response',
        jobId: permit.jobId,
        provider: permit.route.provider,
        stage: 'response',
        durationMs: elapsed(started),
        httpStatus: response.status,
        code:
          outcome.kind === 'success'
            ? 'AI_RESPONSE_ACCEPTED'
            : diagnosticCode(outcome.code),
        response: responseShape(permit.route.provider, response.body),
      });
      return outcome;
    } catch (error) {
      if (error instanceof TransportFailure) return error.outcome;
      if (error instanceof AiSummaryError)
        return { kind: 'permanent', code: 'AI_GENERATION_FAILED' };
      return { kind: 'unknown', code: 'AI_DELIVERY_UNKNOWN' };
    } finally {
      resources.dispose();
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      preparation.dispose();
    }
  }
}
