export interface SelectOption
{
    id: string;
    value: string;
    color: string;
}

export interface BoardColumn
{
    id: string;
    name: string;
    // title, select, multi-select, rich-text, number, checkbox, date, link, progress, ...
    type: string;
    options?: SelectOption[];
}

export type FieldValue = string | number | boolean | string[] | null;

export interface BoardCard
{
    // Row id, its the id of the paragraph block under the database block
    id: string;
    title: string;
    // Field name to readable value, select options by their text, dates as YYYY-MM-DD
    fields: Record<string, FieldValue>;
    /*
     * AFFiNE keeps the text inside a card as a separate doc: the card title becomes a link to it.
     * Set when the card has one, the title then comes from that doc
     */
    linkedDocId?: string;
}

export interface BoardView
{
    id: string;
    name: string;
    // kanban or table
    mode: string;
    groupByField: string | undefined;
}

export interface BoardLane
{
    // Option text, or "No <field>" for cards without a value
    name: string;
    // Cards in the order the first Kanban view shows them
    cardIds: string[];
    hidden: boolean;
}

export interface Board
{
    docId: string;
    blockId: string;
    title: string;
    columns: BoardColumn[];
    views: BoardView[];
    // Field the Kanban lanes come from (first kanban view), for example Status
    laneField: string | undefined;
    // Lanes in board order, empty when there is no Kanban view
    lanes: BoardLane[];
    cards: BoardCard[];
}

export interface BoardSummary
{
    docId: string;
    docTitle: string;
    blockId: string;
    title: string;
    cards: number;
    laneField: string | undefined;
    lanes: string[];
}

// Field types an agent can name, mapped to AFFiNE property types in board-schema.ts
export type FieldType = 'text' | 'number' | 'select' | 'multi-select' | 'checkbox' | 'date' | 'link' | 'progress';

// AFFiNE tag colors, the same names the editor offers
export type LaneColor = 'white' | 'grey' | 'red' | 'orange' | 'yellow' | 'green' | 'teal' | 'blue' | 'purple' | 'magenta';

export interface FieldSpec
{
    name: string;
    type: FieldType;
    // Starting values for select and multi-select
    options?: string[];
}

export interface LaneSpec
{
    name: string;
    color?: LaneColor;
}

export interface NewBoard
{
    title: string;
    // Select field the lanes come from, Status when left out
    laneField: string;
    lanes: LaneSpec[];
    fields: FieldSpec[];
    // Also add a Table view next to the Kanban view
    tableView: boolean;
}

export type CardPosition = 'top' | 'bottom' | { before: string } | { after: string };

/*
 * Board changes, applied in this order: rename, fields, lanes, lane order, views.
 * Fields and lanes are named by their text, any case
 */
export interface BoardEdit
{
    title?: string;
    addFields?: FieldSpec[];
    renameFields?: Record<string, string>;
    deleteFields?: string[];
    addLanes?: LaneSpec[];
    renameLanes?: Record<string, string>;
    // Cards of a deleted lane move to moveTo, a lane with cards and no moveTo is refused
    deleteLanes?: { lane: string; moveTo?: string }[];
    laneColors?: Record<string, LaneColor>;
    laneOrder?: string[];
    addView?: { mode: 'kanban' | 'table'; name?: string; groupBy?: string };
}
