import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { parseAlbum, applyAlbumEdit, MANAGED_MARKER } from "../src/frontmatter.mjs";

const albumFiles = [];
for (const section of ["collage", "sculpture", "artistsbooks"]) {
  for (const d of readdirSync(`content/${section}`, { withFileTypes: true })) {
    const f = `content/${section}/${d.name}/index.md`;
    if (d.isDirectory() && existsSync(f)) albumFiles.push(f);
  }
}

test("every album in the repo parses and a no-op edit leaves it byte-identical", () => {
  assert.ok(albumFiles.length > 20);
  for (const f of albumFiles) {
    const text = readFileSync(f, "utf8");
    const { fields } = parseAlbum(text);
    assert.equal(typeof fields.title, "string", f);
    assert.equal(applyAlbumEdit(text, { fields: { title: fields.title } }), text, f);
  }
});

const sample = `+++
title = 'Seeing in the Dark'
weight = 50
# a comment that must survive
description = ""

# draft = true

+++
Body text stays.
`;

test("edits keys in place and keeps comments", () => {
  const out = applyAlbumEdit(sample, { fields: { title: 'Seeing "in" the Dark', weight: 10, description: "Line one\nline two" } });
  assert.match(out, /^title = "Seeing \\"in\\" the Dark"$/m);
  assert.match(out, /^weight = 10$/m);
  assert.match(out, /# a comment that must survive/);
  assert.match(out, /# draft = true/);
  assert.ok(out.endsWith("+++\nBody text stays.\n"));
  const p = parseAlbum(out).fields;
  assert.equal(p.title, 'Seeing "in" the Dark');
  assert.equal(p.description, "Line one\nline two");
});

test("adds, then removes, optional keys", () => {
  let out = applyAlbumEdit(sample, { fields: { featured_image: "a.jpg", private: true } });
  assert.deepEqual(
    [parseAlbum(out).fields.featured_image, parseAlbum(out).fields.private],
    ["a.jpg", true]
  );
  // new keys go right after the last existing key, above the trailing comments
  assert.ok(out.indexOf("featured_image") < out.indexOf("# draft = true"));
  out = applyAlbumEdit(out, { fields: { featured_image: null, private: null } });
  assert.equal(out, sample);
});

test("image details round-trip and are fully replaced on each save", () => {
  let out = applyAlbumEdit(sample, {
    images: {
      "b.jpg": { title: "Blue", caption: "Indigo on kozo, 2026", hidden: false },
      "a b.jpg": { title: "", caption: "", hidden: true },
      "c.jpg": { title: "", caption: "", hidden: false },
    },
  });
  assert.ok(out.includes(MANAGED_MARKER));
  assert.ok(!out.includes('"c.jpg"'), "empty entries are not written");
  let imgs = parseAlbum(out).images;
  assert.deepEqual(imgs["b.jpg"], { title: "Blue", caption: "Indigo on kozo, 2026", hidden: false, params: {}, extra: {} });
  assert.equal(imgs["a b.jpg"].hidden, true);

  // a top-level edit after resources exist still lands in the top-level section
  out = applyAlbumEdit(out, { fields: { featured_image: "b.jpg" }, images: { "b.jpg": { title: "Bluer" }, "a b.jpg": {} } });
  assert.equal(parseAlbum(out).fields.featured_image, "b.jpg");
  assert.ok(out.indexOf("featured_image") < out.indexOf("[[resources]]"));
  imgs = parseAlbum(out).images;
  assert.equal(imgs["b.jpg"].title, "Bluer");
  assert.equal(imgs["b.jpg"].caption, "");
  assert.equal(imgs["a b.jpg"], undefined);
  assert.equal(out.split(MANAGED_MARKER).length, 2, "marker appears once");

  // clearing everything removes the block
  out = applyAlbumEdit(out, { fields: { featured_image: null }, images: { "b.jpg": {} } });
  assert.equal(out, sample);
});

test("hand-written resource params are preserved", () => {
  const src = sample.replace("\n+++\nBody", `\n[[resources]]\n  src = "x.jpg"\n  [resources.params]\n    cover = true\n+++\nBody`);
  const out = applyAlbumEdit(src, { images: { "x.jpg": { title: "X", caption: "", hidden: false } } });
  assert.match(out, /cover = true/);
  assert.equal(parseAlbum(out).images["x.jpg"].title, "X");
});

test("multi-line strings are read and replaced whole", () => {
  const src = `+++\ntitle = "T"\ndescription = """\nfirst\nsecond"""\nweight = 5\n+++\n`;
  assert.equal(parseAlbum(src).fields.description, "first\nsecond");
  const out = applyAlbumEdit(src, { fields: { description: "one line" } });
  assert.equal(out, `+++\ntitle = "T"\ndescription = "one line"\nweight = 5\n+++\n`);
});
