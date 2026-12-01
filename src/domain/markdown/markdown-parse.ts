import type { BlockContent, DefinitionContent, List, ListItem, PhrasingContent, RootContent, Table } from 'mdast';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { gfmFromMarkdown } from 'mdast-util-gfm';
import { gfm } from 'micromark-extension-gfm';
import type { DocBlock, InlineSegment, ListBlock, ParagraphType } from '../../types/doc-block.types.ts';
import { phrasingToSegments, segmentsToPlain } from './inline.ts';

const KEEP_MARKER = /^<!--\s*affine:block\s+(\S+)/;

/*
 * A board is read as marker + table + end marker. Writing that section back must not turn
 * the board into a plain table, so the whole section becomes one keep marker before parsing
 */
const BOARD_SECTION = /<!--\s*board:(\S+?)[\s>][^]*?<!--\s*\/board\s*-->/g;

export function markdownToBlocks(markdown: string): DocBlock[]
{
    const source = markdown.replace(BOARD_SECTION, (_, id: string) => `<!-- affine:block ${id} -->`);
    const tree = fromMarkdown(source, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] });
    return tree.children.flatMap(convertNode);
}

function convertNode(node: RootContent): DocBlock[]
{
    switch (node.type)
    {
        case 'heading':
            return [paragraph(`h${node.depth}` as ParagraphType, phrasingToSegments(node.children))];
        case 'paragraph':
            return imageLine(node.children) ?? [paragraph('text', phrasingToSegments(node.children))];
        case 'blockquote':
            return node.children.flatMap(quoteBlocks);
        case 'list':
            return convertList(node);
        case 'code':
            return [{ kind: 'code', language: node.lang ?? '', text: node.value }];
        case 'thematicBreak':
            return [{ kind: 'divider' }];
        case 'table':
            return [{ kind: 'table', rows: tableRows(node) }];
        case 'html':
            return [htmlBlock(node.value)];
        default:
            return [];
    }
}

/*
 * A paragraph made only of images (and spaces or line breaks between them) becomes image blocks, like an
 * image pasted on its own line in the editor. An image inside running text stays a link in that text
 */
function imageLine(children: PhrasingContent[]): DocBlock[] | undefined
{
    const images = children.filter((child) => child.type === 'image');
    const onlyImages = children.every((child) => child.type === 'image' || child.type === 'break'
        || (child.type === 'text' && child.value.trim() === ''));

    if (images.length === 0 || !onlyImages)
    {
        return undefined;
    }

    return images.map((image) => ({ kind: 'image', source: image.url, caption: image.alt ?? '' }));
}

function htmlBlock(html: string): DocBlock
{
    const keep = KEEP_MARKER.exec(html.trim());

    if (keep)
    {
        return { kind: 'keep', id: keep[1]! };
    }

    return paragraph('text', [{ text: html }]);
}

function paragraph(type: ParagraphType, text: InlineSegment[]): DocBlock
{
    return { kind: 'paragraph', type, text };
}

function quoteBlocks(node: BlockContent | DefinitionContent): DocBlock[]
{
    if (node.type === 'paragraph')
    {
        return [paragraph('quote', phrasingToSegments(node.children))];
    }

    return convertNode(node as RootContent);
}

function convertList(list: List): ListBlock[]
{
    return list.children.map((item) => convertItem(item, list.ordered === true));
}

function convertItem(item: ListItem, ordered: boolean): ListBlock
{
    const [first, ...rest] = item.children;
    const hasText = first?.type === 'paragraph';
    const isTodo = typeof item.checked === 'boolean';
    const block: ListBlock = {
        kind: 'list',
        type: isTodo ? 'todo' : ordered ? 'numbered' : 'bulleted',
        text: hasText ? phrasingToSegments(first.children) : [],
        children: (hasText ? rest : item.children).flatMap((child) => convertNode(child as RootContent)),
    };

    if (isTodo)
    {
        block.checked = item.checked === true;
    }

    return block;
}

function tableRows(table: Table): string[][]
{
    return table.children.map((row) => row.children.map((cell) => segmentsToPlain(phrasingToSegments(cell.children))));
}
