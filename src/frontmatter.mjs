// Read and edit the TOML front matter of a gallery album (content/<section>/<album>/index.md).
//
// This is deliberately a small line-based editor, not a full TOML parser/serializer:
// album files carry hand-written comments that a parse-and-reserialize round trip
// would throw away. Only the keys the admin form manages are touched; every other
// line in the file is left exactly as it was.
//
// Managed top-level keys: see ALBUM_FIELDS.
// Per-image details are stored as Hugo page-resource metadata in [[resources]]
// tables at the end of the front matter, under MANAGED_MARKER.

export const MANAGED_MARKER = "# --- image details: managed by the /admin editor ---";

export const ALBUM_FIELDS = {
  title: "string",
  description: "string",
  weight: "int",
  featured_image: "string",
  private: "bool",
};

const KEY_LINE = /^\s*([A-Za-z0-9_-]+)\s*=\s*(.*)$/;
const TABLE_LINE = /^\s*\[/;
const RESOURCE_TABLE = /^\s*\[\[\s*resources\s*\]\]\s*(#.*)?$/;
const RESOURCE_SUBTABLE = /^\s*\[\s*resources\.[A-Za-z0-9_.-]+\s*\]\s*(#.*)?$/;

// ---------------------------------------------------------------------------
// Splitting the file

export function splitFile(text) {
  const m = text.match(/^\+\+\+[ \t]*\r?\n([\s\S]*?)\r?\n?(\+\+\+[ \t]*(?:\r?\n|$))/);
  if (!m) throw new Error("This page has no TOML front matter (+++ … +++).");
  // `body` keeps the closing delimiter exactly as written (e.g. no final newline).
  return { lines: m[1] === "" ? [] : m[1].split(/\r?\n/), body: m[2] + text.slice(m[0].length) };
}

function joinFile(lines, body) {
  return `+++\n${lines.join("\n")}\n${body}`;
}

// ---------------------------------------------------------------------------
// Values

// Parse the value that starts on lines[i] after `key =`. Returns { value, end }
// where `end` is the index of the last line the value occupies (multi-line strings).
function readValue(lines, i, raw) {
  const s = raw.trimStart();
  for (const q of ['"""', "'''"]) {
    if (s.startsWith(q)) {
      let rest = s.slice(3);
      let end = i;
      let buf = [];
      let close = rest.indexOf(q);
      while (close === -1) {
        buf.push(rest);
        end++;
        if (end >= lines.length) throw new Error("Unclosed multi-line string in front matter.");
        rest = lines[end];
        close = rest.indexOf(q);
      }
      buf.push(rest.slice(0, close));
      let content = buf.join("\n");
      if (content.startsWith("\n")) content = content.slice(1); // TOML trims the first newline
      if (q === '"""') content = unescapeBasic(content.replace(/\\\n\s*/g, ""));
      return { value: content, end };
    }
  }
  let m;
  if ((m = s.match(/^"((?:[^"\\]|\\.)*)"/))) return { value: unescapeBasic(m[1]), end: i };
  if ((m = s.match(/^'([^']*)'/))) return { value: m[1], end: i };
  if ((m = s.match(/^(true|false)\b/))) return { value: m[1] === "true", end: i };
  if ((m = s.match(/^([+-]?\d[\d_]*)(?!\s*[.eE\d:-])/))) return { value: parseInt(m[1].replace(/_/g, ""), 10), end: i };
  // Anything else (arrays, dates, floats, inline tables) is kept but not interpreted.
  return { value: undefined, raw: s, end: i };
}

function unescapeBasic(s) {
  return s.replace(/\\(u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}|.)/g, (_, e) => {
    switch (e[0]) {
      case "n": return "\n";
      case "t": return "\t";
      case "r": return "\r";
      case "b": return "\b";
      case "f": return "\f";
      case '"': return '"';
      case "\\": return "\\";
      case "u":
      case "U": return String.fromCodePoint(parseInt(e.slice(1), 16));
      default: return "\\" + e;
    }
  });
}

export function tomlString(s) {
  // JSON string syntax is a valid TOML basic string for everything we emit.
  return JSON.stringify(String(s));
}

function formatValue(type, v) {
  if (type === "int") return String(v);
  if (type === "bool") return v ? "true" : "false";
  return tomlString(v);
}

// ---------------------------------------------------------------------------
// Scanning

// Walk the front matter and describe it: top-level key spans, where the top-level
// section ends, and every [[resources]] table (with its [resources.*] sub-tables).
function scan(lines) {
  const keys = {}; // key -> { start, end, value }
  const resources = []; // { start, end, data: { src, title, params, extra } }
  let topEnd = lines.length; // index of first table header
  let lastTopKey = -1;
  let table = null; // null = top level
  let current = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (TABLE_LINE.test(line)) {
      if (topEnd === lines.length) topEnd = i;
      if (current) current.end = i - 1;
      current = null;
      if (RESOURCE_TABLE.test(line)) {
        current = { start: i, end: i, data: { params: {}, extra: {} } };
        resources.push(current);
        table = "resource";
      } else if (RESOURCE_SUBTABLE.test(line) && resources.length) {
        current = resources[resources.length - 1];
        const name = line.trim().slice(1, -1).trim().slice("resources.".length);
        table = name === "params" ? "params" : "resource-other";
      } else {
        table = "other";
      }
      continue;
    }
    const m = line.match(KEY_LINE);
    if (!m) continue;
    const { value, raw, end } = readValue(lines, i, m[2]);
    if (table === null) {
      keys[m[1]] = { start: i, end, value };
      lastTopKey = end;
    } else if (table === "resource") {
      if (m[1] === "src") current.data.src = value;
      else if (m[1] === "title") current.data.title = value;
      else current.data.extra[m[1]] = value !== undefined ? value : { raw };
    } else if (table === "params") {
      current.data.params[m[1]] = value !== undefined ? value : { raw };
    }
    i = end;
  }
  if (current) current.end = lines.length - 1;
  return { keys, resources, topEnd, lastTopKey };
}

// ---------------------------------------------------------------------------
// Public API

// -> { fields: {title, description, weight, featured_image, private},
//      images: { [src]: { title, caption, hidden, params, extra } } }
export function parseAlbum(text) {
  const { lines } = splitFile(text);
  const { keys, resources } = scan(lines);
  const fields = {};
  for (const k of Object.keys(ALBUM_FIELDS)) {
    if (keys[k] && keys[k].value !== undefined) fields[k] = keys[k].value;
  }
  const images = {};
  for (const r of resources) {
    if (typeof r.data.src !== "string") continue;
    const { caption, hidden, ...params } = r.data.params;
    images[r.data.src] = {
      title: typeof r.data.title === "string" ? r.data.title : "",
      caption: typeof caption === "string" ? caption : "",
      hidden: hidden === true,
      params,
      extra: r.data.extra,
    };
  }
  return { fields, images };
}

// edit = {
//   fields: { key: value | null }   (null removes the key; missing keys are untouched)
//   images: { [src]: { title, caption, hidden } }   (optional; replaces all image details)
// }
export function applyAlbumEdit(text, edit) {
  const { lines: original, body } = splitFile(text);
  let lines = original.slice();

  // 1. Image details: drop every [[resources]] table plus the marker, re-add below.
  let images = null;
  if (edit.images) {
    const before = parseAlbum(text).images;
    images = {};
    for (const [src, img] of Object.entries(edit.images)) {
      const prev = before[src] || { params: {}, extra: {} };
      images[src] = { ...prev, title: img.title || "", caption: img.caption || "", hidden: !!img.hidden };
    }
    // keep entries for images the form didn't mention (e.g. glob patterns written by hand)
    for (const [src, prev] of Object.entries(before)) if (!(src in images)) images[src] = prev;

    const { resources } = scan(lines);
    const drop = new Set();
    for (const r of resources) for (let i = r.start; i <= r.end; i++) drop.add(i);
    lines.forEach((l, i) => {
      if (l.trim() !== MANAGED_MARKER) return;
      drop.add(i);
      if (i > 0 && lines[i - 1].trim() === "") drop.add(i - 1); // the blank line we put above it
    });
    lines = lines.filter((l, i) => !drop.has(i));
  }

  // 2. Top-level keys, in place.
  for (const [key, value] of Object.entries(edit.fields || {})) {
    const type = ALBUM_FIELDS[key];
    if (!type) throw new Error(`Unknown field: ${key}`);
    const { keys, topEnd, lastTopKey } = scan(lines);
    const existing = keys[key];
    if (value === null || value === undefined) {
      if (existing) lines.splice(existing.start, existing.end - existing.start + 1);
      continue;
    }
    const line = `${key} = ${formatValue(type, value)}`;
    if (existing) {
      if (existing.value === value) continue; // unchanged: keep original formatting
      lines.splice(existing.start, existing.end - existing.start + 1, line);
    } else {
      const at = lastTopKey >= 0 ? lastTopKey + 1 : Math.min(topEnd, lines.length);
      lines.splice(at, 0, line);
    }
  }

  // 3. Re-emit image details.
  if (images) {
    const block = [];
    for (const src of Object.keys(images).sort()) {
      const img = images[src];
      const params = { ...img.params };
      if (img.caption) params.caption = img.caption;
      if (img.hidden) params.hidden = true;
      const extra = img.extra || {};
      if (!img.title && !Object.keys(params).length && !Object.keys(extra).length) continue;
      block.push("", "[[resources]]", `  src = ${tomlString(src)}`);
      if (img.title) block.push(`  title = ${tomlString(img.title)}`);
      for (const [k, v] of Object.entries(extra)) block.push(`  ${k} = ${emitAny(v)}`);
      if (Object.keys(params).length) {
        block.push("  [resources.params]");
        for (const [k, v] of Object.entries(params)) block.push(`    ${k} = ${emitAny(v)}`);
      }
    }
    if (block.length) lines.push("", MANAGED_MARKER, ...block.slice(1));
  }

  return joinFile(lines, body);
}

function emitAny(v) {
  if (v && typeof v === "object" && "raw" in v) return v.raw;
  if (typeof v === "boolean") return v ? "true" : "false";
  if (typeof v === "number") return String(v);
  return tomlString(v);
}
