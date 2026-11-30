import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as Y from 'yjs';
import { markdownToBlocks } from '../../src/domain/markdown/markdown-parse.ts';
import { blocksToMarkdown } from '../../src/domain/markdown/markdown-render.ts';
import { addCard, blocksOf, boardBlockIds, linkCardToDoc, linkedDocOf, placeCard, readBoard } from '../../src/infrastructure/affine/board-doc.ts';
import { createBoard, deleteBoard, editBoard } from '../../src/infrastructure/affine/board-schema.ts';
import { createPage, readPage } from '../../src/infrastructure/affine/page-doc.ts';
import type { NewBoard } from '../../src/types/board.types.ts';
import { AffineToolError } from '../../src/types/result.types.ts';
import { pageWithBoard } from '../setup/board-fixture.ts';

const SPEC: NewBoard = {
    title: 'Roadmap',
    laneField: 'Status',
    lanes: [{ name: 'To do' }, { name: 'Doing', color: 'blue' }, { name: 'Done' }],
    fields: [
        { name: 'Owner', type: 'select', options: ['Ann'] },
        { name: 'Estimate', type: 'number' },
        { name: 'Notes', type: 'text' },
    ],
    tableView: true,
};

function newBoardDoc(): { doc: Y.Doc; blockId: string }
{
    const doc = new Y.Doc();
    createPage(doc, 'Plan', markdownToBlocks('Intro text'));
    return { doc, blockId: createBoard(doc, SPEC) };
}

function rawBlock(doc: Y.Doc, blockId: string): Record<string, unknown>
{
    return blocksOf(doc).get(blockId)!.toJSON();
}

function lanes(doc: Y.Doc, blockId: string): [string, string[]][]
{
    const board = readBoard(doc, 'd', blockId);
    const title = (id: string): string => board.cards.find((card) => card.id === id)!.title;
    return board.lanes.map((lane) => [lane.name, lane.cardIds.map(title)]);
}

