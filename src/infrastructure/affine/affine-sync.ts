import { io, type Socket } from 'socket.io-client';
import * as Y from 'yjs';
import { AffineToolError } from '../../types/result.types.ts';
import type { AffineHttp } from './affine-http.ts';

const CONNECT_TIMEOUT_MS = 15000;
const ACK_TIMEOUT_MS = 15000;

/*
 * 0.27.5 moved to batch joins (space:join-batch with a protocol version). Only the legacy
 * join up to 0.27.4 is done here, a newer server gets a clear error instead of silent breakage
 */
const SUPPORTED_SERVER = /^0\.(\d+)\.(\d+)$/;
const LAST_LEGACY_MINOR = 27;
const LAST_LEGACY_PATCH = 4;

interface Ack<T>
{
    data?: T;
    error?: { name?: string; message?: string };
}

/*
 * The live sync channel the AFFiNE web app uses. One socket, joined once per workspace,
 * each doc is a Yjs document loaded whole and changed by pushing a Yjs update
 */
export class AffineSync
{
    private readonly http: AffineHttp;
    private readonly joined = new Set<string>();
    private socket: Socket | undefined;
    private connecting: Promise<Socket> | undefined;
    private clientVersion: string | undefined;

    constructor(http: AffineHttp)
    {
        this.http = http;
    }

    // Null when the doc does not exist on the server
    async loadDoc(workspaceId: string, docId: string): Promise<Y.Doc | null>
    {
        const ack = await this.emit<{ missing?: string }>(workspaceId, 'space:load-doc', {
            spaceType: 'workspace',
            spaceId: workspaceId,
            docId,
        });

        if (ack.error?.name === 'DOC_NOT_FOUND')
        {
            return null;
        }

        if (ack.error)
        {
            throw new AffineToolError('load_failed', `Loading doc ${docId}: ${ack.error.message ?? ack.error.name}`);
        }

        const doc = new Y.Doc({ guid: docId });

        if (ack.data?.missing)
        {
            Y.applyUpdate(doc, Buffer.from(ack.data.missing, 'base64'));
        }

        return doc;
    }

    async pushUpdate(workspaceId: string, docId: string, update: Uint8Array): Promise<number>
    {
        const ack = await this.emit<{ timestamp?: number }>(workspaceId, 'space:push-doc-update', {
            spaceType: 'workspace',
            spaceId: workspaceId,
            docId,
            update: Buffer.from(update).toString('base64'),
        });

        if (ack.error)
        {
            throw new AffineToolError('write_failed', `Saving doc ${docId}: ${ack.error.message ?? ack.error.name}`,
                'Read the doc again before retrying, the change may already be stored');
        }

        return ack.data?.timestamp ?? Date.now();
    }

    /*
     * Loads the doc, runs the change in one transaction and pushes only the difference.
     * Returns the change's result, or undefined as result when the doc stayed the same
     */
    async change<T>(workspaceId: string, docId: string, mutate: (doc: Y.Doc) => T,
        createIfMissing = false): Promise<{ changed: boolean; result: T }>
    {
        let doc = await this.loadDoc(workspaceId, docId);

        if (doc === null)
        {
            if (!createIfMissing)
            {
                throw new AffineToolError('doc_not_found', `Doc ${docId} does not exist in workspace ${workspaceId}`);
            }

            doc = new Y.Doc({ guid: docId });
        }

        try
        {
            const before = Y.encodeStateVector(doc);
            let result!: T;
            doc.transact(() =>
            {
                result = mutate(doc);
            });
            const update = Y.encodeStateAsUpdate(doc, before);

            if (!hasChanges(update))
            {
                return { changed: false, result };
            }

            await this.pushUpdate(workspaceId, docId, update);
            return { changed: true, result };
        }
        finally
        {
            doc.destroy();
        }
    }

    close(): void
    {
        this.socket?.disconnect();
        this.socket = undefined;
        this.joined.clear();
    }

