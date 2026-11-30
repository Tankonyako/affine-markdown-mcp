import type { AffineHttp } from '../infrastructure/affine/affine-http.ts';
import type { AffineSync } from '../infrastructure/affine/affine-sync.ts';
import type { WorkspaceStore } from '../infrastructure/affine/workspace-store.ts';
import { AffineToolError } from '../types/result.types.ts';
import type { DocMeta, WorkspaceSummary } from '../types/workspace.types.ts';

export interface AffineContext
{
    http: AffineHttp;
    sync: AffineSync;
    store: WorkspaceStore;
    defaultWorkspaceId: string | undefined;
}

export async function listWorkspaces(ctx: AffineContext): Promise<WorkspaceSummary[]>
{
    const answer = await ctx.http.graphql<{ workspaces: { id: string; role: string }[] }>('{ workspaces { id role } }');
    const out: WorkspaceSummary[] = [];

    for (const workspace of answer.workspaces)
    {
        out.push({ id: workspace.id, name: await ctx.store.workspaceName(workspace.id), role: workspace.role });
    }

    return out;
}

/*
 * Workspace by id or name. Without one the default from the config is used, and when there
 * is no default but the bot is in only one workspace, that one
 */
export async function resolveWorkspace(ctx: AffineContext, ref: string | undefined): Promise<string>
{
    if (ref === undefined || ref.trim() === '')
    {
        if (ctx.defaultWorkspaceId !== undefined)
        {
            return ctx.defaultWorkspaceId;
        }

        const all = await listWorkspaces(ctx);

        if (all.length === 1)
        {
            return all[0]!.id;
        }

        throw new AffineToolError('workspace_required', 'Name a workspace, there is no default',
            `Workspaces: ${all.map((workspace) => `${workspace.name} (${workspace.id})`).join(', ')}`);
    }

    if (/^[0-9a-f-]{36}$/i.test(ref))
    {
        return ref;
    }

    const all = await listWorkspaces(ctx);
    const found = all.find((workspace) => workspace.name.toLowerCase() === ref.trim().toLowerCase());

    if (found === undefined)
    {
        throw new AffineToolError('workspace_not_found', `No workspace "${ref}"`,
            `Workspaces: ${all.map((workspace) => workspace.name).join(', ')}`);
    }

    return found.id;
}

/*
 * Doc by id, exact title (any case) or a title part that matches one doc only.
 * Trashed docs are only found by id
 */
export async function resolveDoc(ctx: AffineContext, workspaceId: string, ref: string): Promise<DocMeta>
{
    const docs = await ctx.store.listDocs(workspaceId);
    const byId = docs.find((doc) => doc.id === ref);

    if (byId !== undefined)
    {
        return byId;
    }

    const wanted = ref.trim().toLowerCase();
    const live = docs.filter((doc) => !doc.trash);
    const exact = live.filter((doc) => doc.title.trim().toLowerCase() === wanted);
    const candidates = exact.length > 0 ? exact : live.filter((doc) => doc.title.toLowerCase().includes(wanted));

    if (candidates.length === 1)
    {
        return candidates[0]!;
    }

    if (candidates.length === 0)
    {
        throw new AffineToolError('doc_not_found', `No doc "${ref}"`, 'Use tree or search to find the doc id');
    }

    throw new AffineToolError('doc_ambiguous', `"${ref}" matches ${candidates.length} docs`,
        `Use one of the ids: ${candidates.map((doc) => `${doc.title || '(untitled)'} = ${doc.id}`).join(', ')}`);
}

export function docUrl(ctx: AffineContext, workspaceId: string, docId: string): string
{
    return `${ctx.http.baseUrl}/workspace/${workspaceId}/${docId}`;
}
