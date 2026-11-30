import * as Y from 'yjs';
import type { Board, BoardCard, BoardColumn, BoardLane, CardPosition, FieldValue, SelectOption } from '../../types/board.types.ts';
import { AffineToolError } from '../../types/result.types.ts';
import { fromYjs, newBlockId, plainText, replaceText, segmentsFromText, toYjs } from './yjs-values.ts';

/*
 * Board = AFFiNE database block. Rows are paragraph blocks listed in its sys:children,
 * fields live in prop:cells[rowId][columnId] = { columnId, value }, select values are option ids
 */

export const DATABASE_FLAVOUR = 'affine:database';
const TITLE_COLUMN: BoardColumn = { id: 'title', name: 'Title', type: 'title' };
// Group key AFFiNE uses for cards without a lane value
export const NO_LANE_KEY = 'Ungroups';
const OPTION_COLORS = ['blue', 'green', 'orange', 'purple', 'red', 'teal', 'yellow', 'grey'].map(chipColor);

export function chipColor(name: string): string
{
    return `var(--affine-v2-chip-label-${name})`;
}

export interface RawColumn
{
    id: string;
    name: string;
    type: string;
    data?: { options?: SelectOption[]; [key: string]: unknown };
}

export interface GroupProperty
{
    key: string;
    hide?: boolean;
    manuallyCardSort?: string[];
}

// A view as stored, only the keys this server reads or changes are named
export interface RawView
{
    id: string;
    name: string;
    mode: string;
    columns?: { id: string; hide?: boolean; width?: number }[];
    groupBy?: { type?: string; columnId?: string; name?: string; hideEmpty?: boolean };
    groupProperties?: GroupProperty[];
    [key: string]: unknown;
}

export type BlockMap = Y.Map<unknown>;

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

        const text = blocks.get(rowId)?.get('prop:text');
        const linkedDocId = linkedDocOf(text);
        const card: BoardCard = { id: rowId, title: linkedDocId === undefined ? plainText(text) : '', fields };

        if (linkedDocId !== undefined)
        {
            card.linkedDocId = linkedDocId;
        }

        return card;
    });
    const kanban = views.find((view) => view.mode === 'kanban');
    const laneColumn = columns.find((column) => column.id === kanban?.groupBy?.columnId);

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
        laneField: laneColumn?.name,
        lanes: kanban && laneColumn ? orderedLanes(kanban, laneColumn, rowIds, cells).map((lane) => ({
            name: lane.key === NO_LANE_KEY ? `No ${laneColumn.name}` : optionText(laneColumn, lane.key),
            cardIds: lane.cardIds,
            hidden: lane.hidden,
        })).filter((lane: BoardLane) => lane.name !== `No ${laneColumn.name}` || lane.cardIds.length > 0) : [],
        cards,
    };
}

export interface LaneGroup
{
    key: string;
    cardIds: string[];
    hidden: boolean;
}

/*
 * Lanes and their cards in the order the AFFiNE editor shows them: keys listed in groupProperties
 * first, then the rest in option order; cards listed in manuallyCardSort first, then row order
 */
export function orderedLanes(view: RawView, laneColumn: RawColumn, rowIds: string[],
    cells: Y.Map<Y.Map<Y.Map<unknown>>> | undefined): LaneGroup[]
{
    const keys = [...(laneColumn.data?.options ?? []).map((option) => option.id), NO_LANE_KEY];
    const properties = new Map((view.groupProperties ?? []).map((property) => [property.key, property]));
    const order = sortByManually(keys, (key) => key, (view.groupProperties ?? []).map((property) => property.key));

    return order.map((key) =>
    {
        const inLane = rowIds.filter((rowId) =>
        {
            const value = fromYjs(cells?.get(rowId)?.get(laneColumn.id)?.get('value'));

            if (key === NO_LANE_KEY)
            {
                return value === undefined || value === null || (Array.isArray(value) && value.length === 0);
            }

            return Array.isArray(value) ? value.includes(key) : value === key;
        });
        const property = properties.get(key);
        return {
            key,
            cardIds: sortByManually(inLane, (id) => id, property?.manuallyCardSort ?? []),
            hidden: property?.hide === true,
        };
    });
}

// Same rule as sortByManually in AFFiNE data-view: listed ids first in that order, the rest after
function sortByManually<T>(items: T[], idOf: (item: T) => string, ids: string[]): T[]
{
    const rest = new Map(items.map((item) => [idOf(item), item]));
    const out: T[] = [];

    for (const id of ids)
    {
        const item = rest.get(id);

        if (item !== undefined)
        {
            rest.delete(id);
            out.push(item);
        }
    }

    return [...out, ...rest.values()];
}

