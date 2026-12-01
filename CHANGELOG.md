# Changelog

## 0.3.0 (2026-12-01)

- Images: upload from Markdown, doc and card icons, doc covers, workspace logo #minor

## 0.2.0 (2026-11-30)

- Full Kanban: create, edit and delete boards, card order and descriptions

## 0.1.5 (2026-11-30)

- README media by full raw URL again, the repo is public and npm shows it

## 0.1.4 (2026-11-30)

- README media by relative path, so it shows in a private repo too

## 0.1.3 (2026-11-30)

- README: what is supported, with marks

## 0.1.2 (2026-11-30)

- Demo video cut in Remotion: title, cropped panels, sped up, URLs blurred

## 0.1.1 (2026-11-30)

- Keep only the package in git
- Release on push to main through npm trusted publishing

## 0.1.0 (2026-12-01)

First release.

- 15 tools: `list_workspaces`, `tree`, `search`, `read_doc`, `write_doc`, `create_doc`, `trash_doc`, `create_folder`, `move_doc`, `list_boards`, `read_board`, `add_card`, `update_card`, `move_card`, `delete_card`
- Docs as Markdown both ways: headings, formatting, links, doc mentions, lists, todos, quotes, code, dividers, tables
- Keep markers so a rewrite keeps boards, images and other blocks Markdown cannot show
- Kanban cards by title or id, lanes by name, new select values added on the fly
- Read only mode (`AFFINE_READ_ONLY=true`)
- Works with self-hosted AFFiNE up to 0.27.4, refuses newer servers with a clear message
