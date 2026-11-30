import * as Y from 'yjs';
import type { BoardEdit, FieldSpec, FieldType, NewBoard, SelectOption } from '../../types/board.types.ts';
import { AffineToolError } from '../../types/result.types.ts';
import {
    type BlockMap,
    blocksOf,
    chipColor,
    DATABASE_FLAVOUR,
    databaseBlock,
    NO_LANE_KEY,
    orderedLanes,
    type RawColumn,
    type RawView,
    rawColumns,
    rawViews,
    writeViews,
} from './board-doc.ts';
import { deleteBlockTree, documentNotes, findByFlavour, newBlock } from './page-doc.ts';
import { newBlockId, replaceText, toYjs } from './yjs-values.ts';

/*
 * Board structure: create and delete boards, fields (columns), lanes (options of the lane field)
 * and views. Shapes follow what the AFFiNE 0.27.4 editor writes (blocksuite data-view presets)
 */

const LANE_COLORS = ['grey', 'blue', 'yellow', 'green', 'purple', 'orange', 'red', 'teal'];
const TABLE_TITLE_WIDTH = 260;
const TABLE_COLUMN_WIDTH = 180;

const PROPERTY_TYPE: Record<FieldType, string> = {
    'text': 'rich-text',
    'number': 'number',
    'select': 'select',
    'multi-select': 'multi-select',
    'checkbox': 'checkbox',
    'date': 'date',
    'link': 'link',
    'progress': 'progress',
};

type Cells = Y.Map<Y.Map<Y.Map<unknown>>>;

export function createBoard(doc: Y.Doc, spec: NewBoard): string
{
    const blocks = blocksOf(doc);
    const page = findByFlavour(blocks, 'affine:page');
    const note = page === undefined ? undefined : documentNotes(blocks, page)[0];

    if (note === undefined)
    {
        throw new AffineToolError('not_a_page', 'This doc has no document note to put a board in',
            'Make the doc with create_doc first');
    }

    if (spec.lanes.length === 0)
    {
        throw new AffineToolError('bad_board', 'A board needs at least one lane');
    }

    assertUniqueNames([spec.laneField, ...spec.fields.map((field) => field.name)]);
    const laneColumn: RawColumn = {
        id: newBlockId(),
        name: spec.laneField,
        type: 'select',
        data: { options: spec.lanes.map((lane, i) => newOption(lane.name, lane.color ?? LANE_COLORS[i % LANE_COLORS.length]!)) },
    };
    const fieldColumns = spec.fields.map(newColumn);
    const views: RawView[] = [kanbanView('Board', laneColumn, fieldColumns)];

    if (spec.tableView)
    {
        views.push(tableView('Table', [laneColumn, ...fieldColumns]));
    }

    const blockId = newBlockId();
    const block = newBlock(blockId, DATABASE_FLAVOUR, 3);
    const title = new Y.Text();
    title.insert(0, spec.title);
    block.set('prop:title', title);
    block.set('prop:columns', toYjs([laneColumn, ...fieldColumns]));
    block.set('prop:views', toYjs(views));
    block.set('prop:cells', new Y.Map());
    blocks.set(blockId, block);
    (note.get('sys:children') as Y.Array<string>).push([blockId]);
    return blockId;
}

// Removes the board, its cards and their descriptions from the doc
export function deleteBoard(doc: Y.Doc, blockId: string): number
{
    const blocks = blocksOf(doc);
    const block = databaseBlock(doc, blockId);
    const rowIds = (block.get('sys:children') as Y.Array<string>).toArray();

    for (const parent of blocks.values())
    {
        const children = parent.get('sys:children') as Y.Array<string> | undefined;
        const index = children?.toArray().indexOf(blockId) ?? -1;

        if (index >= 0)
        {
            children!.delete(index, 1);
        }
    }

    deleteBlockTree(blocks, blockId);
    return rowIds.length;
}

