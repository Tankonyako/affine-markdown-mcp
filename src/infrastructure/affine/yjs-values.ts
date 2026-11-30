import { randomInt } from 'node:crypto';
import * as Y from 'yjs';
import type { InlineSegment } from '../../types/doc-block.types.ts';

const ID_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-';

// Same lengths AFFiNE uses, 10 for blocks and 21 (nanoid) for docs
const BLOCK_ID_LENGTH = 10;
const DOC_ID_LENGTH = 21;

function randomId(length: number): string
{
    let out = '';

    for (let i = 0; i < length; i++)
    {
        out += ID_ALPHABET[randomInt(ID_ALPHABET.length)];
    }

    return out;
}

export function newBlockId(): string
{
    return randomId(BLOCK_ID_LENGTH);
}

export function newDocId(): string
{
    return randomId(DOC_ID_LENGTH);
}

// BlockSuite keeps nested props as Yjs types, objects as Y.Map and arrays as Y.Array, strings stay plain
export function toYjs(value: unknown): unknown
{
    if (Array.isArray(value))
    {
        const array = new Y.Array<unknown>();
        array.push(value.map(toYjs));
        return array;
    }

    if (value !== null && typeof value === 'object' && !(value instanceof Y.AbstractType))
    {
        const map = new Y.Map<unknown>();

        for (const [key, inner] of Object.entries(value))
        {
            if (inner !== undefined)
            {
                map.set(key, toYjs(inner));
            }
        }

        return map;
    }

    return value;
}

export function fromYjs(value: unknown): unknown
{
    return value instanceof Y.AbstractType ? value.toJSON() : value;
}

export function textFromSegments(segments: InlineSegment[]): Y.Text
{
    const text = new Y.Text();
    let offset = 0;

    for (const segment of segments)
    {
        if (segment.text.length > 0)
        {
            text.insert(offset, segment.text, segment.attributes ? { ...segment.attributes } : {});
            offset += segment.text.length;
        }
    }

    return text;
}

export function segmentsFromText(value: unknown): InlineSegment[]
{
    if (typeof value === 'string')
    {
        return value ? [{ text: value }] : [];
    }

    if (!(value instanceof Y.Text))
    {
        return [];
    }

    const delta = value.toDelta() as { insert: unknown; attributes?: Record<string, unknown> }[];
    return delta
        .filter((op) => typeof op.insert === 'string')
        .map((op) => (op.attributes && Object.keys(op.attributes).length > 0
            ? { text: op.insert as string, attributes: op.attributes }
            : { text: op.insert as string }));
}

export function plainText(value: unknown): string
{
    return segmentsFromText(value).map((segment) => segment.text).join('');
}

export function replaceText(text: Y.Text, value: string): void
{
    text.delete(0, text.length);
    text.insert(0, value);
}
