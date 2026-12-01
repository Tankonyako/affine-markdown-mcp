/*
 * Image tools and images in Markdown against a real AFFiNE, in the throwaway workspace (AFFINE_TEST_WORKSPACE_ID).
 * Opt in like mcp.integration.test.ts. Uploads a 1x1 PNG, sets icons and a cover on test docs, sets and then puts
 * back the logo of the test workspace, and trashes its docs at the end
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import type * as Y from 'yjs';
import { loadConfig, loadDotEnv } from '../../src/config.ts';
import { blobKey, dataUrl } from '../../src/domain/image/image-format.ts';
import { AffineHttp } from '../../src/infrastructure/affine/affine-http.ts';
import { AffineSync } from '../../src/infrastructure/affine/affine-sync.ts';
import { WorkspaceStore } from '../../src/infrastructure/affine/workspace-store.ts';
import { TINY_PNG } from '../setup/images.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
await loadDotEnv(`${ROOT}/.env`);
const WORKSPACE = process.env.AFFINE_TEST_WORKSPACE_ID;
const RUN = `${Date.now().toString(36)}`;
const KEY = blobKey(TINY_PNG);

describe('images against AFFiNE', { skip: WORKSPACE ? false : 'AFFINE_TEST_WORKSPACE_ID not set' }, () =>
{
    const folder = mkdtempSync(path.join(tmpdir(), 'affine-mcp-itest-'));
    const pngFile = path.join(folder, 'pixel one.png');
    const textFile = path.join(folder, 'fake.png');
    const docIds: string[] = [];
    let client: Client;
    let http: AffineHttp;
    let sync: AffineSync;
    let store: WorkspaceStore;

    async function callRaw(name: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }>
    {
        const result = await client.callTool({ name, arguments: { workspace: WORKSPACE, ...args } });
        return { text: (result.content as { text?: string }[]).map((part) => part.text ?? '').join('\n'), isError: result.isError === true };
    }

    async function call(name: string, args: Record<string, unknown>): Promise<string>
    {
        const { text, isError } = await callRaw(name, args);
        assert.equal(isError, false, `${name} failed: ${text}`);
        return text;
    }

    async function blocksOf(docId: string): Promise<Y.Map<unknown>[]>
    {
        const doc = await sync.loadDoc(WORKSPACE!, docId);
        const blocks = [...(doc!.getMap('blocks') as Y.Map<Y.Map<unknown>>).values()];
        doc!.destroy();
        return blocks;
    }

    before(async () =>
    {
        writeFileSync(pngFile, TINY_PNG);
        writeFileSync(textFile, 'only the name says png');
        const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
        client = new Client({ name: 'integration-test-images', version: '1.0.0' });
        await client.connect(new StdioClientTransport({ command: process.execPath, args: ['src/main.ts'], cwd: ROOT, env, stderr: 'ignore' }));
        http = new AffineHttp(loadConfig());
        sync = new AffineSync(http);
        store = new WorkspaceStore(sync);
    });

    after(async () =>
    {
        for (const id of docIds)
        {
            await call('trash_doc', { doc: id });
        }

        await client.close();
        sync.close();
        rmSync(folder, { recursive: true, force: true });
    });

    it('uploads an image from Markdown and writes an image block pointing at it', async () =>
    {
        const created = JSON.parse(await call('create_doc', {
            title: `Images ${RUN}`,
            markdown: `Above the picture\n\n![A pixel](<${pngFile.replace(/\\/g, '/')}>)\n\nBelow`,
        }));
        docIds.push(created.id);

        const image = (await blocksOf(created.id)).find((block) => block.get('sys:flavour') === 'affine:image');
        assert.equal(image?.get('prop:sourceId'), KEY);
        assert.equal(image?.get('prop:caption'), 'A pixel');

        // The file is on the server, not only referenced
        const response = await fetch(`${http.baseUrl}/api/workspaces/${WORKSPACE}/blobs/${encodeURIComponent(KEY)}`,
            { headers: { cookie: await http.cookieHeader() } });
        assert.equal(response.status, 200, 'blob download');
        assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], [...TINY_PNG]);

        // A rewrite with the marker from read_doc keeps the image block
        const markdown = await call('read_doc', { doc: created.id });
        assert.match(markdown, /<!-- affine:block \S+ affine:image -->/);
    });

    it('stops the write and names the file when it is not an image', async () =>
    {
        const { text, isError } = await callRaw('write_doc', { doc: `Images ${RUN}`, mode: 'append', markdown: `![x](<${textFile.replace(/\\/g, '/')}>)` });
        assert.equal(isError, true);
        assert.match(text, /not_an_image: .*fake\.png/);
    });

    it('sets an emoji icon, an image icon and removes it', async () =>
    {
        const docId = docIds[0]!;
        await call('set_doc_icon', { doc: docId, emoji: '🚀' });
        assert.deepEqual(await store.docIcon(WORKSPACE!, docId), { type: 'emoji', unicode: '🚀' });

        const result = JSON.parse(await call('set_doc_icon', { doc: docId, image: dataUrl('image/png', TINY_PNG) }));
        assert.equal(result.stored, 'inline');
        const icon = await store.docIcon(WORKSPACE!, docId);
        assert.equal(icon?.type, 'blob');
        assert.match(icon?.type === 'blob' ? icon.url : '', /^data:image\/png;base64,/);

        await call('set_doc_icon', { doc: docId, remove: true });
        assert.equal(await store.docIcon(WORKSPACE!, docId), null);
    });

    it('refuses an icon call with both emoji and image', async () =>
    {
        const { text, isError } = await callRaw('set_doc_icon', { doc: docIds[0]!, emoji: '🚀', image: pngFile });
        assert.equal(isError, true);
        assert.match(text, /^bad_arguments/);
    });

    it('sets and removes a doc cover', async () =>
    {
        const docId = docIds[0]!;
        assert.equal(JSON.parse(await call('set_doc_cover', { doc: docId, image: pngFile })).cover, KEY);
        assert.equal((await store.listDocs(WORKSPACE!)).find((doc) => doc.id === docId)?.cover, KEY);

        await call('set_doc_cover', { doc: docId, remove: true });
        assert.equal((await store.listDocs(WORKSPACE!)).find((doc) => doc.id === docId)?.cover, undefined);
    });

    it('gives a card an icon through its own doc, making that doc when the card has none', async () =>
    {
        const boardDoc = JSON.parse(await call('create_doc', { title: `Image board ${RUN}`, markdown: '' }));
        docIds.push(boardDoc.id);
        await call('create_board', { doc: boardDoc.id, title: 'Pictures', lanes: ['To do', 'Done'] });
        await call('add_card', { doc: boardDoc.id, title: 'Card with icon', fields: { Status: 'To do' } });

        const result = JSON.parse(await call('set_doc_icon', { doc: boardDoc.id, card: 'Card with icon', image: pngFile }));
        assert.equal(result.createdCardDoc, true);
        docIds.push(result.docId);
        assert.equal((await store.docIcon(WORKSPACE!, result.docId))?.type, 'blob');
        assert.match(await call('get_card', { doc: boardDoc.id, card: 'Card with icon' }), new RegExp(`Description doc: ${result.docId}`));
    });

    it('sets the workspace logo and puts the old one back', async () =>
    {
        const before = await store.workspaceAvatar(WORKSPACE!);
        assert.equal(JSON.parse(await call('set_workspace_logo', { image: pngFile })).logo, KEY);
        assert.equal(await store.workspaceAvatar(WORKSPACE!), KEY);

        await store.setWorkspaceAvatar(WORKSPACE!, before ?? null);
        assert.equal(await store.workspaceAvatar(WORKSPACE!), before);
    });
});