// Applies the changes in a fixed order and returns one line per change for the tool answer
export function editBoard(doc: Y.Doc, blockId: string, edit: BoardEdit): string[]
{
    const block = databaseBlock(doc, blockId);
    const done: string[] = [];

    if (edit.title !== undefined)
    {
        const title = block.get('prop:title');

        if (title instanceof Y.Text)
        {
            replaceText(title, edit.title);
        }
        else
        {
            const fresh = new Y.Text();
            fresh.insert(0, edit.title);
            block.set('prop:title', fresh);
        }

        done.push(`Renamed the board to "${edit.title}"`);
    }

    for (const field of edit.addFields ?? [])
    {
        done.push(addField(block, field));
    }

    for (const [from, to] of Object.entries(edit.renameFields ?? {}))
    {
        done.push(renameField(block, from, to));
    }

    for (const name of edit.deleteFields ?? [])
    {
        done.push(deleteField(block, name));
    }

    const laneEdits = edit.addLanes ?? edit.renameLanes ?? edit.deleteLanes ?? edit.laneColors ?? edit.laneOrder;

    if (laneEdits !== undefined)
    {
        done.push(...editLanes(block, edit));
    }

    if (edit.addView !== undefined)
    {
        done.push(addView(block, edit.addView.mode, edit.addView.name, edit.addView.groupBy));
    }

    return done;
}

function addField(block: BlockMap, spec: FieldSpec): string
{
    const columns = rawColumns(block);
    assertUniqueNames([...columns.map((column) => column.name), spec.name]);
    const column = newColumn(spec);
    (block.get('prop:columns') as Y.Array<unknown>).push([toYjs(column)]);

    const views = rawViews(block);

    for (const view of views)
    {
        view.columns = [...(view.columns ?? []), view.mode === 'table'
            ? { id: column.id, hide: false, width: TABLE_COLUMN_WIDTH }
            : { id: column.id }];
    }

    writeViews(block, views);
    return `Added field ${spec.name} (${spec.type})`;
}

function renameField(block: BlockMap, from: string, to: string): string
{
    const { index, column } = findColumn(block, from);
    assertUniqueNames([...rawColumns(block).filter((other) => other.id !== column.id).map((other) => other.name), to]);
    columnMap(block, index).set('name', to);
    return `Renamed field ${column.name} to ${to}`;
}

function deleteField(block: BlockMap, name: string): string
{
    const { index, column } = findColumn(block, name);
    const views = rawViews(block);
    const grouping = views.find((view) => view.groupBy?.columnId === column.id);

    if (grouping !== undefined)
    {
        throw new AffineToolError('lane_field', `${column.name} holds the lanes of view "${grouping.name}"`,
            'Lane fields cannot be deleted, delete or rename lanes instead');
    }

    (block.get('prop:columns') as Y.Array<unknown>).delete(index, 1);

    for (const view of views)
    {
        view.columns = (view.columns ?? []).filter((entry) => entry.id !== column.id);
    }

    writeViews(block, views);
    const cells = block.get('prop:cells') as Cells | undefined;

    for (const rowCells of cells?.values() ?? [])
    {
        rowCells.delete(column.id);
    }

    return `Deleted field ${column.name} and its values`;
}

