// Album edit form (/admin/edit/?file=content/<section>/<album>/index.md)
(async () => {
  const { api, whoami, albums, el, fail } = window.Admin;
  const file = new URLSearchParams(location.search).get("file") || "";
  const draftKey = "ls-admin-draft:" + file;
  const form = document.getElementById("form");
  const msg = document.getElementById("msg");
  const status = document.getElementById("status");
  const saveBtn = document.getElementById("save");
  let sha = null;
  let dirty = false;

  let album, siteAlbum, siblings;
  try {
    // Check the sign-in first, then load the album fresh from GitHub.
    const me = await whoami();
    document.getElementById("who").textContent = me.email;
    const [data, index] = await Promise.all([api("/api/album?file=" + encodeURIComponent(file)), albums()]);
    album = data;
    sha = data.sha;
    siteAlbum = index.albums.find((a) => a.file === file);
    siblings = siteAlbum ? index.albums.filter((a) => a.section === siteAlbum.section) : [];
  } catch (e) {
    return fail(msg, e);
  }

  msg.textContent = "";
  form.hidden = false;
  const f = album.fields;
  document.getElementById("heading").textContent = f.title || "Untitled album";
  document.title = `Edit ${f.title || "album"} · Louise Strawbridge`;
  if (siteAlbum) document.getElementById("view").href = siteAlbum.url;
  document.getElementById("section-name").textContent = siteAlbum ? siteAlbum.sectionTitle : "its section";

  form.title.value = f.title || "";
  form.description.value = f.description || "";
  form.weight.value = f.weight ?? "";
  form.private.checked = !!f.private;

  const order = document.getElementById("order");
  for (const s of siblings.slice().sort((a, b) => (a.weight || 0) - (b.weight || 0))) {
    order.append(el("li", { class: s.file === file ? "me" : "" }, `${s.title} — ${s.weight || 0}`));
  }

  // Images
  const thumbs = new Map((siteAlbum ? siteAlbum.images : []).map((i) => [i.name, i.thumb]));
  const box = document.getElementById("images");
  for (const img of album.images) {
    const thumb = thumbs.get(img.src);
    box.append(
      el("fieldset", { class: "image", "data-src": img.src },
        thumb ? el("img", { src: thumb, alt: "", loading: "lazy" }) : el("div", { class: "noimg" }, "Not on the live site yet"),
        el("div", { class: "fields" },
          el("div", { class: "row" },
            el("label", { class: "cover" },
              el("input", { type: "radio", name: "cover", value: img.src, checked: f.featured_image === img.src }), " Cover"),
            el("label", { class: "check" },
              el("input", { type: "checkbox", name: "hidden", checked: img.hidden }), " Hide")),
          el("label", {}, "Title", el("input", { name: "img-title", value: img.title, maxlength: 300 })),
          el("label", {}, "Caption", el("textarea", { name: "img-caption", rows: 2, maxlength: 2000 }, img.caption)),
          el("small", { class: "fname" }, img.src))));
  }
  if (!album.images.some((i) => i.src === f.featured_image)) {
    // No explicit cover: the site uses the first image (or a *feature* file).
    const first = box.querySelector('input[name="cover"]');
    if (first) first.closest("label").title = "No cover chosen — the site shows the first image.";
  }

  // Restore a draft saved before a sign-in redirect.
  try {
    const draft = JSON.parse(sessionStorage.getItem(draftKey) || "null");
    if (draft && draft.sha === sha) {
      applyValues(draft.values);
      setStatus("Restored your unsaved changes.", "");
      dirty = true;
    }
    sessionStorage.removeItem(draftKey);
  } catch (e) {}

  form.addEventListener("input", () => { dirty = true; setStatus("Unsaved changes", ""); });
  window.addEventListener("beforeunload", (e) => { if (dirty) { e.preventDefault(); e.returnValue = ""; } });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const values = collect();
    if (!values.fields.title) return setStatus("The album needs a title.", "error");
    saveBtn.disabled = true;
    setStatus("Saving…", "");
    try {
      const res = await api("/api/album", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ file, sha, ...values }),
      });
      sha = res.sha;
      dirty = false;
      document.getElementById("heading").textContent = values.fields.title;
      setStatus(res.unchanged ? "Nothing to save — no changes." : "Saved. The live site updates in about 3 minutes.", "ok");
    } catch (err) {
      if (err.signIn) {
        try { sessionStorage.setItem(draftKey, JSON.stringify({ sha, values })); } catch (e) {}
        dirty = false;
        status.textContent = "";
        status.className = "status error";
        status.append("Your sign-in expired. Your changes are kept — ",
          el("button", { type: "button", onclick: () => location.reload() }, "Sign in again"));
      } else if (err.status === 409) {
        setStatus("This album was changed somewhere else. Copy any text you need, then reload the page.", "error");
      } else {
        setStatus(err.message, "error");
      }
    } finally {
      saveBtn.disabled = false;
    }
  });

  function collect() {
    const cover = form.querySelector('input[name="cover"]:checked');
    const w = form.weight.value.trim();
    const fields = {
      title: form.title.value.trim(),
      description: form.description.value.trim(),
      private: form.private.checked,
    };
    if (w !== "") fields.weight = parseInt(w, 10);
    if (cover) fields.featured_image = cover.value;
    const images = [...box.querySelectorAll("fieldset.image")].map((fs) => ({
      src: fs.dataset.src,
      title: fs.querySelector('[name="img-title"]').value.trim(),
      caption: fs.querySelector('[name="img-caption"]').value.trim(),
      hidden: fs.querySelector('[name="hidden"]').checked,
    }));
    return { fields, images };
  }

  function applyValues(v) {
    form.title.value = v.fields.title || "";
    form.description.value = v.fields.description || "";
    form.weight.value = v.fields.weight ?? "";
    form.private.checked = !!v.fields.private;
    for (const img of v.images) {
      const fs = [...box.querySelectorAll("fieldset.image")].find((x) => x.dataset.src === img.src);
      if (!fs) continue;
      fs.querySelector('[name="img-title"]').value = img.title;
      fs.querySelector('[name="img-caption"]').value = img.caption;
      fs.querySelector('[name="hidden"]').checked = img.hidden;
      fs.querySelector('[name="cover"]').checked = v.fields.featured_image === img.src;
    }
  }

  function setStatus(text, kind) {
    status.textContent = text;
    status.className = "status " + kind;
  }
})();
