(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const live = BOOT.live;
  let data = BOOT.data;
  let mark = BOOT.mark;
  let { home, agents, root } = BOOT; // only the app has these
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
  const short = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' }); // made once: thousands of rows use it
  const shortDay = (d) => {
    const t = new Date(d + 'T12:00:00');
    return isNaN(t) ? d : short.format(t);
  };
  const count = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');

  // A full ring holds, an open ring waits, a crossed ring is over.
  function ring(status, name) {
    const NS = 'http://www.w3.org/2000/svg';
    const s = document.createElementNS(NS, 'svg');
    s.setAttribute('viewBox', '0 0 16 16');
    s.setAttribute('class', 'mark ' + status);
    s.setAttribute('role', 'img');
    s.setAttribute('aria-label', name || WORDS[status] || status);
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

  // The list has no texts. A note's own is asked for when it is opened. A saved copy has them all.
  let note = {}; // the note opened last: { key, got, mark, asking, slow, failed, paint }
  function need(d) {
    const key = data.project + ' ' + d.path;
    if (note.key !== key) note = { key };
    const n = note;
    if ((n.got && n.mark === mark) || (n.asking && n.asking.mark === mark)) return;
    const turn = { mark };
    Object.assign(n, { asking: turn, slow: false, failed: false });
    const late = setTimeout(() => { if (n.asking === turn) { n.slow = true; n.paint(); } }, 150);
    call('/api/doc?path=' + encodeURIComponent(d.path) + '&project=' + data.project, null, AbortSignal.timeout(10000))
      .then((got) => { if (n.asking === turn) Object.assign(n, { got, mark: turn.mark }); })
      .catch(async (e) => {
        if (n.asking !== turn) return;
        if (e.status !== 409) n.failed = true;
        else await call('/api/data').then(take).catch(() => { n.failed = true; }); // another project is open by now
      })
      .finally(() => { clearTimeout(late); if (n.asking === turn) { n.asking = null; n.slow = false; n.paint(); } });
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
            : live ? el('button', { type: 'button', on: { click: () => form('log') } }, 'Write down what is done and what comes next') : null)),
        BOOT.app && !agents.some((a) => a.connected && sameFolder(a.vault)) && el('section', { class: 'hint' }, el('div', {}, el('h2', {}, 'No agent uses this project yet'),
          el('p', {}, 'Connected, your coding agent reads this when it starts and writes down what it decides.')), el('a', { class: 'go', href: '#/agents' }, 'Connect an agent')),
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
      if (!data.problems) return [el('div', { class: 'head' }, el('h1', {}, 'Problems')), none('Looking for problems\u2026')];
      return [el('div', { class: 'head' }, el('h1', {}, 'Problems')), rows(data.problems.map((p) => el('li', {}, el('a', { class: 'title', href: link(p.file) }, p.file + (p.line ? ', line ' + p.line : '')), el('p', { class: p.level === 'error' ? 'wrong' : 'meta' }, p.message))),
        'No broken links, no secrets, nothing missing.')];
    },
    agents() {
      const row = (a) => {
        const mine = a.connected && sameFolder(a.vault);
        const press = (text, url, main) => el('button', { type: 'button', class: main ? 'main' : null, on: { click: (e) => plug(url, a, e.target) } }, text);
        return el('li', { class: 'agent' }, ring(mine ? 'accepted' : a.found || a.connected ? 'proposed' : 'rejected', mine ? 'Connected' : 'Not connected'), el('div', {}, el('b', {}, a.name),
          el('p', { class: a.problem || a.missing ? 'wrong' : 'meta' }, a.problem || (a.missing ? 'Connected to a copy of AgentLore that is gone. Connect it again.'
            : mine ? 'Uses this project.' : a.connected ? 'Uses another project: ' + (a.vault || 'set up by hand') : a.found ? 'On this computer, not connected.' : 'Not found on this computer.')),
          (a.found || a.connected) && el('p', { class: 'file' }, a.file)),
        el('div', { class: 'does' }, !a.problem && (a.found || a.connected) && (!mine || a.missing) && press(a.connected && !a.missing ? 'Use this project' : 'Connect', '/api/connect', true), !a.problem && a.connected && press('Disconnect', '/api/disconnect')));
      };
      const { start } = home;
      return [el('div', { class: 'head' }, el('h1', {}, 'Agents')), el('p', { class: 'lead' }, 'A connected agent reads this project when it starts, looks things up before it asks you, and writes down what it decides and finishes. You see it here a moment later.'),
        el('ul', { class: 'rows' }, agents.map(row)),
        el('p', { class: 'meta after' }, 'Connecting adds one entry to the settings file you see above, and the first time a copy of the old file stays next to it. If an agent works in a folder that has its own project in it, it uses that one.'),
        start && el('details', {}, el('summary', {}, 'Another agent, or by hand'), el('p', { class: 'meta' }, 'Any agent that can use MCP servers works. Give it this:'),
          el('pre', { tabindex: 0 }, el('code', {}, JSON.stringify({ mcpServers: { agentlore: { command: start.command, args: [...start.args, 'mcp', '--fallback', root] } } }, null, 2))))];
    },
    doc(path) {
      const d = data.docs.find((x) => x.path === path);
      if (!d) return [el('h1', {}, 'This document is gone'), none('It was moved, renamed or deleted: ' + path)];
      const text = el('div', { class: 'text' });
      const waiting = el('div', { class: 'waiting', role: 'status' });
      const by = el('span');
      const linked = el('div');
      const fact = (name, ...v) => el('div', {}, el('h2', {}, name), v);
      if (live) need(d);
      const n = live ? note : { got: d };
      let shown;
      const again = () => { n.failed = false; need(d); n.paint(); main.focus({ preventScroll: true }); };
      // Puts in what has arrived. Text that did not change is left alone, so that a selection stays.
      n.paint = () => {
        const { got } = n;
        if (got && got.html !== shown) text.innerHTML = shown = got.html;
        by.textContent = got && got.source ? ' by ' + got.source : '';
        linked.replaceChildren(...(got && got.from.length ? [el('h2', {}, 'Linked from'), el('ul', {}, got.from.map((p) => el('li', {}, el('a', { href: link(p) }, (data.docs.find((x) => x.path === p) || { title: p }).title))))] : []));
        waiting.replaceChildren(...(n.failed ? [el('p', { class: 'wrong' }, 'The text of this note did not arrive.'), el('button', { type: 'button', on: { click: again } }, 'Try again')]
          : n.slow && !got ? [el('p', { class: 'meta' }, 'Loading this note\u2026')] : []));
      };
      n.paint();
      return [el('article', { class: 'doc' }, el('div', {}, el('h1', {}, d.title), waiting, text), el('aside', { class: 'side', 'aria-label': 'About this document' },
        d.kind === 'decision' && fact('Where it stands', live
          ? el('select', { 'aria-label': 'Where it stands', on: { change: (e) => change(d, e.target.value) } }, Object.keys(WORDS).map((k) => el('option', { value: k, selected: k === d.status }, WORDS[k])))
          : WORDS[d.status] || d.status),
        d.date && fact('Written', shortDay(d.date), by),
        d.tags.length > 0 && fact('Tags', d.tags.map((t) => '#' + t).join(' ')),
        linked,
        fact('File', el('code', {}, d.path))))];
    },
  };

  // ---- the app: choosing a project
  const sameFolder = (dir) => !!dir && !!root && dir.toLowerCase() === root.toLowerCase();
  let picked = () => {};
  window.agentlorePicked = (dir) => { if (typeof dir === 'string' && dir) picked(dir); }; // the window of the app calls this
  function pick(then) { picked = then; location.href = 'https://pick.agentlore.invalid/'; }
  async function go(url, body, button) {
    if (button) button.disabled = true;
    try {
      const out = await call(url, body);
      $('find').value = '';
      $('said').textContent = '';
      if (url !== '/api/forget') history.replaceState(null, '', '#/now');
      take(out);
      if (url !== '/api/forget') { scrollTo(0, 0); main.focus({ preventScroll: true }); }
      return true;
    } catch (e) { if (button) button.disabled = false; return e.message; }
  }
  async function plug(url, a, button) {
    button.disabled = true;
    try {
      const out = await call(url, { agent: a.id });
      take(out);
      say(url === '/api/connect' ? out.saved.name + ' is connected. ' + out.saved.again : out.saved.name + ' is no longer connected.');
      main.focus({ preventScroll: true });
    } catch (e) { say(e.message); button.disabled = false; }
  }
  function start() {
    const wrong = el('p', { class: 'wrong', role: 'alert' });
    const tell = (r) => { wrong.textContent = r === true ? '' : r; };
    const sep = home.suggested.includes('\\') ? '\\' : '/';
    const name = el('input', { name: 'name', required: true, autocomplete: 'off', placeholder: 'My project' });
    const folder = el('input', { name: 'folder', required: true, autocomplete: 'off', spellcheck: 'false', value: home.suggested + sep });
    let own = false; // once the person chose a folder, the name no longer changes it
    name.addEventListener('input', () => { if (!own) folder.value = home.suggested + sep + name.value.trim().replace(/[<>:"/\\|?*\u0000-\u001f]/g, '').replace(/[. ]+$/, ''); });
    folder.addEventListener('input', () => { own = true; });
    const make = el('button', { class: 'main' }, 'Start this project');
    const old = el('input', { 'aria-label': 'Folder of the project', autocomplete: 'off', spellcheck: 'false', placeholder: home.suggested + sep + 'My project' });
    const list = home.recent;
    return [el('div', { class: 'start' },
      el('section', {}, el('h1', {}, 'Decide it once'), el('p', { class: 'lead' }, 'AgentLore keeps what a project has decided, learned and finished. You read it here. Your coding agent reads it too, and adds to it while it works.'),
        el('p', { class: 'meta' }, 'It is a folder of plain text files on this computer. No account, nothing is sent anywhere.'),
        !list.length && el('figure', { class: 'sample' }, el('figcaption', { class: 'meta' }, 'What it keeps, for example'), el('ul', { class: 'rows' }, [['accepted', 'Take cards at the counter', 'Half the customers asked for it in one month.'], ['proposed', 'Deliver on Saturdays', 'Waits until there is a second driver.'], ['superseded', 'Cash only', 'Replaced by "Take cards at the counter".']]
          .map(([s, t, why]) => el('li', { class: s }, el('div', { class: 'row' }, ring(s), el('div', {}, el('b', {}, t), el('p', {}, why))))))),
        list.length > 0 && el('div', { class: 'known' }, el('h2', {}, 'Your projects'), el('ul', { class: 'rows' }, list.map((r) => el('li', { class: 'agent' }, ring(r.here ? 'accepted' : 'rejected', r.here ? 'Here' : 'Not found'),
          el('div', {}, r.here ? el('button', { type: 'button', class: 'plain', on: { click: async (e) => tell(await go('/api/open', { folder: r.root }, e.target)) } }, r.name) : el('b', {}, r.name), el('p', { class: 'file' }, r.here ? r.root : 'Not there any more: ' + r.root)),
          el('div', { class: 'does' }, el('button', { type: 'button', 'aria-label': 'Take ' + r.name + ' off this list', title: 'Takes it off this list. The files stay.', on: { click: async (e) => tell(await go('/api/forget', { folder: r.root }, e.target)) } }, 'Take off the list'))))))),
      el('section', { class: 'card' }, el('h2', {}, 'A new project'), el('form', { on: { submit: async (e) => { e.preventDefault(); tell(await go('/api/new', { name: name.value, folder: folder.value }, make)); } } },
        el('label', {}, 'Name', name), el('label', {}, 'Folder for its files', folder), BOOT.inWindow && el('button', { type: 'button', on: { click: () => pick((dir) => { own = true; folder.value = dir; }) } }, 'Choose another folder'), wrong, make),
      el('div', { class: 'or' }, el('h2', {}, 'Already have one?'), BOOT.inWindow ? el('button', { type: 'button', on: { click: () => pick(async (dir) => tell(await go('/api/open', { folder: dir }))) } }, 'Open its folder')
        : el('form', { class: 'line', on: { submit: async (e) => { e.preventDefault(); tell(await go('/api/open', { folder: old.value })); } } }, old, el('button', {}, 'Open')),
      el('h2', {}, 'Just looking?'), el('button', { type: 'button', on: { click: async (e) => tell(await go('/api/example', {}, e.target)) } }, 'Open an example project'))))];
  }

  function drawNav(at) {
    const items = [['now', 'Now', ''], ['decisions', 'Decisions', decisions().length], ['notes', 'Notes', others().length], ['log', 'Log', data.entries.length]];
    if (live) items.push(['problems', 'Problems', data.problems ? data.problems.length : '\u2026']);
    if (BOOT.app) items.push(['agents', 'Agents', agents.filter((a) => a.connected && sameFolder(a.vault)).length]);
    $('nav').replaceChildren(...items.map(([id, name, n]) => el('a', { href: '#/' + id, 'aria-current': at === id ? 'page' : null, class: id === 'problems' && n > 0 ? 'bad' : null }, name, el('span', {}, String(n)))));
    $('name').textContent = data.name;
  }

  function place() {
    const [, view = 'now', arg = ''] = location.hash.split('/');
    let path = arg;
    try { path = decodeURIComponent(arg); } catch { /* keep as written */ }
    return Object.hasOwn(views, view) && (BOOT.app || view !== 'agents') ? [view, path] : ['now', ''];
  }
  function draw() {
    document.body.classList.toggle('bare', !data);
    if (!data) { main.replaceChildren(...start()); document.title = 'AgentLore'; return; }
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

  async function call(url, body, signal) {
    const res = await fetch(url, { method: body ? 'POST' : 'GET', headers: { 'x-agentlore-key': BOOT.key, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body && JSON.stringify(body), signal });
    const out = await res.json();
    if (!res.ok) throw Object.assign(new Error(out.error || 'That did not work'), { status: res.status });
    return out;
  }
  let hush;
  function say(text) { $('said').textContent = text; clearTimeout(hush); hush = setTimeout(() => { $('said').textContent = ''; }, 4500); }
  function take(out) { ({ data, mark } = out); if (BOOT.app) ({ home, agents, root } = out); $('find').value.trim() ? search() : draw(); if (out.lost) say('The folder of this project is not there any more. If you moved it, open it at its new place.'); }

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
    if (busy || !data || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === '/') { e.preventDefault(); $('find').focus(); }
    if (e.key === 'n' && live && data) { e.preventDefault(); form('decide'); }
  });

  // A project that was just opened comes without its problems: they take longer to find, so they follow.
  async function findProblems() {
    const of = data;
    try { of.problems = (await call('/api/problems?project=' + of.project)).problems; } catch (e) { if (e.status === 409) return; throw e; } // 409: another project is open by now
    if (of !== data) return;
    const [view] = place();
    const searching = $('find').value.trim();
    if (view === 'problems' && !searching) draw(); else drawNav(searching ? '' : view);
  }

  if (live) {
    $('write').hidden = false;
    $('write').addEventListener('click', () => form('decide'));
    if (BOOT.app) { $('other').hidden = false; $('other').addEventListener('click', () => go('/api/close', {})); }
    let on = true;
    const look = async () => {
      if (!document.hidden) {
        try {
          const now = await call('/api/mark');
          if (data && now.mark !== mark && !$('form').open && document.activeElement.tagName !== 'SELECT') take(await call('/api/data'));
          if (data && !data.problems) await findProblems();
          on = true;
        } catch { on = false; }
        $('state').textContent = on ? 'Live. Follows your files.' : BOOT.app ? 'Closed. Open AgentLore again.' : 'Closed. Run agentlore open again.';
      }
      setTimeout(look, 1500);
    };
    look();
  } else $('state').textContent = 'A saved copy, for reading.';
  draw();
})();
