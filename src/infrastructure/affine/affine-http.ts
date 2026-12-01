import type { AffineConfig } from '../../types/config.types.ts';
import { AffineToolError } from '../../types/result.types.ts';

const HTTP_TIMEOUT_MS = 15000;
// A 20 MB image over a slow uplink
const UPLOAD_TIMEOUT_MS = 120000;

interface SessionCookies
{
    header: string;
    csrfToken: string | undefined;
}

interface GraphqlAnswer<T>
{
    data?: T;
    errors?: { message: string; extensions?: { name?: string } }[];
}

/*
 * Email and password session against the AFFiNE HTTP API (sign in, GraphQL, /info).
 * AFFiNE 0.27 dropped personal access tokens for GraphQL, so a session cookie is the way
 */
export class AffineHttp
{
    private readonly config: AffineConfig;
    private cookies: SessionCookies | undefined;

    constructor(config: AffineConfig)
    {
        this.config = config;
    }

    get baseUrl(): string
    {
        return this.config.baseUrl.replace(/\/$/, '');
    }

    get email(): string
    {
        return this.config.email;
    }

    async serverVersion(): Promise<string>
    {
        const response = await fetch(`${this.baseUrl}/info`, { signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) });

        if (!response.ok)
        {
            throw new AffineToolError('server_unreachable', `GET ${this.baseUrl}/info answered HTTP ${response.status}`);
        }

        const body = await response.json() as { compatibility?: string };
        return body.compatibility ?? 'unknown';
    }

    async cookieHeader(): Promise<string>
    {
        this.cookies ??= await this.signIn();
        return this.cookies.header;
    }

    // Next call signs in again, used after an expired cookie or a rejected socket
    resetSession(): void
    {
        this.cookies = undefined;
    }

    async graphql<T>(query: string, variables: Record<string, unknown> = {}): Promise<T>
    {
        let answer = await this.graphqlOnce<T>(query, variables);

        if (answer.unauthenticated)
        {
            this.resetSession();
            answer = await this.graphqlOnce<T>(query, variables);
        }

        if (answer.data === undefined)
        {
            throw new AffineToolError('graphql_failed', answer.message);
        }

        return answer.data;
    }

    /*
     * Stores a file in the workspace blob storage under the given key, the GraphQL multipart upload the AFFiNE
     * web app uses (setBlob). The server keeps the file name as the key, so the key must be blobKey() of the bytes
     */
    async uploadBlob(workspaceId: string, key: string, data: Uint8Array, mime: string): Promise<void>
    {
        const send = (): Promise<{ data?: { setBlob: string }; message: string; unauthenticated: boolean }> =>
        {
            const form = new FormData();
            form.append('operations', JSON.stringify({
                query: 'mutation setBlob($workspaceId: String!, $blob: Upload!) { setBlob(workspaceId: $workspaceId, blob: $blob) }',
                variables: { workspaceId, blob: null },
            }));
            form.append('map', JSON.stringify({ 0: ['variables.blob'] }));
            form.append('0', new Blob([Buffer.from(data)], { type: mime }), key);
            // Apollo refuses multipart requests without a preflight header (CSRF protection)
            return this.post<{ setBlob: string }>(form, { 'apollo-require-preflight': 'true', 'x-operation-name': 'setBlob' },
                UPLOAD_TIMEOUT_MS);
        };

        let answer = await send();

        if (answer.unauthenticated)
        {
            this.resetSession();
            answer = await send();
        }

        if (answer.data === undefined)
        {
            throw new AffineToolError('upload_failed', `Uploading ${data.length} bytes answered: ${answer.message}`,
                'The workspace storage may be full or the file too big for the plan');
        }
    }

    private async graphqlOnce<T>(query: string, variables: Record<string, unknown>)
        : Promise<{ data?: T; message: string; unauthenticated: boolean }>
    {
        return this.post<T>(JSON.stringify({ query, variables }), { 'content-type': 'application/json' }, HTTP_TIMEOUT_MS);
    }

    private async post<T>(body: string | FormData, extraHeaders: Record<string, string>, timeoutMs: number)
        : Promise<{ data?: T; message: string; unauthenticated: boolean }>
    {
        const cookie = await this.cookieHeader();
        const headers: Record<string, string> = {
            ...extraHeaders,
            'cookie': cookie,
            'origin': this.baseUrl,
        };

        if (this.cookies?.csrfToken)
        {
            headers['x-affine-csrf-token'] = this.cookies.csrfToken;
        }

        const response = await fetch(`${this.baseUrl}/graphql`, {
            method: 'POST',
            headers,
            body,
            signal: AbortSignal.timeout(timeoutMs),
        });
        const raw = await response.text();
        let answer: GraphqlAnswer<T>;

        try
        {
            answer = JSON.parse(raw) as GraphqlAnswer<T>;
        }
        catch
        {
            // An HTML error page from a proxy, not a GraphQL answer
            return { message: `GraphQL answered HTTP ${response.status}: ${raw.slice(0, 200)}`, unauthenticated: response.status === 401 };
        }

        if (answer.errors?.length)
        {
            return {
                message: answer.errors.map((error) => error.message).join('; '),
                unauthenticated: answer.errors.some((error) => error.extensions?.name === 'AUTHENTICATION_REQUIRED'),
            };
        }

        if (!response.ok || answer.data === undefined)
        {
            return { message: `GraphQL answered HTTP ${response.status}`, unauthenticated: response.status === 401 };
        }

        return { data: answer.data, message: '', unauthenticated: false };
    }

    private async signIn(): Promise<SessionCookies>
    {
        const response = await fetch(`${this.baseUrl}/api/auth/sign-in`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'origin': this.baseUrl },
            body: JSON.stringify({ email: this.config.email, password: this.config.password }),
            redirect: 'manual',
            signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
        });

        if (!response.ok)
        {
            throw new AffineToolError('sign_in_failed', `Sign in as ${this.config.email} answered HTTP ${response.status}`,
                'Check AFFINE_EMAIL and AFFINE_PASSWORD');
        }

        const pairs = new Map<string, string>();

        for (const line of response.headers.getSetCookie())
        {
            const pair = line.split(';')[0] ?? '';
            const eq = pair.indexOf('=');

            if (eq > 0)
            {
                pairs.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
            }
        }

        if (!pairs.has('affine_session'))
        {
            throw new AffineToolError('sign_in_failed', 'Sign in answered without a session cookie');
        }

        return {
            header: [...pairs].map(([name, value]) => `${name}=${value}`).join('; '),
            csrfToken: pairs.get('affine_csrf_token'),
        };
    }
}
