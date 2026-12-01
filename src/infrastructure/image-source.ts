import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sniffImageMime } from '../domain/image/image-format.ts';
import type { ImageFile } from '../types/image.types.ts';
import { AffineToolError } from '../types/result.types.ts';

// AFFiNE's own limit for one blob on a free self-hosted workspace is in this range, bigger files fail there anyway
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 30000;
const SOURCE_HINT = 'Give a local file path, an http(s) URL or a data: URL of a PNG, JPEG, GIF, WebP, AVIF or SVG image';

/*
 * Reads an image from a local path (absolute, relative to the working folder, or file://), an http(s) URL
 * or a data: URL. Only real images pass: the type comes from the first bytes
 */
export async function loadImage(source: string): Promise<ImageFile>
{
    const trimmed = source.trim();

    if (trimmed === '')
    {
        throw new AffineToolError('image_source_empty', 'No image given', SOURCE_HINT);
    }

    const { data, name } = trimmed.startsWith('data:')
        ? fromDataUrl(trimmed)
        : /^https?:\/\//i.test(trimmed) ? await fromUrl(trimmed) : await fromFile(trimmed);

    if (data.length > MAX_IMAGE_BYTES)
    {
        throw tooBig(name, data.length);
    }

    const mime = sniffImageMime(data);

    if (mime === undefined)
    {
        throw new AffineToolError('not_an_image', `${name} is not an image this server can upload`, SOURCE_HINT);
    }

    return { data, mime, name };
}

function fromDataUrl(source: string): { data: Uint8Array; name: string }
{
    const comma = source.indexOf(',');

    if (comma < 0)
    {
        throw new AffineToolError('bad_data_url', 'The data: URL has no comma before its content', SOURCE_HINT);
    }

    const header = source.slice(5, comma);
    const payload = source.slice(comma + 1);
    const data = header.endsWith(';base64')
        ? Buffer.from(payload, 'base64')
        : Buffer.from(decodeURIComponent(payload), 'utf8');
    return { data: new Uint8Array(data), name: 'data: URL' };
}

async function fromUrl(source: string): Promise<{ data: Uint8Array; name: string }>
{
    let response: Response;

    try
    {
        response = await fetch(source, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), redirect: 'follow' });
    }
    catch (error)
    {
        throw new AffineToolError('image_download_failed', `Could not download ${source}: ${error instanceof Error ? error.message : String(error)}`);
    }

    if (!response.ok)
    {
        throw new AffineToolError('image_download_failed', `${source} answered HTTP ${response.status}`);
    }

    const declared = Number(response.headers.get('content-length') ?? 0);

    if (declared > MAX_IMAGE_BYTES)
    {
        throw tooBig(source, declared);
    }

    const name = decodeURIComponent(new URL(source).pathname.split('/').pop() || source);
    return { data: new Uint8Array(await response.arrayBuffer()), name };
}

async function fromFile(source: string): Promise<{ data: Uint8Array; name: string }>
{
    const file = source.startsWith('file://') ? fileURLToPath(source) : path.resolve(process.cwd(), source);
    const info = await stat(file).catch(() => undefined);

    if (info === undefined || !info.isFile())
    {
        throw new AffineToolError('image_not_found', `No file ${file}`, SOURCE_HINT);
    }

    if (info.size > MAX_IMAGE_BYTES)
    {
        throw tooBig(file, info.size);
    }

    return { data: new Uint8Array(await readFile(file)), name: path.basename(file) };
}

function tooBig(name: string, bytes: number): AffineToolError
{
    const mb = (value: number): string => (value / 1024 / 1024).toFixed(1);
    return new AffineToolError('image_too_big', `${name} is ${mb(bytes)} MB, the limit is ${mb(MAX_IMAGE_BYTES)} MB`,
        'Use a smaller or compressed image');
}
