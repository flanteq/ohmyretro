import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createTimerSound,
  getTimerSoundStorage,
  readTimerSoundPreference,
  writeTimerSoundPreference,
} from '../src/lib/timer-sound';

const base = Date.parse('2026-11-30T12:00:00Z');
const running = {
  duration_minutes: 1,
  started_at: new Date(base).toISOString(),
  is_running: true,
};
let controller;
function setup({ elapsed = 48_000, initialState = 'running' } = {}) {
  vi.setSystemTime(base + elapsed);
  let contextState = initialState,
    listener;
  const oscillators = [];
  const context = {
    get state() {
      return contextState;
    },
    get currentTime() {
      return (Date.now() - base) / 1000;
    },
    destination: {},
    addEventListener: vi.fn((_, callback) => {
      listener = callback;
    }),
    removeEventListener: vi.fn(),
    resume: vi.fn(async () => {
      contextState = 'running';
      listener?.();
    }),
    close: vi.fn(async () => {}),
    createOscillator() {
      const oscillator = {
        frequency: { setValueAtTime: vi.fn() },
        connect: vi.fn(),
        disconnect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
      };
      oscillators.push(oscillator);
      return oscillator;
    },
    createGain: () => ({
      gain: { setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn() },
      connect: vi.fn(),
      disconnect: vi.fn(),
    }),
  };
  const createContext = vi.fn(() => context),
    onState = vi.fn();
  controller = createTimerSound({ getNow: Date.now, createContext, onState });
  let input = {
    timer: running,
    phase: 'brainstorm',
    connected: true,
    enabled: true,
    visible: true,
  };
  const update = (patch = {}) => {
    input = { ...input, ...patch };
    controller.update(input);
  };
  update();
  return {
    context,
    oscillators,
    createContext,
    onState,
    update,
    changeAudioState(value) {
      contextState = value;
      listener?.();
    },
    unlock: () => controller.unlock({ isTrusted: true }),
    starts: () => oscillators.map((node) => node.start.mock.calls[0][0]),
  };
}
beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  controller?.dispose();
  vi.useRealTimers();
});

