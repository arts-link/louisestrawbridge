// Cloudflare Access JWT checks in the Worker, with signed test tokens.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, createSign } from "node:crypto";
import worker from "../src/worker.mjs";

const TEAM = "artslink.cloudflareaccess.com";
const AUD = "test-aud-123";
const env = {
  ACCESS_TEAM_DOMAIN: TEAM,
  ACCESS_AUD: AUD,
  GITHUB_REPO: "arts-link/louisestrawbridge",
  ASSETS: { fetch: async () => new Response("asset") },
};

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "k1", alg: "RS256" };

before(() => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url) === `https://${TEAM}/cdn-cgi/access/certs`) return Response.json({ keys: [jwk] });
    return realFetch(url, init);
  };
});

const b64u = (x) => Buffer.from(typeof x === "string" ? x : JSON.stringify(x)).toString("base64url");
function token(claims = {}, { key = privateKey, kid = "k1" } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const payload = { aud: [AUD], iss: `https://${TEAM}`, email: "louise@example.com", exp: now + 3600, iat: now, ...claims };
  const data = `${b64u({ alg: "RS256", kid, typ: "JWT" })}.${b64u(payload)}`;
  const sig = createSign("RSA-SHA256").update(data).sign(key).toString("base64url");
  return `${data}.${sig}`;
}

const call = (path, headers = {}, e = env) =>
  worker.fetch(new Request(`https://louisestrawbridge.com${path}`, { headers }), e);

test("valid Access token is accepted and sets the marker cookie", async () => {
  const res = await call("/api/whoami", { "Cf-Access-Jwt-Assertion": token() });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { email: "louise@example.com" });
  assert.match(res.headers.get("Set-Cookie"), /ls_admin=1/);
  assert.equal(res.headers.get("Cache-Control"), "no-store");
});

test("token from the CF_Authorization cookie also works", async () => {
  const res = await call("/admin/", { Cookie: `foo=1; CF_Authorization=${token()}` });
  assert.equal(res.status, 200);
  assert.equal(await res.text(), "asset");
});

for (const [name, headers] of [
  ["no token", {}],
  ["expired", { "Cf-Access-Jwt-Assertion": token({ exp: 1000 }) }],
  ["wrong audience", { "Cf-Access-Jwt-Assertion": token({ aud: ["someone-else"] }) }],
  ["wrong issuer", { "Cf-Access-Jwt-Assertion": token({ iss: "https://evil.cloudflareaccess.com" }) }],
  ["signed by another key", { "Cf-Access-Jwt-Assertion": token({}, { key: other.privateKey }) }],
  ["unknown key id", { "Cf-Access-Jwt-Assertion": token({}, { kid: "nope" }) }],
  ["garbage", { "Cf-Access-Jwt-Assertion": "a.b.c" }],
]) {
  test(`rejected: ${name}`, async () => {
    const res = await call("/api/whoami", headers);
    assert.equal(res.status, 401);
    assert.match(res.headers.get("Set-Cookie"), /ls_admin=; .*Max-Age=0/);
  });
}

test("fails closed when Access isn't configured", async () => {
  const res = await call("/api/whoami", { "Cf-Access-Jwt-Assertion": token() }, { ...env, ACCESS_AUD: "" });
  assert.equal(res.status, 401);
});

test("dev bypass never applies on the real hostname", async () => {
  const res = await call("/api/whoami", {}, { ...env, DEV_AUTH_EMAIL: "dev@example.com" });
  assert.equal(res.status, 401);
});

test("public pages don't need a token", async () => {
  const res = await call("/collage/indigo-2026/");
  assert.equal(res.status, 200);
});
