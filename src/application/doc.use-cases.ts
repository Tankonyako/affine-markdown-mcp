import { markdownToBlocks } from '../domain/markdown/markdown-parse.ts';
import { blocksToMarkdown } from '../domain/markdown/markdown-render.ts';
import { createPage, readPage, setPageTitle, type WriteMode, writePage } from '../infrastructure/affine/page-doc.ts';
import { newDocId } from '../infrastructure/affine/yjs-values.ts';
import { AffineToolError } from '../types/result.types.ts';
import { type AffineContext, docUrl, resolveDoc, resolveWorkspace } from './affine-context.ts';
import { withUploadedImages } from './image-upload.ts';

export interface DocText
{
    id: string;
    title: string;
    url: string;
    markdown: string;
}

export async function readDoc(ctx: AffineContext, workspaceRef: string | undefined, docRef: string): Promise<DocText>
{
    const workspaceId = await resolveWorkspace(ctx, workspaceRef);
    const meta = await resolveDoc(ctx, workspaceId, docRef);
    const doc = await ctx.sync.loadDoc(workspaceId, meta.id);

    if (doc === null)
    {
        throw new AffineToolError('doc_not_found', `Doc ${meta.id} is listed but has no content on the server`);
    }

    try
    {
        const page = readPage(doc, meta.id);
        return {
            id: meta.id,
            title: page.title || meta.title,
            url: docUrl(ctx, workspaceId, meta.id),
            markdown: blocksToMarkdown(page.blocks),
        };
    }
    finally
    {
        doc.destroy();
    }
}

export interface WriteResult
{
    id: string;
    title: string;
    url: string;
    changed: boolean;
    keptBlocks: number;
    warnings: string[];
}

export async function writeDoc(ctx: AffineContext, workspaceRef: string | undefined, docRef: string,
    markdown: string, mode: WriteMode, title: string | undefined): Promise<WriteResult>
{
    const workspaceId = await resolveWorkspace(ctx, workspaceRef);
    const meta = await resolveDoc(ctx, workspaceId, docRef);
    const blocks = await withUploadedImages(ctx, workspaceId, markdownToBlocks(markdown));

    const { changed, result } = await ctx.sync.change(workspaceId, meta.id, (doc) =>
    {
        if (title !== undefined)
        {
            setPageTitle(doc, title);
        }

        return writePage(doc, blocks, mode);
    });

    if (changed)
    {
        await ctx.store.touchDoc(workspaceId, meta.id, title === undefined ? {} : { title });
    }

    const warnings = result.missingKeeps.map((id) => mode === 'append'
        ? `Marker for block ${id} ignored, append cannot move existing blocks`
        : `Block ${id} from a marker is not in this doc, nothing kept for it`);

    return {
        id: meta.id,
        title: title ?? meta.title,
        url: docUrl(ctx, workspaceId, meta.id),
        changed,
        keptBlocks: result.kept,
        warnings,
    };
}

export async function createDoc(ctx: AffineContext, workspaceRef: string | undefined, title: string,
    markdown: string, folderRef: string | undefined): Promise<{ id: string; url: string; folderId: string | undefined }>
{
    const workspaceId = await resolveWorkspace(ctx, workspaceRef);
    const folderId = folderRef === undefined ? undefined : await resolveFolder(ctx, workspaceId, folderRef);
    const docId = newDocId();
    const blocks = await withUploadedImages(ctx, workspaceId, markdownToBlocks(markdown));

    await ctx.sync.change(workspaceId, docId, (doc) =>
    {
        createPage(doc, title, blocks);
    }, true);
    await ctx.store.registerDoc(workspaceId, docId, title);

    if (folderId !== undefined)
    {
        await ctx.store.placeDoc(workspaceId, docId, folderId, newDocId());
    }

    return { id: docId, url: docUrl(ctx, workspaceId, docId), folderId };
}

// Trash is reversible from the AFFiNE trash page, nothing here deletes a doc for good
export async function trashDoc(ctx: AffineContext, workspaceRef: string | undefined, docRef: string,
    restore: boolean): Promise<{ id: string; title: string }>
{
    const workspaceId = await resolveWorkspace(ctx, workspaceRef);
    const meta = await resolveDoc(ctx, workspaceId, docRef);
    await ctx.store.touchDoc(workspaceId, meta.id, { trash: !restore });
    return { id: meta.id, title: meta.title };
}

export async function createFolder(ctx: AffineContext, workspaceRef: string | undefined, name: string,
    parentRef: string | undefined): Promise<{ id: string; parentId: string | null }>
{
    const workspaceId = await resolveWorkspace(ctx, workspaceRef);
    const parentId = parentRef === undefined ? null : await resolveFolder(ctx, workspaceId, parentRef);
    const id = newDocId();
    await ctx.store.createFolder(workspaceId, name, parentId, id);
    return { id, parentId };
}

export async function moveDoc(ctx: AffineContext, workspaceRef: string | undefined, docRef: string,
    folderRef: string): Promise<{ id: string; folderId: string }>
{
    const workspaceId = await resolveWorkspace(ctx, workspaceRef);
    const meta = await resolveDoc(ctx, workspaceId, docRef);
    const folderId = await resolveFolder(ctx, workspaceId, folderRef);
    await ctx.store.placeDoc(workspaceId, meta.id, folderId, newDocId());
    return { id: meta.id, folderId };
}

// Folder by id or name, a name must match one folder only
async function resolveFolder(ctx: AffineContext, workspaceId: string, ref: string): Promise<string>
{
    const folders = (await ctx.store.folderNodes(workspaceId)).filter((node) => node.type === 'folder');
    const byId = folders.find((folder) => folder.id === ref);

    if (byId !== undefined)
    {
        return byId.id;
    }

    const byName = folders.filter((folder) => folder.data.trim().toLowerCase() === ref.trim().toLowerCase());

    if (byName.length === 1)
    {
        return byName[0]!.id;
    }

    throw new AffineToolError(byName.length === 0 ? 'folder_not_found' : 'folder_ambiguous',
        byName.length === 0 ? `No folder "${ref}"` : `${byName.length} folders are named "${ref}"`,
        'Use tree to see folder ids');
}
