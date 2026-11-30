import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { describe, it } from 'node:test';
import { SERVER_NAME, SERVER_VERSION } from '../../src/api/mcp-server.ts';

describe('package', () =>
{
    it('reports the same name and version to MCP clients as package.json', async () =>
    {
        const pkg = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8')) as { name: string; version: string };
        assert.equal(SERVER_NAME, pkg.name);
        assert.equal(SERVER_VERSION, pkg.version, 'bump SERVER_VERSION in src/api/mcp-server.ts with the package version');
    });
});
