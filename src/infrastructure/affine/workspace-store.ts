import * as Y from 'yjs';
import type { DocIcon } from '../../types/image.types.ts';
import type { DocMeta, FolderNode } from '../../types/workspace.types.ts';
import type { AffineSync } from './affine-sync.ts';

/*
 * Workspace level data. The root doc (id = workspace id) has meta.name and meta.pages,
 * the list of docs with title, dates, tags and trash flag. Sidebar folders are a separate
 * doc, db$<workspace>$folders, one top level map per folder or link record
 */

const DELETED = '$$DELETED';

export class WorkspaceStore
{
    private readonly sync: AffineSync;

    constructor(sync: AffineSync)
    {
        this.sync = sync;
    }

    async workspaceName(workspaceId: string): Promise<string>
    {
        const root = await this.sync.loadDoc(workspaceId, workspaceId);
        const name = root?.getMap('meta').get('name');
        root?.destroy();
        return typeof name === 'string' ? name : '';
    }

    async listDocs(workspaceId: string): Promise<DocMeta[]>
    {
        const root = await this.sync.loadDoc(workspaceId, workspaceId);

        if (root === null)
        {
            return [];
        }

        try
        {
            const pages = root.getMap('meta').get('pages');

            if (!(pages instanceof Y.Array))
            {
                return [];
            }

            return pages.toArray()
                .filter((page): page is Y.Map<unknown> => page instanceof Y.Map)
                .map(toDocMeta);
        }
        finally
        {
            root.destroy();
        }
    }

    async registerDoc(workspaceId: string, docId: string, title: string): Promise<void>
    {
        await this.sync.change(workspaceId, workspaceId, (root) =>
        {
            const meta = root.getMap('meta');
            let pages = meta.get('pages') as Y.Array<Y.Map<unknown>> | undefined;

            if (pages === undefined)
            {
                pages = new Y.Array();
                meta.set('pages', pages);
            }

            const now = Date.now();
            const entry = new Y.Map<unknown>();
            entry.set('id', docId);
            entry.set('title', title);
            entry.set('createDate', now);
            entry.set('updatedDate', now);
            entry.set('tags', new Y.Array());
            pages.push([entry]);
        });
    }

    // Keeps the doc list in step with a page change, the sidebar and "recent" read these
    async touchDoc(workspaceId: string, docId: string, changes: { title?: string; trash?: boolean }): Promise<void>
    {
        await this.sync.change(workspaceId, workspaceId, (root) =>
        {
            const entry = findPage(root, docId);

            if (entry === undefined)
            {
                return;
            }

            entry.set('updatedDate', Date.now());

            if (changes.title !== undefined)
            {
                entry.set('title', changes.title);
            }

            if (changes.trash === true)
            {
                entry.set('trash', true);
                entry.set('trashDate', Date.now());
            }
            else if (changes.trash === false)
            {
                entry.set('trash', false);
                entry.delete('trashDate');
            }
        });
    }

    // Cover = blob key in the doc list entry (headerImage), what the web app shows above the title
    async setDocCover(workspaceId: string, docId: string, blobKey: string | null): Promise<void>
    {
        await this.sync.change(workspaceId, workspaceId, (root) =>
        {
            const entry = findPage(root, docId);

            if (entry === undefined)
            {
                return;
            }

            if (blobKey === null)
            {
                entry.delete('headerImage');
            }
            else
            {
                entry.set('headerImage', blobKey);
            }

            entry.set('updatedDate', Date.now());
        });
    }

    // Workspace logo = blob key in the root doc meta, what Settings > Workspace > avatar sets
    async workspaceAvatar(workspaceId: string): Promise<string | undefined>
    {
        const root = await this.sync.loadDoc(workspaceId, workspaceId);
        const avatar = root?.getMap('meta').get('avatar');
        root?.destroy();
        return typeof avatar === 'string' && avatar !== '' ? avatar : undefined;
    }

    async setWorkspaceAvatar(workspaceId: string, blobKey: string | null): Promise<void>
    {
        await this.sync.change(workspaceId, workspaceId, (root) =>
        {
            root.getMap('meta').set('avatar', blobKey ?? '');
        });
    }

    // Doc icons live in a workspace table doc, db$<workspace>$explorerIcon, one map per `doc:<id>`
    async docIcon(workspaceId: string, docId: string): Promise<DocIcon | null>
    {
        const doc = await this.sync.loadDoc(workspaceId, iconsDocId(workspaceId));

        if (doc === null)
        {
            return null;
        }

        try
        {
            const record = doc.getMap(`doc:${docId}`);
            const icon = record.get('icon');
            return record.get(DELETED) === true || typeof icon !== 'object' || icon === null ? null : icon as DocIcon;
        }
        finally
        {
            doc.destroy();
        }
    }

