export const EXPORT_MAX_BYTES = 10 * 1024 * 1024;
export const EXPORT_TIMEOUT_MS = 35000;
export const REPORT_TYPES = {
  pdf: 'application/pdf',
  markdown: 'text/markdown',
};

export function validExportStatus(value) {
  return (
    typeof value?.canExport === 'boolean' &&
    typeof value.closed === 'boolean' &&
    typeof value.authorsAllowed === 'boolean' &&
    (!value.canExport || value.closed) &&
    Array.isArray(value.formats) &&
    value.formats.length > 0 &&
    value.formats.every((format) => Object.hasOwn(REPORT_TYPES, format))
  );
}

export function reportFilename(disposition, format) {
  const extension = format === 'pdf' ? 'pdf' : 'md';
  const encoded = disposition.match(/filename\*\s*=\s*UTF-8''([^;]*)/i);
  let filename;
  if (encoded) {
    try {
      filename = decodeURIComponent(encoded[1].trim());
    } catch {
      // A malformed extended name can still have a valid ASCII fallback.
    }
  }
  if (!filename) {
    const fallback = disposition.match(
      /(?:^|;)\s*filename\s*=\s*(?:"((?:\\.|[^"\\])*)"|([^;]*))/i,
    );
    filename = (
      fallback?.[1]?.replace(/\\(.)/g, '$1') ??
      fallback?.[2] ??
      ''
    ).trim();
  }
  filename = filename
    .split(/[\\/]/)
    .pop()
    .replace(/[\u0000-\u001f\u007f<>:"|?*\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/^\.+|[.\s]+$/g, '')
    .replace(/\.(?:pdf|md)$/i, '');
  filename = [...filename].slice(0, 100).join('').trim();
  return `${filename || 'retro-report'}.${extension}`;
}

// No permanent URL/cache: revoke after the browser has consumed the click.
// The timer deliberately survives component unmount during an initiated download.
export function saveReport(result, format, isCurrent) {
  if (!isCurrent()) return false;
  const anchor = document.createElement('a');
  const url = URL.createObjectURL(result.blob);
  let clicked = false;
  try {
    if (!isCurrent()) return false;
    anchor.href = url;
    anchor.download = reportFilename(result.contentDisposition, format);
    anchor.hidden = true;
    document.body.append(anchor);
    anchor.click();
    clicked = true;
    return true;
  } finally {
    anchor.remove();
    if (clicked) setTimeout(() => URL.revokeObjectURL(url), 1000);
    else URL.revokeObjectURL(url);
  }
}
