import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as Y from 'yjs';
import { markdownToBlocks } from '../../src/domain/markdown/markdown-parse.ts';
import { blocksToMarkdown } from '../../src/domain/markdown/markdown-render.ts';
import { createPage, orderKeys, readPage, writePage } from '../../src/infrastructure/affine/page-doc.ts';
import { pageWithBoard } from '../setup/board-fixture.ts';

function markdownOf(doc: Y.Doc): string
{
    return blocksToMarkdown(readPage(doc, 'doc1').blocks);
}

describe('page doc', () =>
{
    it('creates a page the editor can open: page, surface and note', () =>
    {
        const doc = new Y.Doc();
        createPage(doc, 'Hello', markdownToBlocks('First line'));
        const flavours = [...(doc.getMap('blocks') as Y.Map<Y.Map<unknown>>).values()].map((block) => block.get('sys:flavour'));

        assert.deepEqual(flavours.sort(), ['affine:note', 'affine:page', 'affine:paragraph', 'affine:surface']);
        assert.equal(readPage(doc, 'doc1').title, 'Hello');
        assert.equal(markdownOf(doc), 'First line\n');
    });

    it('writes Markdown and reads the same Markdown back', () =>
    {
        const doc = new Y.Doc();
        const markdown = '# Plan\n\n- [ ] one\n- [x] two\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n```sh\nnpm test\n```\n';
        createPage(doc, 'Plan', markdownToBlocks(markdown));
        assert.equal(markdownOf(doc), markdown);
    });

    it('append adds after the existing text', () =>
    {
        const doc = new Y.Doc();
        createPage(doc, 'Log', markdownToBlocks('first'));
        writePage(doc, markdownToBlocks('second'), 'append');
        assert.equal(markdownOf(doc), 'first\n\nsecond\n');
    });

    it('replace keeps a board when its section is written back, and in the new place', () =>
    {
        const { doc, board } = pageWithBoard('Tasks', markdownToBlocks('Intro'));
        const read = markdownOf(doc);
        assert.match(read, new RegExp(`<!-- board:${board.blockId} `));

        const boardSection = read.slice(read.indexOf('<!-- board:'), read.indexOf('<!-- /board -->') + '<!-- /board -->'.length);
        const result = writePage(doc, markdownToBlocks(`New intro\n\n${boardSection}\n\nOutro`), 'replace');

        assert.equal(result.kept, 1);
        const kinds = readPage(doc, 'doc1').blocks.map((block) => block.kind);
        assert.deepEqual(kinds, ['paragraph', 'database', 'paragraph']);
        assert.ok(doc.getMap('blocks').has(board.cardIds[0]!), 'card rows stay with the kept board');
    });

    it('replace without the board marker removes the board and its cards', () =>
    {
        const { doc, board } = pageWithBoard('Tasks');
        writePage(doc, markdownToBlocks('Only text now'), 'replace');

        assert.equal(markdownOf(doc), 'Only text now\n');
        assert.equal(doc.getMap('blocks').has(board.blockId), false);
        assert.equal(doc.getMap('blocks').has(board.cardIds[0]!), false);
    });

    it('makes table order keys that sort in row order', () =>
    {
        const keys = orderKeys(100);
        assert.deepEqual([...keys].sort(), keys);
        assert.equal(new Set(keys).size, 100);
        assert.ok(keys.every((key) => /^(a.|b..)$/.test(key)));
    });
});
