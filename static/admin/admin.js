// Shared helpers for the /admin pages.
window.Admin = (() => {
  // Same-origin fetch that notices an expired Cloudflare Access session: Access
  // answers with a redirect to its login page, which we see as an opaque redirect.
  async function api(path, opts = {}) {
    let res;
    try {
      res = await fetch(path, { redirect: "manual", credentials: "same-origin", ...opts });
    } catch (e) {
      throw signInError();
    }
    if (res.type === "opaqueredirect" || res.status === 401 || res.status === 403) throw signInError();
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.message || `Something went wrong (${res.status}).`);
      err.status = res.status;
      err.code = data.error;
      throw err;
    }
    return data;
  }

  function signInError() {
    const e = new Error("Your sign-in has expired.");
    e.signIn = true;
    return e;
  }

  const whoami = () => api("/api/whoami");
  const albums = async () => {
    const res = await fetch("/admin/albums.json", { redirect: "manual", cache: "no-store" });
    if (res.type === "opaqueredirect") throw signInError();
    if (!res.ok) throw new Error("Couldn't load the album list.");
    return res.json();
  };

  function el(tag, attrs = {}, ...children) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === false || v == null) continue;
      if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
      else if (v === true) n.setAttribute(k, "");
      else n.setAttribute(k, v);
    }
    for (const c of children) if (c != null) n.append(c);
    return n;
  }

  function fail(box, e) {
    box.textContent = "";
    box.append(el("p", { class: "error" }, e.message));
    if (e.signIn) box.append(el("button", { type: "button", onclick: () => location.reload() }, "Sign in again"));
  }

  return { api, whoami, albums, el, fail };
})();
