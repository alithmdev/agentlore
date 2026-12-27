(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const live = BOOT.live;
  let data = BOOT.data;
  let mark = BOOT.mark;
  let filter = 'all';
  let asked = 0;
  const WORDS = { accepted: 'Settled', proposed: 'Still open', rejected: 'Turned down', superseded: 'Replaced' };
  const main = $('main');

  // Every text goes in as text. Only the document body is HTML, made and escaped by AgentLore.
  function el(tag, props, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === 'on') for (const [e, f] of Object.entries(v)) n.addEventListener(e, f);
      else if (k === 'class') n.className = v;
      else if (k === 'value') n.value = v;
      else n.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat(9)) if (kid != null && kid !== false) n.append(kid);
    return n;
  }
  const link = (path) => '#/doc/' + encodeURIComponent(path);
  const plain = (s) => s.replace(/\*\*|`/g, '').replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, a, b) => b || a).replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
  const day = (d) => {
    const t = new Date(d + 'T12:00:00');
    return isNaN(t) ? d : t.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
  };
  const shortDay = (d) => {
    const t = new Date(d + 'T12:00:00');
    return isNaN(t) ? d : t.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  };
  const count = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');

  // A full ring holds, an open ring waits, a crossed ring is over.
  function ring(status) {
    const NS = 'http://www.w3.org/2000/svg';
    const s = document.createElementNS(NS, 'svg');
    s.setAttribute('viewBox', '0 0 16 16');
    s.setAttribute('class', 'mark ' + status);
    s.setAttribute('role', 'img');
    s.setAttribute('aria-label', WORDS[status] || status);
    const add = (tag, a) => { const n = document.createElementNS(NS, tag); for (const k in a) n.setAttribute(k, a[k]); s.append(n); };
    const line = { fill: 'none', stroke: 'currentColor', 'stroke-width': 2 };
    if (status === 'accepted') add('circle', { cx: 8, cy: 8, r: 7, fill: 'currentColor' });
    else if (status === 'proposed') add('circle', { cx: 8, cy: 8, r: 6, ...line, 'stroke-dasharray': '3.2 3.08' });
    else { add('circle', { cx: 8, cy: 8, r: 6, ...line }); add('path', { d: 'M4 12 12 4', ...line }); }
    return s;
  }

  const decisions = (status) => data.docs.filter((d) => d.kind === 'decision' && (!status || d.status === status)).sort((a, b) => (a.path < b.path ? 1 : -1));
  const others = () => data.docs.filter((d) => d.kind !== 'decision' && d.kind !== 'journal').sort((a, b) => (b.date + b.path).localeCompare(a.date + a.path));

  function decisionRow(d) {
    const move = (status, label) => el('button', { type: 'button', on: { click: () => change(d, status) } }, label);
    return el('li', { class: d.status }, el('div', { class: 'row' }, ring(d.status),
      el('div', {}, el('a', { class: 'title', href: link(d.path) }, d.title), d.why && el('p', {}, d.why),
        live && d.status === 'proposed' && el('div', { class: 'does' }, move('accepted', 'Settle it'), move('rejected', 'Turn it down')))));
  }
  const docRow = (d, text) => el('li', {}, el('a', { class: 'title', href: link(d.path) }, d.title),
    el('p', { class: 'meta' }, text || [d.date && shortDay(d.date), d.tags.map((t) => '#' + t).join(' ')].filter(Boolean).join('  ')));
  const none = (text) => el('p', { class: 'none' }, text);
  const rows = (items, empty) => (items.length ? el('ul', { class: 'rows' }, items) : none(empty));

  function entryRow(e) {
    const get = (n) => (e.fields.find((f) => f[0].toLowerCase() === n) || [])[1];
    const rest = e.fields.filter((f) => f[0].toLowerCase() !== 'done');
    return el('li', { class: 'when' }, el('time', {}, e.time), el('div', {}, el('b', {}, plain(get('done') || 'Entry')),
      e.source && el('span', { class: 'meta' }, '  ' + e.source),
      rest.length > 0 && el('dl', {}, rest.map((f) => [el('dt', {}, f[0]), el('dd', {}, plain(f[1]))]))));
  }

  const views = {
    now() {
      const nextOf = (e) => (e.fields.find((f) => f[0].toLowerCase() === 'next') || [])[1];
      const last = data.entries.find(nextOf);
      const open = decisions('proposed');
      const held = decisions('accepted');
      return [
        el('section', { class: 'pick' }, el('h1', {}, 'Pick up here'),
          el('p', {}, last ? plain(nextOf(last)) : 'No next step is written down yet.'),
          el('div', { class: 'meta' }, last ? ['From the log, ' + shortDay(last.day) + ' at ' + last.time + (last.source ? ', by ' + last.source : '') + '. ', el('a', { href: '#/log' }, 'See the whole log')]
            : 'Add one with: agentlore log --done "what you did" --next "what comes next"')),
        el('div', { class: 'two' },
          el('section', {}, el('h2', {}, 'Still open'), rows(open.slice(0, 8).map(decisionRow), 'Nothing is waiting for a decision.')),
          el('section', {}, el('h2', {}, 'Settled'), rows(held.slice(0, 8).map(decisionRow), 'No decision is written down yet. Save the reason next to it, so nobody has to ask again.'),
            held.length > 8 && el('p', { class: 'none' }, el('a', { href: '#/decisions' }, 'All ' + held.length + ' settled decisions')))),
      ];
    },
    decisions() {
      const kinds = ['all', 'proposed', 'accepted', 'superseded', 'rejected'];
      const list = decisions(filter === 'all' ? null : filter);
      return [el('div', { class: 'head' }, el('h1', {}, 'Decisions'), el('div', { class: 'tabs' }, kinds.map((k) => el('button', {
        type: 'button', 'aria-pressed': String(filter === k), on: { click: () => { filter = k; draw(); main.querySelector('.tabs [aria-pressed=true]').focus(); } },
      }, k === 'all' ? 'All' : WORDS[k])))), rows(list.map(decisionRow), filter === 'all' ? 'No decision is written down yet.' : 'No decision has this state.')];
    },
    notes() { return [el('div', { class: 'head' }, el('h1', {}, 'Notes')), rows(others().map((d) => docRow(d)), 'No notes yet.')]; },
    log() {
      const days = [...new Set(data.entries.map((e) => e.day))];
      return [el('h1', {}, 'Log'), days.length ? days.map((d) => el('section', { class: 'day' }, el('h2', {}, day(d)), el('ul', { class: 'rows' }, data.entries.filter((e) => e.day === d).map(entryRow))))
        : none('The log is empty. Each finished piece of work gets one entry: what was done, why, and what comes next.')];
    },
    problems() {
      return [el('div', { class: 'head' }, el('h1', {}, 'Problems')), rows(data.problems.map((p) => el('li', {}, el('a', { class: 'title', href: link(p.file) }, p.file + (p.line ? ', line ' + p.line : '')), el('p', { class: p.level === 'error' ? 'wrong' : 'meta' }, p.message))),
        'No broken links, no secrets, nothing missing.')];
    },
    doc(path) {
      const d = data.docs.find((x) => x.path === path);
      if (!d) return [el('h1', {}, 'This document is gone'), none('It was moved, renamed or deleted: ' + path)];
      const text = el('div', { class: 'text' });
      text.innerHTML = d.html;
      const fact = (name, ...v) => el('div', {}, el('h2', {}, name), v);
      return [el('article', { class: 'doc' }, el('div', {}, el('h1', {}, d.title), text), el('aside', { class: 'side', 'aria-label': 'About this document' },
        d.kind === 'decision' && fact('Where it stands', live
          ? el('select', { 'aria-label': 'Where it stands', on: { change: (e) => change(d, e.target.value) } }, Object.keys(WORDS).map((k) => el('option', { value: k, selected: k === d.status }, WORDS[k])))
          : WORDS[d.status] || d.status),
        d.date && fact('Written', shortDay(d.date) + (d.source ? ' by ' + d.source : '')),
        d.tags.length > 0 && fact('Tags', d.tags.map((t) => '#' + t).join(' ')),
        d.from.length > 0 && fact('Linked from', el('ul', {}, d.from.map((p) => el('li', {}, el('a', { href: link(p) }, (data.docs.find((x) => x.path === p) || { title: p }).title))))),
        fact('File', el('code', {}, d.path))))];
    },
  };

  function drawNav(at) {
    const items = [['now', 'Now', ''], ['decisions', 'Decisions', decisions().length], ['notes', 'Notes', others().length], ['log', 'Log', data.entries.length]];
    if (live) items.push(['problems', 'Problems', data.problems.length]);
    $('nav').replaceChildren(...items.map(([id, name, n]) => el('a', { href: '#/' + id, 'aria-current': at === id ? 'page' : null, class: id === 'problems' && n ? 'bad' : null }, name, el('span', {}, String(n)))));
    $('name').textContent = data.name;
  }

  function place() {
    const [, view = 'now', arg = ''] = location.hash.split('/');
    let path = arg;
    try { path = decodeURIComponent(arg); } catch { /* keep as written */ }
    return Object.hasOwn(views, view) ? [view, path] : ['now', ''];
  }
  function draw() {
    const [view, arg] = place();
    drawNav(view);
    main.replaceChildren(...views[view](arg).flat(9).filter(Boolean));
    document.title = (view === 'now' ? '' : (main.querySelector('h1') || {}).textContent + ' · ') + data.name;
  }

  async function search() {
    const q = $('find').value.trim();
    if (!q) return draw();
    const turn = ++asked;
    let hits;
    if (live) {
      try { hits = (await call('/api/search?q=' + encodeURIComponent(q))).hits; } catch (e) { return say(e.message); }
    } else {
      const want = q.toLowerCase().split(/\s+/);
      hits = data.docs.map((d) => {
        const title = d.title.toLowerCase();
        const all = title + ' ' + d.tags.join(' ') + ' ' + d.text.toLowerCase();
        if (!want.every((w) => all.includes(w))) return null;
        const at = Math.max(0, d.text.toLowerCase().indexOf(want[0]) - 60);
        return { path: d.path, snippet: d.text.slice(at, at + 170), score: want.filter((w) => title.includes(w)).length };
      }).filter(Boolean).sort((a, b) => b.score - a.score).slice(0, 40);
    }
    if (turn !== asked || $('find').value.trim() !== q) return;
    drawNav('');
    main.replaceChildren(el('h1', {}, hits.length ? count(hits.length, 'result') : 'Nothing found'), rows(hits.map((h) => {
      const d = data.docs.find((x) => x.path === h.path);
      return d && docRow(d, h.snippet);
    }).filter(Boolean), 'No document has these words. Try fewer or shorter ones.'));
  }

  async function call(url, body) {
    const res = await fetch(url, { method: body ? 'POST' : 'GET', headers: { 'x-agentlore-key': BOOT.key, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body && JSON.stringify(body) });
    const out = await res.json();
    if (!res.ok) throw new Error(out.error || 'That did not work');
    return out;
  }
  let hush;
  function say(text) { $('said').textContent = text; clearTimeout(hush); hush = setTimeout(() => { $('said').textContent = ''; }, 4500); }
  function take(out) { data = out.data; mark = out.mark; $('find').value.trim() ? search() : draw(); }

  async function change(d, status) {
    try { take(await call('/api/mark', { path: d.path, status })); say(WORDS[status] + ': ' + d.title); main.focus({ preventScroll: true }); } catch (e) { say(e.message); draw(); }
  }

  const FORMS = {
    decide: ['Decision', '/api/decide', [['title', 'What is the decision?', 'input', true], ['why', 'Why?', 'textarea'], ['status', 'Where does it stand?', 'select'], ['supersedes', 'Does it replace an older one?', 'old']]],
    note: ['Note', '/api/note', [['title', 'Title', 'input', true], ['body', 'Note', 'textarea'], ['tags', 'Tags, with commas between them', 'input']]],
    log: ['Log entry', '/api/log', [['done', 'What is done?', 'textarea', true], ['next', 'What comes next?', 'textarea']]],
  };
  const kept = {};
  function form(kind) {
    const [, url, fields] = FORMS[kind];
    const wrong = el('p', { class: 'wrong', role: 'alert' });
    const make = ([id, label, type, must]) => {
      let input;
      if (type === 'select') input = el('select', { name: id }, el('option', { value: 'accepted' }, WORDS.accepted), el('option', { value: 'proposed' }, WORDS.proposed));
      else if (type === 'old') {
        if (!decisions('accepted').length) return null;
        input = el('select', { name: id }, el('option', { value: '' }, 'No'), decisions('accepted').map((d) => el('option', { value: d.path }, d.title)));
      } else input = el(type, { name: id, required: must, value: kept[id] });
      input.addEventListener('input', () => { kept[id] = input.value; });
      return el('label', {}, label, input);
    };
    const save = el('button', { class: 'main' }, 'Save');
    const f = el('form', { on: { submit: async (e) => {
      e.preventDefault();
      save.disabled = true;
      try {
        const out = await call(url, Object.fromEntries([...new FormData(f)].filter(([, v]) => v !== '')));
        for (const k in kept) delete kept[k];
        $('form').close();
        take(out);
        say('Saved to ' + out.saved.path + (out.saved.redacted ? '. A possible password or key was left out' : ''));
      } catch (err) { wrong.textContent = err.message; save.disabled = false; }
    } } }, fields.map(make), wrong, el('div', { class: 'end' }, el('button', { type: 'button', on: { click: () => $('form').close() } }, 'Cancel'), save));
    $('form').replaceChildren(el('h2', { id: 'form-title' }, 'Write something down'), el('div', { class: 'tabs' }, Object.keys(FORMS).map((k) => el('button', { type: 'button', 'aria-pressed': String(k === kind), on: { click: () => form(k) } }, FORMS[k][0]))), f);
    if (!$('form').open) $('form').showModal();
    f.elements[0].focus();
  }

  let typing;
  $('find').addEventListener('input', () => { clearTimeout(typing); typing = setTimeout(search, live ? 140 : 40); });
  addEventListener('hashchange', () => { $('find').value = ''; asked++; draw(); scrollTo(0, 0); main.focus({ preventScroll: true }); });
  addEventListener('keydown', (e) => {
    const busy = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName) || $('form').open;
    if (e.key === 'Escape' && document.activeElement === $('find')) { $('find').value = ''; asked++; draw(); }
    if (busy || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === '/') { e.preventDefault(); $('find').focus(); }
    if (e.key === 'n' && live) { e.preventDefault(); form('decide'); }
  });

  if (live) {
    $('write').hidden = false;
    $('write').addEventListener('click', () => form('decide'));
    let on = true;
    const look = async () => {
      if (!document.hidden) {
        try {
          const now = await call('/api/mark');
          if (now.mark !== mark && !$('form').open && document.activeElement.tagName !== 'SELECT') take(await call('/api/data'));
          on = true;
        } catch { on = false; }
        $('state').textContent = on ? 'Live. Follows your files.' : 'Closed. Run agentlore open again.';
      }
      setTimeout(look, 1500);
    };
    look();
  } else $('state').textContent = 'A saved copy, for reading.';
  draw();
})();
