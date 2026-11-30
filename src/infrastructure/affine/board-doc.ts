import * as Y from 'yjs';
import type { Board, BoardCard, BoardColumn, FieldValue, SelectOption } from '../../types/board.types.ts';
import { AffineToolError } from '../../types/result.types.ts';
import { fromYjs, newBlockId, plainText, replaceText, toYjs } from './yjs-values.ts';

/*
 * Board = AFFiNE database block. Rows are paragraph blocks listed in its sys:children,
 * fields live in prop:cells[rowId][columnId] = { columnId, value }, select values are option ids
 */

const DATABASE_FLAVOUR = 'affine:database';
const TITLE_COLUMN: BoardColumn = { id: 'title', name: 'Title', type: 'title' };
const OPTION_COLORS = ['blue', 'green', 'orange', 'purple', 'red', 'teal', 'yellow', 'grey']
    .map((name) => `var(--affine-v2-chip-label-${name})`);

interface RawColumn
{
    id: string;
    name: string;
    type: string;
    data?: { options?: SelectOption[] };
}

interface RawView
{
    id: string;
    name: string;
    mode: string;
    groupBy?: { columnId?: string };
}

type BlockMap = Y.Map<unknown>;

export function blocksOf(doc: Y.Doc): Y.Map<BlockMap>
{
    return doc.getMap('blocks') as Y.Map<BlockMap>;
}

export function boardBlockIds(doc: Y.Doc): string[]
{
    const ids: string[] = [];

    for (const [id, block] of blocksOf(doc))
    {
        if (block.get('sys:flavour') === DATABASE_FLAVOUR)
        {
            ids.push(id);
        }
    }

    return ids;
}

export function readBoard(doc: Y.Doc, docId: string, blockId: string): Board
{
    const block = databaseBlock(doc, blockId);
    const columns = rawColumns(block);
    const views = rawViews(block);
    const cells = block.get('prop:cells') as Y.Map<Y.Map<Y.Map<unknown>>> | undefined;
    const rowIds = (block.get('sys:children') as Y.Array<string> | undefined)?.toArray() ?? [];
    const blocks = blocksOf(doc);

    const cards: BoardCard[] = rowIds.map((rowId) =>
    {
        const rowCells = cells?.get(rowId);
        const fields: BoardCard['fields'] = {};

        for (const column of columns)
        {
            const cell = rowCells?.get(column.id);
            fields[column.name] = cell ? cellValue(column, cell.get('value')) : null;
        }

        return { id: rowId, title: plainText(blocks.get(rowId)?.get('prop:text')), fields };
    });

    return {
        docId,
        blockId,
        title: plainText(block.get('prop:title')),
        columns: [TITLE_COLUMN, ...columns.map(toBoardColumn)],
        views: views.map((view) => ({
            id: view.id,
            name: view.name,
            mode: view.mode,
            groupByField: columns.find((column) => column.id === view.groupBy?.columnId)?.name,
        })),
        laneField: laneFieldName(columns, views),
        cards,
    };
}

export function addCard(doc: Y.Doc, blockId: string, title: string, fields: Record<string, FieldValue>): string
{
    const block = databaseBlock(doc, blockId);
    const rowId = newBlockId();
    const row = new Y.Map<unknown>();
    const text = new Y.Text();
    text.insert(0, title);

    row.set('sys:id', rowId);
    row.set('sys:flavour', 'affine:paragraph');
    row.set('sys:version', 1);
    row.set('sys:children', new Y.Array<string>());
    row.set('prop:type', 'text');
    row.set('prop:text', text);
    row.set('prop:collapsed', false);
    blocksOf(doc).set(rowId, row);
    (block.get('sys:children') as Y.Array<string>).push([rowId]);
    setFields(block, rowId, fields);
    return rowId;
}

export function updateCard(doc: Y.Doc, blockId: string, cardId: string, title: string | undefined,
    fields: Record<string, FieldValue>): void
{
    const block = databaseBlock(doc, blockId);
    assertCard(block, cardId);

    if (title !== undefined)
    {
        const row = blocksOf(doc).get(cardId)!;
        const text = row.get('prop:text');

        if (text instanceof Y.Text)
        {
            replaceText(text, title);
        }
        else
        {
            const fresh = new Y.Text();
            fresh.insert(0, title);
            row.set('prop:text', fresh);
        }
    }

    setFields(block, cardId, fields);
}

export function deleteCard(doc: Y.Doc, blockId: string, cardId: string): void
{
    const block = databaseBlock(doc, blockId);
    const children = assertCard(block, cardId);
    children.delete(children.toArray().indexOf(cardId), 1);
    (block.get('prop:cells') as Y.Map<unknown> | undefined)?.delete(cardId);
    blocksOf(doc).delete(cardId);
}

export function laneFieldOf(doc: Y.Doc, blockId: string): string | undefined
{
    const block = databaseBlock(doc, blockId);
    return laneFieldName(rawColumns(block), rawViews(block));
}

function setFields(block: BlockMap, rowId: string, fields: Record<string, FieldValue>): void
{
    const entries = Object.entries(fields);

    if (entries.length === 0)
    {
        return;
    }

    const columnMaps = block.get('prop:columns') as Y.Array<Y.Map<unknown>>;
    const columns = rawColumns(block);
    const rowCells = rowCellsOf(block, rowId);

    for (const [name, value] of entries)
    {
        const index = columns.findIndex((column) => column.name.toLowerCase() === name.toLowerCase());

        if (index < 0)
        {
            throw new AffineToolError('unknown_field', `The board has no field "${name}"`,
                `Fields: ${columns.map((column) => column.name).join(', ')}`);
        }

        const column = columns[index]!;

        if (value === null || value === '' || (Array.isArray(value) && value.length === 0))
        {
            rowCells.delete(column.id);
            continue;
        }

        const cell = new Y.Map<unknown>();
        cell.set('columnId', column.id);
        cell.set('value', storedValue(column, value, columnMaps.get(index)));
        rowCells.set(column.id, cell);
    }
}

