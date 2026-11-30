import { readFile } from 'node:fs/promises';
import type { AffineConfig } from './types/config.types.ts';

const LOCAL_HTTP = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\]|172\.17\.0\.1)(:\d+)?(\/|$)/;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AffineConfig
{
    const missing = ['AFFINE_BASE_URL', 'AFFINE_EMAIL', 'AFFINE_PASSWORD'].filter((name) => !env[name]);

    if (missing.length > 0)
    {
        throw new Error(`Missing environment variables: ${missing.join(', ')} (see .env.example)`);
    }

    const baseUrl = env.AFFINE_BASE_URL!;

    // The password and session cookie travel with every request, so only https leaves the machine
    if (!baseUrl.startsWith('https://') && !LOCAL_HTTP.test(baseUrl))
    {
        throw new Error('AFFINE_BASE_URL must be https, plain http only for a local address');
    }

    return {
        baseUrl,
        email: env.AFFINE_EMAIL!,
        password: env.AFFINE_PASSWORD!,
        defaultWorkspaceId: env.AFFINE_WORKSPACE_ID || undefined,
    };
}

// KEY=VALUE lines from a .env file into process.env, values already set win
export async function loadDotEnv(path: string): Promise<void>
{
    let text: string;

    try
    {
        text = await readFile(path, 'utf8');
    }
    catch
    {
        return;
    }

    for (const line of text.split(/\r?\n/))
    {
        const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);

        if (match && process.env[match[1]!] === undefined)
        {
            process.env[match[1]!] = match[2]!.replace(/^(['"])(.*)\1$/, '$2');
        }
    }
}
