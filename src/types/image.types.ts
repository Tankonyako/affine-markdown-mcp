// An image read from a file, a URL or a data URL, checked by its first bytes
export interface ImageFile
{
    data: Uint8Array;
    mime: string;
    // File name or last URL part, only for messages
    name: string;
}

// An image stored in the workspace blob storage, key = what AFFiNE blocks and covers point at
export interface UploadedImage
{
    key: string;
    mime: string;
    size: number;
}

/*
 * Doc icon as AFFiNE keeps it in the explorerIcon table. 'blob' with a url (data URL or /api/.../blobs/<key>)
 * is shown by web apps that render image icons (bandy/affine-build patch 0005), upstream 0.27 shows none
 */
export type DocIcon =
    | { type: 'emoji'; unicode: string }
    | { type: 'affine-icon'; name: string; color: string }
    | { type: 'blob'; url: string };