function editLanes(block: BlockMap, edit: BoardEdit): string[]
{
    const views = rawViews(block);
    const kanban = views.find((view) => view.mode === 'kanban' && view.groupBy?.columnId !== undefined);

    if (kanban === undefined)
    {
        throw new AffineToolError('no_lanes', 'This board has no Kanban view, so it has no lanes',
            'Add one with addView {"mode": "kanban"}');
    }

    const { index, column } = findColumn(block, kanban.groupBy!.columnId!);
    const options: SelectOption[] = [...(column.data?.options ?? [])];
    const cells = block.get('prop:cells') as Cells | undefined;
    const done: string[] = [];
    const findOption = (name: string): SelectOption =>
    {
        const option = options.find((candidate) => candidate.value.toLowerCase() === name.trim().toLowerCase());

        if (option === undefined)
        {
            throw new AffineToolError('lane_not_found', `No lane "${name}" in ${column.name}`,
                `Lanes: ${options.map((candidate) => candidate.value).join(', ')}`);
        }

        return option;
    };

    for (const lane of edit.addLanes ?? [])
    {
        if (options.some((option) => option.value.toLowerCase() === lane.name.trim().toLowerCase()))
        {
            done.push(`Lane ${lane.name} already there`);
            continue;
        }

        options.push(newOption(lane.name, lane.color ?? LANE_COLORS[options.length % LANE_COLORS.length]!));
        done.push(`Added lane ${lane.name}`);
    }

    for (const [from, to] of Object.entries(edit.renameLanes ?? {}))
    {
        const option = findOption(from);

        if (options.some((other) => other !== option && other.value.toLowerCase() === to.trim().toLowerCase()))
        {
            throw new AffineToolError('lane_exists', `Lane "${to}" already exists`, 'Delete one lane with moveTo to merge them');
        }

        option.value = to;
        done.push(`Renamed lane ${from} to ${to}`);
    }

    for (const [name, color] of Object.entries(edit.laneColors ?? {}))
    {
        findOption(name).color = chipColor(color);
        done.push(`Lane ${name} is ${color} now`);
    }

    for (const { lane, moveTo } of edit.deleteLanes ?? [])
    {
        const option = findOption(lane);
        const target = moveTo === undefined ? undefined : findOption(moveTo);
        const moved = moveLaneCards(cells, column, option.id, target?.id);

        if (moved.length > 0 && target === undefined)
        {
            throw new AffineToolError('lane_not_empty', `Lane ${option.value} has ${moved.length} cards`,
                'Give moveTo with the lane they should go to, or move or delete the cards first');
        }

        options.splice(options.indexOf(option), 1);
        done.push(`Deleted lane ${option.value}${moved.length > 0 ? `, ${moved.length} cards moved to ${target!.value}` : ''}`);
    }

    const ordered = edit.laneOrder?.map((name) => findOption(name).id);
    columnMap(block, index).set('data', toYjs({ ...column.data, options }));
    const rowIds = (block.get('sys:children') as Y.Array<string>).toArray();
    const fresh = { ...column, data: { ...column.data, options } };

    for (const view of views)
    {
        if (view.mode !== 'kanban' || view.groupBy?.columnId !== column.id)
        {
            continue;
        }

        // New lanes go before the "no value" lane, a given order wins, the rest keep their place
        const lanes = orderedLanes(view, fresh, rowIds, cells).filter((lane) => lane.key !== NO_LANE_KEY);
        const keys = lanes.map((lane) => lane.key);
        const order = ordered === undefined ? keys : [...ordered, ...keys.filter((key) => !ordered.includes(key))];
        const old = new Map((view.groupProperties ?? []).map((property) => [property.key, property]));
        view.groupProperties = [...order, NO_LANE_KEY].map((key) => ({
            key,
            hide: old.get(key)?.hide ?? (key === NO_LANE_KEY),
            manuallyCardSort: old.get(key)?.manuallyCardSort ?? [],
        }));
    }

    if (ordered !== undefined)
    {
        done.push(`Lane order: ${ordered.map((id) => options.find((option) => option.id === id)!.value).join(', ')}`);
    }

    writeViews(block, views);
    return done;
}

// Sets the lane value of every card in one lane to another lane, or only lists them when target is undefined
function moveLaneCards(cells: Cells | undefined, column: RawColumn, fromId: string, toId: string | undefined): string[]
{
    const moved: string[] = [];

    for (const [rowId, rowCells] of cells?.entries() ?? [])
    {
        const cell = rowCells.get(column.id);
        const value = cell?.get('value');
        const list = value instanceof Y.Array ? value.toArray() as string[] : undefined;

        if (value !== fromId && !list?.includes(fromId))
        {
            continue;
        }

        moved.push(rowId);

        if (toId === undefined)
        {
            continue;
        }

        if (list === undefined)
        {
            cell!.set('value', toId);
        }
        else
        {
            const next = [...new Set(list.map((id) => (id === fromId ? toId : id)))];
            cell!.set('value', toYjs(next));
        }
    }

    return moved;
}

