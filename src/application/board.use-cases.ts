import type * as Y from 'yjs';
import { boardLanes, boardToMarkdown } from '../domain/board/board-render.ts';
import {
    addCard,
    boardBlockIds,
    deleteCard,
    laneFieldOf,
    linkCardToDoc,
    placeCard,
    readBoard,
    updateCard,
} from '../infrastructure/affine/board-doc.ts';
import { createBoard, deleteBoard, editBoard } from '../infrastructure/affine/board-schema.ts';
import { setPageTitle } from '../infrastructure/affine/page-doc.ts';
import type { Board, BoardCard, BoardEdit, BoardSummary, CardPosition, FieldValue, NewBoard } from '../types/board.types.ts';
import { AffineToolError } from '../types/result.types.ts';
import type { DocMeta } from '../types/workspace.types.ts';
import { type AffineContext, docUrl, resolveDoc, resolveWorkspace } from './affine-context.ts';
import { createDoc, readDoc, writeDoc } from './doc.use-cases.ts';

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

    let board: Board;

    try
    {
        board = readBoard(doc, resolved.docId, resolved.blockId);
    }
    finally
    {
        doc.destroy();
    }

    // Cards with their own doc take the title of that doc, like the editor shows them
    if (board.cards.some((card) => card.linkedDocId !== undefined))
    {
        const titles = new Map((await ctx.store.listDocs(resolved.workspaceId)).map((meta) => [meta.id, meta.title]));

        for (const card of board.cards)
        {
            if (card.linkedDocId !== undefined)
            {
                card.title = titles.get(card.linkedDocId) ?? '';
            }
        }
    }

    return { board, markdown: boardToMarkdown(board) };
}

export interface CardChange
{
    title?: string;
    fields?: Record<string, FieldValue>;
    // Markdown shown when the card is opened, replaces the old text
    description?: string;
    // Card ids only, resolvePosition turns titles into ids
    position?: CardPosition;
}

export async function addBoardCard(ctx: AffineContext, target: BoardTarget, title: string,
    change: CardChange): Promise<{ cardId: string; board: Board }>
{
    const resolved = await resolveBoard(ctx, target);
    const { result: cardId } = await ctx.sync.change(resolved.workspaceId, resolved.docId, (doc) =>
    {
        const id = addCard(doc, resolved.blockId, title, change.fields ?? {});
        applyPosition(doc, resolved.blockId, id, change);
        return id;
    });
    await ctx.store.touchDoc(resolved.workspaceId, resolved.docId, {});

    if (change.description !== undefined)
    {
        await setCardDescription(ctx, resolved, cardId, title, change.description);
    }

    return { cardId, board: (await getBoard(ctx, target)).board };
}

export async function updateBoardCard(ctx: AffineContext, target: BoardTarget, cardRef: string,
    change: CardChange): Promise<{ cardId: string; board: Board }>
{
    const resolved = await resolveBoard(ctx, target);
    const { board } = await getBoard(ctx, target);
    const card = board.cards.find((candidate) => candidate.id === findCard(board, cardRef))!;
    // A card with its own doc shows that doc's title, so a new title renames the doc
    const linkedTitle = card.linkedDocId === undefined ? undefined : change.title;

    await ctx.sync.change(resolved.workspaceId, resolved.docId, (doc) =>
    {
        updateCard(doc, resolved.blockId, card.id, linkedTitle === undefined ? change.title : undefined, change.fields ?? {});
        applyPosition(doc, resolved.blockId, card.id, change);
    });
    await ctx.store.touchDoc(resolved.workspaceId, resolved.docId, {});

    if (linkedTitle !== undefined)
    {
        await ctx.sync.change(resolved.workspaceId, card.linkedDocId!, (doc) => setPageTitle(doc, linkedTitle));
        await ctx.store.touchDoc(resolved.workspaceId, card.linkedDocId!, { title: linkedTitle });
    }

    if (change.description !== undefined)
    {
        await setCardDescription(ctx, resolved, card.id, change.title ?? card.title, change.description, card.linkedDocId);
    }

    return { cardId: card.id, board: (await getBoard(ctx, target)).board };
}

function applyPosition(doc: Y.Doc, blockId: string, cardId: string, change: CardChange): void
{
    if (change.position !== undefined)
    {
        placeCard(doc, blockId, cardId, change.position);
    }
}

/*
 * The text inside a card is a doc of its own in AFFiNE, linked from the card title (what the editor's
 * "create a linked doc" does). The first description makes that doc, later ones rewrite it
 */
async function setCardDescription(ctx: AffineContext, resolved: ResolvedBoard, cardId: string, title: string,
    markdown: string, linkedDocId?: string): Promise<void>
{
    if (linkedDocId !== undefined)
    {
        await writeDoc(ctx, resolved.workspaceId, linkedDocId, markdown, 'replace', undefined);
        return;
    }

    if (markdown.trim() === '')
    {
        return;
    }

    const created = await createDoc(ctx, resolved.workspaceId, title, markdown, undefined);
    await ctx.sync.change(resolved.workspaceId, resolved.docId, (doc) => linkCardToDoc(doc, resolved.blockId, cardId, created.id));
    await ctx.store.touchDoc(resolved.workspaceId, resolved.docId, {});
}

