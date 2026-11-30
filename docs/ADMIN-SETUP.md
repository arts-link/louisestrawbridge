# Album editor (`/admin`): setup and how it works

Louise (and anyone in the **arts-link** Cloudflare Access group) can edit any
gallery album from the browser:

- **`/admin/`** lists every album by section.
- **`/admin/edit/?file=…`** edits one album: title, description, position in its
  section, hide album, cover image, and per-image title, caption, and hide.
- When signed in, every page on the site shows a small **✎ Edit this album** button
  (album pages) or **✎ Admin** (other pages).

Saving commits the change to `main` in GitHub. The normal deploy workflow then
publishes it, so edits are live about 3 minutes after saving. Every edit is a
normal commit (`Edit "<album>" via admin (<name>)`), so anything can be reverted.

## One-time setup

### 1. Cloudflare Access application

Zero Trust dashboard → **Access → Applications → Add an application → Self-hosted**.

- **Name:** `Louise Strawbridge admin`
- **Session duration:** 24 hours (anything is fine; the Edit-button cookie lasts 24h)
- **Public hostnames** — add two:
  - Domain `louisestrawbridge.com`, path `admin`
  - Domain `louisestrawbridge.com`, path `api`
- **Policy:** Action **Allow**, Include → **Access groups** → `arts-link`.

Leave the rest of the site alone; only `/admin` and `/api` are behind Access.

### 2. Add Louise to the group

Zero Trust → **Access → Access groups → arts-link** → add her email to the Include
rule. If the group doesn't already have a login method she can use, enable
**One-time PIN** (Settings → Authentication) so she gets a code by email.

### 3. Tell the Worker which Access app to trust

Copy two values into `wrangler.jsonc` → `vars`, commit, and push:

| Var | Where to find it |
|---|---|
| `ACCESS_TEAM_DOMAIN` | Zero Trust → Settings → **Team domain**, e.g. `arts-link.cloudflareaccess.com` |
| `ACCESS_AUD` | The application from step 1 → **Application Audience (AUD) Tag** |

These aren't secrets. Until both are set, the admin refuses every request
(it fails closed), so it's safe to deploy the code before this step.

### 4. GitHub token for saving

1. GitHub → Settings → Developer settings → **Fine-grained tokens → Generate new token**.
   - Resource owner: **arts-link** (the org may need to approve the token)
   - Repository access: **Only select repositories → `arts-link/louisestrawbridge`**
   - Permissions: **Contents → Read and write** (nothing else)
   - Expiration: up to a year — put a reminder in the calendar to renew it.
2. Cloudflare dashboard → **Workers & Pages → louisestrawbridge → Settings →
   Variables and Secrets → Add** → type **Secret**, name `GITHUB_TOKEN`, paste the token.
   (Or `npx wrangler secret put GITHUB_TOKEN`.) Secrets survive deploys.

If `main` is ever protected so that it requires pull requests, the editor can't
save; the token would need a bypass, or the editor a branch + PR flow.

### 5. Try it

Open `https://louisestrawbridge.com/admin/`, sign in, open an album, change a
caption, save. Within a few minutes the commit appears on `main`, the deploy runs,
and the caption shows when the image is opened.

## How it works

| Piece | File |
|---|---|
| Worker: checks the Access token on `/admin/*` and `/api/*`, reads/writes GitHub | `src/worker.mjs` |
| Front-matter editor (changes only the managed keys; keeps comments) | `src/frontmatter.mjs` |
| Admin pages (plain HTML/JS, no build step) | `static/admin/` |
| Album list for the admin, generated at build | `layouts/_default/home.adminalbums.json` → `/admin/albums.json` |
| Edit button on every page | `layouts/partials/admin-edit-button.html` |
| Lightbox title + caption | `layouts/partials/gallery.html` (theme override) |
| Tests (run in CI before each deploy) | `test/`, `npm test` |

- The Worker only runs for `/admin` and `/api` (`run_worker_first` in
  `wrangler.jsonc`); the public site is served as static files exactly as before.
- **Security** comes from Cloudflare Access *and* the Worker verifying the Access JWT
  itself (signature, audience, issuer, expiry) on every request. The `*.workers.dev`
  URL isn't covered by the Access app, but the Worker still rejects requests there
  because they carry no valid token.
- **The Edit button** costs normal visitors nothing: after an authenticated request,
  the Worker sets a plain `ls_admin=1` cookie; pages only check for it locally. The
  cookie grants nothing — opening the form re-checks the sign-in, and every save is
  verified by the Worker.
- **What gets written:** album settings are top-level front-matter keys (`title`,
  `description`, `weight`, `featured_image`, `private`). Image details are
  `[[resources]]` entries under a `# --- image details: managed by the /admin editor ---`
  line at the end of the front matter. Hand-written comments are left untouched.
- **Conflicts:** the form remembers the file version it loaded; if the file changed
  meanwhile (another editor, or a commit), saving is refused and she's asked to reload.

## Local development

```sh
npm ci
hugo                      # build ./public
npx wrangler dev --var DEV_AUTH_EMAIL:you@example.com --var GITHUB_TOKEN:<token>
```

`DEV_AUTH_EMAIL` skips the Access check, but only for `localhost`/`127.0.0.1`.
**Never set it on the deployed Worker.** With a real token, saves commit to `main` —
use `--var GITHUB_BRANCH:some-test-branch` to try things safely.
