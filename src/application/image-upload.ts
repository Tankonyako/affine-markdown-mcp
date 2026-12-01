import { blobKey } from '../domain/image/image-format.ts';
import { loadImage } from '../infrastructure/image-source.ts';
import type { DocBlock } from '../types/doc-block.types.ts';
import type { ImageFile, UploadedImage } from '../types/image.types.ts';
import type { AffineContext } from './affine-context.ts';

// Puts an image into the workspace blob storage. The same bytes always get the same key, so a repeat is harmless
export async function uploadImageFile(ctx: AffineContext, workspaceId: string, file: ImageFile): Promise<UploadedImage>
{
    const key = blobKey(file.data);
    await ctx.http.uploadBlob(workspaceId, key, file.data, file.mime);
    return { key, mime: file.mime, size: file.data.length };
}

export async function uploadImage(ctx: AffineContext, workspaceId: string, source: string): Promise<UploadedImage>
{
    return uploadImageFile(ctx, workspaceId, await loadImage(source));
}

/*
 * Uploads every new image of written Markdown (also inside lists) and fills in its blob key. Runs before the doc
 * is changed, so a missing file stops the write with nothing half written
 */
export async function withUploadedImages(ctx: AffineContext, workspaceId: string, blocks: DocBlock[]): Promise<DocBlock[]>
{
    const uploads = new Map<string, Promise<UploadedImage>>();

    const visit = async (block: DocBlock): Promise<DocBlock> =>
    {
        if (block.kind === 'image' && block.sourceId === undefined)
        {
            let upload = uploads.get(block.source);

            if (upload === undefined)
            {
                upload = uploadImage(ctx, workspaceId, block.source);
                uploads.set(block.source, upload);
            }

            const uploaded = await upload;
            return { ...block, sourceId: uploaded.key, size: uploaded.size };
        }

        if (block.kind === 'list')
        {
            return { ...block, children: await Promise.all(block.children.map(visit)) };
        }

        return block;
    };

    const out: DocBlock[] = [];

    // One after another, uploads of a long doc should not open dozens of connections at once
    for (const block of blocks)
    {
        out.push(await visit(block));
    }

    return out;
}
