import { dataUrl } from '../domain/image/image-format.ts';
import { loadImage } from '../infrastructure/image-source.ts';
import type { DocIcon } from '../types/image.types.ts';
import { AffineToolError } from '../types/result.types.ts';
import { type AffineContext, docUrl, resolveDoc, resolveWorkspace } from './affine-context.ts';
import { cardDoc } from './board.use-cases.ts';
import { uploadImage, uploadImageFile } from './image-upload.ts';

/*
 * Small icons go into the icon itself as a data URL (synced with it, shown offline), bigger ones into the blob
 * storage with a server URL. The web app crops image icons to a square of 128 px, so 96 KB is plenty
 */
const ICON_INLINE_MAX_BYTES = 96 * 1024;
const EMOJI_MAX_LENGTH = 16;

export interface IconTarget
{
    workspace?: string;
    doc: string;
    // With card, doc is the doc with the board and the icon goes to that card
    card?: string;
    board?: string;
}

export type IconChange = { emoji: string } | { image: string } | null;

export interface IconResult
{
    docId: string;
    url: string;
    icon: 'emoji' | 'image' | 'removed';
    // Where the image went: inside the icon (data URL) or the blob storage
    stored?: 'inline' | 'blob';
    cardId?: string;
    createdCardDoc?: boolean;
}

export async function setDocIcon(ctx: AffineContext, target: IconTarget, change: IconChange): Promise<IconResult>
{
    const { workspaceId, docId, card } = await iconDoc(ctx, target);
    const base = { docId, url: docUrl(ctx, workspaceId, docId), ...card };

    if (change === null)
    {
        await ctx.store.setDocIcon(workspaceId, docId, null);
        return { ...base, icon: 'removed' };
    }

    if ('emoji' in change)
    {
        const unicode = change.emoji.trim();

        if (unicode === '' || unicode.length > EMOJI_MAX_LENGTH)
        {
            throw new AffineToolError('bad_emoji', 'emoji must be one emoji, for example "🚀"');
        }

        await ctx.store.setDocIcon(workspaceId, docId, { type: 'emoji', unicode });
        return { ...base, icon: 'emoji' };
    }

    const file = await loadImage(change.image);
    let icon: DocIcon;
    let stored: 'inline' | 'blob';

    if (file.data.length <= ICON_INLINE_MAX_BYTES)
    {
        icon = { type: 'blob', url: dataUrl(file.mime, file.data) };
        stored = 'inline';
    }
    else
    {
        const uploaded = await uploadImageFile(ctx, workspaceId, file);
        icon = { type: 'blob', url: blobPath(workspaceId, uploaded.key) };
        stored = 'blob';
    }

    await ctx.store.setDocIcon(workspaceId, docId, icon);
    return { ...base, icon: 'image', stored };
}

export async function setDocCover(ctx: AffineContext, workspaceRef: string | undefined, docRef: string,
    image: string | null): Promise<{ docId: string; url: string; cover: string | null }>
{
    const workspaceId = await resolveWorkspace(ctx, workspaceRef);
    const meta = await resolveDoc(ctx, workspaceId, docRef);
    const key = image === null ? null : (await uploadImage(ctx, workspaceId, image)).key;
    await ctx.store.setDocCover(workspaceId, meta.id, key);
    return { docId: meta.id, url: docUrl(ctx, workspaceId, meta.id), cover: key };
}

export async function setWorkspaceLogo(ctx: AffineContext, workspaceRef: string | undefined,
    image: string | null): Promise<{ workspaceId: string; logo: string | null }>
{
    const workspaceId = await resolveWorkspace(ctx, workspaceRef);
    const key = image === null ? null : (await uploadImage(ctx, workspaceId, image)).key;
    await ctx.store.setWorkspaceAvatar(workspaceId, key);
    return { workspaceId, logo: key };
}

async function iconDoc(ctx: AffineContext, target: IconTarget)
    : Promise<{ workspaceId: string; docId: string; card: { cardId?: string; createdCardDoc?: boolean } }>
{
    if (target.card !== undefined)
    {
        const found = await cardDoc(ctx, { workspace: target.workspace, doc: target.doc, board: target.board }, target.card);
        return { workspaceId: found.workspaceId, docId: found.docId, card: { cardId: found.cardId, createdCardDoc: found.created } };
    }

    const workspaceId = await resolveWorkspace(ctx, target.workspace);
    const meta = await resolveDoc(ctx, workspaceId, target.doc);
    return { workspaceId, docId: meta.id, card: {} };
}

// Same path the web app loads blobs from, relative so it works on any host the workspace is opened on
function blobPath(workspaceId: string, key: string): string
{
    return `/api/workspaces/${workspaceId}/blobs/${encodeURIComponent(key)}`;
}
