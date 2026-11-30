/*
 * Errors the agent can act on. The MCP layer turns them into a tool result with the hint,
 * so the agent sees what to do next instead of a stack trace
 */
export class AffineToolError extends Error
{
    readonly errorCode: string;
    readonly hint: string | undefined;

    constructor(errorCode: string, message: string, hint?: string)
    {
        super(message);
        this.name = 'AffineToolError';
        this.errorCode = errorCode;
        this.hint = hint;
    }
}
