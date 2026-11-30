import type { Board, FieldValue } from '../../types/board.types.ts';
import { renderTable } from '../markdown/markdown-render.ts';

/*
 * A board as a Markdown table between board markers. When a doc is written back with
 * this section unchanged, the board stays a board (see BOARD_SECTION in markdown-parse.ts)
 */
export function boardToMarkdown(board: Board): string
{
    const fields = board.columns.filter((column) => column.type !== 'title');
    const header = ['Card', ...fields.map((column) => column.name), 'id'];
    const rows = board.cards.map((card) => [
        card.title,
        ...fields.map((column) => formatValue(card.fields[column.name])),
        card.id,
    ]);
    const lanes = board.laneField ? ` lanes="${board.laneField}"` : '';

    return [
        `<!-- board:${board.blockId} title="${board.title}"${lanes} change cards with the board tools -->`,
        `**${board.title || 'Board'}**`,
        '',
        renderTable([header, ...rows]),
        '<!-- /board -->',
    ].join('\n');
}

export function formatValue(value: FieldValue | undefined): string
{
    if (value === null || value === undefined)
    {
        return '';
    }

    return Array.isArray(value) ? value.join(', ') : String(value);
}

// Lane names in board order, cards without a lane value go to "No <field>" like in AFFiNE
export function boardLanes(board: Board): string[]
{
    const column = board.columns.find((candidate) => candidate.name === board.laneField);
    return column?.options?.map((option) => option.value) ?? [];
}
