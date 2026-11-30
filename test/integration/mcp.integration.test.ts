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
    let boardDocId = '';
    let cardDocId = '';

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
        for (const id of [docId, boardDocId, cardDocId].filter(Boolean))
        {
            await call('trash_doc', { doc: id });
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
        // A board shaped like one made in the editor, so the card tools are checked on editor data too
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


    it('creates a board and changes its lanes, fields, views and card order through the tools', async () =>
    {
        boardDocId = JSON.parse(await call('create_doc', { title: `Board ${RUN}`, markdown: 'Board below', folder: folderId })).id;
        const created = await call('create_board', {
            doc: boardDocId,
            title: 'Release',
            lanes: ['Backlog', { name: 'Doing', color: 'blue' }, 'Review', 'Done'],
            fields: [{ name: 'Owner', type: 'select' }, { name: 'Points', type: 'number' }],
            tableView: true,
        });
        assert.match(created, /Views: Board \(kanban by Status\), Table \(table\)/);
        assert.match(created, /Backlog \(0\):\nDoing \(0\):\nReview \(0\):\nDone \(0\):/);

        await call('add_card', {
            doc: boardDocId,
            title: 'Write changelog',
            fields: { Status: 'Backlog', Owner: 'Ann', Points: 2 },
            description: '## Steps\n\n- [ ] collect commits\n- [x] draft',
        });
        await call('add_card', { doc: boardDocId, title: 'Tag release', fields: { Status: 'Backlog' }, position: 'top' });
        await call('add_card', { doc: boardDocId, title: 'Fix CI', fields: { Status: 'Doing' } });

        const card = await call('get_card', { doc: boardDocId, card: 'Write changelog' });
        assert.match(card, /in lane Backlog\nStatus: Backlog\nOwner: Ann\nPoints: 2\nDescription doc: [\w-]+ \S+\n\n/);
        assert.match(card, /## Steps\n\n- \[ \] collect commits\n- \[x\] draft/);
        cardDocId = /Description doc: ([\w-]+)/.exec(card)![1]!;
        // The description lives in its own doc, linked from the card title like the editor does it
        assert.match(await call('read_doc', { doc: cardDocId }), /^# Write changelog\n/);

        const edited = await call('edit_board', {
            doc: boardDocId,
            addLanes: ['Blocked'],
            renameLanes: { Review: 'QA' },
            laneOrder: ['Backlog', 'Blocked'],
            renameFields: { Points: 'Estimate' },
            addView: { mode: 'kanban', name: 'By owner', groupBy: 'Owner' },
        });
        assert.match(edited, /Added lane Blocked\nRenamed lane Review to QA\nLane order: Backlog, Blocked/);
        assert.match(edited, /By owner \(kanban by Owner\)/);

        await call('move_card', { doc: boardDocId, card: 'Fix CI', lane: 'Backlog', position: { before: 'Write changelog' } });
        const lines = (await call('read_board', { doc: boardDocId })).split('\n');
        const from = lines.findIndex((line) => line.startsWith('Backlog'));
        assert.deepEqual(lines.slice(from).map((line) => line.replace(/ {2}\[.*$/, '')), [
            'Backlog (3):',
            '  - Tag release',
            '  - Fix CI',
            '  - Write changelog',
            'Blocked (0):',
            'Doing (0):',
            'QA (0):',
            'Done (0):',
        ]);
        assert.match(lines[from + 3]!, /\(Owner: Ann, Estimate: 2\) {2}\+description \(doc [\w-]+\)$/);
        assert.match(await call('update_card', { doc: boardDocId, card: 'Write changelog', title: 'Write the changelog' }),
            /- Write the changelog/);
        assert.match(await call('read_doc', { doc: cardDocId }), /^# Write the changelog\n/, 'renaming the card renames its doc');
    });

    it('deletes the board with its cards', async () =>
    {
        const deleted = JSON.parse(await call('delete_board', { doc: boardDocId }));
        assert.equal(deleted.cardsDeleted, 3);
        assert.deepEqual(JSON.parse(await call('list_boards', { doc: boardDocId })), []);
        assert.match(await call('read_doc', { doc: boardDocId }), /Board below\s*$/);
    });
});