    private async emit<T>(workspaceId: string, event: string, payload: Record<string, unknown>): Promise<Ack<T>>
    {
        const socket = await this.ensureJoined(workspaceId);
        return emitWithAck<T>(socket, event, payload);
    }

    private async ensureJoined(workspaceId: string): Promise<Socket>
    {
        const socket = await this.connect();

        if (this.joined.has(workspaceId))
        {
            return socket;
        }

        const ack = await emitWithAck<{ success?: boolean }>(socket, 'space:join', {
            spaceType: 'workspace',
            spaceId: workspaceId,
            clientVersion: this.clientVersion,
        });

        if (ack.error || ack.data?.success === false)
        {
            throw new AffineToolError('join_failed',
                `Joining workspace ${workspaceId}: ${ack.error?.message ?? 'rejected by the server'}`,
                'Check the workspace id and that the bot user is a member of it');
        }

        this.joined.add(workspaceId);
        return socket;
    }

    private async connect(): Promise<Socket>
    {
        if (this.socket?.connected)
        {
            return this.socket;
        }

        this.connecting ??= this.openSocket().finally(() =>
        {
            this.connecting = undefined;
        });
        return this.connecting;
    }

    private async openSocket(): Promise<Socket>
    {
        this.clientVersion ??= await this.checkedServerVersion();
        const cookie = await this.http.cookieHeader();
        this.joined.clear();

        const socket = io(this.http.baseUrl, {
            path: '/socket.io/',
            transports: ['websocket'],
            extraHeaders: { cookie },
            reconnection: false,
        });

        await new Promise<void>((resolve, reject) =>
        {
            const timer = setTimeout(() =>
            {
                socket.disconnect();
                reject(new AffineToolError('connect_timeout',
                    `No socket connection to ${this.http.baseUrl} within ${CONNECT_TIMEOUT_MS} ms`));
            }, CONNECT_TIMEOUT_MS);

            socket.once('connect', () =>
            {
                clearTimeout(timer);
                resolve();
            });
            socket.once('connect_error', (error: Error) =>
            {
                clearTimeout(timer);
                socket.disconnect();
                this.http.resetSession();
                reject(new AffineToolError('connect_failed', `Socket connection failed: ${error.message}`));
            });
        });

        socket.on('disconnect', () =>
        {
            this.joined.clear();
        });
        this.socket = socket;
        return socket;
    }

    private async checkedServerVersion(): Promise<string>
    {
        const version = await this.http.serverVersion();
        const match = SUPPORTED_SERVER.exec(version);
        const minor = Number(match?.[1]);
        const patch = Number(match?.[2]);
        const tooNew = minor > LAST_LEGACY_MINOR || (minor === LAST_LEGACY_MINOR && patch > LAST_LEGACY_PATCH);

        if (!match || tooNew)
        {
            throw new AffineToolError('server_version_unsupported',
                `AFFiNE ${version} is not supported, the legacy sync protocol works up to 0.${LAST_LEGACY_MINOR}.${LAST_LEGACY_PATCH}`,
                'Pin the AFFiNE server image, or add the batch join protocol to affine-sync.ts');
        }

        return version;
    }
}

function emitWithAck<T>(socket: Socket, event: string, payload: Record<string, unknown>): Promise<Ack<T>>
{
    return new Promise((resolve, reject) =>
    {
        socket.timeout(ACK_TIMEOUT_MS).emit(event, payload, (error: Error | null, ack: Ack<T> | undefined) =>
        {
            if (error)
            {
                reject(new AffineToolError('ack_timeout', `${event}: no answer within ${ACK_TIMEOUT_MS} ms`,
                    'For a write, read the doc again before retrying'));
                return;
            }

            resolve(ack ?? {});
        });
    });
}

function hasChanges(update: Uint8Array): boolean
{
    const decoded = Y.decodeUpdate(update);
    return decoded.structs.length > 0 || decoded.ds.clients.size > 0;
}
