import * as Y from 'yjs';
import { boardToMarkdown } from '../../domain/board/board-render.ts';
import type { DocBlock, ListBlock } from '../../types/doc-block.types.ts';
import { AffineToolError } from '../../types/result.types.ts';
import { blocksOf, readBoard } from './board-doc.ts';
import { newBlockId, plainText, replaceText, segmentsFromText, textFromSegments } from './yjs-values.ts';

/*
 * A page doc is a flat map of blocks. affine:page holds the title and has a surface (canvas)
 * and one or more notes as children. The document text lives in the notes
 */

type BlockMap = Y.Map<unknown>;

const PARAGRAPH_TYPES = new Set(['text', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'quote']);
const ORDER_DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const DEFAULT_NOTE_XYWH = '[0,0,800,95]';

export interface PageContent
{
    title: string;
    blocks: DocBlock[];
}

export function readPage(doc: Y.Doc, docId: string): PageContent
{
    const blocks = blocksOf(doc);
    const page = findByFlavour(blocks, 'affine:page');

    if (page === undefined)
    {
        return { title: '', blocks: [] };
    }

    const out: DocBlock[] = [];

    for (const note of documentNotes(blocks, page))
    {
        out.push(...readChildren(doc, docId, note));
    }

    return { title: plainText(page.get('prop:title')), blocks: out };
}

// Child blocks of a note, or of a board card (its description) as Markdown blocks
export function readChildren(doc: Y.Doc, docId: string, parent: BlockMap): DocBlock[]
{
    const blocks = blocksOf(doc);
    return childIds(parent).flatMap((childId) => readBlock(doc, docId, blocks, childId));
}

function readBlock(doc: Y.Doc, docId: string, blocks: Y.Map<BlockMap>, id: string): DocBlock[]
{
    const block = blocks.get(id);

    if (block === undefined)
    {
        return [];
    }

    const flavour = String(block.get('sys:flavour'));
    const children = (): DocBlock[] => childIds(block).flatMap((childId) => readBlock(doc, docId, blocks, childId));

    switch (flavour)
    {
        case 'affine:paragraph':
        {
            const type = String(block.get('prop:type') ?? 'text');
            const own: DocBlock = {
                kind: 'paragraph',
                type: PARAGRAPH_TYPES.has(type) ? type as 'text' : 'text',
                text: segmentsFromText(block.get('prop:text')),
            };
            // Indented paragraphs are children in AFFiNE, Markdown has no indent for them so they follow
            return [own, ...children()];
        }
        case 'affine:list':
        {
            const item: ListBlock = {
                kind: 'list',
                type: listType(block.get('prop:type')),
                text: segmentsFromText(block.get('prop:text')),
                children: children(),
            };

            if (item.type === 'todo')
            {
                item.checked = block.get('prop:checked') === true;
            }

            return [item];
        }
        case 'affine:code':
            return [{ kind: 'code', language: String(block.get('prop:language') ?? ''), text: plainText(block.get('prop:text')) }];
        case 'affine:divider':
            return [{ kind: 'divider' }];
        case 'affine:table':
            return [{ kind: 'table', rows: readTable(block) }];
        case 'affine:database':
            return [{ kind: 'database', id, markdown: boardToMarkdown(readBoard(doc, docId, id)) }];
        default:
            return [{ kind: 'unknown', id, flavour }];
    }
}

function listType(value: unknown): ListBlock['type']
{
    return value === 'numbered' || value === 'todo' ? value : 'bulleted';
}

// AFFiNE tables keep rows, columns and cells as flat keys like prop:cells.<row>:<column>.text
function readTable(block: BlockMap): string[][]
{
    const rows: { id: string; order: string }[] = [];
    const columns: { id: string; order: string }[] = [];

    for (const [key, value] of block)
    {
        const row = /^prop:rows\.([^.]+)\.order$/.exec(key);
        const column = /^prop:columns\.([^.]+)\.order$/.exec(key);

        if (row)
        {
            rows.push({ id: row[1]!, order: String(value) });
        }
        else if (column)
        {
            columns.push({ id: column[1]!, order: String(value) });
        }
    }

    const byOrder = (a: { order: string }, b: { order: string }): number => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0);
    rows.sort(byOrder);
    columns.sort(byOrder);
    return rows.map((row) => columns.map((column) => plainText(block.get(`prop:cells.${row.id}:${column.id}.text`))));
}

export type WriteMode = 'replace' | 'append';

/*
 * Writes Markdown blocks into the first document note. Replace removes the old text but keeps
 * every block named by a keep marker (boards, images, ...), at the place the marker stands
 */
