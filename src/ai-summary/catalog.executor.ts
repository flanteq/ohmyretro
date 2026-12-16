import type { AiSummaryConfig } from '../../scripts/ai-summary-config.cjs';
import { adapterHeaders } from './adapters';
import {
  catalogEndpoint,
  catalogQuery,
  parseCatalogPage,
} from './catalog.adapters';
import { prepareConnection } from './catalog.transport';
import {
  CATALOG_LIMITS,
  type CatalogExecutor,
  type CatalogResult,
} from './catalog.types';
import { assertSafeTransportDiagnostics } from './diagnostics';
import { AiSummaryError } from './errors';
import {
  AttemptResources,
  getOnce,
  openConnection,
  TransportFailure,
} from './transport';
import { abortCheck, type ResolveAddresses } from './transport-policy';
import { OPENAI_ENDPOINT, type PersonalConnection } from './types';

export class NativeCatalogExecutor implements CatalogExecutor {
  constructor(
    private readonly config: AiSummaryConfig,
    private readonly resolve?: ResolveAddresses,
  ) {
    assertSafeTransportDiagnostics();
  }
  async list(
    connection: PersonalConnection,
    credentials: { apiKey?: string; proxy?: unknown },
    signal: AbortSignal,
    embeddingPolicy?: AiSummaryConfig,
  ): Promise<CatalogResult> {
    const config = embeddingPolicy ?? this.config;
    if (!config.enabled) throw new AiSummaryError('AI_DISABLED');
    const embedding = embeddingPolicy
      ? { officialOpenAi: connection.baseUrl === OPENAI_ENDPOINT }
      : undefined;
    const profileType = embedding ? 'embedding' : 'generative';
    const controller = new AbortController(),
      stop = () => controller.abort();
    signal.addEventListener('abort', stop, { once: true });
    if (signal.aborted) stop();
    const timer = setTimeout(stop, CATALOG_LIMITS.timeoutMs),
      models: CatalogResult['models'] = [],
      ids = new Set<string>(),
      cursors = new Set<string>();
    let complete = true,
      bytes = 0,
      cursor: string | undefined;
    try {
      for (let page = 1; page <= CATALOG_LIMITS.pages; page++) {
        const resources = new AttemptResources(controller.signal);
        try {
          abortCheck(controller.signal);
          const endpoint = catalogEndpoint(connection, profileType),
            query = catalogQuery(
              connection.provider,
              page,
              cursor,
              profileType,
            );
          const plan = await prepareConnection(
            config,
            connection,
            endpoint,
            controller.signal,
            this.resolve,
          );
          const socket = await openConnection(
            plan,
            credentials.proxy,
            resources,
          );
          const response = await getOnce(
            endpoint,
            socket,
            query,
            adapterHeaders(
              connection,
              connection.authMode === 'none' ? undefined : credentials.apiKey,
            ),
            resources,
          );
          bytes += response.body.length;
          if (bytes > CATALOG_LIMITS.totalBytes || response.status !== 200)
            throw new AiSummaryError('AI_CATALOG_UNAVAILABLE');
          const parsed = parseCatalogPage(
            connection.provider,
            response.body,
            page,
            embedding,
          );
          if (parsed.allInvalid)
            throw new AiSummaryError('AI_CATALOG_UNAVAILABLE');
          complete = complete && !parsed.invalid;
          let added = 0;
          for (const model of parsed.models) {
            if (ids.has(model.id)) continue;
            if (models.length === CATALOG_LIMITS.models)
              return { models, complete: false };
            ids.add(model.id);
            models.push(model);
            added++;
          }
          if (!parsed.more) return { models, complete };
          if (page > 1 && parsed.models.length && !added)
            return { models, complete: false };
          if (parsed.cursor) {
            if (cursors.has(parsed.cursor)) return { models, complete: false };
            cursors.add(parsed.cursor);
            cursor = parsed.cursor;
          }
        } catch (error) {
          if (signal.aborted)
            throw new AiSummaryError('AI_CATALOG_UNAVAILABLE');
          if (models.length) return { models, complete: false };
          if (
            error instanceof TransportFailure &&
            error.outcome.code === 'AI_TRANSPORT_FORBIDDEN'
          )
            throw new AiSummaryError('AI_TRANSPORT_FORBIDDEN');
          if (
            error instanceof AiSummaryError &&
            [
              'AI_ENDPOINT_FORBIDDEN',
              'AI_TRANSPORT_FORBIDDEN',
              'AI_ROUTE_UNAVAILABLE',
              'AI_DISABLED',
            ].includes(error.message)
          )
            throw error;
          throw new AiSummaryError('AI_CATALOG_UNAVAILABLE');
        } finally {
          resources.dispose();
        }
      }
      return { models, complete: false };
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      stop();
    }
  }
}
