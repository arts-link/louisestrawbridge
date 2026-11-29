// Cloudflare Worker for louisestrawbridge.com.
//
// Everything except /admin and /api is the static Hugo site, served straight from
// the assets binding (the Worker isn't even invoked for those paths: see
// `run_worker_first` in wrangler.jsonc).
//
// /admin/* and /api/* sit behind Cloudflare Access (arts-link group). This Worker
// verifies the Access JWT itself on every request too, so a misconfigured Access
// policy fails closed instead of exposing the editor.
//
// Edits are committed to GitHub; the normal deploy workflow publishes them.

import { parseAlbum, applyAlbumEdit, ALBUM_FIELDS } from "./frontmatter.mjs";

const ALBUM_FILE = /^content\/(collage|sculpture|artistsbooks)\/[A-Za-z0-9._ -]+\/index\.md$/;
const IMAGE_EXT = /\.(jpe?g|png|webp|gif|tiff?)$/i;

// Non-HttpOnly marker so static pages can show the Edit button without any
// network request. It grants nothing: every /api call is verified separately.
const MARKER_COOKIE = "ls_admin";
const MARKER_MAX_AGE = 60 * 60 * 24; // match a typical Access session

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    const isAdmin = path === "/admin" || path.startsWith("/admin/");
    const isApi = path.startsWith("/api/");
    if (!isAdmin && !isApi) return env.ASSETS.fetch(request);

    let user;
    try {
      user = await authenticate(request, env, url);
    } catch (err) {
      const res = json({ error: "not_signed_in", message: String(err.message || err) }, 401);
      res.headers.append("Set-Cookie", `${MARKER_COOKIE}=; Path=/; Max-Age=0; Secure; SameSite=Lax`);
      return res;
    }

    let res;
    try {
      if (path === "/admin/logout") {
        res = new Response(null, { status: 302, headers: { Location: "/cdn-cgi/access/logout" } });
        res.headers.append("Set-Cookie", `${MARKER_COOKIE}=; Path=/; Max-Age=0; Secure; SameSite=Lax`);
        return res;
      }
      if (isApi) res = await handleApi(request, env, url, user);
      else res = await env.ASSETS.fetch(request);
    } catch (err) {
      const status = err.status || 500;
      res = json({ error: status < 500 ? "bad_request" : "server_error", message: String(err.message || err) }, status);
    }

    res = new Response(res.body, res);
    res.headers.append("Set-Cookie", `${MARKER_COOKIE}=1; Path=/; Max-Age=${MARKER_MAX_AGE}; Secure; SameSite=Lax`);
    res.headers.set("Cache-Control", "no-store");
    res.headers.set("X-Robots-Tag", "noindex, nofollow");
    return res;
  },
};

// ---------------------------------------------------------------------------
// API

async function handleApi(request, env, url, user) {
  const route = `${request.method} ${url.pathname}`;

  if (route === "GET /api/whoami") return json({ email: user.email });

  if (route === "GET /api/album") {
    const file = checkFile(url.searchParams.get("file"));
    const [doc, imageNames] = await Promise.all([getFile(env, file), listImages(env, file)]);
    const { fields, images } = parseAlbum(doc.text);
    return json({
      file,
      sha: doc.sha,
      fields,
      images: imageNames.map((src) => ({
        src,
        title: images[src]?.title || "",
        caption: images[src]?.caption || "",
        hidden: !!images[src]?.hidden,
      })),
    });
  }

  if (route === "POST /api/album") {
    const input = await request.json().catch(() => null);
    if (!input || typeof input !== "object") throw httpError(400, "Expected a JSON body.");
    const file = checkFile(input.file);
    const [doc, imageNames] = await Promise.all([getFile(env, file), listImages(env, file)]);
    if (input.sha && input.sha !== doc.sha) {
      return json({ error: "conflict", message: "This album was changed somewhere else since you opened it." }, 409);
    }

    const fields = validateFields(input.fields || {}, imageNames);
    const images = validateImages(input.images, imageNames);
    const updated = applyAlbumEdit(doc.text, { fields, images });
    if (updated === doc.text) return json({ ok: true, unchanged: true, sha: doc.sha });

    const title = fields.title || parseAlbum(doc.text).fields.title || file;
    const who = user.email.split("@")[0];
    const result = await putFile(env, file, updated, doc.sha, `Edit "${title}" via admin (${who})`);
    return json({ ok: true, sha: result.content.sha, commit: result.commit.html_url });
  }

  return json({ error: "not_found" }, 404);
}

function checkFile(file) {
  if (typeof file !== "string" || !ALBUM_FILE.test(file) || file.includes("..")) {
    throw httpError(400, "That isn't an album page.");
  }
  return file;
}

function validateFields(f, imageNames) {
  const out = {};
  for (const key of Object.keys(f)) if (!(key in ALBUM_FIELDS)) throw httpError(400, `Unknown field: ${key}`);
  if ("title" in f) {
    const t = String(f.title).trim();
    if (!t || t.length > 200) throw httpError(400, "The title must be 1–200 characters.");
    out.title = t;
  }
  if ("description" in f) {
    const d = String(f.description ?? "").trim();
    if (d.length > 2000) throw httpError(400, "The description is too long.");
    out.description = d; // keep the key (even empty) — the theme template expects it
  }
  if ("weight" in f) {
    const w = Number(f.weight);
    if (!Number.isInteger(w) || w < 0 || w > 100000) throw httpError(400, "Position must be a whole number.");
    out.weight = w;
  }
  if ("featured_image" in f) {
    const c = f.featured_image || "";
    if (c && !imageNames.includes(c)) throw httpError(400, "The cover must be one of this album's images.");
    out.featured_image = c || null;
  }
  if ("private" in f) out.private = f.private ? true : null;
  return out;
}