function addView(block: BlockMap, mode: 'kanban' | 'table', name: string | undefined, groupBy: string | undefined): string
{
    const columns = rawColumns(block);
    const views = rawViews(block);

    if (mode === 'table')
    {
        views.push(tableView(name ?? 'Table', columns));
        writeViews(block, views);
        return `Added table view ${name ?? 'Table'}`;
    }

    const lane = groupBy === undefined
        ? columns.find((column) => column.type === 'select')
        : findColumn(block, groupBy).column;

    if (lane === undefined || (lane.type !== 'select' && lane.type !== 'multi-select'))
    {
        throw new AffineToolError('no_lane_field', 'A Kanban view needs a select field for its lanes',
            'Add one with addFields [{"name": "Status", "type": "select", "options": ["To do", "Done"]}]');
    }

    views.push(kanbanView(name ?? 'Board', lane, columns.filter((column) => column.id !== lane.id)));
    writeViews(block, views);
    return `Added Kanban view ${name ?? 'Board'} with lanes from ${lane.name}`;
}

function kanbanView(name: string, lane: RawColumn, fields: RawColumn[]): RawView
{
    return {
        id: newBlockId(),
        name,
        mode: 'kanban',
        columns: [{ id: 'title' }, ...fields.map((field) => ({ id: field.id })), { id: lane.id, hide: true }],
        filter: { type: 'group', op: 'and', conditions: [] },
        groupBy: { type: 'groupBy', columnId: lane.id, name: lane.type, hideEmpty: false },
        // No iconColumn: with it every card shows a block type icon row, boards made in the editor here have none
        header: { titleColumn: 'title' },
        groupProperties: [
            ...(lane.data?.options ?? []).map((option) => ({ key: option.id, hide: false, manuallyCardSort: [] })),
            { key: NO_LANE_KEY, hide: true, manuallyCardSort: [] },
        ],
    };
}

function tableView(name: string, columns: RawColumn[]): RawView
{
    return {
        id: newBlockId(),
        name,
        mode: 'table',
        columns: [
            { id: 'title', hide: false, width: TABLE_TITLE_WIDTH },
            ...columns.map((column) => ({ id: column.id, hide: false, width: TABLE_COLUMN_WIDTH })),
        ],
        filter: { type: 'group', op: 'and', conditions: [] },
        header: { titleColumn: 'title' },
    };
}

function newColumn(spec: FieldSpec): RawColumn
{
    const type = PROPERTY_TYPE[spec.type];

    if (type === undefined)
    {
        throw new AffineToolError('bad_field_type', `Unknown field type "${spec.type}"`,
            `Types: ${Object.keys(PROPERTY_TYPE).join(', ')}`);
    }

    const column: RawColumn = { id: newBlockId(), name: spec.name, type, data: {} };

    if (type === 'select' || type === 'multi-select')
    {
        column.data = { options: (spec.options ?? []).map((value, i) => newOption(value, LANE_COLORS[(i + 1) % LANE_COLORS.length]!)) };
    }
    else if (type === 'number')
    {
        // Default data of the number preset in AFFiNE
        column.data = { decimal: 0, format: 'number' };
    }

    return column;
}

function newOption(value: string, color: string): SelectOption
{
    return { id: newBlockId().toLowerCase(), value: value.trim(), color: color.startsWith('var(') ? color : chipColor(color) };
}

function findColumn(block: BlockMap, ref: string): { index: number; column: RawColumn }
{
    const columns = rawColumns(block);
    const index = columns.findIndex((column) => column.id === ref || column.name.toLowerCase() === ref.trim().toLowerCase());

    if (index < 0)
    {
        throw new AffineToolError('unknown_field', `The board has no field "${ref}"`,
            `Fields: ${columns.map((column) => column.name).join(', ')}`);
    }

    return { index, column: columns[index]! };
}

function columnMap(block: BlockMap, index: number): Y.Map<unknown>
{
    return (block.get('prop:columns') as Y.Array<Y.Map<unknown>>).get(index);
}

function assertUniqueNames(names: string[]): void
{
    const seen = new Set<string>(['title']);

    for (const name of names)
    {
        const key = name.trim().toLowerCase();

        if (key === '' || seen.has(key))
        {
            throw new AffineToolError('field_exists', key === '' ? 'A field needs a name' : `There is already a field "${name}"`,
                '"Title" is the card title, pick another name');
        }

        seen.add(key);
    }
}