export function writePage(doc: Y.Doc, content: DocBlock[], mode: WriteMode): { kept: number; missingKeeps: string[] }
{
    const blocks = blocksOf(doc);
    const page = findByFlavour(blocks, 'affine:page');

    if (page === undefined)
    {
        throw new AffineToolError('not_a_page', 'This doc has no page block, it may be a canvas or not a doc');
    }

    const note = documentNotes(blocks, page)[0] ?? createNote(blocks, page);
    return writeChildren(doc, note, content, mode, true);
}

/*
 * Writes Markdown blocks as children of a note or a board card. keepOne leaves one empty
 * paragraph when the result is empty, a note without blocks shows no place to type
 */
export function writeChildren(doc: Y.Doc, parent: BlockMap, content: DocBlock[], mode: WriteMode,
    keepOne: boolean): { kept: number; missingKeeps: string[] }
{
    const blocks = blocksOf(doc);
    let children = parent.get('sys:children') as Y.Array<string> | undefined;

    if (children === undefined)
    {
        children = new Y.Array<string>();
        parent.set('sys:children', children);
    }

    const existing = new Set(children.toArray());
    const missingKeeps: string[] = [];
    const nextIds: string[] = [];
    let kept = 0;

    for (const item of content)
    {
        if (item.kind === 'keep')
        {
            if (mode === 'replace' && existing.has(item.id))
            {
                nextIds.push(item.id);
                existing.delete(item.id);
                kept++;
            }
            else
            {
                missingKeeps.push(item.id);
            }

            continue;
        }

        const id = createBlock(blocks, item);

        if (id !== undefined)
        {
            nextIds.push(id);
        }
    }

    if (mode === 'append')
    {
        children.push(nextIds);
        return { kept, missingKeeps };
    }

    for (const oldId of existing)
    {
        deleteBlockTree(blocks, oldId);
    }

    children.delete(0, children.length);

    if (nextIds.length === 0 && keepOne)
    {
        nextIds.push(createBlock(blocks, { kind: 'paragraph', type: 'text', text: [] })!);
    }

    children.push(nextIds);
    return { kept, missingKeeps };
}

export function setPageTitle(doc: Y.Doc, title: string): void
{
    const page = findByFlavour(blocksOf(doc), 'affine:page');
    const text = page?.get('prop:title');

    if (text instanceof Y.Text)
    {
        replaceText(text, title);
    }
}

// Same skeleton the AFFiNE editor makes for a new doc: page, canvas surface and one note
export function createPage(doc: Y.Doc, title: string, content: DocBlock[]): void
{
    const blocks = blocksOf(doc);
    const pageId = newBlockId();
    const page = newBlock(pageId, 'affine:page', 2);
    const titleText = new Y.Text();
    titleText.insert(0, title);
    page.set('prop:title', titleText);
    blocks.set(pageId, page);

    const surfaceId = newBlockId();
    const surface = newBlock(surfaceId, 'affine:surface', 5);
    const elements = new Y.Map<unknown>();
    elements.set('type', '$blocksuite:internal:native$');
    elements.set('value', new Y.Map<unknown>());
    surface.set('prop:elements', elements);
    blocks.set(surfaceId, surface);
    (page.get('sys:children') as Y.Array<string>).push([surfaceId]);

    createNote(blocks, page);
    writePage(doc, content, 'replace');
}

function createNote(blocks: Y.Map<BlockMap>, page: BlockMap): BlockMap
{
    const noteId = newBlockId();
    const note = newBlock(noteId, 'affine:note', 1);
    const background = new Y.Map<unknown>();
    background.set('light', '#ffffff');
    background.set('dark', '#252525');
    note.set('prop:xywh', DEFAULT_NOTE_XYWH);
    note.set('prop:background', background);
    note.set('prop:index', 'a0');
    note.set('prop:hidden', false);
    note.set('prop:displayMode', 'both');
    blocks.set(noteId, note);
    (page.get('sys:children') as Y.Array<string>).push([noteId]);
    return note;
}

function createBlock(blocks: Y.Map<BlockMap>, item: DocBlock): string | undefined
{
    const id = newBlockId();
    let block: BlockMap;

    switch (item.kind)
    {
        case 'paragraph':
            block = newBlock(id, 'affine:paragraph', 1);
            block.set('prop:type', item.type);
            block.set('prop:text', textFromSegments(item.text));
            block.set('prop:collapsed', false);
            break;
        case 'list':
            block = newBlock(id, 'affine:list', 1);
            block.set('prop:type', item.type);
            block.set('prop:text', textFromSegments(item.text));
            block.set('prop:checked', item.checked === true);
            block.set('prop:collapsed', false);
            // A Yjs type not yet in the doc cannot be read, so the children array is built whole
            block.set('sys:children', arrayOf(
                item.children.map((child) => createBlock(blocks, child)).filter((childId) => childId !== undefined)));
            break;
        case 'code':
        {
            block = newBlock(id, 'affine:code', 1);
            const text = new Y.Text();
            text.insert(0, item.text);
            block.set('prop:text', text);
            block.set('prop:language', item.language || null);
            block.set('prop:wrap', false);
            block.set('prop:caption', '');
            break;
        }
        case 'divider':
            block = newBlock(id, 'affine:divider', 1);
            break;
        case 'table':
            block = newBlock(id, 'affine:table', 1);
            writeTable(block, item.rows);
            break;
        case 'image':
            if (item.sourceId === undefined)
            {
                // Not uploaded (the use case uploads before writing), an image block without a file shows nothing
                return undefined;
            }

            block = newBlock(id, 'affine:image', 1);
            writeImageProps(block, item.sourceId, item.caption, item.size);
            break;
        default:
            // database / unknown / keep are never created from Markdown
            return undefined;
    }

    blocks.set(id, block);
    return id;
}

