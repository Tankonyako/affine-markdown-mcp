#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createMcpServer } from './api/mcp-server.ts';
import { loadConfig } from './config.ts';
import { AffineHttp } from './infrastructure/affine/affine-http.ts';
import { AffineSync } from './infrastructure/affine/affine-sync.ts';
import { WorkspaceStore } from './infrastructure/affine/workspace-store.ts';

/*
 * Wires the pieces by hand and serves MCP over stdio. stdout belongs to the protocol,
 * so anything for a human goes to stderr
 */
async function main(): Promise<void>
{
    const config = loadConfig();
    const http = new AffineHttp(config);
    const sync = new AffineSync(http);
    const store = new WorkspaceStore(sync);
    const readOnly = /^(1|true|yes)$/i.test(process.env.AFFINE_READ_ONLY ?? '');
    const server = createMcpServer({ http, sync, store, defaultWorkspaceId: config.defaultWorkspaceId }, { readOnly });

    const shutdown = (): void =>
    {
        sync.close();
        process.exit(0);
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
    process.stdin.on('close', shutdown);

    await server.connect(new StdioServerTransport());
    console.error(`affine-markdown-mcp ready, ${config.baseUrl} as ${config.email}${readOnly ? ' (read only)' : ''}`);
}

main().catch((error: unknown) =>
{
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
});