function rowCellsOf(block: BlockMap, rowId: string): Y.Map<unknown>
{
    let cells = block.get('prop:cells') as Y.Map<Y.Map<unknown>> | undefined;

    if (cells === undefined)
    {
        cells = new Y.Map();
        block.set('prop:cells', cells);
    }

    let rowCells = cells.get(rowId);

    if (rowCells === undefined)
    {
        rowCells = new Y.Map();
        cells.set(rowId, rowCells);
    }

    return rowCells;
}

function storedValue(column: RawColumn, value: Exclude<FieldValue, null>, columnMap: Y.Map<unknown>): unknown
{
    switch (column.type)
    {
        case 'select':
            return optionId(column, columnMap, String(Array.isArray(value) ? value[0] ?? '' : value));
        case 'multi-select':
        {
            const items = Array.isArray(value) ? value : String(value).split(',');
            return toYjs(items.map((item) => optionId(column, columnMap, String(item).trim())));
        }
        case 'number':
            return Number(value);
        case 'checkbox':
            return value === true || /^(true|yes|1|x|done)$/i.test(String(value));
        case 'date':
            return dateValue(column, value);
        case 'rich-text':
        {
            const text = new Y.Text();
            text.insert(0, String(value));
            return text;
        }
        default:
            return String(value);
    }
}

function dateValue(column: RawColumn, value: Exclude<FieldValue, null>): number
{
    const time = typeof value === 'number' ? value : Date.parse(String(value));

    if (Number.isNaN(time))
    {
        throw new AffineToolError('bad_value', `"${String(value)}" is not a date for field ${column.name}`, 'Use YYYY-MM-DD');
    }

    return time;
}

// Finds the option by its text, any case, or adds it so a new status or author just works
function optionId(column: RawColumn, columnMap: Y.Map<unknown> | undefined, text: string): string
{
    const options = column.data?.options ?? [];
    const found = options.find((option) => option.value.toLowerCase() === text.toLowerCase());

    if (found)
    {
        return found.id;
    }

    if (columnMap === undefined)
    {
        throw new AffineToolError('bad_board', `Field ${column.name} has no settings to add the option "${text}" to`);
    }

    let data = columnMap.get('data') as Y.Map<unknown> | undefined;

    if (data === undefined)
    {
        data = new Y.Map();
        columnMap.set('data', data);
    }

    let yOptions = data.get('options') as Y.Array<unknown> | undefined;

    if (yOptions === undefined)
    {
        yOptions = new Y.Array();
        data.set('options', yOptions);
    }

    const option: SelectOption = {
        id: newBlockId().toLowerCase(),
        value: text,
        color: OPTION_COLORS[options.length % OPTION_COLORS.length]!,
    };
    yOptions.push([toYjs(option)]);
    options.push(option);
    column.data = { ...column.data, options };
    return option.id;
}

function cellValue(column: RawColumn, raw: unknown): FieldValue
{
    const value = fromYjs(raw);
    const optionText = (id: unknown): string => column.data?.options?.find((option) => option.id === id)?.value ?? String(id);

    switch (column.type)
    {
        case 'select':
            return value === undefined || value === null ? null : optionText(value);
        case 'multi-select':
            return Array.isArray(value) ? value.map(optionText) : [];
        case 'date':
            return typeof value === 'number' ? new Date(value).toISOString().slice(0, 10) : null;
        case 'rich-text':
            return value === undefined || value === null ? null : String(value);
        default:
            return (value ?? null) as FieldValue;
    }
}

function databaseBlock(doc: Y.Doc, blockId: string): BlockMap
{
    const block = blocksOf(doc).get(blockId);

    if (block === undefined || block.get('sys:flavour') !== DATABASE_FLAVOUR)
    {
        throw new AffineToolError('board_not_found', `No board ${blockId} in this doc`, 'Use list_boards to get board ids');
    }

    return block;
}

function assertCard(block: BlockMap, cardId: string): Y.Array<string>
{
    const children = block.get('sys:children') as Y.Array<string>;

    if (!children.toArray().includes(cardId))
    {
        throw new AffineToolError('card_not_found', `No card ${cardId} on this board`, 'Use read_board to get card ids');
    }

    return children;
}

function rawColumns(block: BlockMap): RawColumn[]
{
    return (fromYjs(block.get('prop:columns')) as RawColumn[] | undefined) ?? [];
}

function rawViews(block: BlockMap): RawView[]
{
    return (fromYjs(block.get('prop:views')) as RawView[] | undefined) ?? [];
}

function laneFieldName(columns: RawColumn[], views: RawView[]): string | undefined
{
    const kanban = views.find((view) => view.mode === 'kanban');
    return columns.find((column) => column.id === kanban?.groupBy?.columnId)?.name;
}

function toBoardColumn(column: RawColumn): BoardColumn
{
    const out: BoardColumn = { id: column.id, name: column.name, type: column.type };

    if (column.data?.options)
    {
        out.options = column.data.options;
    }

    return out;
}
