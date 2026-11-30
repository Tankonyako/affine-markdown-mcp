import type { PhrasingContent } from 'mdast';
import type { InlineAttributes, InlineSegment } from '../../types/doc-block.types.ts';

// Links to other AFFiNE docs look like [Title](affine://<docId>) in Markdown
export const DOC_LINK_PREFIX = 'affine://';

const ESCAPED = /([\\`*_[\]~])/g;

export function segmentsToMarkdown(segments: InlineSegment[]): string
{
    return segments.map(segmentToMarkdown).join('');
}

export function segmentsToPlain(segments: InlineSegment[]): string
{
    return segments.map((segment) => segment.text).join('');
}

function segmentToMarkdown(segment: InlineSegment): string
{
    const attributes = segment.attributes ?? {};

    if (attributes.reference)
    {
        return `[${escapeText(segment.text.trim() || 'doc')}](${DOC_LINK_PREFIX}${attributes.reference.pageId})`;
    }

    if (segment.text.trim() === '' || attributes.code)
    {
        return attributes.code ? codeSpan(segment.text) : segment.text;
    }

    // Markers must touch the text, so spaces around it stay outside the ** or *
    const escaped = escapeText(segment.text);
    const lead = /^\s*/.exec(escaped)?.[0] ?? '';
    const trail = /\s*$/.exec(escaped)?.[0] ?? '';
    let out = escaped.slice(lead.length, escaped.length - trail.length);

    if (attributes.strike)
    {
        out = `~~${out}~~`;
    }

    if (attributes.italic)
    {
        out = `*${out}*`;
    }

    if (attributes.bold)
    {
        out = `**${out}**`;
    }

    if (attributes.link)
    {
        out = `[${out}](${attributes.link})`;
    }

    return lead + out + trail;
}

function escapeText(text: string): string
{
    return text.replace(ESCAPED, '\\$1');
}

function codeSpan(text: string): string
{
    const fence = text.includes('`') ? '``' : '`';
    const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : '';
    return `${fence}${pad}${text}${pad}${fence}`;
}

export function phrasingToSegments(nodes: PhrasingContent[], inherited: InlineAttributes = {}): InlineSegment[]
{
    const out: InlineSegment[] = [];

    for (const node of nodes)
    {
        appendNode(out, node, inherited);
    }

    return mergeSegments(out);
}

function appendNode(out: InlineSegment[], node: PhrasingContent, attributes: InlineAttributes): void
{
    switch (node.type)
    {
        case 'text':
            out.push(withAttributes(node.value, attributes));
            break;
        case 'inlineCode':
            out.push(withAttributes(node.value, { ...attributes, code: true }));
            break;
        case 'strong':
            out.push(...phrasingToSegments(node.children, { ...attributes, bold: true }));
            break;
        case 'emphasis':
            out.push(...phrasingToSegments(node.children, { ...attributes, italic: true }));
            break;
        case 'delete':
            out.push(...phrasingToSegments(node.children, { ...attributes, strike: true }));
            break;
        case 'link':
            appendLink(out, node.url, node.children, attributes);
            break;
        case 'break':
            out.push(withAttributes('\n', attributes));
            break;
        case 'html':
            out.push(withAttributes(node.value, attributes));
            break;
        case 'image':
            out.push(withAttributes(node.alt ?? node.url, { ...attributes, link: node.url }));
            break;
        default:
            if ('children' in node && Array.isArray(node.children))
            {
                out.push(...phrasingToSegments(node.children as PhrasingContent[], attributes));
            }
            else if ('value' in node && typeof node.value === 'string')
            {
                out.push(withAttributes(node.value, attributes));
            }
    }
}

function appendLink(out: InlineSegment[], url: string, children: PhrasingContent[], attributes: InlineAttributes): void
{
    if (!url.startsWith(DOC_LINK_PREFIX))
    {
        out.push(...phrasingToSegments(children, { ...attributes, link: url }));
        return;
    }

    // AFFiNE shows a doc mention with the doc's own title, the label only matters while it loads
    const label = segmentsToPlain(phrasingToSegments(children));
    out.push({ text: label || ' ', attributes: { reference: { type: 'LinkedPage', pageId: url.slice(DOC_LINK_PREFIX.length) } } });
}

function withAttributes(text: string, attributes: InlineAttributes): InlineSegment
{
    return Object.keys(attributes).length > 0 ? { text, attributes: { ...attributes } } : { text };
}

// Neighbours with the same formatting become one run, so the Yjs text gets one insert per run
function mergeSegments(segments: InlineSegment[]): InlineSegment[]
{
    const out: InlineSegment[] = [];

    for (const segment of segments)
    {
        const last = out.at(-1);
        const sameFormat = last !== undefined
            && !segment.attributes?.reference
            && !last.attributes?.reference
            && JSON.stringify(last.attributes ?? {}) === JSON.stringify(segment.attributes ?? {});

        if (sameFormat)
        {
            last.text += segment.text;
        }
        else if (segment.text.length > 0)
        {
            out.push({ ...segment });
        }
    }

    return out;
}
