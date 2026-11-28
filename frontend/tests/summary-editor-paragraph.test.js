import { describe, it, expect, vi } from 'vitest';
import { Editor } from '@tiptap/core';
import { history } from '@tiptap/pm/history';
import {
  summaryEditorExtensions,
  summarySelectionInList,
} from '../src/lib/summary-editor-extensions';
import {
  summaryToEditorDocument,
  editorToSummaryDocument,
} from '../src/lib/summary-editor-adapter';
import codec from '../../scripts/ai-summary-document.cjs';

const paragraph = (text) => ({
  type: 'paragraph',
  runs: [{ type: 'text', text }],
});
const list = (items, ordered, start) => ({
  type: 'list',
  ordered,
  start: ordered ? start : 1,
  items: items.map((blocks) => ({ blocks })),
});
const document = (blocks) => ({ version: 'summary-document-v1', blocks });
function fixture(depth, ordered, targetIndex) {
  const items = [
    [paragraph('First')],
    [paragraph('Middle')],
    [paragraph('Last')],
  ];
  items[targetIndex] = [
    paragraph('Target'),
    paragraph('Continuation'),
    ...(depth < 3 ? [list([[paragraph('Descendant')]], !ordered, 9)] : []),
  ];
  let value = list(items, ordered, 9);
  for (let level = 1; level < depth; level++)
    value = list(
      [
        [paragraph(`Before ${level}`)],
        [paragraph(`Parent ${level}`), value],
        [paragraph(`After ${level}`)],
      ],
      level % 2 ? !ordered : ordered,
      0,
    );
  return document([
    paragraph('Outside before'),
    value,
    paragraph('Outside after'),
  ]);
}
function rows(doc) {
  const result = [];
  const walk = (blocks, depth = 0, ordinal = null, context = []) => {
    for (const block of blocks) {
      if (block.type === 'list')
        block.items.forEach((item, index) => {
          const itemOrdinal = block.ordered ? block.start + index : null;
          walk(item.blocks, depth + 1, itemOrdinal, [
            ...context,
            { ordered: block.ordered, ordinal: itemOrdinal },
          ]);
        });
      else
        result.push({
          text: block.runs.map((run) => run.text).join(''),
          depth,
          ordinal,
          context,
        });
    }
  };
  walk(doc.blocks);
  return result;
}
function emptyMarkers(doc) {
  let count = 0;
  const walk = (blocks) =>
    blocks.forEach((block) => {
      if (block.type !== 'list') return;
      block.items.forEach((item) => {
        if (item.blocks.every((child) => child.type === 'list')) count++;
        walk(item.blocks);
      });
    });
  walk(doc.blocks);
  return count;
}
describe('selected paragraph conversion without ancestor clearNodes', () => {
  for (const ordered of [false, true])
    for (const depth of [2, 3])
      for (const index of [0, 1, 2]) {
        // Descendant nodes must remain inside the existing maximum depth of three.
        it(`preserves text and preceding branches, promoting continuation for ${ordered ? 'OL' : 'UL'} depth ${depth}, item ${index}`, () => {
          const input = fixture(depth, ordered, index);
          const invalid = vi.fn();
          const editor = new Editor({
            element: null,
            extensions: summaryEditorExtensions(invalid),
            content: summaryToEditorDocument(input),
          });
          // element:null has no mounted view plugins; install the real PM history.
          editor.registerPlugin(history());
          const before = editor.getJSON();
          let pos;
          editor.state.doc.descendants((node, offset) => {
            if (node.isTextblock && node.textContent === 'Target')
              pos = offset + 1;
          });
          editor.commands.setTextSelection({ from: pos + 1, to: pos + 4 });
          const selected = editor.state.doc.textBetween(
            editor.state.selection.from,
            editor.state.selection.to,
          );
          expect(summarySelectionInList(editor.state)).toBe(true);
          expect(editor.commands.setSummaryParagraph()).toBe(true);
          const result = editorToSummaryDocument(editor.getJSON());
          expect(rows(result).map((row) => row.text)).toEqual(
            rows(input).map((row) => row.text),
          );
          const target = rows(input).findIndex((row) => row.text === 'Target');
          expect(rows(result).slice(0, target)).toEqual(
            rows(input).slice(0, target),
          );
          expect(emptyMarkers(result)).toBe(0);
          expect(rows(result).find((row) => row.text === 'Target').depth).toBe(
            0,
          );
          expect(summarySelectionInList(editor.state)).toBe(false);
          expect(
            editor.state.doc.textBetween(
              editor.state.selection.from,
              editor.state.selection.to,
            ),
          ).toBe(selected);
          const source = codec.serializeSummaryEditV2(result);
          expect(source).not.toBeNull();
          expect(
            codec.normalizeSummaryDocument(codec.parseSummaryEditV2(source)),
          ).toEqual(codec.normalizeSummaryDocument(result));
          expect(invalid).not.toHaveBeenCalled();
          expect(editor.commands.undo()).toBe(true);
          expect(editor.getJSON()).toEqual(before);
          editor.destroy();
        });
      }
  const promotionCases = [
    {
      name: 'bullet middle removes the empty parent marker and joins continuation',
      before: document([
        list(
          [
            [
              paragraph('Parent'),
              list(
                [
                  [paragraph('Before')],
                  [paragraph('Target')],
                  [paragraph('After')],
                ],
                false,
                1,
              ),
            ],
            [paragraph('Sibling')],
          ],
          false,
          1,
        ),
      ]),
      after: document([
        list(
          [[paragraph('Parent'), list([[paragraph('Before')]], false, 1)]],
          false,
          1,
        ),
        paragraph('Target'),
        list([[paragraph('After')], [paragraph('Sibling')]], false, 1),
      ]),
    },
    {
      name: 'matching ordered continuation uses parent zero numbering instead of child nine',
      before: document([
        list(
          [
            [
              paragraph('Parent'),
              list(
                [
                  [paragraph('Before')],
                  [paragraph('Target')],
                  [paragraph('After')],
                ],
                true,
                9,
              ),
            ],
            [paragraph('Sibling')],
          ],
          true,
          0,
        ),
      ]),
      after: document([
        list(
          [[paragraph('Parent'), list([[paragraph('Before')]], true, 9)]],
          true,
          0,
        ),
        paragraph('Target'),
        list([[paragraph('After')], [paragraph('Sibling')]], true, 0),
      ]),
    },
    {
      name: 'mixed continuation keeps its type and the following ordered start',
      before: document([
        list(
          [
            [
              paragraph('Parent'),
              list(
                [
                  [paragraph('Before branch')],
                  [
                    paragraph('Branch'),
                    list(
                      [[paragraph('Previous')], [paragraph('Target')]],
                      true,
                      0,
                    ),
                  ],
                  [paragraph('After branch')],
                ],
                false,
                1,
              ),
            ],
            [paragraph('Root sibling')],
          ],
          true,
          9,
        ),
      ]),
      after: document([
        list(
          [
            [
              paragraph('Parent'),
              list(
                [
                  [paragraph('Before branch')],
                  [
                    paragraph('Branch'),
                    list([[paragraph('Previous')]], true, 0),
                  ],
                ],
                false,
                1,
              ),
            ],
          ],
          true,
          9,
        ),
        paragraph('Target'),
        list([[paragraph('After branch')]], false, 1),
        list([[paragraph('Root sibling')]], true, 10),
      ]),
    },
    {
      name: 'nonempty continuation keeps descendants and renumbers new peer items in the parent list',
      before: document([
        list(
          [
            [
              paragraph('Parent'),
              list(
                [
                  [paragraph('Before')],
                  [
                    paragraph('Target'),
                    paragraph('Continuation'),
                    list([[paragraph('Child')]], false, 1),
                  ],
                  [paragraph('After')],
                ],
                true,
                9,
              ),
            ],
            [paragraph('Sibling')],
          ],
          true,
          0,
        ),
      ]),
      after: document([
        list(
          [[paragraph('Parent'), list([[paragraph('Before')]], true, 9)]],
          true,
          0,
        ),
        paragraph('Target'),
        list(
          [
            [paragraph('Continuation'), list([[paragraph('Child')]], false, 1)],
            [paragraph('After')],
            [paragraph('Sibling')],
          ],
          true,
          0,
        ),
      ]),
    },
  ];
  for (const sample of promotionCases)
    it(sample.name, () => {
      const invalid = vi.fn();
      const editor = new Editor({
        element: null,
        extensions: summaryEditorExtensions(invalid),
        content: summaryToEditorDocument(sample.before),
      });
      editor.registerPlugin(history());
      let pos;
      editor.state.doc.descendants((node, offset) => {
        if (node.isTextblock && node.textContent === 'Target') pos = offset + 1;
      });
      editor.commands.setTextSelection(pos);
      const original = editor.getJSON();
      expect(editor.commands.setSummaryParagraph()).toBe(true);
      const result = editorToSummaryDocument(editor.getJSON());
      expect(result).toEqual(sample.after);
      expect(emptyMarkers(result)).toBe(0);
      expect(codec.serializeSummaryEditV2(result)).not.toBeNull();
      expect(invalid).not.toHaveBeenCalled();
      expect(editor.commands.undo()).toBe(true);
      expect(editor.getJSON()).toEqual(original);
      editor.destroy();
    });
  it('restores selection by structural position when identical paragraphs exist at several paths', () => {
    const input = document([
      paragraph('Repeat'),
      list(
        [
          [
            paragraph('Parent'),
            list([[paragraph('Repeat')], [paragraph('Repeat')]], false, 1),
          ],
        ],
        false,
        1,
      ),
    ]);
    const editor = new Editor({
      element: null,
      extensions: summaryEditorExtensions(),
      content: summaryToEditorDocument(input),
    });
    const positions = [];
    editor.state.doc.descendants((node, pos) => {
      if (node.isTextblock && node.textContent === 'Repeat')
        positions.push(pos + 1);
    });
    editor.commands.setTextSelection(positions[2] + 2);
    expect(editor.commands.setSummaryParagraph()).toBe(true);
    expect(
      rows(editorToSummaryDocument(editor.getJSON())).map((row) => row.depth),
    ).toEqual([0, 1, 2, 0]);
    expect(editor.state.selection.$from.depth).toBe(1);
    expect(editor.state.selection.$from.parentOffset).toBe(2);
    editor.destroy();
  });
  it('rejects an unrepresentable result before mutating the document or undo history', () => {
    const invalid = vi.fn();
    const input = document([
      list([[paragraph('One')]], false, 1),
      list([[paragraph('Two')]], false, 1),
      { type: 'heading', level: 2, runs: [{ type: 'text', text: 'Target' }] },
    ]);
    const editor = new Editor({
      element: null,
      extensions: summaryEditorExtensions(invalid),
      content: summaryToEditorDocument(input),
    });
    let pos;
    editor.state.doc.descendants((node, offset) => {
      if (node.isTextblock && node.textContent === 'Target') pos = offset + 1;
    });
    editor.commands.setTextSelection(pos);
    const before = editor.getJSON();
    expect(editor.commands.setSummaryParagraph()).toBe(false);
    expect(editor.getJSON()).toEqual(before);
    expect(editor.can().undo()).toBe(false);
    expect(invalid).toHaveBeenCalledTimes(1);
    editor.destroy();
  });
});
