import {
  validSummaryDocument,
  SUMMARY_DOCUMENT_VERSION,
} from './ai-summary-document';

const paragraph = (runs = []) => ({ type: 'paragraph', runs });
export function literalSummaryDocument(text) {
  return {
    version: SUMMARY_DOCUMENT_VERSION,
    blocks: [paragraph(text ? [{ type: 'text', text }] : [])],
  };
}
function inlineToEditor(runs) {
  return runs.flatMap((run) =>
    run.text.split('\n').flatMap((part, index) => [
      ...(index
        ? [
            {
              type: 'hardBreak',
              ...(run.type === 'strong' ? { marks: [{ type: 'bold' }] } : {}),
            },
          ]
        : []),
      ...(part
        ? [
            {
              type: 'text',
              text: part,
              ...(run.type === 'strong' ? { marks: [{ type: 'bold' }] } : {}),
            },
          ]
        : []),
    ]),
  );
}
export function summaryToEditorDocument(doc) {
  if (!validSummaryDocument(doc)) throw new Error('AI_DOCUMENT_INVALID');
  const block = (value) =>
    value.type === 'list'
      ? {
          type: value.ordered ? 'orderedList' : 'bulletList',
          ...(value.ordered ? { attrs: { start: value.start } } : {}),
          content: value.items.map((item) => ({
            type: 'listItem',
            content: item.blocks.map(block),
          })),
        }
      : {
          type: value.type,
          ...(value.type === 'heading'
            ? { attrs: { level: value.level } }
            : {}),
          content: inlineToEditor(value.runs),
        };
  return {
    type: 'doc',
    content: doc.blocks.length
      ? doc.blocks.map(block)
      : [{ type: 'paragraph' }],
  };
}
export function editorToSummaryDocument(doc) {
  const runs = (content = []) => {
    const values = [];
    for (const node of content) {
      if (
        !['text', 'hardBreak'].includes(node.type) ||
        node.marks?.some((mark) => mark.type !== 'bold')
      )
        throw new Error('AI_DOCUMENT_INVALID');
      const type = node.marks?.some((mark) => mark.type === 'bold')
        ? 'strong'
        : 'text';
      const text = node.type === 'hardBreak' ? '\n' : node.text;
      if (!text) continue;
      if (values.at(-1)?.type === type) values.at(-1).text += text;
      else values.push({ type, text });
    }
    return values;
  };
  const block = (node) => {
    if (node.type === 'paragraph') return paragraph(runs(node.content));
    if (node.type === 'heading')
      return {
        type: 'heading',
        level: node.attrs.level,
        runs: runs(node.content),
      };
    if (!['bulletList', 'orderedList'].includes(node.type))
      throw new Error('AI_DOCUMENT_INVALID');
    return {
      type: 'list',
      ordered: node.type === 'orderedList',
      start: node.type === 'orderedList' ? node.attrs.start : 1,
      items: (node.content || []).map((item) => {
        if (item.type !== 'listItem') throw new Error('AI_DOCUMENT_INVALID');
        return { blocks: (item.content || []).map(block) };
      }),
    };
  };
  const value = {
    version: SUMMARY_DOCUMENT_VERSION,
    blocks: (doc.content || []).map(block),
  };
  if (!validSummaryDocument(value)) throw new Error('AI_DOCUMENT_INVALID');
  return value;
}
export function literalEditorText(doc) {
  if (
    doc.blocks.some(
      (block) =>
        block.type !== 'paragraph' ||
        block.runs.some((run) => run.type !== 'text'),
    )
  )
    return null;
  return doc.blocks
    .map((block) => block.runs.map((run) => run.text).join(''))
    .join('\n');
}
