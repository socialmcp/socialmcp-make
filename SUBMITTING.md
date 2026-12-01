# Getting the app into Make

Everything here needs your Make account, so it's yours to do. Rough order: create the app (private),
upload this folder, test it in scenarios, publish it (one-way), share the invite link, then ask Make to
review it so it's listed for everyone.

Make's docs for each step: [custom apps](https://developers.make.com/custom-apps-documentation),
[visibility](https://developers.make.com/custom-apps-documentation/create-your-first-app/app-visibility),
[review prerequisites](https://developers.make.com/custom-apps-documentation/app-review/prerequisites),
[requesting a review](https://developers.make.com/custom-apps-documentation/app-review/request-app-review).

## 1. Create the app (private)

1. In Make, open **Custom apps** in the left menu, then **Create a new app**.
2. Fill in:
   - **Name**: `socialmcp` (Make adds a suffix, for example `socialmcp-a1b2c3`; that full name is the app's ID)
   - **Label**: `SocialMCP`
   - **Description**: `Post to X, LinkedIn, Bluesky and more without a developer app or API keys for each network. Schedule posts, fill your posting slots and track results.`
   - **Theme**: `#7b2ff2`
   - **Language**: English. **Audience**: Global.
3. Save. The app is private: only you can see it. Note its ID from the URL.

## 2. Upload this folder

Pick one route.

**A. The deploy script (recommended; Make's current route, using its TypeScript SDK).**

1. In Make, click your avatar, **Profile**, **API access**, **Add token**. Give it the scopes
   `sdk-apps:read` and `sdk-apps:write`. Copy the token.
2. Note your zone from Make's address bar (`eu1.make.com`, `eu2.make.com`, `us1.make.com`…).
3. In this folder:
   ```sh
   npm install
   MAKE_API_KEY=<token> MAKE_ZONE=eu1.make.com node scripts/deploy.mjs --app socialmcp-a1b2c3          # shows what it will upload
   MAKE_API_KEY=<token> MAKE_ZONE=eu1.make.com node scripts/deploy.mjs --app socialmcp-a1b2c3 --live   # uploads and reads each part back
   ```
   It creates the connection, 4 RPCs and 14 modules, uploads every section, the docs and the icon, and
   reads each section back to check it. It never deletes anything or publishes.

**B. The Make Apps Editor for VS Code** (deprecated by Make but still works with this layout). Install the
extension, add your environment with the token from A.1, then in `makecomapp.json` set
`origins[0].appId` to your app ID and `origins[0].baseUrl` to your zone (`https://eu1.make.com/api`), put
the token in `.secrets/apikey` (git-ignored), right-click `makecomapp.json` and choose
**Deploy to Make (beta)**.

**C. By hand** in Make's web editor: copy each file into the matching tab (module `communication` → Communication,
`static-params` → Static parameters, `mappable-params` → Mappable parameters, `interface` → Interface,
`samples` → Samples, `epoch` → Epoch; RPC and connection `communication` → Communication, `params` → Parameters).

**Then check in the web editor** (the script can't set these):

- Each module's type: **Watch posts** is a Trigger (polling); **Search posts**, **List accounts**,
  **List networks** and **List open posting slots** are Search; **Make an API call** is Universal (REST);
  the rest are Actions. For actions, set the action type to match `actionCrud` in `makecomapp.json`
  (Create a post, Upload media, Upload media from a URL: Create; Get a post: Read; Update, Cancel,
  Retry a post: Update; Delete a post: Delete).
- Every module and RPC uses the **SocialMCP** connection.
- Every module is **visible**.

## 3. Test in scenarios

Create a connection with a real SocialMCP API key (from
[Settings, Developers](https://getsocialmcp.com/app/settings?section=developers)). Reviewers read the run
logs, so use an account without personal data you mind them seeing, and run each scenario **right before**
you request the review (Make keeps logs only for a while).

Build these scenarios and run each once without errors:

1. **Everything** (one scenario, modules linked by the post they work on):
   **Upload media from a URL** → **Create a post** (with the media ID, **When**: At a time, a month out) →
   **Get a post** → **Update a post** (new text) → **Cancel a post** → **Delete a post**.
   Put **Search posts**, **List accounts**, **List networks**, **List open posting slots** and
   **Make an API call** (`GET /api/v1/me`) each at the **end** of its own router branch.
2. **Upload media** with an image file (for example **HTTP > Get a file** → **Upload media**).
3. **Pagination**: **Search posts** with **Limit** above 100, on an account with more than 100 posts, so
   the log shows a second page. If the account has fewer posts, say so in the review notes.
4. **Watch posts**, run once after one of your posts has gone live (choose **From now on**, post, then
   **Run once**). **Retry a post** on a post that failed, if you have one.
5. **An error**, as Make requires: **Get a post** with the post ID `pst_doesnotexist`. It should stop
   with `[404] No post with id pst_doesnotexist. (post_not_found)`.

Fix anything that fails, push the fix (step 2), and run the scenarios again.

## 4. Publish (one-way)

On the app's page in **Custom apps**, click **Publish**. **This can't be undone**: a published app can't
be made private or deleted (only Make support can remove it), and none of its modules or other components
can be deleted afterwards (you can only rename and hide them). Every change you save goes live at once for
everyone who installed it.

Publishing gives an **invite link**. Anyone with it can install the app in their Make organization (EU
and US zones). Share it on the website, in the docs, or with early users while the review runs.

## 5. Request the review

In the app, open the **Review** tab:

1. **Prepare for review**. Fill in: author name; your relationship to the vendor (you are the vendor);
   company name `SocialMCP` and a support name and email; the logo; links to the test scenarios from
   step 3 (including the error one); API docs `https://getsocialmcp.com/docs/api`; homepage
   `https://getsocialmcp.com`; categories (pick the closest, likely marketing and its social media subcategory); the two rights and compliance
   declarations.
2. **Logo**: Make asks for a PNG or SVG with a **transparent background** and darker, opaque pixels.
   `assets/icon.png` and `assets/logo.svg` are the filled icon (octopus on the gradient), so this is your
   call: upload that, or a transparent version of the octopus.
3. When the checklist says **Ready to submit**, click **Submit for review**.

What reviewers check (Make's list):

- The connection checks the key against the real API and fails on a wrong key; Base and connection
  handle errors and hide the key in logs.
- Labels and descriptions follow Make's naming; help texts are clear.
- Each module's interface matches its output; dates are dates.
- Search and trigger modules and RPCs have a limit and paginate.
- There is a universal module (**Make an API call**).
- Scenarios cover every module, run without errors, and their logs contain no personal data; a separate
  scenario shows an error.

Timeline: Make doesn't publish one. Plan on a few weeks, with at least one round of requested changes by
email. Track it under **Review history** in the Review tab. Once approved, the app is listed for every Make
user.

## 6. Changes after approval

Once approved, these need Make's approval again before they reach the public app:

- Any change to the connection, a module, an RPC, a custom IML function or a webhook (including
  `general/base.iml.json`, labels, help texts, parameters and interfaces).
- Any new component (a new module, RPC, connection…).
- A new theme color or logo.

To ask: update the Review tab form with links to scenarios (with fresh logs) that use the changed or new
modules, then **Update review**. Make emails "App Update Review: SocialMCP".

Keep changes backward compatible: existing scenarios keep their mapped fields. Never rename or remove a
parameter or an output field; add new ones instead. If a module has to change shape, add a new module and
hide the old one (hidden modules keep working in existing scenarios). Ask Make before anything breaking;
only Make can roll back a change.

The app docs (`general/readme.md`) and the icon upload with `deploy.mjs` like everything else; a new logo needs approval.
