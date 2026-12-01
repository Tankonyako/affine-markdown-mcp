import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { AffineContext } from '../application/affine-context.ts';
import { type IconChange, setDocCover, setDocIcon, setWorkspaceLogo } from '../application/image.use-cases.ts';
import { AffineToolError } from '../types/result.types.ts';
import { json, run, WRITE } from './tool-result.ts';

const workspaceArg = z.string().optional().describe('Workspace id or name, leave out for the default workspace');
const imageArg = z.string()
    .describe('Image as a local file path, an http(s) URL or a data: URL (PNG, JPEG, GIF, WebP, AVIF, SVG; up to 20 MB)');
const removeArg = z.boolean().optional().describe('true removes it');

export function registerImageTools(server: McpServer, ctx: AffineContext): void
{
    server.registerTool('set_doc_icon', {
        description: 'Icon of a doc (shown in the sidebar, tabs and before the title): an emoji or an uploaded image. '
            + 'With card, the icon of that card on the board in doc (its title shows the icon). Image icons need a web app '
            + 'that shows them (upstream AFFiNE 0.27 shows emoji only)',
        inputSchema: {
            doc: z.string().describe('Doc id or title; with card, the doc that holds the board'),
            card: z.string().optional().describe('Card id or title, to set the icon of a card'),
            board: z.string().optional().describe('Board block id or title, leave out when the doc has one board'),
            emoji: z.string().optional().describe('One emoji, for example "🚀"'),
            image: imageArg.optional(),
            remove: removeArg,
            workspace: workspaceArg,
        },
        annotations: WRITE,
    }, ({ doc, card, board, emoji, image, remove, workspace }) => run(async () =>
    {
        const change = oneOf<IconChange>({ emoji, image, remove }, () =>
            emoji !== undefined ? { emoji } : image !== undefined ? { image } : null);
        return json(await setDocIcon(ctx, { doc, card, board, workspace }, change));
    }));

    server.registerTool('set_doc_cover', {
        description: 'Cover image of a doc (the wide picture above the title), uploaded to the workspace',
        inputSchema: { doc: z.string().describe('Doc id or title'), image: imageArg.optional(), remove: removeArg, workspace: workspaceArg },
        annotations: WRITE,
    }, ({ doc, image, remove, workspace }) => run(async () =>
    {
        const source = oneOf<string | null>({ image, remove }, () => image ?? null);
        return json(await setDocCover(ctx, workspace, doc, source));
    }));

    server.registerTool('set_workspace_logo', {
        description: 'Workspace logo (avatar in the sidebar and the workspace list), uploaded to the workspace',
        inputSchema: { image: imageArg.optional(), remove: removeArg, workspace: workspaceArg },
        annotations: WRITE,
    }, ({ image, remove, workspace }) => run(async () =>
    {
        const source = oneOf<string | null>({ image, remove }, () => image ?? null);
        return json(await setWorkspaceLogo(ctx, workspace, source));
    }));
}

// Exactly one of the choices must be given (remove counts only when true)
function oneOf<T>(choices: Record<string, unknown>, pick: () => T): T
{
    const given = Object.entries(choices).filter(([name, value]) => name === 'remove' ? value === true : value !== undefined);

    if (given.length !== 1)
    {
        throw new AffineToolError('bad_arguments', `Give exactly one of ${Object.keys(choices).join(', ')}`,
            given.length === 0 ? 'remove: true clears it' : `Got ${given.map(([name]) => name).join(' and ')}`);
    }

    return pick();
}
