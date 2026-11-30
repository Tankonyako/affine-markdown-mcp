import { blocksToMarkdown } from '../domain/markdown/markdown-render.ts';
import { readPage } from '../infrastructure/affine/page-doc.ts';
import type { TreeFolder, WorkspaceTree } from '../types/workspace.types.ts';
import { type AffineContext, resolveWorkspace } from './affine-context.ts';

// Docs searched by content at most, loading every doc of a big workspace would take long
const SEARCH_DOC_LIMIT = 300;
const SNIPPET_RADIUS = 80;

export async function workspaceTree(ctx: AffineContext, workspaceRef: string | undefined): Promise<WorkspaceTree>
{
    const workspaceId = await resolveWorkspace(ctx, workspaceRef);
    const [docs, nodes, workspaceName] = await Promise.all([
        ctx.store.listDocs(workspaceId),
        ctx.store.folderNodes(workspaceId),
        ctx.store.workspaceName(workspaceId),
    ]);
    const liveDocs = new Map(docs.filter((doc) => !doc.trash).map((doc) => [doc.id, doc]));
    const filed = new Set<string>();

    const build = (parentId: string | null): TreeFolder[] => nodes
        .filter((node) => node.type === 'folder' && node.parentId === parentId)
        .sort((a, b) => (a.index < b.index ? -1 : 1))
        .map((folder) =>
        {
            const docsHere = nodes
                .filter((node) => node.type === 'doc' && node.parentId === folder.id && liveDocs.has(node.data))
                .sort((a, b) => (a.index < b.index ? -1 : 1))
                .map((node) =>
                {
                    filed.add(node.data);
                    return { id: node.data, title: liveDocs.get(node.data)!.title };
                });
            return { id: folder.id, name: folder.data, folders: build(folder.id), docs: docsHere };
        });

    const folders = build(null);
    const unfiled = [...liveDocs.values()]
        .filter((doc) => !filed.has(doc.id))
        .map((doc) => ({ id: doc.id, title: doc.title }));

    return { workspaceId, workspaceName, folders, unfiled };
}

export function treeToText(tree: WorkspaceTree): string
{
    const lines = [`Workspace "${tree.workspaceName}" (${tree.workspaceId})`];

    const walk = (folders: TreeFolder[], indent: string): void =>
    {
        for (const folder of folders)
        {
            lines.push(`${indent}📁 ${folder.name}  [folder ${folder.id}]`);
            walk(folder.folders, `${indent}  `);

            for (const doc of folder.docs)
            {
                lines.push(`${indent}  📄 ${doc.title || '(untitled)'}  [${doc.id}]`);
            }
        }
    };

    walk(tree.folders, '');

    if (tree.unfiled.length > 0)
    {
        lines.push('Not in a folder:');

        for (const doc of tree.unfiled)
        {
            lines.push(`  📄 ${doc.title || '(untitled)'}  [${doc.id}]`);
        }
    }

    return lines.join('\n');
}

export interface SearchHit
{
    id: string;
    title: string;
    titleMatch: boolean;
    snippets: string[];
}

export async function searchDocs(ctx: AffineContext, workspaceRef: string | undefined, query: string,
    limit: number): Promise<SearchHit[]>
{
    const workspaceId = await resolveWorkspace(ctx, workspaceRef);
    const wanted = query.trim().toLowerCase();
    const docs = (await ctx.store.listDocs(workspaceId)).filter((doc) => !doc.trash).slice(0, SEARCH_DOC_LIMIT);
    const hits: SearchHit[] = [];

    for (const meta of docs)
    {
        const doc = await ctx.sync.loadDoc(workspaceId, meta.id);

        if (doc === null)
        {
            continue;
        }

        const text = blocksToMarkdown(readPage(doc, meta.id).blocks);
        doc.destroy();
        const snippets = findSnippets(text, wanted, 3);
        const titleMatch = meta.title.toLowerCase().includes(wanted);

        if (titleMatch || snippets.length > 0)
        {
            hits.push({ id: meta.id, title: meta.title, titleMatch, snippets });
        }
    }

    return hits
        .sort((a, b) => Number(b.titleMatch) - Number(a.titleMatch) || b.snippets.length - a.snippets.length)
        .slice(0, limit);
}

function findSnippets(text: string, wanted: string, max: number): string[]
{
    const lower = text.toLowerCase();
    const out: string[] = [];
    let from = 0;

    while (out.length < max)
    {
        const at = lower.indexOf(wanted, from);

        if (at < 0)
        {
            break;
        }

        const start = Math.max(0, at - SNIPPET_RADIUS);
        const end = Math.min(text.length, at + wanted.length + SNIPPET_RADIUS);
        out.push(`${start > 0 ? '…' : ''}${text.slice(start, end).replace(/\s+/g, ' ').trim()}${end < text.length ? '…' : ''}`);
        from = at + wanted.length;
    }

    return out;
}
