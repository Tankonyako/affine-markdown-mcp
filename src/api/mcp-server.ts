import { readFileSync } from 'node:fs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { AffineContext } from '../application/affine-context.ts';
import { listWorkspaces } from '../application/affine-context.ts';
import {
    addBoardCard,
    type BoardTarget,
    deleteBoardCard,
    getBoard,
    listBoards,
    moveBoardCard,
    updateBoardCard,
} from '../application/board.use-cases.ts';
import { createDoc, createFolder, moveDoc, readDoc, trashDoc, writeDoc } from '../application/doc.use-cases.ts';
import { searchDocs, treeToText, workspaceTree } from '../application/workspace.use-cases.ts';
import { formatValue } from '../domain/board/board-render.ts';
import type { Board } from '../types/board.types.ts';
import { AffineToolError } from '../types/result.types.ts';

/* package.json is two folders up from both src/api and dist/api, so the sources and the npm package read the same file.
   The release workflow bumps only package.json */
const PACKAGE = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { name: string; version: string };

export const SERVER_NAME = PACKAGE.name;
export const SERVER_VERSION = PACKAGE.version;

const INSTRUCTIONS = `AFFiNE workspace: docs as Markdown, a folder tree and Kanban boards.
- Start with tree to see folders and docs. Docs and folders can be named by id or by title.
- read_doc gives Markdown. Boards and blocks Markdown cannot show (images, embeds) appear as <!-- board:... --> / <!-- affine:block ... --> markers. Keep those markers when you write the doc back with mode "replace", they keep the board or block in place. Removing a marker removes that block.
- Change board cards only with the board tools (add_card, update_card, move_card, delete_card). move_card sets the lane field (usually Status). New select values (a new status or author) are added to the board automatically.
- write_doc mode "append" adds to the end, "replace" rewrites the whole body.`;

const workspaceArg = z.string().optional().describe('Workspace id or name, leave out for the default workspace');
const docArg = z.string().describe('Doc id or title');
const boardArg = z.string().optional().describe('Board block id or board title, leave out when the doc has one board');
const fieldsArg = z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.array(z.string()), z.null()]))
    .optional()
    .describe('Field name to value, for example {"Status": "In Progress", "Author": "Yurii"}. null clears a field');

export interface ServerOptions
{
    // Registers only the tools that read, for agents that should not change anything
    readOnly: boolean;
}

export function createMcpServer(ctx: AffineContext, options: ServerOptions): McpServer
{
    const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION }, { instructions: INSTRUCTIONS });
    const read = { readOnlyHint: true, openWorldHint: false };
    const write = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
    const destructive = { readOnlyHint: false, destructiveHint: true, openWorldHint: false };

    server.registerTool('list_workspaces', {
        description: 'Workspaces the bot user can open, with id, name and role',
        annotations: read,
    }, () => run(async () => json(await listWorkspaces(ctx))));

    server.registerTool('tree', {
        description: 'Folder tree of a workspace with every doc (id and title), like the AFFiNE sidebar',
        inputSchema: { workspace: workspaceArg },
        annotations: read,
    }, ({ workspace }) => run(async () => text(treeToText(await workspaceTree(ctx, workspace)))));

    server.registerTool('search', {
        description: 'Find docs whose title or text contains the words, with short snippets',
        inputSchema: {
            query: z.string().min(1),
            workspace: workspaceArg,
            limit: z.number().int().min(1).max(50).optional().describe('Most hits to return, default 10'),
        },
        annotations: read,
    }, ({ query, workspace, limit }) => run(async () => json(await searchDocs(ctx, workspace, query, limit ?? 10))));

    server.registerTool('read_doc', {
        description: 'A doc as Markdown, with its id and link',
        inputSchema: { doc: docArg, workspace: workspaceArg },
        annotations: read,
    }, ({ doc, workspace }) => run(async () =>
    {
        const result = await readDoc(ctx, workspace, doc);
        return text(`# ${result.title}\n<!-- doc ${result.id} ${result.url} -->\n\n${result.markdown}`);
    }));

    server.registerTool('list_boards', {
        description: 'Kanban boards (database blocks) in one doc or in the whole workspace, with their lanes',
        inputSchema: { doc: docArg.optional(), workspace: workspaceArg },
        annotations: read,
    }, ({ doc, workspace }) => run(async () => json(await listBoards(ctx, workspace, doc))));

    server.registerTool('read_board', {
        description: 'All cards of a board with their fields, plus the fields and lane options',
        inputSchema: { doc: docArg, board: boardArg, workspace: workspaceArg },
        annotations: read,
    }, (args) => run(async () => text(boardText((await getBoard(ctx, target(args))).board))));

    if (options.readOnly)
    {
        return server;
    }

    server.registerTool('create_doc', {
        description: 'New doc from Markdown, optionally inside a folder',
        inputSchema: {
            title: z.string().min(1),
            markdown: z.string().optional().describe('Body as Markdown, without the title'),
            folder: z.string().optional().describe('Folder id or name'),
            workspace: workspaceArg,
        },
        annotations: write,
    }, ({ title, markdown, folder, workspace }) => run(async () => json(await createDoc(ctx, workspace, title, markdown ?? '', folder))));

    server.registerTool('write_doc', {
        description: 'Write Markdown into a doc. mode "append" adds at the end, "replace" rewrites the body (keep the markers from read_doc to keep boards and images)',
        inputSchema: {
            doc: docArg,
            markdown: z.string(),
            mode: z.enum(['append', 'replace']),
            title: z.string().optional().describe('New title, leave out to keep it'),
            workspace: workspaceArg,
        },
        annotations: destructive,
    }, ({ doc, markdown, mode, title, workspace }) => run(async () => json(await writeDoc(ctx, workspace, doc, markdown, mode, title))));

    server.registerTool('trash_doc', {
        description: 'Move a doc to the AFFiNE trash, or restore it with restore=true. Nothing is deleted for good',
        inputSchema: { doc: docArg, restore: z.boolean().optional(), workspace: workspaceArg },
        annotations: destructive,
    }, ({ doc, restore, workspace }) => run(async () => json(await trashDoc(ctx, workspace, doc, restore === true))));

    server.registerTool('create_folder', {
        description: 'New sidebar folder, at the top or inside another folder',
        inputSchema: { name: z.string().min(1), parent: z.string().optional().describe('Parent folder id or name'), workspace: workspaceArg },
        annotations: write,
    }, ({ name, parent, workspace }) => run(async () => json(await createFolder(ctx, workspace, name, parent))));

    server.registerTool('move_doc', {
        description: 'Put a doc into a folder (moves it out of its current folder)',
        inputSchema: { doc: docArg, folder: z.string().describe('Folder id or name'), workspace: workspaceArg },
        annotations: write,
    }, ({ doc, folder, workspace }) => run(async () => json(await moveDoc(ctx, workspace, doc, folder))));

    server.registerTool('add_card', {
        description: 'Add a card to a board, with optional fields such as Status or Author',
        inputSchema: { doc: docArg, board: boardArg, title: z.string().min(1), fields: fieldsArg, workspace: workspaceArg },
        annotations: write,
    }, (args) => run(async () =>
    {
        const result = await addBoardCard(ctx, target(args), args.title, args.fields ?? {});
        return text(`Added card ${result.cardId}\n\n${boardText(result.board)}`);
    }));

    server.registerTool('update_card', {
        description: 'Change a card title and/or fields',
        inputSchema: {
            doc: docArg,
            board: boardArg,
            card: z.string().describe('Card id or title'),
            title: z.string().optional(),
            fields: fieldsArg,
            workspace: workspaceArg,
        },
        annotations: write,
    }, (args) => run(async () =>
    {
        const result = await updateBoardCard(ctx, target(args), args.card, args.title, args.fields ?? {});
        return text(`Updated card ${result.cardId}\n\n${boardText(result.board)}`);
    }));

    server.registerTool('move_card', {
        description: 'Move a card to another Kanban lane (sets the lane field, usually Status)',
        inputSchema: {
            doc: docArg,
            board: boardArg,
            card: z.string().describe('Card id or title'),
            lane: z.string().describe('Lane name, for example "In Progress"'),
            workspace: workspaceArg,
        },
        annotations: write,
    }, (args) => run(async () =>
    {
        const result = await moveBoardCard(ctx, target(args), args.card, args.lane);
        return text(`Moved card ${result.cardId} to ${result.laneField} = ${args.lane}\n\n${boardText(result.board)}`);
    }));

    server.registerTool('delete_card', {
        description: 'Delete a card from a board',
        inputSchema: { doc: docArg, board: boardArg, card: z.string().describe('Card id or title'), workspace: workspaceArg },
        annotations: destructive,
    }, (args) => run(async () => json(await deleteBoardCard(ctx, target(args), args.card))));

    return server;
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

