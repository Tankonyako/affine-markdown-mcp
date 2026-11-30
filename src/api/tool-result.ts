import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { AffineToolError } from '../types/result.types.ts';

export const READ = { readOnlyHint: true, openWorldHint: false };
export const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
export const DESTRUCTIVE = { readOnlyHint: false, destructiveHint: true, openWorldHint: false };

// Known errors become a tool answer the agent can act on (code, message, hint) instead of a crash
export async function run(work: () => Promise<CallToolResult>): Promise<CallToolResult>
{
    try
    {
        return await work();
    }
    catch (error)
    {
        if (error instanceof AffineToolError)
        {
            const hint = error.hint ? `\nHint: ${error.hint}` : '';
            return { isError: true, content: [{ type: 'text', text: `${error.errorCode}: ${error.message}${hint}` }] };
        }

        return { isError: true, content: [{ type: 'text', text: `error: ${error instanceof Error ? error.message : String(error)}` }] };
    }
}

export function text(value: string): CallToolResult
{
    return { content: [{ type: 'text', text: value }] };
}

export function json(value: unknown): CallToolResult
{
    return text(JSON.stringify(value, null, 2));
}
