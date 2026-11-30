import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { AffineContext } from '../application/affine-context.ts';
import {
    addBoardCard,
    type BoardTarget,
    createBoardInDoc,
    deleteBoardCard,
    deleteBoardInDoc,
    editBoardInDoc,
    getBoard,
    getBoardCard,
    listBoards,
    moveBoardCard,
    resolvePosition,
    updateBoardCard,
} from '../application/board.use-cases.ts';
import { formatValue } from '../domain/board/board-render.ts';
import type { Board, BoardEdit, CardPosition, NewBoard } from '../types/board.types.ts';
import { DESTRUCTIVE, json, READ, run, text, WRITE } from './tool-result.ts';

const workspaceArg = z.string().optional().describe('Workspace id or name, leave out for the default workspace');
const docArg = z.string().describe('Doc id or title');
const boardArg = z.string().optional().describe('Board block id or board title, leave out when the doc has one board');
const cardArg = z.string().describe('Card id or title');
const fieldsArg = z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.array(z.string()), z.null()]))
    .optional()
    .describe('Field name to value, for example {"Status": "In Progress", "Author": "Yurii"}. null clears a field');
const descriptionArg = z.string().optional()
    .describe('Markdown inside the card (what AFFiNE shows when the card is opened), replaces the old text. "" clears it');
