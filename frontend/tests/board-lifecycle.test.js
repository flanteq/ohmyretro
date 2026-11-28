import { describe, expect, it, vi, afterEach } from 'vitest';
import {
  boardGeneration,
  createBoardLifecycle,
  expectedLifecycle,
} from '../src/lib/board-lifecycle';
import { createBoardIntent } from '../src/lib/board-command';
import { boardApi, createBoardApiScope } from '../src/lib/api';

afterEach(() => vi.unstubAllGlobals());
describe('board lifecycle transport capability', () => {
  it('omits an absent capability for old strict servers but captures explicit zero', () => {
    expect(
      createBoardIntent('actor', 'board', 'phase:set', {}).payload,
    ).toEqual({});
    expect(
      createBoardIntent('actor', 'board', 'phase:set', {}, '0').payload,
    ).toEqual({ expectedLifecycleGeneration: '0' });
    expect(expectedLifecycle(undefined)).toEqual({});
  });
  it('validates present generation and matching nested bootstrap data', () => {
    for (const value of [null, 0, -1, '01', '-1', 'x', '9223372036854775808'])
      expect(() => boardGeneration({ lifecycleGeneration: value })).toThrow(
        'PROTOCOL_MISMATCH',
      );
    expect(() =>
      boardGeneration({
        lifecycleGeneration: '2',
        board: { lifecycleGeneration: '4' },
      }),
    ).toThrow('PROTOCOL_MISMATCH');
    expect(boardGeneration({ board: { lifecycleGeneration: '2' } })).toBe('2');
  });
  it('fences old producers on a later incarnation without confusing capability promotion with restore', () => {
    const fence = createBoardLifecycle();
    expect(fence.observe({})).toBe(false);
    const ticket = fence.epoch;
    expect(fence.observe({ lifecycleGeneration: '0' })).toBe(false);
    expect(fence.current(ticket)).toBe(true);
    expect(fence.observe({ lifecycleGeneration: '2' })).toBe(true);
    expect(fence.current(ticket)).toBe(false);
    expect(() => fence.observe({ lifecycleGeneration: '0' })).toThrow(
      'BOARD_LIFECYCLE_STALE',
    );
    expect(fence.generation).toBe('2');
    expect(() => fence.observe({})).toThrow('PROTOCOL_MISMATCH');
  });
  it('never retrofits an already captured legacy intent during recovery', async () => {
    const intent = createBoardIntent('actor', 'board', 'phase:set', {
      targetPhase: 'voting',
    });
    const bodies = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url, options) => {
        const body = JSON.parse(options.body);
        bodies.push(body);
        return new Response(
          JSON.stringify({
            ok: true,
            status: 'applied',
            commandId: body.commandId,
          }),
          { status: 200 },
        );
      }),
    );
    await boardApi('/api/boards/board/reopen', {
      actorId: 'actor',
      boardId: 'board',
      operation: 'phase:set',
      intent,
      lifecycleGeneration: '2',
    });
    expect(bodies[0]).not.toHaveProperty('expectedLifecycleGeneration');
    expect(Object.isFrozen(intent.payload)).toBe(true);
  });
  it('keeps a legacy pending receipt when capability zero appears, while a different lifecycle gets a new intent', async () => {
    const bodies = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url, options) => {
        const body = JSON.parse(options.body);
        bodies.push(body);
        if (bodies.length <= 2) throw new Error('Lost response');
        return new Response(
          JSON.stringify({
            ok: true,
            status: 'applied',
            commandId: body.commandId,
          }),
          { status: 200 },
        );
      }),
    );
    const mutate = createBoardApiScope('actor', () => true);
    const options = { boardId: 'board', operation: 'board:reopen' };
    await mutate('/api/boards/board/reopen', options);
    await mutate('/api/boards/board/reopen', {
      ...options,
      lifecycleGeneration: '0',
    });
    expect(bodies[2].commandId).toBe(bodies[0].commandId);
    expect(bodies[2]).not.toHaveProperty('expectedLifecycleGeneration');
    await mutate('/api/boards/board/reopen', {
      ...options,
      lifecycleGeneration: '2',
    });
    expect(bodies[3].commandId).not.toBe(bodies[0].commandId);
    expect(bodies[3].expectedLifecycleGeneration).toBe('2');
    mutate.dispose();
  });
});
