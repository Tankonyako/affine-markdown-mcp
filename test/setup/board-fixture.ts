import * as Y from 'yjs';
import { createPage } from '../../src/infrastructure/affine/page-doc.ts';
import { newBlockId, toYjs } from '../../src/infrastructure/affine/yjs-values.ts';

/*
 * Builds a page with a Kanban board shaped like one made in the AFFiNE editor (0.27.4):
 * Status lanes Task / In Progress / Complete and an Author select, same keys and Yjs types
 */
export interface BoardFixture
{
    blockId: string;
    statusColumnId: string;
    authorColumnId: string;
    taskOptionId: string;
    cardIds: string[];
}

export function addBoardToPage(doc: Y.Doc, title: string, cards: { title: string; status: string }[]): BoardFixture
{
    const blocks = doc.getMap('blocks') as Y.Map<Y.Map<unknown>>;
    const note = [...blocks.values()].find((block) => block.get('sys:flavour') === 'affine:note')!;
    const blockId = newBlockId();
    const statusColumnId = newBlockId();
    const authorColumnId = newBlockId();
    const options = [
        { id: 'opt-task', value: 'Task', color: 'var(--affine-v2-chip-label-grey)' },
        { id: 'opt-progress', value: 'In Progress', color: 'var(--affine-v2-chip-label-yellow)' },
        { id: 'opt-complete', value: 'Complete', color: 'var(--affine-v2-chip-label-green)' },
    ];

    const block = new Y.Map<unknown>();
    const titleText = new Y.Text();
    titleText.insert(0, title);
    block.set('sys:id', blockId);
    block.set('sys:flavour', 'affine:database');
    block.set('sys:version', 3);
    block.set('sys:children', new Y.Array<string>());
    block.set('prop:title', titleText);
    block.set('prop:columns', toYjs([
        { id: statusColumnId, name: 'Status', type: 'select', data: { options } },
        { id: authorColumnId, name: 'Author', type: 'select', data: { options: [] } },
    ]));
    block.set('prop:views', toYjs([{
        id: newBlockId(),
        name: 'Board',
        mode: 'kanban',
        columns: [{ id: 'title' }, { id: authorColumnId }, { id: statusColumnId, hide: true }],
        filter: { type: 'group', op: 'and', conditions: [] },
        groupBy: { type: 'groupBy', columnId: statusColumnId, name: 'select', hideEmpty: false },
        header: { titleColumn: 'title' },
        groupProperties: [{ key: 'Ungroups', hide: true, manuallyCardSort: [] }],
    }]));
    block.set('prop:cells', new Y.Map());
    blocks.set(blockId, block);
    (note.get('sys:children') as Y.Array<string>).insert(0, [blockId]);

    const cardIds = cards.map((card) =>
    {
        const rowId = newBlockId();
        const row = new Y.Map<unknown>();
        const text = new Y.Text();
        text.insert(0, card.title);
        row.set('sys:id', rowId);
        row.set('sys:flavour', 'affine:paragraph');
        row.set('sys:version', 1);
        row.set('sys:children', new Y.Array<string>());
        row.set('prop:type', 'text');
        row.set('prop:text', text);
        blocks.set(rowId, row);
        (block.get('sys:children') as Y.Array<string>).push([rowId]);

        const optionId = options.find((option) => option.value === card.status)!.id;
        const rowCells = new Y.Map<unknown>();
        const cell = new Y.Map<unknown>();
        cell.set('columnId', statusColumnId);
        cell.set('value', optionId);
        rowCells.set(statusColumnId, cell);
        (block.get('prop:cells') as Y.Map<unknown>).set(rowId, rowCells);
        return rowId;
    });

    return { blockId, statusColumnId, authorColumnId, taskOptionId: 'opt-task', cardIds };
}

export function pageWithBoard(title: string, markdownBlocks: Parameters<typeof createPage>[2] = []): { doc: Y.Doc; board: BoardFixture }
{
    const doc = new Y.Doc();
    createPage(doc, title, markdownBlocks);
    const board = addBoardToPage(doc, 'Sprint', [
        { title: 'Write docs', status: 'Task' },
        { title: 'Fix login', status: 'In Progress' },
    ]);
    return { doc, board };
}
