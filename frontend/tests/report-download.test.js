import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  validExportStatus,
  reportFilename,
  saveReport,
} from '../src/lib/report-download';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
describe('export capabilities', () => {
  const status = {
    canExport: true,
    closed: true,
    authorsAllowed: true,
    formats: ['pdf', 'markdown'],
  };
  it('requires a complete server decision without granting eligibility on partial data', () => {
    expect(validExportStatus(status)).toBe(true);
    expect(validExportStatus({ ...status, canExport: false })).toBe(true);
    expect(validExportStatus({ ...status, authorsAllowed: false })).toBe(true);
    for (const value of [
      null,
      {},
      { ...status, canExport: 'true' },
      { ...status, closed: false },
      { ...status, authorsAllowed: undefined },
      { ...status, formats: ['html'] },
      { ...status, formats: [] },
    ])
      expect(validExportStatus(value)).toBe(false);
  });
});
describe('attachment names', () => {
  it('prefers the UTF-8 filename and keeps Cyrillic intact', () => {
    expect(
      reportFilename(
        "attachment; filename=retro.pdf; filename*=UTF-8''%D0%A0%D0%B5%D1%82%D1%80%D0%BE.pdf",
        'pdf',
      ),
    ).toBe('Ретро.pdf');
  });
  it('falls back from malformed encoding to quoted ASCII names', () => {
    expect(
      reportFilename(
        'attachment; filename="Sprint 24.pdf"; filename*=UTF-8\'\'%ZZ',
        'pdf',
      ),
    ).toBe('Sprint 24.pdf');
  });
  it('removes path/control characters and always uses the selected format extension', () => {
    expect(
      reportFilename('attachment; filename="../../notes.html"', 'markdown'),
    ).toBe('notes.html.md');
    expect(
      reportFilename(
        "attachment; filename*=UTF-8''%2Ftmp%2F%00Report%3A%3F.pdf",
        'pdf',
      ),
    ).toBe('Report.pdf');
    expect(reportFilename('', 'markdown')).toBe('retro-report.md');
  });
});
describe('browser file handoff', () => {
  function setup() {
    const anchor = { click: vi.fn(), remove: vi.fn() };
    const body = { append: vi.fn() };
    vi.stubGlobal('document', { createElement: vi.fn(() => anchor), body });
    const urls = {
      createObjectURL: vi.fn(() => 'blob:report'),
      revokeObjectURL: vi.fn(),
    };
    vi.stubGlobal('URL', urls);
    return { anchor, urls, body };
  }
  const result = {
    blob: new Blob(['report']),
    contentDisposition: 'attachment; filename=report.pdf',
  };
  it('downloads without opening a window and releases the URL after the browser consumes it', () => {
    vi.useFakeTimers();
    const { anchor, urls, body } = setup();
    expect(saveReport(result, 'pdf', () => true)).toBe(true);
    expect(anchor).toMatchObject({
      download: 'report.pdf',
      href: 'blob:report',
      hidden: true,
    });
    expect(body.append).toHaveBeenCalledWith(anchor);
    expect(anchor.click).toHaveBeenCalledTimes(1);
    expect(anchor.remove).toHaveBeenCalledTimes(1);
    expect(urls.revokeObjectURL).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1000);
    expect(urls.revokeObjectURL).toHaveBeenCalledWith('blob:report');
  });
  it('creates no resources for a stale caller', () => {
    const { urls } = setup();
    expect(saveReport(result, 'pdf', () => false)).toBe(false);
    expect(urls.createObjectURL).not.toHaveBeenCalled();
  });
  it('rechecks the caller before clicking and cleans up if identity invalidates', () => {
    const { anchor, urls } = setup();
    expect(
      saveReport(
        result,
        'pdf',
        vi.fn().mockReturnValueOnce(true).mockReturnValue(false),
      ),
    ).toBe(false);
    expect(anchor.click).not.toHaveBeenCalled();
    expect(anchor.remove).toHaveBeenCalled();
    expect(urls.revokeObjectURL).toHaveBeenCalledWith('blob:report');
  });
  it('cleans up immediately if the browser click throws', () => {
    const { anchor, urls } = setup();
    anchor.click.mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(() => saveReport(result, 'pdf', () => true)).toThrow('blocked');
    expect(anchor.remove).toHaveBeenCalled();
    expect(urls.revokeObjectURL).toHaveBeenCalledWith('blob:report');
  });
});
