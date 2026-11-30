import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { markdownToBlocks } from '../../src/domain/markdown/markdown-parse.ts';
import { blocksToMarkdown } from '../../src/domain/markdown/markdown-render.ts';

function roundTrip(markdown: string): string
{
    return blocksToMarkdown(markdownToBlocks(markdown));
}

describe('markdown round trip', () =>
{
    const cases: [string, string][] = [
        ['headings', '# One\n\n## Two\n\n###### Six\n'],
        ['paragraph with formatting', 'Plain **bold** *italic* ~~gone~~ `code` [link](https://example.com)\n'],
        ['bullet list with nesting', '- a\n- b\n  - b1\n  - b2\n- c\n'],
        ['numbered list', '1. first\n2. second\n'],
        ['todo list', '- [ ] open\n- [x] done\n'],
        ['quote', '> quoted text\n'],
        ['code block', '```ts\nconst a = 1;\n```\n'],
        ['divider', 'above\n\n---\n\nbelow\n'],
        ['table', '| A | B |\n| --- | --- |\n| 1 | 2 |\n'],
        ['doc link', 'See [Roadmap](affine://abcDEF123)\n'],
    ];

    for (const [name, markdown] of cases)
    {
        it(`keeps ${name}`, () =>
        {
            assert.equal(roundTrip(markdown), markdown);
        });
    }

    it('reads bold and italic as attributes, not as stars in the text', () =>
    {
        const [block] = markdownToBlocks('**Bold** and *it*');
        assert.deepEqual(block, {
            kind: 'paragraph',
            type: 'text',
            text: [
                { text: 'Bold', attributes: { bold: true } },
                { text: ' and ' },
                { text: 'it', attributes: { italic: true } },
            ],
        });
    });

    it('turns an affine:// link into a doc mention', () =>
    {
        const [block] = markdownToBlocks('[Plan](affine://doc123)');
        assert.deepEqual(block, {
            kind: 'paragraph',
            type: 'text',
            text: [{ text: 'Plan', attributes: { reference: { type: 'LinkedPage', pageId: 'doc123' } } }],
        });
    });

    it('escapes Markdown characters typed as plain text', () =>
    {
        assert.equal(blocksToMarkdown([{ kind: 'paragraph', type: 'text', text: [{ text: 'a*b_c' }] }]), 'a\\*b\\_c\n');
        assert.equal(roundTrip('a\\*b\\_c\n'), 'a\\*b\\_c\n');
    });
});

describe('keep markers', () =>
{
    it('reads a block marker as keep', () =>
    {
        assert.deepEqual(markdownToBlocks('<!-- affine:block img123 affine:image -->'), [{ kind: 'keep', id: 'img123' }]);
    });

    it('collapses a whole board section into one keep, so its table is not written as text', () =>
    {
        const markdown = [
            'Before',
            '',
            '<!-- board:BOARD1 title="Sprint" lanes="Status" change cards with the board tools -->',
            '**Sprint**',
            '',
            '| Card | Status | id |',
            '| --- | --- | --- |',
            '| Write docs | Task | r1 |',
            '<!-- /board -->',
            '',
            'After',
        ].join('\n');

        assert.deepEqual(markdownToBlocks(markdown).map((block) => block.kind === 'keep' ? `keep:${block.id}` : block.kind),
            ['paragraph', 'keep:BOARD1', 'paragraph']);
    });
});
