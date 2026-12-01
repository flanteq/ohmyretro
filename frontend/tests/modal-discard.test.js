import { beforeEach, describe, it, expect, vi } from 'vitest';
const lifecycle = vi.hoisted(() => ({ unmount: [] }));
vi.mock('vue', async (original) => ({
  ...(await original()),
  onBeforeUnmount: (callback) => lifecycle.unmount.push(callback),
}));
vi.mock('../src/lib/i18n', () => ({ t: (key) => key }));
import { useModalDiscard } from '../src/lib/modal-discard';
import {
  confirmAction,
  confirmation,
  dismissConfirmation,
} from '../src/lib/confirmation';
beforeEach(() => {
  dismissConfirmation();
  lifecycle.unmount = [];
});
describe('mounted form discard lifetime', () => {
  it('does not prompt for untouched seeded defaults', async () => {
    const guard = useModalDiscard({
      isCurrent: () => true,
      isDirty: () => false,
    });
    expect(await guard.allowClose()).toBe(true);
    expect(confirmation.value).toBe(null);
  });
  it('repeated close does not replace the pending question; refusal keeps the form', async () => {
    const guard = useModalDiscard({
      isCurrent: () => true,
      isDirty: () => true,
    });
    const first = guard.allowClose(),
      own = confirmation.value;
    expect(await guard.allowClose()).toBe(false);
    expect(confirmation.value).toBe(own);
    dismissConfirmation();
    expect(await first).toBe(false);
    expect(guard.pending.value).toBe(false);
  });
  it('a late accepted answer cannot close a changed session', async () => {
    let current = true;
    const guard = useModalDiscard({
      isCurrent: () => current,
      isDirty: () => true,
    });
    const first = guard.allowClose();
    current = false;
    dismissConfirmation(true);
    expect(await first).toBe(false);
  });
  it('unmount refuses its own pending question and prevents later closes', async () => {
    const guard = useModalDiscard({
      isCurrent: () => true,
      isDirty: () => true,
    });
    const first = guard.allowClose();
    lifecycle.unmount[0]();
    expect(await first).toBe(false);
    expect(confirmation.value).toBe(null);
    expect(await guard.allowClose()).toBe(false);
  });
  it('an outgoing form cannot dismiss another caller’s newer confirmation', async () => {
    const guard = useModalDiscard({
      isCurrent: () => true,
      isDirty: () => true,
    });
    const first = guard.allowClose();
    const newer = confirmAction('another caller'),
      latest = confirmation.value;
    lifecycle.unmount[0]();
    expect(await first).toBe(false);
    expect(confirmation.value).toBe(latest);
    dismissConfirmation(true);
    expect(await newer).toBe(true);
  });
});