    async setDocIcon(workspaceId: string, docId: string, icon: DocIcon | null): Promise<void>
    {
        const id = `doc:${docId}`;

        await this.sync.change(workspaceId, iconsDocId(workspaceId), (doc) =>
        {
            const record = doc.getMap(id);

            if (icon === null)
            {
                // How the AFFiNE table store deletes a row: fields cleared, deleted flag set
                for (const key of [...record.keys()])
                {
                    record.delete(key);
                }

                record.set('id', id);
                record.set(DELETED, true);
                return;
            }

            record.set('id', id);
            record.set('icon', icon);
            record.delete(DELETED);
        }, true);
    }

    async folderNodes(workspaceId: string): Promise<FolderNode[]>
    {
        const doc = await this.sync.loadDoc(workspaceId, foldersDocId(workspaceId));

        if (doc === null)
        {
            return [];
        }

        try
        {
            const nodes: FolderNode[] = [];

            for (const name of doc.share.keys())
            {
                const record = doc.getMap(name);

                if (record.get(DELETED) === true || record.size === 0 || typeof record.get('type') !== 'string')
                {
                    continue;
                }

                nodes.push({
                    id: String(record.get('id') ?? name),
                    parentId: (record.get('parentId') as string | null | undefined) ?? null,
                    type: String(record.get('type')),
                    data: String(record.get('data') ?? ''),
                    index: String(record.get('index') ?? ''),
                });
            }

            return nodes;
        }
        finally
        {
            doc.destroy();
        }
    }

    async createFolder(workspaceId: string, name: string, parentId: string | null, id: string): Promise<void>
    {
        const nodes = await this.folderNodes(workspaceId);
        await this.writeNode(workspaceId, { id, parentId, type: 'folder', data: name, index: nextIndex(nodes, parentId) });
    }

    /*
     * Puts the doc in the folder. Other links of the same doc are removed so it is a move,
     * like dragging it in the sidebar, not a second copy of the link
     */
    async placeDoc(workspaceId: string, docId: string, folderId: string, linkId: string): Promise<void>
    {
        const nodes = await this.folderNodes(workspaceId);
        const index = nextIndex(nodes, folderId);
        const oldLinks = nodes.filter((node) => node.type === 'doc' && node.data === docId).map((node) => node.id);

        await this.sync.change(workspaceId, foldersDocId(workspaceId), (doc) =>
        {
            for (const oldId of oldLinks)
            {
                const record = doc.getMap(oldId);

                for (const key of [...record.keys()])
                {
                    record.delete(key);
                }

                record.set('id', oldId);
                record.set(DELETED, true);
            }

            setRecord(doc, { id: linkId, parentId: folderId, type: 'doc', data: docId, index });
        }, true);
    }

    private async writeNode(workspaceId: string, node: FolderNode): Promise<void>
    {
        await this.sync.change(workspaceId, foldersDocId(workspaceId), (doc) =>
        {
            setRecord(doc, node);
        }, true);
    }
}

export function foldersDocId(workspaceId: string): string
{
    return `db$${workspaceId}$folders`;
}

export function iconsDocId(workspaceId: string): string
{
    return `db$${workspaceId}$explorerIcon`;
}

function setRecord(doc: Y.Doc, node: FolderNode): void
{
    const record = doc.getMap(node.id);
    record.set('id', node.id);
    record.set('parentId', node.parentId);
    record.set('type', node.type);
    record.set('data', node.data);
    record.set('index', node.index);
    record.delete(DELETED);
}

/*
 * Sidebar order is a fractional index compared as strings. A longer key with the same start
 * sorts right after it, so adding one character to the last key puts the new node last
 */
function nextIndex(nodes: FolderNode[], parentId: string | null): string
{
    const siblings = nodes.filter((node) => node.parentId === parentId).map((node) => node.index).sort();
    const last = siblings.at(-1);
    return last === undefined ? 'a0' : `${last}V`;
}

function findPage(root: Y.Doc, docId: string): Y.Map<unknown> | undefined
{
    const pages = root.getMap('meta').get('pages');

    if (!(pages instanceof Y.Array))
    {
        return undefined;
    }

    return pages.toArray().find((page): page is Y.Map<unknown> => page instanceof Y.Map && page.get('id') === docId);
}

function toDocMeta(page: Y.Map<unknown>): DocMeta
{
    const tags = page.get('tags');
    const cover = page.get('headerImage');
    return {
        id: String(page.get('id')),
        title: String(page.get('title') ?? ''),
        createDate: page.get('createDate') as number | undefined,
        updatedDate: page.get('updatedDate') as number | undefined,
        trash: page.get('trash') === true,
        tags: tags instanceof Y.Array ? tags.toArray().map(String) : [],
        ...(typeof cover === 'string' && cover !== '' ? { cover } : {}),
    };
}
