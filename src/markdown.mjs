// A small Markdown to HTML renderer for the viewer. Everything is escaped first,
// raw HTML in a document is shown as text, and only safe link targets become links.
const TICK = String.fromCharCode(96);

const SPECIAL = /[&<>"']/;
export const escapeHtml = (s) => {
  const t = String(s);
  if (!SPECIAL.test(t)) return t;
  return t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
};

const CODE_SPAN = new RegExp('(' + TICK + '+)([\\s\\S]*?[^' + TICK + '])\\1(?!' + TICK + ')', 'g');
const SAFE_URL = /^(?:https?:\/\/|mailto:)/i;

/** resolve(target, style) returns a vault path, or null when the link is broken. */
function inline(text, resolve) {
  const kept = [];
  const keep = (html) => '\u0000' + (kept.push(html) - 1) + '\u0000';
  const internal = (target, label, style) => {
    const [name] = target.split('#');
    const hit = name ? resolve(name.trim(), style) : null;
    if (hit) return keep('<a href="#/doc/' + escapeHtml(encodeURIComponent(hit)) + '">' + escapeHtml(label) + '</a>');
    return keep('<span class="broken" title="No document with this name">' + escapeHtml(label) + '</span>');
  };
  let s = String(text).replace(/\u0000/g, '');
  if (s.includes(TICK)) s = s.replace(CODE_SPAN, (_, t, code) => keep('<code>' + escapeHtml(code.trim()) + '</code>'));
  if (s.includes('[[')) s = s.replace(/!?\[\[([^[\]\n]+?)\]\]/g, (_, inner) => {
    const [target, alias] = inner.split('|');
    return internal(target, (alias || target).trim(), 'wiki');
  });
  if (s.includes('](')) s = s.replace(/(!?)\[([^[\]\n]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g, (_, bang, label, url) => {
    if (SAFE_URL.test(url)) return keep('<a href="' + escapeHtml(url) + '" target="_blank" rel="noopener noreferrer">' + escapeHtml(label || url) + '</a>');
    if (bang || /^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith('//')) return keep(escapeHtml(label || url));
    let target = url;
    try { target = decodeURIComponent(url); } catch { /* keep as written */ }
    return internal(target, label || url, 'markdown');
  });
  if (s.includes('://')) s = s.replace(/\bhttps?:\/\/[^\s<>\u0000]*[^\s<>\u0000.,;:!?)\]'"]/g, (url) => keep('<a href="' + escapeHtml(url) + '" target="_blank" rel="noopener noreferrer">' + escapeHtml(url) + '</a>'));
  s = escapeHtml(s);
  if (s.includes('*')) s = s
    .replace(/\*\*([^\s*](?:[\s\S]*?[^\s*])?)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^\w*])\*([^\s*](?:[^*\n]*[^\s*])?)\*(?![\w*])/g, '$1<em>$2</em>');
  if (s.includes('_')) s = s.replace(/(^|[^\w])_([^\s_](?:[^_\n]*[^\s_])?)_(?!\w)/g, '$1<em>$2</em>');
  if (s.includes('~~')) s = s.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
  // A link label can hold a kept piece of its own, so put pieces back until none is left.
  for (let i = 0; i < 4 && s.includes('\u0000'); i++) s = s.replace(/\u0000(\d+)\u0000/g, (_, n) => kept[n] ?? '');
  return s;
}

const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const RULE = /^\s{0,3}(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/;
const TABLE = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
const cells = (row) => row.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));

function list(lines, resolve) {
  const first = ITEM.exec(lines[0]);
  const base = first[1].length;
  const ordered = /\d/.test(first[2]);
  const items = [];
  for (const line of lines) {
    const m = ITEM.exec(line);
    if (m && m[1].length <= base + 1) items.push({ text: m[3], rest: [] });
    else items[items.length - 1].rest.push(line);
  }
  const html = items.map((it) => {
    const at = it.rest.findIndex((l) => ITEM.test(l));
    const more = (at === -1 ? it.rest : it.rest.slice(0, at)).map((l) => l.trim()).filter(Boolean);
    const nested = at === -1 ? '' : list(it.rest.slice(at), resolve);
    const task = /^\[([ xX])\]\s+(.*)$/.exec(it.text);
    const body = inline([task ? task[2] : it.text, ...more].join(' '), resolve);
    if (task) return '<li class="task"><input type="checkbox" disabled' + (task[1] === ' ' ? '' : ' checked') + '> ' + body + nested + '</li>';
    return '<li>' + body + nested + '</li>';
  }).join('');
  if (!ordered) return '<ul>' + html + '</ul>';
  const start = parseInt(first[2], 10);
  return '<ol' + (start === 1 ? '' : ' start="' + start + '"') + '>' + html + '</ol>';
}

export function renderMarkdown(md, resolve = () => null) {
  const lines = String(md).replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let i = 0;
  const startsBlock = (l, next) => !l.trim() || /^\s{0,3}#{1,6}\s/.test(l) || /^\s{0,3}(?:```|~~~)/.test(l) || /^\s{0,3}>/.test(l)
    || ITEM.test(l) || RULE.test(l) || (l.includes('|') && next !== undefined && next.includes('-') && TABLE.test(next));
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    const fence = /^\s{0,3}(```+|~~~+)\s*([\w+-]*)/.exec(line);
    if (fence) {
      const code = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(fence[1])) code.push(lines[i++]);
      i++;
      out.push('<pre><code>' + escapeHtml(code.join('\n')) + '</code></pre>');
      continue;
    }
    const h = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (h) { out.push('<h' + h[1].length + '>' + inline(h[2], resolve) + '</h' + h[1].length + '>'); i++; continue; }
    if (RULE.test(line)) { out.push('<hr>'); i++; continue; }
    if (/^\s{0,3}>/.test(line)) {
      const quote = [];
      while (i < lines.length && /^\s{0,3}>/.test(lines[i])) quote.push(lines[i++].replace(/^\s{0,3}>\s?/, ''));
      out.push('<blockquote>' + renderMarkdown(quote.join('\n'), resolve) + '</blockquote>');
      continue;
    }
    if (line.includes('|') && i + 1 < lines.length && lines[i + 1].includes('-') && TABLE.test(lines[i + 1])) {
      const head = cells(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(cells(lines[i++]));
      out.push('<div class="table"><table><thead><tr>' + head.map((c) => '<th>' + inline(c, resolve) + '</th>').join('') + '</tr></thead><tbody>'
        + rows.map((r) => '<tr>' + head.map((_, k) => '<td>' + inline(r[k] ?? '', resolve) + '</td>').join('') + '</tr>').join('') + '</tbody></table></div>');
      continue;
    }
    if (ITEM.test(line)) {
      const block = [];
      while (i < lines.length) {
        const l = lines[i];
        if (!l.trim()) {
          if (i + 1 < lines.length && (ITEM.test(lines[i + 1]) || /^\s{2,}\S/.test(lines[i + 1]))) { i++; continue; }
          break;
        }
        if (block.length && !ITEM.test(l) && !/^\s/.test(l) && startsBlock(l, lines[i + 1])) break;
        block.push(l);
        i++;
      }
      out.push(list(block, resolve));
      continue;
    }
    const para = [];
    do para.push(lines[i++].trim()); while (i < lines.length && !startsBlock(lines[i], lines[i + 1]));
    out.push('<p>' + inline(para.join('\n'), resolve).replace(/\n/g, '<br>') + '</p>');
  }
  return out.join('\n');
}
