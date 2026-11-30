import type { AffineConfig } from '../../types/config.types.ts';
import { AffineToolError } from '../../types/result.types.ts';

const HTTP_TIMEOUT_MS = 15000;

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

    private async graphqlOnce<T>(query: string, variables: Record<string, unknown>)
        : Promise<{ data?: T; message: string; unauthenticated: boolean }>
    {
        const cookie = await this.cookieHeader();
        const headers: Record<string, string> = {
            'content-type': 'application/json',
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
            body: JSON.stringify({ query, variables }),
            signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
        });
        const body = await response.json() as GraphqlAnswer<T>;

        if (body.errors?.length)
        {
            return {
                message: body.errors.map((error) => error.message).join('; '),
                unauthenticated: body.errors.some((error) => error.extensions?.name === 'AUTHENTICATION_REQUIRED'),
            };
        }

        if (!response.ok || body.data === undefined)
        {
            return { message: `GraphQL answered HTTP ${response.status}`, unauthenticated: response.status === 401 };
        }

        return { data: body.data, message: '', unauthenticated: false };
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
