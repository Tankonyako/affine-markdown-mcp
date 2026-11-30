import { boardLanes, boardToMarkdown } from '../domain/board/board-render.ts';
import { addCard, boardBlockIds, deleteCard, laneFieldOf, readBoard, updateCard } from '../infrastructure/affine/board-doc.ts';
import type { Board, BoardSummary, FieldValue } from '../types/board.types.ts';
import { AffineToolError } from '../types/result.types.ts';
import type { DocMeta } from '../types/workspace.types.ts';
import { type AffineContext, resolveDoc, resolveWorkspace } from './affine-context.ts';

const BOARD_SCAN_LIMIT = 300;

export async function listBoards(ctx: AffineContext, workspaceRef: string | undefined,
    docRef: string | undefined): Promise<BoardSummary[]>
{
    const workspaceId = await resolveWorkspace(ctx, workspaceRef);
    const docs = docRef === undefined
        ? (await ctx.store.listDocs(workspaceId)).filter((doc) => !doc.trash).slice(0, BOARD_SCAN_LIMIT)
        : [await resolveDoc(ctx, workspaceId, docRef)];
    const out: BoardSummary[] = [];

    for (const meta of docs)
    {
        out.push(...await boardsInDoc(ctx, workspaceId, meta));
    }

    return out;
}

async function boardsInDoc(ctx: AffineContext, workspaceId: string, meta: DocMeta): Promise<BoardSummary[]>
{
    const doc = await ctx.sync.loadDoc(workspaceId, meta.id);

    if (doc === null)
    {
        return [];
    }

    try
    {
        return boardBlockIds(doc).map((blockId) =>
        {
            const board = readBoard(doc, meta.id, blockId);
            return {
                docId: meta.id,
                docTitle: meta.title,
                blockId,
                title: board.title,
                cards: board.cards.length,
                laneField: board.laneField,
                lanes: boardLanes(board),
            };
        });
    }
    finally
    {
        doc.destroy();
    }
}

export interface BoardTarget
{
    workspace?: string;
    doc: string;
    // Board block id or board title, can be left out when the doc has one board
    board?: string;
}

interface ResolvedBoard
{
    workspaceId: string;
    docId: string;
    blockId: string;
}

async function resolveBoard(ctx: AffineContext, target: BoardTarget): Promise<ResolvedBoard>
{
    const workspaceId = await resolveWorkspace(ctx, target.workspace);
    const meta = await resolveDoc(ctx, workspaceId, target.doc);
    const boards = await boardsInDoc(ctx, workspaceId, meta);
    const wanted = target.board?.trim().toLowerCase();
    const matches = wanted === undefined
        ? boards
        : boards.filter((board) => board.blockId === target.board || board.title.trim().toLowerCase() === wanted);

    if (matches.length === 1)
    {
        return { workspaceId, docId: meta.id, blockId: matches[0]!.blockId };
    }

    if (boards.length === 0)
    {
        throw new AffineToolError('board_not_found', `Doc "${meta.title}" has no board`, 'Use list_boards to find boards');
    }

    throw new AffineToolError(matches.length === 0 ? 'board_not_found' : 'board_ambiguous',
        matches.length === 0 ? `No board "${target.board}" in "${meta.title}"` : `Doc "${meta.title}" has ${boards.length} boards, name one`,
        `Boards: ${boards.map((board) => `${board.title || '(untitled)'} = ${board.blockId}`).join(', ')}`);
}

export async function getBoard(ctx: AffineContext, target: BoardTarget): Promise<{ board: Board; markdown: string }>
{
    const resolved = await resolveBoard(ctx, target);
    const doc = await ctx.sync.loadDoc(resolved.workspaceId, resolved.docId);

    if (doc === null)
    {
        throw new AffineToolError('doc_not_found', `Doc ${resolved.docId} has no content`);
    }

    try
    {
        const board = readBoard(doc, resolved.docId, resolved.blockId);
        return { board, markdown: boardToMarkdown(board) };
    }
    finally
    {
        doc.destroy();
    }
}

export async function addBoardCard(ctx: AffineContext, target: BoardTarget, title: string,
    fields: Record<string, FieldValue>): Promise<{ cardId: string; board: Board }>
{
    const resolved = await resolveBoard(ctx, target);
    const { result: cardId } = await ctx.sync.change(resolved.workspaceId, resolved.docId,
        (doc) => addCard(doc, resolved.blockId, title, fields));
    await ctx.store.touchDoc(resolved.workspaceId, resolved.docId, {});
    return { cardId, board: (await getBoard(ctx, target)).board };
}

export async function updateBoardCard(ctx: AffineContext, target: BoardTarget, cardRef: string,
    title: string | undefined, fields: Record<string, FieldValue>): Promise<{ cardId: string; board: Board }>
{
    const resolved = await resolveBoard(ctx, target);
    const cardId = await resolveCard(ctx, target, cardRef);
    await ctx.sync.change(resolved.workspaceId, resolved.docId, (doc) => updateCard(doc, resolved.blockId, cardId, title, fields));
    await ctx.store.touchDoc(resolved.workspaceId, resolved.docId, {});
    return { cardId, board: (await getBoard(ctx, target)).board };
}

// Moving a card on a Kanban is setting its lane field, Status on most boards
export async function moveBoardCard(ctx: AffineContext, target: BoardTarget, cardRef: string,
    lane: string): Promise<{ cardId: string; laneField: string; board: Board }>
{
    const resolved = await resolveBoard(ctx, target);
    const doc = await ctx.sync.loadDoc(resolved.workspaceId, resolved.docId);
    const laneField = doc === null ? undefined : laneFieldOf(doc, resolved.blockId);
    doc?.destroy();

    if (laneField === undefined)
    {
        throw new AffineToolError('no_lanes', 'This board has no Kanban view grouped by a field',
            'Use update_card and set the field by name instead');
    }

    const { cardId, board } = await updateBoardCard(ctx, target, cardRef, undefined, { [laneField]: lane });
    return { cardId, laneField, board };
}

export async function deleteBoardCard(ctx: AffineContext, target: BoardTarget, cardRef: string): Promise<{ cardId: string }>
{
    const resolved = await resolveBoard(ctx, target);
    const cardId = await resolveCard(ctx, target, cardRef);
    await ctx.sync.change(resolved.workspaceId, resolved.docId, (doc) => deleteCard(doc, resolved.blockId, cardId));
    await ctx.store.touchDoc(resolved.workspaceId, resolved.docId, {});
    return { cardId };
}

// Card by id, exact title or a title part that fits one card only
async function resolveCard(ctx: AffineContext, target: BoardTarget, ref: string): Promise<string>
{
    const { board } = await getBoard(ctx, target);
    const byId = board.cards.find((card) => card.id === ref);

    if (byId !== undefined)
    {
        return byId.id;
    }

    const wanted = ref.trim().toLowerCase();
    const exact = board.cards.filter((card) => card.title.trim().toLowerCase() === wanted);
    const matches = exact.length > 0 ? exact : board.cards.filter((card) => card.title.toLowerCase().includes(wanted));

    if (matches.length === 1)
    {
        return matches[0]!.id;
    }

    throw new AffineToolError(matches.length === 0 ? 'card_not_found' : 'card_ambiguous',
        matches.length === 0 ? `No card "${ref}" on "${board.title}"` : `"${ref}" matches ${matches.length} cards`,
        `Cards: ${(matches.length === 0 ? board.cards : matches).map((card) => `${card.title} = ${card.id}`).join('; ')}`);
}
