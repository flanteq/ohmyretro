import {
  fixtureRoute,
  fixtureTransportConfig,
  localProvider,
} from '../../test/ai-transport-fixtures';
import {
  decodeEmbeddingResponse,
  embeddingBatchSize,
  NativeAnalyticsProvider,
} from './provider';

const encode = (rows: unknown[]) =>
  Buffer.from(JSON.stringify({ data: rows, usage: { prompt_tokens: 7 } }));

describe('analytics provider', () => {
  it('reassembles vectors by index and tolerates the float representation', () => {
    const bytes = Buffer.alloc(8);
    bytes.writeFloatLE(1.5, 0);
    bytes.writeFloatLE(-2, 4);
    expect(
      decodeEmbeddingResponse(
        encode([
          { index: 1, embedding: bytes.toString('base64') },
          { index: 0, embedding: [2, 1] },
        ]),
        2,
        2,
      ),
    ).toEqual({
      vectors: [
        [2, 1],
        [1.5, -2],
      ],
      inputTokens: 7,
    });
    expect(embeddingBatchSize()).toBe(1);
    expect(embeddingBatchSize(1536)).toBe(64);
    expect(embeddingBatchSize(3072)).toBe(42);
    expect(embeddingBatchSize(3072, 'cloudflare-workers-ai')).toBe(12);
  });

  it.each([
    [{ index: 1, embedding: [1, 0] }],
    [{ index: 0, embedding: [0, 0] }],
    [{ index: 0, embedding: [1, '2'] }],
    [{ index: 0, embedding: [1, 2, 3] }],
    [{ index: 0, embedding: 'AACAPx==' }],
    [{ index: 0, embedding: 'AACAPw==' }],
  ])('rejects invalid indices and incompatible vectors: %j', (...rows) => {
    expect(() => decodeEmbeddingResponse(encode(rows), 1, 2)).toThrow(
      'ANALYTICS_PROVIDER_RESPONSE',
    );
  });

  it('does not send a request if the worker has lost its authorization', async () => {
    const server = await localProvider();
    try {
      const base = 'http://127.0.0.1:' + server.port + '/v1';
      const provider = new NativeAnalyticsProvider(
        fixtureTransportConfig(base),
      );
      const denied = new Error('lost claim');
      const beforeSend = jest.fn(() => Promise.reject(denied));
      await expect(
        provider.embed(fixtureRoute(base), {}, ['Idea'], undefined, {
          signal: new AbortController().signal,
          beforeSend,
        }),
      ).rejects.toBe(denied);
      expect(beforeSend).toHaveBeenCalledTimes(1);
      expect(server.captured).toHaveLength(0);
    } finally {
      await server.close();
    }
  });

  it('sends exact card text to the pinned embedding route after intent', async () => {
    const server = await localProvider();
    try {
      server.reply({ body: { data: [{ index: 0, embedding: [0, 1] }] } });
      const base = 'http://127.0.0.1:' + server.port + '/v1';
      const provider = new NativeAnalyticsProvider(
        fixtureTransportConfig(base),
      );
      const beforeSend = jest.fn(() => {
        expect(server.captured).toHaveLength(0);
        return Promise.resolve();
      });
      await expect(
        provider.embed(
          fixtureRoute(base),
          {},
          ['Идея\nещё строка'],
          undefined,
          {
            signal: new AbortController().signal,
            beforeSend,
          },
        ),
      ).resolves.toMatchObject({ vectors: [[0, 1]] });
      expect(beforeSend).toHaveBeenCalledTimes(1);
      expect(server.captured[0]).toMatchObject({
        path: '/v1/embeddings',
        body: {
          model: 'fixture-model',
          input: ['Идея\nещё строка'],
          encoding_format: 'base64',
        },
      });
    } finally {
      await server.close();
    }
  });
});
