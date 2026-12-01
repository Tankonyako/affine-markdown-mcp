import { readFileSync } from 'node:fs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { AffineContext } from '../application/affine-context.ts';
import { listWorkspaces } from '../application/affine-context.ts';
import { createDoc, createFolder, moveDoc, readDoc, trashDoc, writeDoc } from '../application/doc.use-cases.ts';
import { searchDocs, treeToText, workspaceTree } from '../application/workspace.use-cases.ts';
import { registerBoardTools } from './board-tools.ts';
import { registerImageTools } from './image-tools.ts';
import { DESTRUCTIVE, json, READ, run, text, WRITE } from './tool-result.ts';

/* package.json is two folders up from both src/api and dist/api, so the sources and the npm package read the same file.
   The release workflow bumps only package.json */
const PACKAGE = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { name: string; version: string };

export const SERVER_NAME = PACKAGE.name;
export const SERVER_VERSION = PACKAGE.version;

const INSTRUCTIONS = `AFFiNE workspace: docs as Markdown, a folder tree and Kanban boards.
- Start with tree to see folders and docs. Docs and folders can be named by id or by title.
- read_doc gives Markdown. Boards and blocks Markdown cannot show (images, embeds) appear as <!-- board:... --> / <!-- affine:block ... --> markers. Keep those markers when you write the doc back with mode "replace", they keep the board or block in place. Removing a marker removes that block.
- Boards: read_board shows cards lane by lane in board order, get_card adds the Markdown inside a card. Change cards only with add_card, update_card, move_card, delete_card. move_card sets the lane field (usually Status) and can place the card (top, bottom, before or after a card). New select values (a new status or author) are added to the board automatically.
- create_board adds a Kanban board to a doc. edit_board changes its fields, lanes (add, rename, recolor, reorder, delete with moveTo) and views. delete_board removes it with its cards.
- write_doc mode "append" adds to the end, "replace" rewrites the whole body.
- Images: in Markdown for create_doc, write_doc and card descriptions, a line with only ![caption](file path or URL) becomes an image block; the file is uploaded to the workspace (use <...> around paths with spaces). set_doc_icon (emoji or image, also for a card on a board), set_doc_cover and set_workspace_logo set pictures.`;

const workspaceArg = z.string().optional().describe('Workspace id or name, leave out for the default workspace');
const docArg = z.string().describe('Doc id or title');

export interface ServerOptions
{
    // Registers only the tools that read, for agents that should not change anything
    readOnly: boolean;
}

export function createMcpServer(ctx: AffineContext, options: ServerOptions): McpServer
{
    const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION }, { instructions: INSTRUCTIONS });

    server.registerTool('list_workspaces', {
        description: 'Workspaces the bot user can open, with id, name and role',
        annotations: READ,
    }, () => run(async () => json(await listWorkspaces(ctx))));

    server.registerTool('tree', {
        description: 'Folder tree of a workspace with every doc (id and title), like the AFFiNE sidebar',
        inputSchema: { workspace: workspaceArg },
        annotations: READ,
    }, ({ workspace }) => run(async () => text(treeToText(await workspaceTree(ctx, workspace)))));

    server.registerTool('search', {
        description: 'Find docs whose title or text contains the words, with short snippets',
        inputSchema: {
            query: z.string().min(1),
            workspace: workspaceArg,
            limit: z.number().int().min(1).max(50).optional().describe('Most hits to return, default 10'),
        },
        annotations: READ,
    }, ({ query, workspace, limit }) => run(async () => json(await searchDocs(ctx, workspace, query, limit ?? 10))));

    server.registerTool('read_doc', {
        description: 'A doc as Markdown, with its id and link',
        inputSchema: { doc: docArg, workspace: workspaceArg },
        annotations: READ,
    }, ({ doc, workspace }) => run(async () =>
    {
        const result = await readDoc(ctx, workspace, doc);
        return text(`# ${result.title}\n<!-- doc ${result.id} ${result.url} -->\n\n${result.markdown}`);
    }));

    registerBoardTools(server, ctx, options.readOnly);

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
        annotations: WRITE,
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
        annotations: DESTRUCTIVE,
    }, ({ doc, markdown, mode, title, workspace }) => run(async () => json(await writeDoc(ctx, workspace, doc, markdown, mode, title))));

    server.registerTool('trash_doc', {
        description: 'Move a doc to the AFFiNE trash, or restore it with restore=true. Nothing is deleted for good',
        inputSchema: { doc: docArg, restore: z.boolean().optional(), workspace: workspaceArg },
        annotations: DESTRUCTIVE,
    }, ({ doc, restore, workspace }) => run(async () => json(await trashDoc(ctx, workspace, doc, restore === true))));

    server.registerTool('create_folder', {
        description: 'New sidebar folder, at the top or inside another folder',
        inputSchema: { name: z.string().min(1), parent: z.string().optional().describe('Parent folder id or name'), workspace: workspaceArg },
        annotations: WRITE,
    }, ({ name, parent, workspace }) => run(async () => json(await createFolder(ctx, workspace, name, parent))));

    server.registerTool('move_doc', {
        description: 'Put a doc into a folder (moves it out of its current folder)',
        inputSchema: { doc: docArg, folder: z.string().describe('Folder id or name'), workspace: workspaceArg },
        annotations: WRITE,
    }, ({ doc, folder, workspace }) => run(async () => json(await moveDoc(ctx, workspace, doc, folder))));

    registerImageTools(server, ctx);

    return server;
}
