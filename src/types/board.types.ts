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
    // title, select, multi-select, rich-text, number, checkbox, date, link, ...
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
}

export interface BoardView
{
    id: string;
    name: string;
    mode: string;
    groupByField: string | undefined;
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