/*
 * The doc behind a card. The card title shows that doc's icon, so an icon for a card is set on it. A card without
 * one gets an empty linked doc, like "create a linked doc" in the editor
 */
export async function cardDoc(ctx: AffineContext, target: BoardTarget,
    cardRef: string): Promise<{ workspaceId: string; docId: string; cardId: string; created: boolean }>
{
    const resolved = await resolveBoard(ctx, target);
    const { board } = await getBoard(ctx, target);
    const card = board.cards.find((candidate) => candidate.id === findCard(board, cardRef))!;

    if (card.linkedDocId !== undefined)
    {
        return { workspaceId: resolved.workspaceId, docId: card.linkedDocId, cardId: card.id, created: false };
    }

    const created = await createDoc(ctx, resolved.workspaceId, card.title, '', undefined);
    await ctx.sync.change(resolved.workspaceId, resolved.docId, (doc) => linkCardToDoc(doc, resolved.blockId, card.id, created.id));
    await ctx.store.touchDoc(resolved.workspaceId, resolved.docId, {});
    return { workspaceId: resolved.workspaceId, docId: created.id, cardId: card.id, created: true };
}

// One card with its fields and the text inside it as Markdown
export async function getBoardCard(ctx: AffineContext, target: BoardTarget,
    cardRef: string): Promise<{ card: BoardCard; lane: string | undefined; description: string; docUrl: string | undefined }>
{
    const resolved = await resolveBoard(ctx, target);
    const { board } = await getBoard(ctx, target);
    const card = board.cards.find((candidate) => candidate.id === findCard(board, cardRef))!;
    const lane = board.lanes.find((candidate) => candidate.cardIds.includes(card.id))?.name;

    if (card.linkedDocId === undefined)
    {
        return { card, lane, description: '', docUrl: undefined };
    }

    const linked = await readDoc(ctx, resolved.workspaceId, card.linkedDocId);
    return { card, lane, description: linked.markdown, docUrl: docUrl(ctx, resolved.workspaceId, card.linkedDocId) };
}

export async function createBoardInDoc(ctx: AffineContext, workspaceRef: string | undefined, docRef: string,
    spec: NewBoard): Promise<Board>
{
    const workspaceId = await resolveWorkspace(ctx, workspaceRef);
    const meta = await resolveDoc(ctx, workspaceId, docRef);
    const { result: blockId } = await ctx.sync.change(workspaceId, meta.id, (doc) => createBoard(doc, spec));
    await ctx.store.touchDoc(workspaceId, meta.id, {});
    return (await getBoard(ctx, { workspace: workspaceId, doc: meta.id, board: blockId })).board;
}

export async function editBoardInDoc(ctx: AffineContext, target: BoardTarget,
    edit: BoardEdit): Promise<{ changes: string[]; board: Board }>
{
    const resolved = await resolveBoard(ctx, target);
    const { result: changes } = await ctx.sync.change(resolved.workspaceId, resolved.docId,
        (doc) => editBoard(doc, resolved.blockId, edit));
    await ctx.store.touchDoc(resolved.workspaceId, resolved.docId, {});
    const fresh = { workspace: resolved.workspaceId, doc: resolved.docId, board: resolved.blockId };
    return { changes, board: (await getBoard(ctx, fresh)).board };
}

export async function deleteBoardInDoc(ctx: AffineContext,
    target: BoardTarget): Promise<{ blockId: string; cardsDeleted: number }>
{
    const resolved = await resolveBoard(ctx, target);
    const { result: cardsDeleted } = await ctx.sync.change(resolved.workspaceId, resolved.docId,
        (doc) => deleteBoard(doc, resolved.blockId));
    await ctx.store.touchDoc(resolved.workspaceId, resolved.docId, {});
    return { blockId: resolved.blockId, cardsDeleted };
}

// Moving a card on a Kanban is setting its lane field, Status on most boards
export async function moveBoardCard(ctx: AffineContext, target: BoardTarget, cardRef: string,
    lane: string, position: CardPosition | undefined): Promise<{ cardId: string; laneField: string; board: Board }>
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

    const change: CardChange = { fields: { [laneField]: lane } };

    if (position !== undefined)
    {
        change.position = await resolvePosition(ctx, target, position);
    }

    const { cardId, board } = await updateBoardCard(ctx, target, cardRef, change);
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

// before / after can name a card by title, the stored order needs ids
export async function resolvePosition(ctx: AffineContext, target: BoardTarget, position: CardPosition): Promise<CardPosition>
{
    if (typeof position === 'string')
    {
        return position;
    }

    return 'before' in position
        ? { before: await resolveCard(ctx, target, position.before) }
        : { after: await resolveCard(ctx, target, position.after) };
}

// Card by id, exact title or a title part that fits one card only
async function resolveCard(ctx: AffineContext, target: BoardTarget, ref: string): Promise<string>
{
    return findCard((await getBoard(ctx, target)).board, ref);
}

function findCard(board: Board, ref: string): string
{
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
