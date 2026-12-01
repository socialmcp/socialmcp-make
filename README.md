# SocialMCP for Make

Post to X, LinkedIn, Bluesky and every network SocialMCP supports from your Make scenarios, without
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
| Posts | **Watch posts** (polling trigger) | Triggers when a post goes live, partly goes live, fails or is missed | `GET /posts?status=…` |
| | **Create a post** | A single post or a thread; to your default networks, chosen networks or chosen accounts; now, at a time, in the next posting slot or a slot you pick; a different version per network; media IDs | `POST /posts` |
| | **Get a post** | A post and its result on each network, with links to the live posts | `GET /posts/{id}` |
| | **Update a post** | New text or media, or a new time or posting slot, for a post that hasn't gone out | `PATCH /posts/{id}` |
| | **Cancel a post** | Cancels what hasn't gone out | `POST /posts/{id}/cancel` |
| | **Retry a post** | Posts now where it failed or was missed | `POST /posts/{id}/retry` |
| | **Delete a post** | From SocialMCP, and from the networks if you choose | `DELETE /posts/{id}` |
| | **Search posts** | Filter by status and time, with paging | `GET /posts` |
| Media | **Upload media** | An image file (JPG, PNG, WebP, GIF, up to 5 MB) | `POST /media` (multipart) |
| | **Upload media from a URL** | An image, or a video (MP4 or MOV, up to 1 GB), from a link | `POST /media` (JSON) |
| Accounts and posting slots | **List accounts** | Your connected social accounts | `GET /accounts` |
| | **List networks** | Networks you can post to, with their limits | `GET /networks` |
| | **List open posting slots** | Open slots in a time range | `GET /posting-times/open` |
| Other | **Make an API call** | Any other call to the [SocialMCP API](https://getsocialmcp.com/docs/api), already signed in | any |

Dropdowns for networks, accounts, posts and posting slots load live from your SocialMCP account (RPCs
`listNetworks`, `listAccounts`, `listPosts`, `listOpenPostingSlots`); each can be switched to mapping.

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
- **Watch posts** dates each post by `publishedAt` (when its *first* network took it), or its scheduled
  time for failed and missed posts, because the API has no time for when a post reached its final status.
  A post that reaches its outcome after a later post was already seen is dated before it and skipped: a
  failure after SocialMCP's own retries (up to about 40 minutes, longer for network limits), a missed
  post, or a post on several networks where one network is still retrying. Fixing this needs the API to
  return when a post's status last changed (for example `updatedAt`), which the trigger would then use.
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

## License

MIT
