/*
 * Runs the real server over stdio against a real AFFiNE, in a throwaway workspace.
 * Opt in: needs .env with the bot login and AFFINE_TEST_WORKSPACE_ID (scripts/setup-bot.ts makes both).
 * Never point AFFINE_TEST_WORKSPACE_ID at a workspace with real content, the test writes and trashes docs
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadConfig, loadDotEnv } from '../../src/config.ts';
import { AffineHttp } from '../../src/infrastructure/affine/affine-http.ts';
import { AffineSync } from '../../src/infrastructure/affine/affine-sync.ts';
import { addBoardToPage } from '../setup/board-fixture.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
await loadDotEnv(`${ROOT}/.env`);
const WORKSPACE = process.env.AFFINE_TEST_WORKSPACE_ID;
const RUN = `${Date.now().toString(36)}`;

const SAMPLE = [
    `# Integration ${RUN}`,
    '',
    'Some **bold** text and a [link](https://example.com).',
    '',
    '- [ ] open task',
    '- [x] done task',
    '',
    '| Name | Value |',
    '| --- | --- |',
    '| a | 1 |',
    '',
].join('\n');

describe('MCP server against AFFiNE', { skip: WORKSPACE ? false : 'AFFINE_TEST_WORKSPACE_ID not set' }, () =>
{
    let client: Client;
    let docId = '';
    let folderId = '';

    async function call(name: string, args: Record<string, unknown>): Promise<string>
    {
        const result = await client.callTool({ name, arguments: { workspace: WORKSPACE, ...args } });
        const text = (result.content as { text?: string }[]).map((part) => part.text ?? '').join('\n');
        assert.equal(result.isError ?? false, false, `${name} failed: ${text}`);
        return text;
    }

    before(async () =>
    {
        const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
        client = new Client({ name: 'integration-test', version: '1.0.0' });
        await client.connect(new StdioClientTransport({ command: process.execPath, args: ['src/main.ts'], cwd: ROOT, env, stderr: 'ignore' }));
    });

    after(async () =>
    {
        if (docId)
        {
            await call('trash_doc', { doc: docId });
        }

        await client.close();
    });

    it('creates a folder and a doc in it', async () =>
    {
        folderId = JSON.parse(await call('create_folder', { name: `itest ${RUN}` })).id;
        const created = JSON.parse(await call('create_doc', { title: `Integration ${RUN}`, markdown: SAMPLE, folder: folderId }));
        docId = created.id;

        assert.equal(created.folderId, folderId);
        assert.match(await call('tree', {}), new RegExp(`itest ${RUN}[^]*Integration ${RUN}`));
    });

    it('reads the doc back as the same Markdown', async () =>
    {
        const text = await call('read_doc', { doc: `Integration ${RUN}` });
        assert.ok(text.endsWith(SAMPLE), text);
    });

    it('appends and finds the new text with search', async () =>
    {
        await call('write_doc', { doc: docId, markdown: `Appended zebra${RUN}`, mode: 'append' });
        const hits = JSON.parse(await call('search', { query: `zebra${RUN}` }));

        assert.equal(hits[0]?.id, docId);
    });

    it('manages cards on a board: add, move, rename, delete', async () =>
    {
        // No tool creates boards (they are made in the editor), so one is put in like the editor would
        const sync = new AffineSync(new AffineHttp(loadConfig()));
        await sync.change(WORKSPACE!, docId, (doc) => addBoardToPage(doc, 'Sprint', [{ title: 'Existing', status: 'Task' }]));
        sync.close();

        const boards = JSON.parse(await call('list_boards', { doc: docId }));
        assert.equal(boards.length, 1);
        assert.deepEqual(boards[0].lanes, ['Task', 'In Progress', 'Complete']);

        const added = await call('add_card', { doc: docId, title: 'New card', fields: { Status: 'in progress', Author: 'Claude' } });
        assert.match(added, /In Progress \(1\):\n {2}- New card {2}\[\w+\] {2}\(Author: Claude\)/);

        assert.match(await call('move_card', { doc: docId, card: 'New card', lane: 'Complete' }), /Complete \(1\):\n {2}- New card/);
        assert.match(await call('update_card', { doc: docId, card: 'New card', title: 'Renamed card' }), /- Renamed card/);

        await call('delete_card', { doc: docId, card: 'Renamed card' });
        const board = await call('read_board', { doc: docId });
        assert.doesNotMatch(board, /Renamed card/);
        assert.match(board, /- Existing/);
    });

    it('replace keeps the board when its section is written back', async () =>
    {
        const text = await call('read_doc', { doc: docId });
        const section = text.slice(text.indexOf('<!-- board:'), text.indexOf('<!-- /board -->') + '<!-- /board -->'.length);
        await call('write_doc', { doc: docId, mode: 'replace', markdown: `Rewritten intro\n\n${section}\n\nRewritten end` });

        const after = await call('read_doc', { doc: docId });
        assert.match(after, /Rewritten intro[^]*<!-- board:[^]*- Existing|Rewritten intro[^]*\| Existing \|/);
        assert.equal(JSON.parse(await call('list_boards', { doc: docId })).length, 1);
    });
});
