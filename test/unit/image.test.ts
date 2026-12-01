import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import * as Y from 'yjs';
import type { AffineContext } from '../../src/application/affine-context.ts';
import { withUploadedImages } from '../../src/application/image-upload.ts';
import { blobKey, dataUrl, sniffImageMime } from '../../src/domain/image/image-format.ts';
import { markdownToBlocks } from '../../src/domain/markdown/markdown-parse.ts';
import { blocksToMarkdown } from '../../src/domain/markdown/markdown-render.ts';
import { createPage, readPage } from '../../src/infrastructure/affine/page-doc.ts';
import { loadImage } from '../../src/infrastructure/image-source.ts';
import { TINY_PNG } from '../setup/images.ts';

const ascii = (text: string): Uint8Array => new TextEncoder().encode(text);

describe('image format', () =>
{
    const bom = String.fromCharCode(0xfeff);
    const cases: [string, Uint8Array, string | undefined][] = [
        ['PNG', TINY_PNG, 'image/png'],
        ['JPEG', new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]), 'image/jpeg'],
        ['GIF', ascii('GIF89a....'), 'image/gif'],
        ['WebP', ascii('RIFF\0\0\0\0WEBPVP8 '), 'image/webp'],
        ['SVG with an XML header and a byte order mark', ascii(bom + '<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"/>'), 'image/svg+xml'],
        ['plain text', ascii('hello, not an image'), undefined],
        ['an HTML error page', ascii('<!doctype html><html><body>404</body></html>'), undefined],
    ];

    for (const [name, bytes, mime] of cases)
    {
        it(`tells ${name} by its first bytes`, () =>
        {
            assert.equal(sniffImageMime(bytes), mime);
        });
    }

    it('makes blob keys like the AFFiNE editor: SHA-256 base64 with - and _, padding kept', () =>
    {
        // sha256("hello") = LPJNul+wow4m6DsqxbninhsWHlwfp0JecwQzYpOLmCQ=
        assert.equal(blobKey(ascii('hello')), 'LPJNul-wow4m6DsqxbninhsWHlwfp0JecwQzYpOLmCQ=');
    });
});

describe('image source', () =>
{
    const folder = mkdtempSync(path.join(tmpdir(), 'affine-mcp-image-'));
    const pngFile = path.join(folder, 'tiny.png');
    const textFile = path.join(folder, 'notes.png');
    writeFileSync(pngFile, TINY_PNG);
    writeFileSync(textFile, 'not really a png');

    after(() =>
    {
        rmSync(folder, { recursive: true, force: true });
    });

    it('reads a local file, a file:// URL and a data URL', async () =>
    {
        for (const source of [pngFile, pathToFileURL(pngFile).href, dataUrl('image/png', TINY_PNG)])
        {
            const image = await loadImage(source);
            assert.equal(image.mime, 'image/png', source);
            assert.deepEqual([...image.data], [...TINY_PNG], source);
        }
    });

    it('refuses a file that only has an image name', async () =>
    {
        await assert.rejects(loadImage(textFile), { errorCode: 'not_an_image' });
    });

    it('says which file is missing', async () =>
    {
        await assert.rejects(loadImage(path.join(folder, 'missing.png')), { errorCode: 'image_not_found' });
    });
});

describe('images in Markdown', () =>
{
    it('turns a line with only images into image blocks', () =>
    {
        assert.deepEqual(markdownToBlocks('![Logo](logo.png)\n![](<my shots/a b.png>)'), [
            { kind: 'image', source: 'logo.png', caption: 'Logo' },
            { kind: 'image', source: 'my shots/a b.png', caption: '' },
        ]);
    });

    it('keeps an image inside running text as a link', () =>
    {
        const [block] = markdownToBlocks('See ![chart](chart.png) here');
        assert.equal(block?.kind, 'paragraph');
    });

    it('writes an uploaded image as an affine:image block with the editor props', () =>
    {
        const doc = new Y.Doc();
        createPage(doc, 'Pics', [
            { kind: 'paragraph', type: 'text', text: [{ text: 'Above' }] },
            { kind: 'image', source: 'a.png', caption: 'Shot', sourceId: 'KEY=', size: 70 },
            { kind: 'image', source: 'not-uploaded.png', caption: '' },
        ]);
        const images = [...(doc.getMap('blocks') as Y.Map<Y.Map<unknown>>).values()]
            .filter((block) => block.get('sys:flavour') === 'affine:image');

        assert.equal(images.length, 1, 'an image that was not uploaded is not written');
        assert.equal(images[0]!.get('prop:sourceId'), 'KEY=');
        assert.equal(images[0]!.get('prop:caption'), 'Shot');
        assert.equal(images[0]!.get('prop:size'), 70);
        // Read back as a keep marker, so a later replace keeps the image
        assert.match(blocksToMarkdown(readPage(doc, 'doc1').blocks), /^Above\n\n<!-- affine:block \S+ affine:image -->\n$/);
    });

    it('uploads each image once, also inside lists, before the doc is written', async () =>
    {
        const uploads: string[] = [];
        const ctx = {
            http: {
                uploadBlob: async (_workspace: string, key: string): Promise<void> =>
                {
                    uploads.push(key);
                },
            },
        } as unknown as AffineContext;
        const png = dataUrl('image/png', TINY_PNG);
        const blocks = await withUploadedImages(ctx, 'ws', markdownToBlocks(`![a](${png})\n\n- item\n\n  ![b](${png})`));

        assert.deepEqual(uploads, [blobKey(TINY_PNG)]);
        assert.equal(blocks[0]?.kind === 'image' && blocks[0].sourceId, blobKey(TINY_PNG));
        const nested = blocks[1]?.kind === 'list' ? blocks[1].children[0] : undefined;
        assert.equal(nested?.kind === 'image' && nested.sourceId, blobKey(TINY_PNG));
    });
});