function optionText(column: RawColumn, id: string): string
{
    return column.data?.options?.find((option) => option.id === id)?.value ?? id;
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

// Puts a card at the top, the bottom or next to another card of its lane, in every Kanban view
export function placeCard(doc: Y.Doc, blockId: string, cardId: string, position: CardPosition): void
{
    const block = databaseBlock(doc, blockId);
    const rowIds = assertCard(block, cardId).toArray();
    const cells = block.get('prop:cells') as Y.Map<Y.Map<Y.Map<unknown>>> | undefined;
    const columns = rawColumns(block);
    const views = rawViews(block);
    let placed = false;

    for (const view of views)
    {
        const laneColumn = columns.find((column) => column.id === view.groupBy?.columnId);

        if (view.mode !== 'kanban' || laneColumn === undefined)
        {
            continue;
        }

        const lanes = orderedLanes(view, laneColumn, rowIds, cells);
        const lane = lanes.find((candidate) => candidate.cardIds.includes(cardId))!;
        const rest = lane.cardIds.filter((id) => id !== cardId);
        let at = position === 'top' ? 0 : rest.length;

        if (typeof position === 'object')
        {
            const other = 'before' in position ? position.before : position.after;
            const index = rest.indexOf(other);

            // A Kanban view grouped by another field can have the two cards in different lanes, it keeps its order
            if (index < 0)
            {
                continue;
            }

            at = 'before' in position ? index : index + 1;
        }

        rest.splice(at, 0, cardId);
        // The editor writes every lane when it saves a card order, a partial list would reorder the lanes
        view.groupProperties = lanes.map((candidate) => ({
            key: candidate.key,
            hide: candidate.hidden,
            manuallyCardSort: candidate.key === lane.key ? rest : candidate.cardIds,
        }));
        placed = true;
    }

    if (!placed)
    {
        throw typeof position === 'object'
            ? new AffineToolError('card_not_in_lane', `The other card is not in the same lane as ${cardId}`,
                'Move the card to that lane first, or use position top or bottom')
            : new AffineToolError('no_lanes', 'This board has no Kanban view, card order only exists in lanes');
    }

    writeViews(block, views);
}

// The character AFFiNE puts in a title that is a doc link (REFERENCE_NODE in blocksuite)
const REFERENCE_NODE = ' ';

/*
 * Same rule as getSingleDocIdFromText in AFFiNE: the title is exactly one doc link and nothing else.
 * Such a card opens that doc in the editor's card view
 */
export function linkedDocOf(text: unknown): string | undefined
{
    let found: string | undefined;

    for (const segment of segmentsFromText(text))
    {
        const reference = segment.attributes?.reference;

        if (reference?.type === 'LinkedPage')
        {
            if (found !== undefined)
            {
                return undefined;
            }

            found = reference.pageId;
        }
        else if (segment.text.length > 0)
        {
            return undefined;
        }
    }

    return found;
}

// What the editor does on "create a linked doc": the card title becomes a link to the doc
export function linkCardToDoc(doc: Y.Doc, blockId: string, cardId: string, docId: string): void
{
    const row = cardBlock(doc, blockId, cardId);
    const text = new Y.Text();
    text.insert(0, REFERENCE_NODE, { reference: { type: 'LinkedPage', pageId: docId } });
    row.set('prop:text', text);
}

export function cardBlock(doc: Y.Doc, blockId: string, cardId: string): BlockMap
{
    assertCard(databaseBlock(doc, blockId), cardId);
    return blocksOf(doc).get(cardId)!;
}

/*
 * Views are written whole, far simpler than patching the nested Yjs maps. A view setting
 * changed by someone in the editor at the same moment can be lost, board structure changes are rare
 */
export function writeViews(block: BlockMap, views: RawView[]): void
{
    block.set('prop:views', toYjs(views));
}

export function laneFieldOf(doc: Y.Doc, blockId: string): string | undefined
{
    const block = databaseBlock(doc, blockId);
    return laneFieldName(rawColumns(block), rawViews(block));
}

export function setFields(block: BlockMap, rowId: string, fields: Record<string, FieldValue>): void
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

export function rowCellsOf(block: BlockMap, rowId: string): Y.Map<unknown>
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
        case 'progress':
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
export function optionId(column: RawColumn, columnMap: Y.Map<unknown> | undefined, text: string): string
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

export function databaseBlock(doc: Y.Doc, blockId: string): BlockMap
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

export function rawColumns(block: BlockMap): RawColumn[]
{
    return (fromYjs(block.get('prop:columns')) as RawColumn[] | undefined) ?? [];
}

export function rawViews(block: BlockMap): RawView[]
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