/*
 * Same props the editor gives a dropped image (blocksuite ImageBlockSchema defaults). Width and height 0 =
 * natural size, xywh and index only matter on the canvas
 */
function writeImageProps(block: BlockMap, sourceId: string, caption: string, size: number | undefined): void
{
    block.set('prop:sourceId', sourceId);
    block.set('prop:caption', caption);
    block.set('prop:width', 0);
    block.set('prop:height', 0);
    block.set('prop:index', 'a0');
    block.set('prop:xywh', '[0,0,0,0]');
    block.set('prop:lockedBySelf', false);
    block.set('prop:rotate', 0);
    block.set('prop:size', size ?? -1);
}

function writeTable(block: BlockMap, rows: string[][]): void
{
    const width = Math.max(1, ...rows.map((row) => row.length));
    const rowIds = rows.map(() => newBlockId());
    const columnIds = Array.from({ length: width }, () => newBlockId());
    const rowOrders = orderKeys(rows.length);
    const columnOrders = orderKeys(width);

    rowIds.forEach((rowId, i) =>
    {
        block.set(`prop:rows.${rowId}.rowId`, rowId);
        block.set(`prop:rows.${rowId}.order`, rowOrders[i]);
    });
    columnIds.forEach((columnId, i) =>
    {
        block.set(`prop:columns.${columnId}.columnId`, columnId);
        block.set(`prop:columns.${columnId}.order`, columnOrders[i]);
    });
    rowIds.forEach((rowId, r) =>
    {
        columnIds.forEach((columnId, c) =>
        {
            const text = new Y.Text();
            text.insert(0, rows[r]?.[c] ?? '');
            block.set(`prop:cells.${rowId}:${columnId}.text`, text);
        });
    });
}

/*
 * Fractional index keys a0, a1 ... az, then b00 ... AFFiNE computes new keys between these
 * when a row is added in the editor, so they must be valid keys, plain counters break that
 */
export function orderKeys(count: number): string[]
{
    const base = ORDER_DIGITS.length;
    const keys: string[] = [];

    for (let i = 0; i < count; i++)
    {
        if (i < base)
        {
            keys.push(`a${ORDER_DIGITS[i]}`);
        }
        else
        {
            const n = i - base;
            keys.push(`b${ORDER_DIGITS[Math.floor(n / base) % base]}${ORDER_DIGITS[n % base]}`);
        }
    }

    return keys;
}

export function newBlock(id: string, flavour: string, version: number): BlockMap
{
    const block = new Y.Map<unknown>();
    block.set('sys:id', id);
    block.set('sys:flavour', flavour);
    block.set('sys:version', version);
    block.set('sys:children', new Y.Array<string>());
    return block;
}

function arrayOf(ids: string[]): Y.Array<string>
{
    const array = new Y.Array<string>();
    array.push(ids);
    return array;
}

export function deleteBlockTree(blocks: Y.Map<BlockMap>, id: string): void
{
    const block = blocks.get(id);

    if (block === undefined)
    {
        return;
    }

    for (const childId of childIds(block))
    {
        deleteBlockTree(blocks, childId);
    }

    blocks.delete(id);
}

function childIds(block: BlockMap): string[]
{
    return (block.get('sys:children') as Y.Array<string> | undefined)?.toArray() ?? [];
}

export function findByFlavour(blocks: Y.Map<BlockMap>, flavour: string): BlockMap | undefined
{
    for (const block of blocks.values())
    {
        if (block.get('sys:flavour') === flavour)
        {
            return block;
        }
    }

    return undefined;
}

// Notes shown in the document view, edgeless-only notes live on the canvas
export function documentNotes(blocks: Y.Map<BlockMap>, page: BlockMap): BlockMap[]
{
    return childIds(page)
        .map((id) => blocks.get(id))
        .filter((block): block is BlockMap => block?.get('sys:flavour') === 'affine:note'
            && block.get('prop:displayMode') !== 'edgeless');
}