// Cards grouped by lane, easier for an agent to read than the raw table
export function boardText(board: Board): string
{
    const fields = board.columns.filter((column) => column.type !== 'title');
    const lines = [
        `Board "${board.title}" (${board.blockId}) in doc ${board.docId}`,
        `Fields: ${fields.map((column) => column.options
            ? `${column.name} [${column.options.map((option) => option.value).join(' | ')}]`
            : `${column.name} (${column.type})`).join(', ') || 'none'}`,
    ];

    const cardLine = (card: Board['cards'][number]): string =>
    {
        const values = fields
            .filter((column) => column.name !== board.laneField && formatValue(card.fields[column.name]) !== '')
            .map((column) => `${column.name}: ${formatValue(card.fields[column.name])}`);
        return `  - ${card.title}  [${card.id}]${values.length > 0 ? `  (${values.join(', ')})` : ''}`;
    };

    if (board.laneField === undefined)
    {
        lines.push('Cards:', ...board.cards.map(cardLine));
        return lines.join('\n');
    }

    const laneColumn = board.columns.find((column) => column.name === board.laneField);
    const lanes = [...(laneColumn?.options?.map((option) => option.value) ?? [])];

    for (const lane of lanes)
    {
        const cards = board.cards.filter((card) => card.fields[board.laneField!] === lane);
        lines.push(`${lane} (${cards.length}):`, ...cards.map(cardLine));
    }

    const loose = board.cards.filter((card) => !lanes.includes(String(card.fields[board.laneField!] ?? '')));

    if (loose.length > 0)
    {
        lines.push(`No ${board.laneField} (${loose.length}):`, ...loose.map(cardLine));
    }

    return lines.join('\n');
}

async function run(work: () => Promise<CallToolResult>): Promise<CallToolResult>
{
    try
    {
        return await work();
    }
    catch (error)
    {
        if (error instanceof AffineToolError)
        {
            const hint = error.hint ? `\nHint: ${error.hint}` : '';
            return { isError: true, content: [{ type: 'text', text: `${error.errorCode}: ${error.message}${hint}` }] };
        }

        return { isError: true, content: [{ type: 'text', text: `error: ${error instanceof Error ? error.message : String(error)}` }] };
    }
}

function text(value: string): CallToolResult
{
    return { content: [{ type: 'text', text: value }] };
}

function json(value: unknown): CallToolResult
{
    return text(JSON.stringify(value, null, 2));
}
