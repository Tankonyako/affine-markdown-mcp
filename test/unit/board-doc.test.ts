import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { boardToMarkdown } from '../../src/domain/board/board-render.ts';
import { addCard, boardBlockIds, deleteCard, readBoard, updateCard } from '../../src/infrastructure/affine/board-doc.ts';
import { AffineToolError } from '../../src/types/result.types.ts';
import { pageWithBoard } from '../setup/board-fixture.ts';

describe('board doc', () =>
{
    it('reads cards with lane values by option text', () =>
    {
        const { doc, board } = pageWithBoard('Tasks');
        const read = readBoard(doc, 'doc1', board.blockId);

        assert.equal(read.title, 'Sprint');
        assert.equal(read.laneField, 'Status');
        assert.deepEqual(read.cards.map((card) => [card.title, card.fields.Status]), [
            ['Write docs', 'Task'],
            ['Fix login', 'In Progress'],
        ]);
        assert.deepEqual(boardBlockIds(doc), [board.blockId]);
    });

    it('adds a card with fields, matching option text in any case', () =>
    {
        const { doc, board } = pageWithBoard('Tasks');
        const id = addCard(doc, board.blockId, 'Ship it', { status: 'complete' });
        const card = readBoard(doc, 'doc1', board.blockId).cards.find((candidate) => candidate.id === id)!;

        assert.equal(card.title, 'Ship it');
        assert.equal(card.fields.Status, 'Complete');
    });

    it('adds a new select option when the value is new, so a new author just works', () =>
    {
        const { doc, board } = pageWithBoard('Tasks');
        updateCard(doc, board.blockId, board.cardIds[0]!, undefined, { Author: 'Yurii' });
        const read = readBoard(doc, 'doc1', board.blockId);

        assert.equal(read.cards[0]!.fields.Author, 'Yurii');
        assert.deepEqual(read.columns.find((column) => column.name === 'Author')!.options!.map((option) => option.value), ['Yurii']);
    });

    it('moves a card by changing its lane and renames it', () =>
    {
        const { doc, board } = pageWithBoard('Tasks');
        updateCard(doc, board.blockId, board.cardIds[0]!, 'Write better docs', { Status: 'In Progress' });
        const card = readBoard(doc, 'doc1', board.blockId).cards[0]!;

        assert.equal(card.title, 'Write better docs');
        assert.equal(card.fields.Status, 'In Progress');
    });

    it('clears a field with null', () =>
    {
        const { doc, board } = pageWithBoard('Tasks');
        updateCard(doc, board.blockId, board.cardIds[0]!, undefined, { Status: null });
        assert.equal(readBoard(doc, 'doc1', board.blockId).cards[0]!.fields.Status, null);
    });

    it('deletes a card with its cells and block', () =>
    {
        const { doc, board } = pageWithBoard('Tasks');
        deleteCard(doc, board.blockId, board.cardIds[0]!);

        assert.deepEqual(readBoard(doc, 'doc1', board.blockId).cards.map((card) => card.title), ['Fix login']);
        assert.equal(doc.getMap('blocks').has(board.cardIds[0]!), false);
    });

    it('rejects an unknown field and names the real ones', () =>
    {
        const { doc, board } = pageWithBoard('Tasks');
        assert.throws(() => updateCard(doc, board.blockId, board.cardIds[0]!, undefined, { Priority: 'High' }),
            (error: unknown) => error instanceof AffineToolError && error.errorCode === 'unknown_field'
                && /Status, Author/.test(error.hint ?? ''));
    });

    it('renders the board as a table between board markers', () =>
    {
        const { doc, board } = pageWithBoard('Tasks');
        const markdown = boardToMarkdown(readBoard(doc, 'doc1', board.blockId));

        assert.match(markdown, new RegExp(`^<!-- board:${board.blockId} title="Sprint" lanes="Status"`));
        assert.match(markdown, /\| Write docs \| Task \| {2}\| /);
        assert.match(markdown, /<!-- \/board -->$/);
    });
});
