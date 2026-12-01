import { createHash } from 'node:crypto';

const SNIFF_TEXT_BYTES = 1024;

/*
 * Image type from the first bytes, not from the file name or a Content-Type header, so a text file or an
 * HTML error page is never uploaded as an image. undefined = not an image this server accepts
 */
export function sniffImageMime(bytes: Uint8Array): string | undefined
{
    const starts = (...values: number[]): boolean => values.every((value, i) => bytes[i] === value);
    const ascii = (from: number, length: number): string => String.fromCharCode(...bytes.subarray(from, from + length));

    if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a))
    {
        return 'image/png';
    }

    if (starts(0xff, 0xd8, 0xff))
    {
        return 'image/jpeg';
    }

    if (ascii(0, 4) === 'GIF8')
    {
        return 'image/gif';
    }

    if (ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP')
    {
        return 'image/webp';
    }

    if (ascii(4, 8) === 'ftypavif' || ascii(4, 8) === 'ftypavis')
    {
        return 'image/avif';
    }

    if (ascii(0, 2) === 'BM')
    {
        return 'image/bmp';
    }

    if (starts(0x00, 0x00, 0x01, 0x00))
    {
        return 'image/x-icon';
    }

    // TextDecoder drops a leading byte order mark itself
    const head = new TextDecoder().decode(bytes.subarray(0, SNIFF_TEXT_BYTES)).trimStart();

    if ((head.startsWith('<svg') || head.startsWith('<?xml') || head.startsWith('<!--')) && head.includes('<svg'))
    {
        return 'image/svg+xml';
    }

    return undefined;
}

/*
 * Blob key the way the AFFiNE editor makes it (blocksuite `sha`): SHA-256 as base64 with + and / swapped for
 * - and _, padding kept. The same picture gets the same key, so uploading it twice stores it once
 */
export function blobKey(bytes: Uint8Array): string
{
    return createHash('sha256').update(bytes).digest('base64').replace(/\+/g, '-').replace(/\//g, '_');
}

export function dataUrl(mime: string, bytes: Uint8Array): string
{
    return `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`;
}
