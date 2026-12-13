# SocialMCP for Make

Post to X (Twitter), LinkedIn, Bluesky and every network SocialMCP supports from your Make scenarios, without
setting up a developer app or API keys for each network. Connect your accounts once in SocialMCP, add one
API key to Make, and post now, at a time, or in your next posting slot.

This folder is the source of the SocialMCP custom app for [Make](https://www.make.com): the components
Make runs, plus scripts that check them and upload them. To get it into Make and through Make's review, see
[SUBMITTING.md](SUBMITTING.md).

## Connection

**SocialMCP** (API key). Create a key in SocialMCP under
[Settings, Developers](https://getsocialmcp.com/app/settings?section=developers) and paste it. Make checks
it with `GET /me` and shows the account's email on the connection. Every request sends
`Authorization: Bearer <key>` and `X-SocialMCP-Client: make/1`; the key is hidden in Make's logs.

## Modules

| Group | Module | What it does | API |
|---|---|---|---|
| Posts | **Watch posts** (polling trigger) | Triggers when a post goes live, partly goes live, fails or is missed | `GET /posts?updatedSince=…&status=…` |
| | **Create a post** | A single post, a thread or an X Article; to your default networks, chosen networks or chosen accounts; now, at a time, in the next posting slot or a slot you pick; a different version per network; media IDs | `POST /posts` |
| | **Get a post** | A post and its result on each network, with links to the live posts | `GET /posts/{id}` |
| | **Update a post** | New text or media, or a new time or posting slot, for a post that hasn't gone out | `PATCH /posts/{id}` |
| | **Cancel a post** | Cancels what hasn't gone out | `POST /posts/{id}/cancel` |
| | **Retry a post** | Posts now where it failed or was missed | `POST /posts/{id}/retry` |
| | **Delete a post** | From SocialMCP, and from the networks if you choose | `DELETE /posts/{id}` |
| | **Search posts** | Filter by status, scheduled time or when posts last changed, with paging | `GET /posts` |
| Media | **Upload media** | An image file (JPG, PNG, WebP, GIF, up to 5 MB) | `POST /media` (multipart) |
| | **Upload media from a URL** | An image, or a video (MP4 or MOV, up to 1 GB), from a link | `POST /media` (JSON) |
| Accounts and posting slots | **List accounts** | Your connected social accounts | `GET /accounts` |
| | **List networks** | Networks you can post to, with their limits | `GET /networks` |
| | **List open posting slots** | Open slots in a time range | `GET /posting-times/open` |
| Other | **Make an API call** | Any other call to the [SocialMCP API](https://getsocialmcp.com/docs/api), already signed in | any |

Dropdowns for networks, accounts, posts and posting slots load live from your SocialMCP account (RPCs
`listNetworks`, `listAccounts`, `listPosts`, `listOpenPostingSlots`); each can be switched to mapping.

### X Articles

In **Create a post**, set Content to **X Article** to publish a long-form post on X: a **Title**, the
**Text** in Markdown (headings, bold, lists, quotes, code blocks, tables), and an optional **Cover media
ID** from **Upload media**. For example, map an AI module's Markdown output into Text. Articles go to X
only, on accounts with X Premium, so set Post to → Networks → X, or give the other networks their own
version under Per-network versions. **List networks** says which networks have Articles, and **List
accounts** which X accounts can publish them.

### Watch posts never skips a late outcome

Each run asks for the posts that changed since the last one (`updatedSince`, from Make's trigger state),
oldest change first, and dates each bundle by the post's `updatedAt`. So a post that fails after
SocialMCP's own retries, is missed, or finishes on its last network after later posts were already seen
still starts the scenario, with the status you chose.

### Never posts twice

Make can run a bundle again (a retried incomplete execution, or a timeout after SocialMCP already took the
post). **Create a post** always sends an idempotency key, so a repeat returns the first post instead of
posting again. If you leave **Idempotency key** empty, the key is a hash of the module's input plus
today's date: the same post to the same place is made once a day. To post identical text twice in one day,
map something unique into **Idempotency key** (the ID of the row or record that started the scenario).

### Errors

SocialMCP errors (`{ "error": { "code", "message" } }`) show in Make as `[status] message (code)`, with
Make's error types: 400, 404, 410, 413, 415 and 422 are `DataError` (the bundle can be stored and fixed
with **Store incomplete executions**), 401 is `InvalidAccessTokenError` (the key was deleted), 5xx stay
`ConnectionError`, and the rest `RuntimeError`, including 429: it means a posting limit (the day's limit,
or another post on that account too close in time), which Make waiting and retrying can't fix.

### Limits

- **Video files.** Make's app format can't split a file into the parts that `POST /uploads` takes, so video
  goes in by link (**Upload media from a URL**, which takes Dropbox and Google Drive share links as they
  are). **Upload media** takes images up to 5 MB. **Make an API call** can start an upload, but can't send
  the parts.
- TikTok settings and other dashboard-only calls aren't in the app.

## Layout

The layout is Make's local app format (`makecomapp.json`), the same one the Make Apps Editor for VS Code
clones and deploys:

```
makecomapp.json                 the app: components, their code files, and where to deploy (origins)
general/base.iml.json           base URL, auth header, error mapping, log sanitizing
general/groups.json             module groups in the module picker
general/readme.md               the app's documentation inside Make
connections/socialmcp/          API key connection: parameters + the GET /me check
modules/<name>/<name>.*.iml.json   communication, static and mappable parameters, interface, samples (and epoch)
rpcs/<name>/                    dropdown loaders
assets/icon.png                 512 × 512 app icon
scripts/                        validate, replay, deploy (not uploaded)
openapi.json                    the SocialMCP API this app is checked against
```

## Checks

Make has no local runner, so there are two scripts (Node 20 or newer, no install needed):

```sh
node scripts/validate.mjs   # structure, names, help texts, IML, RPC and parameter references, openapi.json match
node scripts/replay.mjs     # sends each module's real request to a SocialMCP API and checks the output
```

`replay.mjs` reads `SOCIALMCP_TEST_API_KEY` and `SOCIALMCP_TEST_BASE_URL` (or `../.env.test.make`).
It builds every request from the app's own IML with a small evaluator (`scripts/iml.mjs`), the way Make
would, sends it, then runs Make's iterate, limit, pagination and trigger steps and checks every bundle
against the module's interface and every error against the Base error mapping. Posts are scheduled 30 or
more days out and deleted at the end. Note that it sets the test user's posting slots.

## Deploy

```sh
npm install
MAKE_API_KEY=… MAKE_ZONE=eu1.make.com node scripts/deploy.mjs --app socialmcp-abc123          # dry run
MAKE_API_KEY=… MAKE_ZONE=eu1.make.com node scripts/deploy.mjs --app socialmcp-abc123 --live   # upload
```

See [SUBMITTING.md](SUBMITTING.md) for the whole route to a public, approved app.

## Common questions

**Do I need my own X or LinkedIn developer app?**
No. You connect your accounts in [SocialMCP](https://getsocialmcp.com) once, with each network's normal sign-in, and the app posts to all of them with one SocialMCP API key. No developer accounts, app reviews or tokens to refresh.

**Which networks can I post to?**
X (Twitter), LinkedIn and Bluesky today, with more on the way. The API's networks list gives each one's character limit, thread support and images per post.

**What if a post is too long for one network?**
SocialMCP checks every part against each network's limits before it accepts the post, and the error says which network and part, and by how much. A post written in parts goes out as a thread where the network has threads, and as one post where it doesn't.

**Can I see or change a post before it goes out?**
Yes. Scheduled posts appear on your SocialMCP calendar, where you can edit, reschedule or cancel them, and the app can do the same from Make.

**Is it free?**
You can start free, no card needed. Paid plans are on the [pricing page](https://getsocialmcp.com/pricing).

**Can an AI agent post for me instead?**
Yes. Claude, ChatGPT, Cursor and other agents connect to the same account through the [SocialMCP MCP server](https://getsocialmcp.com/docs/mcp), so posts from your agent and from Make land on one calendar.

## Also available

[Node.js](https://github.com/socialmcp/socialmcp-node) · [Python](https://github.com/socialmcp/socialmcp-python) · [Go](https://github.com/socialmcp/socialmcp-go) · [PHP](https://github.com/socialmcp/socialmcp-php) · [Ruby](https://github.com/socialmcp/socialmcp-ruby) · [Java](https://github.com/socialmcp/socialmcp-java) · [.NET](https://github.com/socialmcp/socialmcp-dotnet) · [Rust](https://github.com/socialmcp/socialmcp-rust) · [CLI](https://github.com/socialmcp/socialmcp-cli) · [n8n](https://github.com/socialmcp/n8n-nodes-socialmcp) · [MCP server for AI agents](https://getsocialmcp.com/docs/mcp)

## License

MIT
