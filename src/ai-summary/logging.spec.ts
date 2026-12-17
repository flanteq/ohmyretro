import { logAiDiagnostic, responseShape, writeAiWorkerEvent } from './logging';
import { AI_LIMITS } from './types';

const SECRET = 'SYNTHETIC_PRIVATE_CARD_KEY_HEADER_BODY_URL_ACCOUNT';
const BASE = {
  event: 'ai_provider_response',
  provider: 'cloudflare-workers-ai',
  stage: 'response',
  jobId: '11111111-1111-4111-8111-111111111111',
  durationMs: 12,
  httpStatus: 200,
};
describe('allowlisted AI worker diagnostics', () => {
  afterEach(() => jest.restoreAllMocks());

  it('renders summary and analytics events as readable lines in text mode', () => {
    const info = jest.spyOn(console, 'info').mockImplementation(() => {});
    const previous = process.env.OHMYRETRO_AI_LOG_FORMAT;
    process.env.OHMYRETRO_AI_LOG_FORMAT = 'text';
    try {
      logAiDiagnostic({ ...BASE, response: { json: 'object', body: SECRET } });
      writeAiWorkerEvent({
        event: 'ai_analytics',
        jobId: BASE.jobId,
        kind: 'stage',
        stage: 'embedding',
        edge: 'start',
        at: Date.parse('2026-01-01T12:00:00Z'),
        monotonicMs: 42,
      });
      expect(info).toHaveBeenNthCalledWith(
        1,
        `[AI summary] Provider response | provider=cloudflare-workers-ai | stage=response | jobId=${BASE.jobId} | duration=12 ms | httpStatus=200 | response: json=object`,
      );
      expect(info).toHaveBeenNthCalledWith(
        2,
        `[AI analytics] Stage | jobId=${BASE.jobId} | stage=embedding | edge=start | at=2026-01-01T12:00:00.000Z | monotonicMs=42`,
      );
    } finally {
      if (previous === undefined) delete process.env.OHMYRETRO_AI_LOG_FORMAT;
      else process.env.OHMYRETRO_AI_LOG_FORMAT = previous;
    }
  });
  it('rebuilds every level and never logs input/result/errors/headers/route metadata or unknown strings', () => {
    const info = jest.spyOn(console, 'info').mockImplementation(() => {});
    const shape = responseShape(
      'cloudflare-workers-ai',
      Buffer.from(
        JSON.stringify({
          success: true,
          errors: [],
          result: {
            response: SECRET,
            tool_calls: [],
            finish_reason: SECRET,
            usage: {
              prompt_tokens: 20,
              completion_tokens: 100,
              total_tokens: 120,
              secret: SECRET,
            },
          },
          error: { message: SECRET },
          headers: { Authorization: SECRET },
          account: SECRET,
        }),
      ),
    );
    logAiDiagnostic({
      ...BASE,
      code: SECRET,
      input: SECRET,
      prompt: SECRET,
      result: SECRET,
      error: new Error(SECRET),
      headers: SECRET,
      url: SECRET,
      model: SECRET,
      account: SECRET,
      response: { ...shape, body: SECRET, message: SECRET },
    });
    expect(info).toHaveBeenCalledTimes(1);
    const text = info.mock.calls[0][0] as string;
    expect(text).not.toContain(SECRET);
    expect(JSON.parse(text)).toEqual({
      ...BASE,
      code: 'AI_GENERATION_FAILED',
      response: {
        json: 'object',
        projectionReason: 'none',
        payload: 'object',
        success: 'true',
        errors: 'empty_array',
        text: 'nonempty',
        toolCalls: 'empty_array',
        finishReason: 'other',
        promptTokens: 20,
        completionTokens: 100,
        totalTokens: 120,
      },
    });
  });
  it('shares selection of CF choice content/tools/finish and result usage without leaking either text or reasoning', () => {
    const body = {
      success: true,
      errors: [],
      result: {
        choices: [
          {
            index: 0,
            message: {
              role: 'assistant',
              content: SECRET,
              refusal: null,
              reasoning: SECRET,
            },
            finish_reason: 'stop',
          },
        ],
        usage: {
          prompt_tokens: 6656,
          completion_tokens: 2014,
          total_tokens: 8670,
        },
      },
    };
    const shape = responseShape(
      'cloudflare-workers-ai',
      Buffer.from(JSON.stringify(body)),
    );
    expect(shape).toEqual({
      json: 'object',
      projectionReason: 'none',
      payload: 'object',
      success: 'true',
      errors: 'empty_array',
      text: 'nonempty',
      toolCalls: 'absent',
      finishReason: 'stop',
      promptTokens: 6656,
      completionTokens: 2014,
      totalTokens: 8670,
    });
    expect(JSON.stringify(shape)).not.toContain(SECRET);
    const ambiguous = {
      ...body,
      result: { ...body.result, response: SECRET + 'different' },
    };
    expect(
      responseShape(
        'cloudflare-workers-ai',
        Buffer.from(JSON.stringify(ambiguous)),
      ),
    ).toMatchObject({
      payload: 'other',
      projectionReason: 'dual_text_conflict',
      text: 'missing',
      toolCalls: 'absent',
      finishReason: 'missing',
    });
    const malformed = {
      ...body,
      result: {
        ...body.result,
        choices: [body.result.choices[0], body.result.choices[0]],
      },
    };
    expect(
      responseShape(
        'cloudflare-workers-ai',
        Buffer.from(JSON.stringify(malformed)),
      ),
    ).toMatchObject({
      payload: 'other',
      projectionReason: 'choice_count_invalid',
      text: 'missing',
      finishReason: 'missing',
    });
  });
  it.each([
    [null, 'result_not_object'],
    [{ choices: null }, 'choices_not_array'],
    [{ choices: [] }, 'choice_count_invalid'],
    [{ choices: [null] }, 'choice_not_object'],
    [{ choices: [{ message: null }] }, 'message_not_object'],
    [
      { response: null, choices: [{ message: { content: SECRET } }] },
      'dual_text_invalid',
    ],
    [
      {
        response: SECRET,
        choices: [{ message: { content: SECRET + 'different' } }],
      },
      'dual_text_conflict',
    ],
  ])(
    'uses only closed structural projection reasons for %p',
    (result, expected) => {
      const shape = responseShape(
        'cloudflare-workers-ai',
        Buffer.from(JSON.stringify({ success: true, errors: [], result })),
      );
      expect(shape.projectionReason).toBe(expected);
      expect(JSON.stringify(shape)).not.toContain(SECRET);
    },
  );
  it('projects equal dual text through the strict choice and drops unknown diagnostic reasons', () => {
    const shape = responseShape(
      'cloudflare-workers-ai',
      Buffer.from(
        JSON.stringify({
          success: true,
          errors: [],
          result: {
            response: SECRET,
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: SECRET,
                  function_call: null,
                  refusal: null,
                },
                finish_reason: 'stop',
              },
            ],
            tool_calls: [],
            usage: {
              prompt_tokens: 14,
              completion_tokens: 2,
              total_tokens: 16,
            },
          },
        }),
      ),
    );
    expect(shape).toMatchObject({
      projectionReason: 'none',
      payload: 'object',
      text: 'nonempty',
      toolCalls: 'absent',
      finishReason: 'stop',
      promptTokens: 14,
      completionTokens: 2,
      totalTokens: 16,
    });
    const info = jest.spyOn(console, 'info').mockImplementation(() => {});
    logAiDiagnostic({
      ...BASE,
      response: { ...shape, projectionReason: SECRET },
    });
    expect(
      (JSON.parse(info.mock.calls[0][0] as string) as { response: unknown })
        .response,
    ).not.toHaveProperty('projectionReason');
    expect(JSON.stringify(info.mock.calls)).not.toContain(SECRET);
  });
  it.each([-1, 0.5, Infinity, NaN, '100', null])(
    'does not coerce invalid usage/duration/status %p',
    (value) => {
      const info = jest.spyOn(console, 'info').mockImplementation(() => {});
      logAiDiagnostic({
        ...BASE,
        jobId: BASE.jobId + '\n',
        durationMs: value,
        httpStatus: value,
        response: {
          completionTokens: value,
          promptTokens: value,
          totalTokens: value,
          finishReason: SECRET,
        },
      });
      expect(JSON.parse(info.mock.calls[0][0] as string)).toEqual({
        event: BASE.event,
        provider: BASE.provider,
        stage: BASE.stage,
        response: {},
      });
    },
  );
  it('drops unknown event/provider/stage and rejects excessive integer fields while preserving zero usage', () => {
    const info = jest.spyOn(console, 'info').mockImplementation(() => {});
    for (const key of ['event', 'provider', 'stage'])
      logAiDiagnostic({ ...BASE, [key]: SECRET });
    expect(info).not.toHaveBeenCalled();
    logAiDiagnostic({
      ...BASE,
      httpStatus: 999,
      durationMs: 86400001,
      response: { completionTokens: 1000000001, promptTokens: 0 },
    });
    expect(JSON.parse(info.mock.calls[0][0] as string)).toEqual({
      event: BASE.event,
      provider: BASE.provider,
      stage: BASE.stage,
      jobId: BASE.jobId,
      response: { promptTokens: 0 },
    });
  });
  it('bounds body parsing and projects malformed JSON/UTF8 without content', () => {
    for (const bytes of [
      Buffer.from(SECRET),
      Buffer.from([0xff]),
      Buffer.alloc(AI_LIMITS.maxResponseBytes + 1),
    ])
      expect(responseShape('cloudflare-workers-ai', bytes)).toEqual({
        json: 'invalid',
      });
    expect(responseShape('cloudflare-workers-ai', Buffer.from('[]'))).toEqual({
      json: 'other',
    });
  });
  it('keeps diagnostics best-effort when stdout fails and never prints its exception', () => {
    jest.spyOn(console, 'info').mockImplementation(() => {
      throw new Error(SECRET);
    });
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => logAiDiagnostic(BASE)).not.toThrow();
    expect(error).not.toHaveBeenCalled();
  });
});
