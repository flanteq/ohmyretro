import { Extension } from '@tiptap/core';
import Document from '@tiptap/extension-document';
import Paragraph from '@tiptap/extension-paragraph';
import Text from '@tiptap/extension-text';
import Bold from '@tiptap/extension-bold';
import Heading from '@tiptap/extension-heading';
import { BulletList } from '@tiptap/extension-list/bullet-list';
import { OrderedList } from '@tiptap/extension-list/ordered-list';
import { ListItem } from '@tiptap/extension-list/item';
import HardBreak from '@tiptap/extension-hard-break';
import { UndoRedo } from '@tiptap/extensions/undo-redo';
import { Plugin, TextSelection } from '@tiptap/pm/state';
import { Fragment } from '@tiptap/pm/model';
import { closeHistory } from '@tiptap/pm/history';
import { editorToSummaryDocument } from './summary-editor-adapter';
import summaryCodec from '../../../scripts/ai-summary-document.cjs';

export function summarySelectionInList(state) {
  let found = false;
  const list = (node) => ['bulletList', 'orderedList'].includes(node.type.name);
  for (let depth = state.selection.$from.depth; depth > 0; depth--)
    if (list(state.selection.$from.node(depth))) return true;
  state.doc.nodesBetween(state.selection.from, state.selection.to, (node) => {
    if (list(node)) found = true;
  });
  return found;
}
export function summaryActiveList(state) {
  const closest = (resolved) => {
    for (let depth = resolved.depth; depth > 0; depth--) {
      const name = resolved.node(depth).type.name;
      if (['bulletList', 'orderedList'].includes(name)) return name;
    }
    return null;
  };
  let active = closest(state.selection.$from);
  state.doc.nodesBetween(
    state.selection.from,
    state.selection.to,
    (node, pos) => {
      if (node.isTextblock && closest(state.doc.resolve(pos + 1)) !== active)
        active = null;
    },
  );
  return active;
}

// Split only the selected textblocks' ancestor path. Promote list-only trailing
// fragments instead of creating empty continuation markers. Matching list types
// inherit parent numbering; mixed lists keep their own type and start.
export function summaryParagraphDocument(state) {
  if (state.selection.ranges.length !== 1) return null;
  const selected = new Set();
  state.doc.nodesBetween(
    state.selection.from,
    state.selection.to,
    (node, pos) => {
      if (node.isTextblock) selected.add(pos);
    },
  );
  if (!selected.size && state.selection.$from.parent.isTextblock)
    selected.add(state.selection.$from.before());
  if (!selected.size) return null;
  const affected = new Set();
  for (const pos of selected) {
    const resolved = state.doc.resolve(pos + 1);
    for (let depth = resolved.depth; depth > 0; depth--)
      affected.add(resolved.before(depth));
  }
  const paragraph = state.schema.nodes.paragraph;
  const isList = (node) =>
    ['bulletList', 'orderedList'].includes(node.type.name);
  function split(node, pos) {
    if (!affected.has(pos)) return [{ node }];
    if (selected.has(pos))
      return [
        {
          lifted: true,
          pos,
          node: paragraph.create(
            node.type === paragraph ? node.attrs : null,
            node.content,
            node.marks,
          ),
        },
      ];
    if (node.isTextblock) return [{ node }];
    const result = [];
    let children = [],
      firstIndex = 0,
      afterLift = false;
    const flush = () => {
      if (!children.length) return;
      const attrs =
        node.type.name === 'orderedList'
          ? { ...node.attrs, start: node.attrs.start + firstIndex }
          : node.attrs;
      if (
        afterLift &&
        node.type.name === 'listItem' &&
        children.every(isList)
      ) {
        for (const child of children)
          result.push({ promoted: true, node: child });
      } else
        result.push({
          node: node.type.create(
            attrs,
            Fragment.fromArray(children),
            node.marks,
          ),
        });
      children = [];
    };
    node.forEach((child, offset, index) => {
      for (const unit of split(child, pos + 1 + offset)) {
        if (unit.lifted) {
          flush();
          result.push(unit);
          afterLift = true;
        } else if (unit.promoted) {
          if (unit.node.type === node.type) {
            if (!children.length) firstIndex = index;
            unit.node.forEach((item) => children.push(item));
          } else {
            flush();
            result.push({ node: unit.node });
          }
        } else {
          if (!children.length) firstIndex = index;
          children.push(unit.node);
        }
      }
    });
    flush();
    return result;
  }
  const units = [];
  state.doc.forEach((node, pos) => units.push(...split(node, pos)));
  const positions = new Map();
  let offset = 0;
  for (const unit of units) {
    if (unit.lifted)
      positions.set(unit.pos, { pos: offset, size: unit.node.content.size });
    offset += unit.node.nodeSize;
  }
  const doc = state.doc.copy(
    Fragment.fromArray(units.map((unit) => unit.node)),
  );
  doc.check();
  const fallback = [...positions.values()];
  const locate = (resolved, end) => {
    if (resolved.parent.isTextblock) {
      const next = positions.get(resolved.before());
      if (next)
        return next.pos + 1 + Math.min(resolved.parentOffset, next.size);
    }
    const next = end ? fallback.at(-1) : fallback[0];
    return next.pos + 1 + (end ? next.size : 0);
  };
  return {
    doc,
    anchor: locate(state.selection.$anchor, false),
    head: locate(state.selection.$head, true),
  };
}

// The schema is the boundary, not a DOM sanitizer. External paste and drops use
// text/plain only; imported HTML, images and their resource URLs never reach DOM.
export function summaryEditorExtensions(onInvalid = () => {}) {
  return [
    Document,
    Paragraph,
    Text,
    Bold,
    Heading.configure({ levels: [1, 2, 3] }),
    BulletList,
    OrderedList,
    ListItem.extend({ content: 'block+' }),
    HardBreak,
    UndoRedo,
    Extension.create({
      name: 'summaryBoundary',
      addCommands() {
        return {
          setSummaryParagraph:
            () =>
            ({ state, tr, dispatch }) => {
              try {
                const next = summaryParagraphDocument(state);
                if (!next) return false;
                if (next.doc.eq(state.doc)) return true;
                const document = editorToSummaryDocument(next.doc.toJSON());
                if (summaryCodec.serializeSummaryEditV2(document) === null) {
                  if (dispatch) onInvalid();
                  return false;
                }
                if (dispatch) {
                  closeHistory(tr);
                  tr.replaceWith(0, tr.doc.content.size, next.doc.content);
                  tr.setSelection(
                    TextSelection.create(tr.doc, next.anchor, next.head),
                  );
                }
                return true;
              } catch {
                if (dispatch) onInvalid();
                return false;
              }
            },
        };
      },
      addProseMirrorPlugins() {
        return [
          new Plugin({
            filterTransaction(transaction) {
              if (!transaction.docChanged) return true;
              try {
                editorToSummaryDocument(transaction.doc.toJSON());
                return true;
              } catch {
                onInvalid();
                return false;
              }
            },
            props: {
              handlePaste(view, event) {
                const text = event.clipboardData?.getData('text/plain');
                if (typeof text !== 'string') return true;
                event.preventDefault();
                view.dispatch(view.state.tr.insertText(text));
                return true;
              },
              handleDrop(_view, event) {
                event.preventDefault();
                return true;
              },
            },
          }),
        ];
      },
    }),
  ];
}
