# affine-markdown-mcp

MCP server for **self-hosted [AFFiNE](https://affine.pro)**. Lets an AI agent (Claude Code, Claude Desktop, Cursor, any MCP client) work with your AFFiNE workspace like a teammate:

- see the **folder tree** like the sidebar
- **read docs as Markdown** and **write Markdown** back (append or replace)
- manage **Kanban boards**: add cards, move them between lanes, change fields, delete
- create docs and folders, move docs, trash and restore

It talks to AFFiNE the same way the web app does (Yjs over the sync socket), so changes show up live for everyone who has the doc open.

![Claude Code moves a card, adds one and writes a doc through the MCP while AFFiNE updates live](https://raw.githubusercontent.com/Tankonyako/affine-markdown-mcp/main/docs/demo/affine-mcp-demo.gif)

*Left: Claude Code gets one sentence of task and uses the MCP. Right: the AFFiNE board and the new doc update live. [MP4 version](https://raw.githubusercontent.com/Tankonyako/affine-markdown-mcp/main/docs/demo/affine-mcp-demo.mp4), recorded with `node e2e/demo/record-demo.ts`.*

![A doc and a Kanban board written through the MCP, as AFFiNE shows them](https://raw.githubusercontent.com/Tankonyako/affine-markdown-mcp/main/docs/affine-written-by-mcp.png)

*Everything on this page was written by the MCP: the Markdown (heading, bold, italic, todos, table, code) and the card moved to Complete with a new Author value.*

<br>

## Tools

| Tool | What it does |
|---|---|
| `list_workspaces` | workspaces the bot can open |
| `tree` | folders and docs with ids, like the sidebar |
| `search` | docs whose title or text has the words, with snippets |
| `read_doc` | a doc as Markdown |
| `write_doc` | Markdown into a doc, `append` or `replace` |
| `create_doc` | new doc from Markdown, optionally in a folder |
| `trash_doc` | move to trash or restore, nothing is deleted for good |
| `create_folder` | sidebar folder, at the top or inside another |
| `move_doc` | put a doc into a folder |
| `list_boards` | Kanban boards in a doc or the whole workspace, with lanes |
| `read_board` | cards grouped by lane, with their fields |
| `add_card` | new card with fields, `{"Status": "In Progress", "Author": "Yurii"}` |
| `update_card` | change a card title or fields |
| `move_card` | move a card to another lane |
| `delete_card` | remove a card |

Docs, folders, boards and cards can be named by **id or by title**, so the agent can just say `move_card {"doc": "Sprint", "card": "Fix login", "lane": "Done"}`. A new select value (status, author) is added to the board automatically.

Set `AFFINE_READ_ONLY=true` to register only the reading tools.

<br>

## Requirements

- AFFiNE server **0.20 to 0.27.4**, self-hosted (`GET /info` must say so). 0.27.5 changed the sync join protocol, the server refuses to start against it with a clear message instead of breaking silently
- Node.js **20.19+** for the npm package (22.18+ to run the sources from a clone)
- an AFFiNE account for the agent, a separate bot user is best (see below)

<br>

## Install

Nothing to install by hand, MCP clients start it with `npx`:

```bash
npx -y affine-markdown-mcp
```

It reads its settings from environment variables:

| Variable | Needed | Meaning |
|---|---|---|
| `AFFINE_BASE_URL` | yes | your AFFiNE, `https://affine.example.com` (plain http only for localhost) |
| `AFFINE_EMAIL` | yes | account the agent signs in as |
| `AFFINE_PASSWORD` | yes | its password |
| `AFFINE_WORKSPACE_ID` | no | default workspace, the id from `/workspace/<id>/...`. Without it tools take a workspace name |
| `AFFINE_READ_ONLY` | no | `true` = only the reading tools |

**Bot user (recommended).** Edits then show up as the bot, and your own password stays out of config. On an instance where sign up is closed, an admin can make one with

```bash
git clone https://github.com/Tankonyako/affine-markdown-mcp && cd affine-markdown-mcp && npm ci
AFFINE_BASE_URL=https://affine.example.com AFFINE_ADMIN_EMAIL=you@example.com AFFINE_ADMIN_PASSWORD=... \
  node scripts/setup-bot.ts --workspace-name "My workspace" --bot claude@example.com
```

It creates the user with a random password, invites it into the workspace as a collaborator, makes a separate **"MCP test"** workspace for the integration tests and writes everything into `.env`. The password is only in `.env`.

<br>

## Use it from Claude Code

```bash
claude mcp add affine \
  --env AFFINE_BASE_URL=https://affine.example.com \
  --env AFFINE_EMAIL=claude@example.com \
  --env AFFINE_PASSWORD=... \
  --env AFFINE_WORKSPACE_ID=<workspace id> \
  -- npx -y affine-markdown-mcp
```

or in a project `.mcp.json` (values come from your environment, nothing secret in the file). Claude Desktop, Cursor and other clients take the same `command` / `args` / `env` block

```json
{
    "mcpServers": {
        "affine": {
            "command": "npx",
            "args": ["-y", "affine-markdown-mcp"],
            "env": {
                "AFFINE_BASE_URL": "${AFFINE_BASE_URL}",
                "AFFINE_EMAIL": "${AFFINE_EMAIL}",
                "AFFINE_PASSWORD": "${AFFINE_PASSWORD}",
                "AFFINE_WORKSPACE_ID": "${AFFINE_WORKSPACE_ID}"
            }
        }
    }
}
```

A line in the project's `CLAUDE.md` helps the agent use it, for example *"Tasks are cards on the board in the AFFiNE doc Sprint, docs are in the AFFiNE folder Engineering. Use the affine tools, start with tree."*

<br>

## How Markdown maps to AFFiNE

| Markdown | AFFiNE block |
|---|---|
| `#` to `######` | heading 1 to 6 |
| text with `**bold**` `*italic*` `~~strike~~` `` `code` `` `[link](url)` | paragraph with the same formatting |
| `- item`, `1. item`, nested | bulleted / numbered list, nested |
| `- [ ] todo`, `- [x] done` | todo list |
| `> quote` | quote |
| fenced code with a language | code block |
| `---` | divider |
| GFM table | AFFiNE table |
| `[Title](affine://<docId>)` | link to another doc (`@` mention) |

Blocks Markdown cannot show (images, embeds, attachments) are read as a marker `<!-- affine:block <id> affine:image -->`. A **board** is read as a table between `<!-- board:<id> ... -->` and `<!-- /board -->`. When the agent writes the doc back with `replace` and leaves a marker or the board section in place, that block stays exactly as it was (at the new position). Taking a marker out removes the block, so `replace` is marked destructive for the client.

<br>

## Development

Node 22.18+ runs the TypeScript sources directly (the npm package is plain JS and runs on Node 20.19+).

```bash
npm ci
cp .env.example .env        # bot login, see above
node scripts/mcp-check.ts tree '{}' read_board '{"doc":"Sprint"}'
npm test                    # unit tests, no network (node:test)
npm run test:integration    # real server against AFFINE_TEST_WORKSPACE_ID, writes and trashes docs there
npm run typecheck
npm run lint
node e2e/run-claude-check.ts   # a real Claude Code run in e2e/dummy-project, then checks AFFiNE (uses your Claude login)
npm pack                    # builds dist/ and the .tgz that npm would publish
```

Release: bump `version` in `package.json` and `SERVER_VERSION` in `src/api/mcp-server.ts` (a unit test checks they match), add a `CHANGELOG.md` entry, then either `npm publish` (runs typecheck, lint, tests and the build first) or publish a GitHub release `v<version>`, the `Publish` workflow then publishes with provenance (needs the `NPM_TOKEN` repo secret).

Code layout: `src/types` (plain types), `src/domain` (Markdown and board rendering, no I/O), `src/infrastructure/affine` (HTTP session, sync socket, Yjs page/board/folder adapters), `src/application` (use cases, id or title resolution), `src/api/mcp-server.ts` (tools), `src/main.ts` (wiring). Style: `.editorconfig` and `eslint.config.js` (4 spaces, single quotes, Allman braces). Only erasable TypeScript, so Node runs the sources directly.

<br>

## Limits

- One AFFiNE version range (see Requirements). AFFiNE's sync protocol is internal, not a public API
- Boards are not created from Markdown, make the board in the editor, then the agent manages its cards
- `search` reads docs one by one (max 300), fine for team workspaces, slow for huge ones
- Edgeless (canvas) content is not read, only the document view

<br>

## Credits

The sync protocol details (join, load, push update, folder and table storage) were learned from [DAWNCR0W/affine-mcp-server](https://github.com/DAWNCR0W/affine-mcp-server) (MIT). This is a separate, smaller implementation focused on Markdown and Kanban.

License: MIT
