export const SUMMARY_DOCUMENT_VERSION = 'summary-document-v1';
export const SUMMARY_MAX_CHARS = 131072;
const MAX_NODES = 4096;
const MAX_LIST_DEPTH = 3;

const shape = (value, keys) =>
  value !== null &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  Object.keys(value).length === keys.length &&
  keys.every((key) => Object.hasOwn(value, key));

// Validate the server's restricted document, never parse model Markdown here.
// One bad node falls back to the complete literal text rather than hiding it.
export function validSummaryDocument(document) {
  let nodes = 0,
    chars = 0;
  const count = () => ++nodes <= MAX_NODES;
  function runs(values) {
    return (
      Array.isArray(values) &&
      values.length <= MAX_NODES &&
      values.every((run) => {
        if (
          !count() ||
          !shape(run, ['type', 'text']) ||
          !['text', 'strong'].includes(run.type) ||
          typeof run.text !== 'string' ||
          !run.text ||
          run.text.length > SUMMARY_MAX_CHARS * 2 ||
          run.text.includes('\0')
        )
          return false;
        for (const character of run.text) {
          if (++chars > SUMMARY_MAX_CHARS) return false;
        }
        return true;
      })
    );
  }
  function block(value, depth, inList = false) {
    if (!count() || !value) return false;
    if (value.type === 'paragraph')
      return shape(value, ['type', 'runs']) && runs(value.runs);
    if (value.type === 'heading')
      return (
        !inList &&
        shape(value, ['type', 'level', 'runs']) &&
        [1, 2, 3].includes(value.level) &&
        runs(value.runs)
      );
    if (
      value.type !== 'list' ||
      !shape(value, ['type', 'ordered', 'start', 'items']) ||
      depth >= MAX_LIST_DEPTH ||
      typeof value.ordered !== 'boolean' ||
      !Number.isInteger(value.start) ||
      value.start < 0 ||
      value.start > 999999999 ||
      (!value.ordered && value.start !== 1) ||
      !Array.isArray(value.items) ||
      !value.items.length ||
      value.items.length > MAX_NODES
    )
      return false;
    return value.items.every(
      (item) =>
        count() &&
        shape(item, ['blocks']) &&
        Array.isArray(item.blocks) &&
        item.blocks.length > 0 &&
        item.blocks.length <= MAX_NODES &&
        item.blocks.every((child) => block(child, depth + 1, true)),
    );
  }
  return (
    count() &&
    shape(document, ['version', 'blocks']) &&
    document.version === SUMMARY_DOCUMENT_VERSION &&
    Array.isArray(document.blocks) &&
    document.blocks.length <= MAX_NODES &&
    document.blocks.every((value) => block(value, 0))
  );
}

export function summaryPresentation(result) {
  const text =
    typeof result?.text === 'string'
      ? Array.from(result.text.slice(0, SUMMARY_MAX_CHARS * 2))
          .slice(0, SUMMARY_MAX_CHARS)
          .join('')
      : '';
  return {
    text,
    document:
      result?.contentFormat === 'markdown' &&
      validSummaryDocument(result.document)
        ? result.document
        : null,
  };
}