describe('board schema', () =>
{
    it('creates a board the way the AFFiNE editor stores one, after the doc text', () =>
    {
        const { doc, blockId } = newBoardDoc();
        const raw = rawBlock(doc, blockId) as {
            'sys:version': number;
            'prop:columns': { name: string; type: string; data: unknown }[];
            'prop:views': { mode: string; columns: { id: string; hide?: boolean }[]; groupBy?: unknown; groupProperties?: { key: string }[] }[];
        };
        const [kanban, table] = raw['prop:views'];
        const status = raw['prop:columns'][0]!;

        assert.equal(raw['sys:version'], 3);
        assert.deepEqual(raw['prop:columns'].map((column) => [column.name, column.type]),
            [['Status', 'select'], ['Owner', 'select'], ['Estimate', 'number'], ['Notes', 'rich-text']]);
        assert.deepEqual(raw['prop:columns'][2]!.data, { decimal: 0, format: 'number' });
        assert.equal(kanban!.mode, 'kanban');
        assert.deepEqual(kanban!.columns.at(-1), { id: (status as unknown as { id: string }).id, hide: true }, 'lane field is hidden on cards');
        assert.deepEqual(kanban!.groupBy, { type: 'groupBy', columnId: (status as unknown as { id: string }).id, name: 'select', hideEmpty: false });
        assert.equal(kanban!.groupProperties!.at(-1)!.key, 'Ungroups');
        assert.equal(table!.mode, 'table');
        assert.equal(table!.columns.length, 5, 'title and four fields');

        assert.deepEqual(boardBlockIds(doc), [blockId]);
        assert.match(blocksToMarkdown(readPage(doc, 'd').blocks), /^Intro text\n\n<!-- board:/);
        assert.deepEqual(lanes(doc, blockId), [['To do', []], ['Doing', []], ['Done', []]]);
        assert.equal(readBoard(doc, 'd', blockId).columns.find((column) => column.name === 'Status')!.options![1]!.color,
            'var(--affine-v2-chip-label-blue)');
    });

    it('adds, renames and deletes fields on the board and its views', () =>
    {
        const { doc, blockId } = newBoardDoc();
        const card = addCard(doc, blockId, 'Ship', { Estimate: 3, Notes: 'soon' });

        editBoard(doc, blockId, {
            addFields: [{ name: 'Due', type: 'date' }],
            renameFields: { Estimate: 'Points' },
            deleteFields: ['notes'],
        });
        const board = readBoard(doc, 'd', blockId);
        const raw = rawBlock(doc, blockId) as { 'prop:views': { columns: { id: string }[] }[] };
        const due = board.columns.find((column) => column.name === 'Due')!;

        assert.deepEqual(board.columns.map((column) => column.name), ['Title', 'Status', 'Owner', 'Points', 'Due']);
        assert.deepEqual(board.cards.find((candidate) => candidate.id === card)!.fields,
            { Status: null, Owner: null, Points: 3, Due: null });
        assert.ok(raw['prop:views'].every((view) => view.columns.some((column) => column.id === due.id)), 'new field shows in every view');
    });

    it('refuses to delete the field that holds the lanes, or a second field with the same name', () =>
    {
        const { doc, blockId } = newBoardDoc();

        assert.throws(() => editBoard(doc, blockId, { deleteFields: ['Status'] }),
            (error: unknown) => error instanceof AffineToolError && error.errorCode === 'lane_field');
        assert.throws(() => editBoard(doc, blockId, { addFields: [{ name: 'owner', type: 'text' }] }),
            (error: unknown) => error instanceof AffineToolError && error.errorCode === 'field_exists');
    });

    it('adds, renames, reorders and recolors lanes, new lanes land before the no-value lane', () =>
    {
        const { doc, blockId } = newBoardDoc();
        const card = addCard(doc, blockId, 'Ship', { Status: 'Doing' });

        editBoard(doc, blockId, {
            addLanes: [{ name: 'Review' }],
            renameLanes: { Doing: 'In progress' },
            laneColors: { Done: 'green' },
            laneOrder: ['Review', 'To do'],
        });
        const board = readBoard(doc, 'd', blockId);
        const raw = rawBlock(doc, blockId) as { 'prop:views': { mode: string; groupProperties?: { key: string }[] }[] };

        assert.deepEqual(lanes(doc, blockId), [['Review', []], ['To do', []], ['In progress', ['Ship']], ['Done', []]]);
        assert.equal(board.cards.find((candidate) => candidate.id === card)!.fields.Status, 'In progress', 'renamed lane keeps its cards');
        assert.equal(raw['prop:views'][0]!.groupProperties!.at(-1)!.key, 'Ungroups');
        assert.equal(board.columns.find((column) => column.name === 'Status')!.options!.find((option) => option.value === 'Done')!.color,
            'var(--affine-v2-chip-label-green)');
    });

    it('deletes a lane only when its cards have somewhere to go', () =>
    {
        const { doc, blockId } = newBoardDoc();
        addCard(doc, blockId, 'Ship', { Status: 'Doing' });

        assert.throws(() => editBoard(doc, blockId, { deleteLanes: [{ lane: 'Doing' }] }),
            (error: unknown) => error instanceof AffineToolError && error.errorCode === 'lane_not_empty');

        editBoard(doc, blockId, { deleteLanes: [{ lane: 'Doing', moveTo: 'Done' }, { lane: 'To do' }] });
        assert.deepEqual(lanes(doc, blockId), [['Done', ['Ship']]]);
    });

    it('adds a table view and a second Kanban view grouped by another select', () =>
    {
        const { doc, blockId } = newBoardDoc();
        editBoard(doc, blockId, { addView: { mode: 'kanban', name: 'By owner', groupBy: 'Owner' } });
        const views = readBoard(doc, 'd', blockId).views;

        assert.deepEqual(views.map((view) => [view.name, view.mode, view.groupByField]),
            [['Board', 'kanban', 'Status'], ['Table', 'table', undefined], ['By owner', 'kanban', 'Owner']]);
        assert.throws(() => editBoard(doc, blockId, { addView: { mode: 'kanban', groupBy: 'Estimate' } }),
            (error: unknown) => error instanceof AffineToolError && error.errorCode === 'no_lane_field');
    });

    it('works on a board made in the editor (fixture) and renames it', () =>
    {
        const { doc, board } = pageWithBoard('Tasks');
        editBoard(doc, board.blockId, { title: 'Sprint 2', addLanes: [{ name: 'Blocked' }], laneOrder: ['Blocked'] });

        assert.equal(readBoard(doc, 'd', board.blockId).title, 'Sprint 2');
        assert.deepEqual(lanes(doc, board.blockId),
            [['Blocked', []], ['Task', ['Write docs']], ['In Progress', ['Fix login']], ['Complete', []]]);
    });

    it('deletes a board with its cards', () =>
    {
        const { doc, blockId } = newBoardDoc();
        addCard(doc, blockId, 'Ship', {});
        const before = blocksOf(doc).size;

        assert.equal(deleteBoard(doc, blockId), 1);
        assert.equal(blocksOf(doc).size, before - 2, 'board and card are gone');
        assert.deepEqual(boardBlockIds(doc), []);
        assert.equal(blocksToMarkdown(readPage(doc, 'd').blocks).trim(), 'Intro text');
    });
});