describe('personal timer sound', () => {
  it('requires a trusted gesture, schedules exactly 10..1 on the audio clock, and ignores repeated updates/gestures', async () => {
    const sound = setup();
    await controller.unlock({ isTrusted: false });
    expect(sound.createContext).not.toHaveBeenCalled();
    await sound.unlock();
    vi.advanceTimersByTime(1_900);
    expect(sound.starts()).toEqual([50]);
    sound.update();
    await sound.unlock();
    expect(sound.oscillators[0].stop).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(11_000);
    expect(sound.starts()).toEqual([50, 51, 52, 53, 54, 55, 56, 57, 58, 59]);
    expect(sound.oscillators[0].frequency.setValueAtTime).toHaveBeenCalledWith(
      880,
      50,
    );
    expect(sound.oscillators[0].stop).toHaveBeenCalledWith(50.075);
  });
  it('joining/reloading/unlocking inside the last 10 seconds only schedules future boundaries', async () => {
    const sound = setup({ elapsed: 54_450 });
    await sound.unlock();
    vi.advanceTimersByTime(6_000);
    expect(sound.starts()).toEqual([55, 56, 57, 58, 59]);
  });
  it.each([
    ['mute', { enabled: false }],
    ['disconnect', { connected: false }],
    ['hidden page', { visible: false }],
    [
      'manual stop',
      { timer: { ...running, started_at: null, is_running: false } },
    ],
    ['natural stop', { timer: { ...running, is_running: false } }],
    ['phase reset', { phase: 'voting', timer: null }],
  ])('cancels queued audio and future work on %s', async (_, patch) => {
    const sound = setup();
    await sound.unlock();
    vi.advanceTimersByTime(1_900);
    const node = sound.oscillators[0];
    sound.update(patch);
    expect(node.stop).toHaveBeenCalledWith();
    expect(node.disconnect).toHaveBeenCalled();
    vi.advanceTimersByTime(20_000);
    expect(sound.oscillators).toHaveLength(1);
  });
  it('suspension cancels queued nodes and resume never replays an old boundary', async () => {
    const sound = setup();
    await sound.unlock();
    vi.advanceTimersByTime(1_900);
    sound.changeAudioState('suspended');
    expect(sound.onState).toHaveBeenLastCalledWith('locked');
    expect(sound.oscillators[0].stop).toHaveBeenCalledWith();
    vi.advanceTimersByTime(4_550);
    await sound.unlock();
    vi.advanceTimersByTime(6_000);
    expect(sound.starts()).toEqual([50, 55, 56, 57, 58, 59]);
  });
  it('foreground/reconnect skips missed seconds; repeating a snapshot cannot replay already scheduled seconds after a clock correction', async () => {
    const sound = setup();
    await sound.unlock();
    vi.advanceTimersByTime(1_900);
    sound.update({ connected: false, visible: false });
    vi.advanceTimersByTime(4_550);
    sound.update({ connected: true, visible: true });
    vi.advanceTimersByTime(600);
    expect(sound.starts()).toEqual([50, 55]);
    sound.update({ connected: false });
    vi.setSystemTime(base + 49_000);
    sound.update({ connected: true });
    vi.advanceTimersByTime(5_000);
    expect(sound.starts().filter((time) => time === 50)).toHaveLength(1);
    expect(sound.starts().filter((time) => time === 55)).toHaveLength(1);
  });
  it('a delayed scheduler callback does not catch up elapsed ticks', async () => {
    const sound = setup();
    await sound.unlock();
    vi.setSystemTime(base + 55_450);
    vi.advanceTimersByTime(1_900);
    expect(sound.starts()).toEqual([]);
    vi.advanceTimersByTime(3_000);
    expect(sound.starts()).toEqual([58, 59]);
  });
  it('deadline replacement cancels a queued tone and schedules the new timer independently', async () => {
    const sound = setup();
    await sound.unlock();
    vi.advanceTimersByTime(1_900);
    sound.update({
      timer: { ...running, started_at: new Date(base + 20_000).toISOString() },
    });
    expect(sound.oscillators[0].stop).toHaveBeenCalledWith();
    vi.advanceTimersByTime(30_000);
    expect(sound.starts().slice(1)).toEqual([
      70, 71, 72, 73, 74, 75, 76, 77, 78, 79,
    ]);
  });
  it('route disposal cancels pending nodes and closes its only audio context', async () => {
    const sound = setup();
    await sound.unlock();
    vi.advanceTimersByTime(1_900);
    controller.dispose();
    expect(sound.oscillators[0].stop).toHaveBeenCalledWith();
    expect(sound.context.close).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(20_000);
    await sound.unlock();
    expect(sound.oscillators).toHaveLength(1);
  });
  it('unsupported browser and failed resume do not cause unhandled errors', async () => {
    controller = createTimerSound({ getNow: Date.now, createContext: null });
    expect(controller.state()).toBe('unavailable');
    await controller.unlock({ isTrusted: true });
    controller.dispose();
    const sound = setup({ initialState: 'suspended' });
    sound.context.resume.mockRejectedValue(new Error('blocked'));
    await sound.unlock();
    expect(sound.onState).toHaveBeenLastCalledWith('locked');
    expect(sound.oscillators).toEqual([]);
  });
  it('defaults on, isolates users, persists personal mute, and tolerates blocked storage', () => {
    const missingStorage = getTimerSoundStorage(() => {
      throw Error('SecurityError');
    });
    expect(readTimerSoundPreference(missingStorage, 'alice')).toBe(true);
    expect(() =>
      writeTimerSoundPreference(missingStorage, 'alice', false),
    ).not.toThrow();
    const values = new Map();
    const storage = {
      getItem: (key) => values.get(key),
      setItem: (key, value) => values.set(key, value),
    };
    expect(readTimerSoundPreference(storage, 'alice')).toBe(true);
    writeTimerSoundPreference(storage, 'alice', false);
    expect(readTimerSoundPreference(storage, 'alice')).toBe(false);
    expect(readTimerSoundPreference(storage, 'bob')).toBe(true);
    writeTimerSoundPreference(storage, 'alice', true);
    expect(readTimerSoundPreference(storage, 'alice')).toBe(true);
    const blocked = {
      getItem() {
        throw Error('blocked');
      },
      setItem() {
        throw Error('blocked');
      },
    };
    expect(readTimerSoundPreference(blocked, 'alice')).toBe(true);
    expect(() =>
      writeTimerSoundPreference(blocked, 'alice', false),
    ).not.toThrow();
  });
});