const positionArg = z.union([
    z.enum(['top', 'bottom']),
    z.object({ before: z.string().describe('Card id or title') }),
    z.object({ after: z.string().describe('Card id or title') }),
]).optional().describe('Place in the lane: "top", "bottom", {"before": card} or {"after": card}');
const colorArg = z.enum(['white', 'grey', 'red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'magenta']);
const laneArg = z.union([z.string(), z.object({ name: z.string().min(1), color: colorArg.optional() })]);
const fieldSpecArg = z.object({
    name: z.string().min(1),
    type: z.enum(['text', 'number', 'select', 'multi-select', 'checkbox', 'date', 'link', 'progress']),
    options: z.array(z.string()).optional().describe('Starting values for select and multi-select'),
});

export function registerBoardTools(server: McpServer, ctx: AffineContext, readOnly: boolean): void
{
    server.registerTool('list_boards', {
        description: 'Kanban boards (database blocks) in one doc or in the whole workspace, with their lanes',
        inputSchema: { doc: docArg.optional(), workspace: workspaceArg },
        annotations: READ,
    }, ({ doc, workspace }) => run(async () => json(await listBoards(ctx, workspace, doc))));

    server.registerTool('read_board', {
        description: 'All cards of a board lane by lane in board order, with fields, lane options and views',
        inputSchema: { doc: docArg, board: boardArg, workspace: workspaceArg },
        annotations: READ,
    }, (args) => run(async () => text(boardText((await getBoard(ctx, target(args))).board))));

    server.registerTool('get_card', {
        description: 'One card: title, lane, fields and the Markdown inside it (its description)',
        inputSchema: { doc: docArg, board: boardArg, card: cardArg, workspace: workspaceArg },
        annotations: READ,
    }, (args) => run(async () =>
    {
        const { card, lane, description, docUrl } = await getBoardCard(ctx, target(args), args.card);
        const fields = Object.entries(card.fields)
            .filter(([, value]) => formatValue(value) !== '')
            .map(([name, value]) => `${name}: ${formatValue(value)}`);
        return text([
            `Card "${card.title}" [${card.id}]${lane ? ` in lane ${lane}` : ''}`,
            ...fields,
            ...(docUrl === undefined ? [] : [`Description doc: ${card.linkedDocId} ${docUrl}`]),
            '',
            description.trim() === '' ? '(no description)' : description,
        ].join('\n'));
    }));

    if (readOnly)
    {
        return;
    }

    server.registerTool('create_board', {
        description: 'Add a Kanban board at the end of a doc, with lanes and fields. Make the doc first with create_doc if needed',
        inputSchema: {
            doc: docArg,
            title: z.string().min(1),
            lanes: z.array(laneArg).optional().describe('Lane names left to right, default ["To do", "In progress", "Done"]. Optional color per lane'),
            laneField: z.string().optional().describe('Name of the select field the lanes come from, default "Status"'),
            fields: z.array(fieldSpecArg).optional().describe('More fields, for example [{"name": "Owner", "type": "select"}, {"name": "Due", "type": "date"}]'),
            tableView: z.boolean().optional().describe('Also add a Table view of the same cards'),
            workspace: workspaceArg,
        },
        annotations: WRITE,
    }, (args) => run(async () =>
    {
        const spec: NewBoard = {
            title: args.title,
            laneField: args.laneField ?? 'Status',
            lanes: (args.lanes ?? ['To do', 'In progress', 'Done']).map((lane) => (typeof lane === 'string' ? { name: lane } : lane)),
            fields: args.fields ?? [],
            tableView: args.tableView === true,
        };
        const board = await createBoardInDoc(ctx, args.workspace, args.doc, spec);
        return text(`Created board ${board.blockId}\n\n${boardText(board)}`);
    }));

    server.registerTool('edit_board', {
        description: 'Change a board: rename it, add / rename / delete fields, add / rename / recolor / delete / reorder lanes, add a view. Give only what changes',
        inputSchema: {
            doc: docArg,
            board: boardArg,
            title: z.string().min(1).optional().describe('New board title'),
            addFields: z.array(fieldSpecArg).optional(),
            renameFields: z.record(z.string(), z.string()).optional().describe('Old name to new name'),
            deleteFields: z.array(z.string()).optional().describe('Field names, their values on all cards go too'),
            addLanes: z.array(laneArg).optional(),
            renameLanes: z.record(z.string(), z.string()).optional().describe('Old lane name to new name'),
            deleteLanes: z.array(z.object({
                lane: z.string(),
                moveTo: z.string().optional().describe('Lane that gets its cards, needed when the lane has cards'),
            })).optional(),
            laneColors: z.record(z.string(), colorArg).optional().describe('Lane name to color'),
            laneOrder: z.array(z.string()).optional().describe('Lane names left to right, lanes left out keep their place after these'),
            addView: z.object({
                mode: z.enum(['kanban', 'table']),
                name: z.string().optional(),
                groupBy: z.string().optional().describe('Kanban only: select field for the lanes'),
            }).optional(),
            workspace: workspaceArg,
        },
        annotations: DESTRUCTIVE,
    }, (args) => run(async () =>
    {
        const edit: BoardEdit = {};
        copyDefined(args, edit, ['title', 'addFields', 'renameFields', 'deleteFields', 'renameLanes', 'laneColors', 'laneOrder']);

        if (args.addLanes !== undefined)
        {
            edit.addLanes = args.addLanes.map((lane) => (typeof lane === 'string' ? { name: lane } : lane));
        }

        if (args.deleteLanes !== undefined)
        {
            edit.deleteLanes = args.deleteLanes.map((entry) => (entry.moveTo === undefined
                ? { lane: entry.lane }
                : { lane: entry.lane, moveTo: entry.moveTo }));
        }

        if (args.addView !== undefined)
        {
            edit.addView = { mode: args.addView.mode };
            copyDefined(args.addView, edit.addView, ['name', 'groupBy']);
        }

        const { changes, board } = await editBoardInDoc(ctx, target(args), edit);
        return text(`${changes.join('\n') || 'Nothing to change'}\n\n${boardText(board)}`);
    }));

    server.registerTool('delete_board', {
        description: 'Delete a board with all its cards from a doc. Description docs of cards stay in All docs. Cannot be undone from here, AFFiNE history can',
        inputSchema: { doc: docArg, board: boardArg, workspace: workspaceArg },
        annotations: DESTRUCTIVE,
    }, (args) => run(async () => json(await deleteBoardInDoc(ctx, target(args)))));

    server.registerTool('add_card', {
        description: 'Add a card to a board, with optional fields (Status, Author, ...), a Markdown description and a place in its lane',
        inputSchema: {
            doc: docArg,
            board: boardArg,
            title: z.string().min(1),
            fields: fieldsArg,
            description: descriptionArg,
            position: positionArg,
            workspace: workspaceArg,
        },
        annotations: WRITE,
    }, (args) => run(async () =>
    {
        const result = await addBoardCard(ctx, target(args), args.title, await cardChange(ctx, args));
        return text(`Added card ${result.cardId}\n\n${boardText(result.board)}`);
    }));

    server.registerTool('update_card', {
        description: 'Change a card title, fields, description or its place in the lane',
        inputSchema: {
            doc: docArg,
            board: boardArg,
            card: cardArg,
            title: z.string().optional(),
            fields: fieldsArg,
            description: descriptionArg,
            position: positionArg,
            workspace: workspaceArg,
        },
        annotations: WRITE,
    }, (args) => run(async () =>
    {
        const change = await cardChange(ctx, args);

        if (args.title !== undefined)
        {
            change.title = args.title;
        }

        const result = await updateBoardCard(ctx, target(args), args.card, change);
        return text(`Updated card ${result.cardId}\n\n${boardText(result.board)}`);
    }));

    server.registerTool('move_card', {
        description: 'Move a card to another Kanban lane (sets the lane field, usually Status), optionally to a place in that lane',
        inputSchema: {
            doc: docArg,
            board: boardArg,
            card: cardArg,
            lane: z.string().describe('Lane name, for example "In Progress"'),
            position: positionArg,
            workspace: workspaceArg,
        },
        annotations: WRITE,
    }, (args) => run(async () =>
    {
        const result = await moveBoardCard(ctx, target(args), args.card, args.lane, args.position as CardPosition | undefined);
        return text(`Moved card ${result.cardId} to ${result.laneField} = ${args.lane}\n\n${boardText(result.board)}`);
    }));

    server.registerTool('delete_card', {
        description: 'Delete a card from a board',
        inputSchema: { doc: docArg, board: boardArg, card: cardArg, workspace: workspaceArg },
        annotations: DESTRUCTIVE,
    }, (args) => run(async () => json(await deleteBoardCard(ctx, target(args), args.card))));
}

type CardArgs = {
    doc: string;
    board?: string | undefined;
    workspace?: string | undefined;
    fields?: Record<string, string | number | boolean | string[] | null> | undefined;
    description?: string | undefined;
    position?: CardPosition | undefined;
};

async function cardChange(ctx: AffineContext, args: CardArgs): Promise<Parameters<typeof updateBoardCard>[3]>
{
    const change: Parameters<typeof updateBoardCard>[3] = {};

    if (args.fields !== undefined)
    {
        change.fields = args.fields;
    }

    if (args.description !== undefined)
    {
        change.description = args.description;
    }

    if (args.position !== undefined)
    {
        change.position = await resolvePosition(ctx, target(args), args.position);
    }

    return change;
}

function copyDefined<S extends object, T extends object>(source: S, out: T, keys: (keyof S & keyof T)[]): void
{
    for (const key of keys)
    {
        if (source[key] !== undefined)
        {
            out[key] = source[key] as unknown as T[typeof key];
        }
    }
}

function target(args: { doc: string; board?: string | undefined; workspace?: string | undefined }): BoardTarget
{
    const out: BoardTarget = { doc: args.doc };

    if (args.board !== undefined)
    {
        out.board = args.board;
    }

    if (args.workspace !== undefined)
    {
        out.workspace = args.workspace;
    }

    return out;
}

// Cards lane by lane in the order AFFiNE shows them, easier for an agent to read than the raw table
export function boardText(board: Board): string
{
    const fields = board.columns.filter((column) => column.type !== 'title');
    const views = board.views.map((view) => `${view.name} (${view.mode}${view.groupByField ? ` by ${view.groupByField}` : ''})`);
    const lines = [
        `Board "${board.title}" (${board.blockId}) in doc ${board.docId}`,
        `Fields: ${fields.map((column) => column.options
            ? `${column.name} [${column.options.map((option) => option.value).join(' | ')}]`
            : `${column.name} (${column.type})`).join(', ') || 'none'}`,
        `Views: ${views.join(', ') || 'none'}`,
    ];

    const byId = new Map(board.cards.map((card) => [card.id, card]));
    const cardLine = (card: Board['cards'][number]): string =>
    {
        const values = fields
            .filter((column) => column.name !== board.laneField && formatValue(card.fields[column.name]) !== '')
            .map((column) => `${column.name}: ${formatValue(card.fields[column.name])}`);
        const note = card.linkedDocId === undefined ? '' : `  +description (doc ${card.linkedDocId})`;
        return `  - ${card.title}  [${card.id}]${values.length > 0 ? `  (${values.join(', ')})` : ''}${note}`;
    };

    if (board.lanes.length === 0)
    {
        lines.push('Cards:', ...board.cards.map(cardLine));
        return lines.join('\n');
    }

    for (const lane of board.lanes)
    {
        lines.push(`${lane.name} (${lane.cardIds.length})${lane.hidden ? ' hidden' : ''}:`,
            ...lane.cardIds.map((id) => cardLine(byId.get(id)!)));
    }

    return lines.join('\n');
}