function validateImages(list, imageNames) {
  if (list === undefined) return undefined;
  if (!Array.isArray(list)) throw httpError(400, "images must be a list.");
  const out = {};
  for (const img of list) {
    if (!img || !imageNames.includes(img.src)) throw httpError(400, `Unknown image: ${img && img.src}`);
    const title = String(img.title ?? "").trim();
    const caption = String(img.caption ?? "").trim();
    if (title.length > 300 || caption.length > 2000) throw httpError(400, `Text for ${img.src} is too long.`);
    out[img.src] = { title, caption, hidden: !!img.hidden };
  }
  return out;
}

// ---------------------------------------------------------------------------
// GitHub

async function gh(env, path, init = {}) {
  if (!env.GITHUB_TOKEN) throw httpError(500, "GITHUB_TOKEN is not set on the Worker.");
  const base = env.GITHUB_API || "https://api.github.com";
  const res = await fetch(`${base}/repos/${env.GITHUB_REPO}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "louisestrawbridge-admin",
      ...(init.body ? { "Content-Type": "application/json" } : {}),
    },
  });
  if (res.status === 409 || res.status === 422) {
    throw httpError(409, "This album was changed somewhere else since you opened it.");
  }
  if (!res.ok) throw httpError(502, `GitHub returned ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res.json();
}

const branch = (env) => env.GITHUB_BRANCH || "main";
const encPath = (p) => p.split("/").map(encodeURIComponent).join("/");

async function getFile(env, file) {
  const data = await gh(env, `/contents/${encPath(file)}?ref=${encodeURIComponent(branch(env))}`);
  return { sha: data.sha, text: fromBase64(data.content) };
}

async function listImages(env, file) {
  const dir = file.slice(0, file.lastIndexOf("/"));
  const data = await gh(env, `/contents/${encPath(dir)}?ref=${encodeURIComponent(branch(env))}`);
  return data
    .filter((e) => e.type === "file" && IMAGE_EXT.test(e.name))
    .map((e) => e.name)
    .sort(); // same order the gallery uses (by name)
}

async function putFile(env, file, text, sha, message) {
  return gh(env, `/contents/${encPath(file)}`, {
    method: "PUT",
    body: JSON.stringify({ message, content: toBase64(text), sha, branch: branch(env) }),
  });
}

function fromBase64(b64) {
  const bin = atob(b64.replace(/\s/g, ""));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

function toBase64(text) {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

// ---------------------------------------------------------------------------
// Cloudflare Access

async function authenticate(request, env, url) {
  // Local development only: `wrangler dev` with DEV_AUTH_EMAIL in .dev.vars.
  // Never set DEV_AUTH_EMAIL on the deployed Worker.
  if (env.DEV_AUTH_EMAIL && (url.hostname === "localhost" || url.hostname === "127.0.0.1")) {
    return { email: env.DEV_AUTH_EMAIL };
  }
  const team = (env.ACCESS_TEAM_DOMAIN || "").replace(/^https?:\/\//, "").replace(/\/+$/, "");
  if (!team || !env.ACCESS_AUD) throw new Error("Cloudflare Access is not configured for the admin yet.");

  const token = request.headers.get("Cf-Access-Jwt-Assertion") || getCookie(request, "CF_Authorization");
  if (!token) throw new Error("No Cloudflare Access token.");

  const [h, p, s] = token.split(".");
  if (!h || !p || !s) throw new Error("Malformed token.");
  const header = JSON.parse(b64urlText(h));
  const payload = JSON.parse(b64urlText(p));
  if (header.alg !== "RS256") throw new Error("Unexpected token algorithm.");

  let jwk = (await getKeys(team)).find((k) => k.kid === header.kid);
  if (!jwk) jwk = (await getKeys(team, true)).find((k) => k.kid === header.kid);
  if (!jwk) throw new Error("Unknown signing key.");

  const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64urlBytes(s), new TextEncoder().encode(`${h}.${p}`));
  if (!ok) throw new Error("Bad token signature.");

  const now = Math.floor(Date.now() / 1000);
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!aud.includes(env.ACCESS_AUD)) throw new Error("Token is for a different application.");
  if (payload.iss !== `https://${team}`) throw new Error("Token from a different team.");
  if (!payload.exp || payload.exp < now) throw new Error("Session expired.");
  if (payload.nbf && payload.nbf > now + 60) throw new Error("Token not yet valid.");
  if (!payload.email) throw new Error("Token has no email.");
  return { email: payload.email };
}

let jwks = { team: null, keys: null, at: 0 };
async function getKeys(team, force = false) {
  if (!force && jwks.team === team && jwks.keys && Date.now() - jwks.at < 60 * 60 * 1000) return jwks.keys;
  const res = await fetch(`https://${team}/cdn-cgi/access/certs`);
  if (!res.ok) throw new Error(`Could not load Access signing keys (${res.status}).`);
  const { keys } = await res.json();
  jwks = { team, keys, at: Date.now() };
  return keys;
}

function getCookie(request, name) {
  const m = (request.headers.get("Cookie") || "").match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
  return m ? m[1] : null;
}

function b64urlBytes(s) {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}
const b64urlText = (s) => new TextDecoder().decode(b64urlBytes(s));

// ---------------------------------------------------------------------------

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json; charset=utf-8" } });
}

function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}
