export interface DocMeta
{
    id: string;
    title: string;
    createDate: number | undefined;
    updatedDate: number | undefined;
    trash: boolean;
    tags: string[];
    // Blob key of the cover image (headerImage), when the doc has one
    cover?: string;
}

// One record of the sidebar folders table (db$<workspace>$folders)
export interface FolderNode
{
    id: string;
    parentId: string | null;
    type: string;
    // Folder name, or the id of the linked doc, tag or collection
    data: string;
    index: string;
}

export interface TreeFolder
{
    id: string;
    name: string;
    folders: TreeFolder[];
    docs: { id: string; title: string }[];
}

export interface WorkspaceTree
{
    workspaceId: string;
    workspaceName: string;
    folders: TreeFolder[];
    // Docs that are in no folder
    unfiled: { id: string; title: string }[];
}

export interface WorkspaceSummary
{
    id: string;
    name: string;
    role: string;
}