describe('cards in lanes', () =>
{
    it('puts a card at the top, the bottom, before or after another card', () =>
    {
        const { doc, blockId } = newBoardDoc();
        const [a, b, c] = ['A', 'B', 'C'].map((title) => addCard(doc, blockId, title, { Status: 'To do' }));

        placeCard(doc, blockId, c!, 'top');
        assert.deepEqual(lanes(doc, blockId)[0], ['To do', ['C', 'A', 'B']]);
        placeCard(doc, blockId, c!, { after: a! });
        assert.deepEqual(lanes(doc, blockId)[0], ['To do', ['A', 'C', 'B']]);
        placeCard(doc, blockId, b!, { before: a! });
        assert.deepEqual(lanes(doc, blockId)[0], ['To do', ['B', 'A', 'C']]);
        placeCard(doc, blockId, b!, 'bottom');
        assert.deepEqual(lanes(doc, blockId)[0], ['To do', ['A', 'C', 'B']]);
        assert.deepEqual(lanes(doc, blockId).map(([name]) => name), ['To do', 'Doing', 'Done'], 'card order keeps the lane order');
    });

    it('refuses before / after a card of another lane', () =>
    {
        const { doc, blockId } = newBoardDoc();
        const a = addCard(doc, blockId, 'A', { Status: 'To do' });
        const b = addCard(doc, blockId, 'B', { Status: 'Done' });

        assert.throws(() => placeCard(doc, blockId, a, { before: b }),
            (error: unknown) => error instanceof AffineToolError && error.errorCode === 'card_not_in_lane');
    });

    it('places next to a card even when a second Kanban view puts the two cards in different lanes', () =>
    {
        // Found by the integration test: a "By owner" view made before / after fail although the Status lanes matched
        const { doc, blockId } = newBoardDoc();
        editBoard(doc, blockId, { addView: { mode: 'kanban', name: 'By owner', groupBy: 'Owner' } });
        const a = addCard(doc, blockId, 'A', { Status: 'To do', Owner: 'Ann' });
        const b = addCard(doc, blockId, 'B', { Status: 'To do' });

        placeCard(doc, blockId, b, { before: a });
        assert.deepEqual(lanes(doc, blockId)[0], ['To do', ['B', 'A']]);
    });

    it('links a card to its own doc the way the editor does, the title is then only that link', () =>
    {
        // AFFiNE shows a card's body from a linked doc, not from child blocks of the row (seen in the UI check)
        const { doc, blockId } = newBoardDoc();
        const card = addCard(doc, blockId, 'Ship', {});
        linkCardToDoc(doc, blockId, card, 'DocOfShip');
        const row = blocksOf(doc).get(card)!.get('prop:text') as Y.Text;

        assert.deepEqual(row.toDelta(), [{ insert: ' ', attributes: { reference: { type: 'LinkedPage', pageId: 'DocOfShip' } } }]);
        assert.equal(readBoard(doc, 'd', blockId).cards[0]!.linkedDocId, 'DocOfShip');
        assert.equal(readBoard(doc, 'd', blockId).cards[0]!.title, '', 'the title comes from the doc meta in the use case');
    });

    it('treats a title with a doc link and other text as a plain title, like AFFiNE', () =>
    {
        const text = new Y.Doc().getText('t');
        text.insert(0, 'See ');
        text.insert(4, ' ', { reference: { type: 'LinkedPage', pageId: 'X' } });

        assert.equal(linkedDocOf(text), undefined);
    });
});
