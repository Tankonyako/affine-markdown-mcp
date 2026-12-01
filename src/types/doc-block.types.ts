// Plain model of a page body, no Yjs, shared by the Markdown converter and the AFFiNE adapter

export interface InlineAttributes
{
    bold?: boolean;
    italic?: boolean;
    strike?: boolean;
    code?: boolean;
    link?: string;
    // AFFiNE "@doc" mention, shown in Markdown as an affine:// link
    reference?: { type: 'LinkedPage'; pageId: string };
}

export interface InlineSegment
{
    text: string;
    attributes?: InlineAttributes;
}

export type ParagraphType = 'text' | 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6' | 'quote';
export type ListType = 'bulleted' | 'numbered' | 'todo';

export interface ParagraphBlock
{
    kind: 'paragraph';
    type: ParagraphType;
    text: InlineSegment[];
}

export interface ListBlock
{
    kind: 'list';
    type: ListType;
    checked?: boolean;
    text: InlineSegment[];
    children: DocBlock[];
}

export interface CodeBlock
{
    kind: 'code';
    language: string;
    text: string;
}

export interface DividerBlock
{
    kind: 'divider';
}

export interface TableBlock
{
    kind: 'table';
    rows: string[][];
}

/*
 * A new image from Markdown (`![caption](source)` alone on its line). source is a file path, an http(s) URL or a
 * data: URL; the use case uploads it and fills sourceId and size before the block is written
 */
export interface ImageBlock
{
    kind: 'image';
    source: string;
    caption: string;
    sourceId?: string;
    size?: number;
}

// A board (database block). Shown as a table on read, changed only through the board tools
export interface DatabaseBlock
{
    kind: 'database';
    id: string;
    markdown: string;
}

// A block Markdown cannot show (image, embed, ...). Shown as a marker so a rewrite keeps it
export interface UnknownBlock
{
    kind: 'unknown';
    id: string;
    flavour: string;
}

// Written Markdown pointing at an existing block that must stay as it is
export interface KeepBlock
{
    kind: 'keep';
    id: string;
}

export type DocBlock =
    | ParagraphBlock
    | ListBlock
    | CodeBlock
    | DividerBlock
    | TableBlock
    | ImageBlock
    | DatabaseBlock
    | UnknownBlock
    | KeepBlock;
