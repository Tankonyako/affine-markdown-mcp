import type { DocBlock, ListBlock } from '../../types/doc-block.types.ts';
import { segmentsToMarkdown } from './inline.ts';

const HEADING_LEVEL: Record<string, number> = { h1: 1, h2: 2, h3: 3, h4: 4, h5: 5, h6: 6 };

// Marker for a block Markdown cannot show. Writing the marker back keeps that block as it is
export function keepMarker(id: string, label: string): string
{
    return `<!-- affine:block ${id}${label ? ` ${label}` : ''} -->`;
}

export function blocksToMarkdown(blocks: DocBlock[]): string
{
    const parts: string[] = [];
    let index = 0;

    while (index < blocks.length)
    {
        const block = blocks[index]!;

        // A run of list items is one Markdown list, without blank lines between items
        if (block.kind === 'list')
        {
            const run: ListBlock[] = [];

            while (index < blocks.length && blocks[index]!.kind === 'list')
            {
                run.push(blocks[index] as ListBlock);
                index++;
            }

            parts.push(renderList(run, ''));
            continue;
        }

        parts.push(renderBlock(block));
        index++;
    }

    const text = parts.filter((part) => part !== '').join('\n\n');
    return text === '' ? '' : `${text}\n`;
}

function renderBlock(block: DocBlock): string
{
    switch (block.kind)
    {
        case 'paragraph':
            return renderParagraph(block.type, segmentsToMarkdown(block.text));
        case 'code':
        {
            const fence = block.text.includes('```') ? '````' : '```';
            return `${fence}${block.language}\n${block.text}\n${fence}`;
        }
        case 'divider':
            return '---';
        case 'table':
            return renderTable(block.rows);
        case 'image':
            return `![${block.caption}](${/[\s()]/.test(block.source) ? `<${block.source}>` : block.source})`;
        case 'database':
            return block.markdown;
        case 'unknown':
            return keepMarker(block.id, block.flavour);
        case 'keep':
            return keepMarker(block.id, '');
        case 'list':
            return renderList([block], '');
    }
}

function renderParagraph(type: string, text: string): string
{
    if (type === 'quote')
    {
        return text.split('\n').map((line) => `> ${line}`).join('\n');
    }

    const level = HEADING_LEVEL[type];

    if (level !== undefined)
    {
        return `${'#'.repeat(level)} ${text.replace(/\n/g, ' ')}`;
    }

    // Soft line breaks inside one AFFiNE paragraph become Markdown hard breaks
    return text.replace(/\n/g, '  \n');
}

function renderList(items: ListBlock[], indent: string): string
{
    const lines: string[] = [];
    let number = 1;
    let previousType = '';

    for (const item of items)
    {
        if (item.type !== previousType)
        {
            number = 1;
        }

        previousType = item.type;
        const marker = listMarker(item, number++);
        lines.push(`${indent}${marker} ${segmentsToMarkdown(item.text).replace(/\n/g, ' ')}`.trimEnd());

        const childIndent = indent + ' '.repeat(marker.startsWith('-') ? 2 : marker.length + 1);
        const childLists = item.children.filter((child): child is ListBlock => child.kind === 'list');

        if (childLists.length > 0)
        {
            lines.push(renderList(childLists, childIndent));
        }

        for (const child of item.children.filter((other) => other.kind !== 'list'))
        {
            lines.push(renderBlock(child).split('\n').map((line) => childIndent + line).join('\n'));
        }
    }

    return lines.join('\n');
}

function listMarker(item: ListBlock, number: number): string
{
    if (item.type === 'numbered')
    {
        return `${number}.`;
    }

    if (item.type === 'todo')
    {
        return `- [${item.checked ? 'x' : ' '}]`;
    }

    return '-';
}

export function renderTable(rows: string[][]): string
{
    if (rows.length === 0)
    {
        return '';
    }

    const width = Math.max(...rows.map((row) => row.length));
    const cell = (value: string | undefined): string => (value ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
    const line = (row: string[]): string => `| ${Array.from({ length: width }, (_, i) => cell(row[i])).join(' | ')} |`;
    const [header, ...body] = rows;
    return [line(header!), `|${' --- |'.repeat(width)}`, ...body.map(line)].join('\n');
}
