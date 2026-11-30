export interface AffineConfig
{
    baseUrl: string;
    email: string;
    password: string;
    // Used when a tool call names no workspace
    defaultWorkspaceId: string | undefined;
}
