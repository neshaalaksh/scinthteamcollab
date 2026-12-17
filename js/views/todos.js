// Client to-do lists: one list per client space, shared by the client and the team.
// The team adds, edits and deletes items. Clients tick items off (or back on) and write
// their own note on an item. The database enforces the same rules.

import { S, act, can, person, spaceName } from '../state.js';
import { MAIN_SPACE, CONFIG } from '../config.js';
import { $, $$, esc, dueLabel, timeAgo, openModal, confirmBox, toast } from '../util.js';

const open = new Set();   // lists whose "Done" section is open
const CLAUDE_KEY = 'teamspace.claudeCard';   // 'closed' once the client folds the Claude card away

// Clients the owner switched the Claude connector on for: how to add it in Claude (one link for every client;
// signing in decides whose space it shows).
function claudeCard() {
  if (!can.guest() || !S.me.connectorSpace || !CONFIG.supabaseUrl) return '';
  const url = `${CONFIG.supabaseUrl.replace(/\/$/, '')}/functions/v1/teamspace-mcp`;
  const closed = localStorage.getItem(CLAUDE_KEY) === 'closed';
  return `<details class="card claude-card" ${closed ? '' : 'open'}>
    <summary><b>Use Teamspace from Claude</b> <span class="small muted">See and tick this list, read your Drive files, check your calendar and ask for a call, all by chatting with Claude.</span></summary>
    <ol class="claude-steps">
      <li>In Claude (claude.ai or the Claude app), open <b>Settings → Connectors</b> and click <b>Add custom connector</b>.</li>
      <li>Name it <b>Teamspace</b> and paste this address:
        <div class="row claude-url"><input class="input" readonly value="${esc(url)}" aria-label="Connector address"><button type="button" class="btn small" data-copy-claude>Copy</button></div></li>
      <li>Click <b>Connect</b>, sign in with this Google account (${esc(S.me.email)}), and click <b>Allow</b>.</li>
    </ol>
    <p class="small muted">Then ask Claude things like "What's left on my Scinth to-do list?" Claude only sees your own space, and you can disconnect any time in Claude's settings. <a href="privacy.html" target="_blank" rel="noopener">Privacy</a></p>
  </details>`;
}

const byDue = (a, b) => (a.due || '9999').localeCompare(b.due || '9999') || a.order - b.order || String(a.createdAt).localeCompare(String(b.createdAt));
const byDoneAt = (a, b) => String(b.doneAt).localeCompare(String(a.doneAt));

// The client spaces to show: a client's own; for the team, the one picked in the sidebar, or all.
function lists() {
  return S.spaces.filter((s) => s.id !== MAIN_SPACE && (can.guest() || S.space === 'all' || S.space === s.id));
}

const clientName = (space) => {
  const guests = S.team.filter((p) => p.role === 'guest' && String(p.spaces).split(',').map((x) => x.trim()).includes(space));
  return guests.length === 1 ? guests[0].name : 'Client';
};

function row(t) {
  const due = t.done ? { text: '', cls: '' } : dueLabel(t.due);
  const team = can.editTodos(t.space);
  const notes = [
    t.note ? `<div class="todo-note"><span>${can.guest() ? 'From Scinth' : 'Note'}</span>${esc(t.note)}</div>` : '',
    t.clientNote ? `<div class="todo-note client"><span>${can.guest() ? 'Your note' : `Note from ${esc(clientName(t.space))}`}</span>${esc(t.clientNote)}</div>` : '',
  ].join('');
  return `<div class="todo-row ${t.done ? 'done' : ''}" data-id="${esc(t.id)}">
    <label class="todo-tick" title="${t.done ? 'Mark as not done' : 'Mark as done'}">
      <input type="checkbox" data-tick ${t.done ? 'checked' : ''} ${can.tickTodo(t) ? '' : 'disabled'} aria-label="Done: ${esc(t.title)}">
    </label>
    <div class="todo-main">
      <div class="todo-title">${esc(t.title)}</div>
      <div class="todo-meta">
        ${t.owner ? `<span class="chip">${esc(t.owner)}</span>` : ''}
        ${t.done ? `<span class="small muted">Done ${esc(timeAgo(t.doneAt))}${t.doneBy ? ` by ${esc(t.doneBy === S.me.email ? 'you' : person(t.doneBy)?.name || t.doneBy)}` : ''}</span>`
          : due.text ? `<span class="due ${due.cls}">${due.cls ? '' : 'Due '}${esc(due.text)}</span>` : ''}
        ${t.link ? `<a class="small" href="${esc(t.link)}" target="_blank" rel="noopener">Open link ↗</a>` : ''}
      </div>
      ${t.doneLooks ? `<div class="todo-looks"><span>Done looks like</span>${esc(t.doneLooks)}</div>` : ''}
      ${notes}
    </div>
    <div class="todo-actions">
      ${can.guest() ? `<button class="btn small" data-note>${t.clientNote ? 'Edit note' : 'Add note'}</button>` : ''}
      ${team ? '<button class="icon-btn small" data-edit title="Edit" aria-label="Edit item">✎</button>' : ''}
    </div>
  </div>`;
}

export default {
  title: () => (can.guest() ? 'To-do list' : 'Client to-dos'),
  async render(el) {
    const shown = lists();
    if (!shown.length) {
      el.innerHTML = `<div class="empty">${can.guest() ? 'Nothing here yet.' : S.space === MAIN_SPACE
        ? 'To-do lists are for client spaces. Pick a client in the sidebar, or All spaces. The team\'s own work lives in Tasks.'
        : 'No client spaces yet. Add one under Team &amp; roles.'}</div>`;
      return;
    }
    el.innerHTML = `<div class="stack todo-page">
      ${can.guest() ? '<p class="muted">Your action items with Scinth. Tick things off as you finish them, and add a note if there is anything we should know.</p>' : ''}
      ${claudeCard()}
      ${shown.map((s) => {
        const items = S.todos.filter((t) => t.space === s.id);
        const todo = items.filter((t) => !t.done).sort(byDue);
        const done = items.filter((t) => t.done).sort(byDoneAt);
        const pct = items.length ? Math.round((done.length / items.length) * 100) : 0;
        return `<section class="card flush todo-list" data-space="${esc(s.id)}">
          <div class="todo-head">
            <div class="grow">
              ${can.guest() && shown.length === 1 ? '' : `<h2>${esc(s.name)}</h2>`}
              <div class="todo-progress"><span class="bar"><i style="width:${pct}%"></i></span><span class="small muted">${done.length} of ${items.length} done</span></div>
            </div>
            ${can.editTodos(s.id) ? '<button class="btn small primary" data-add>+ Add item</button>' : ''}
          </div>
          ${todo.map(row).join('') || `<div class="todo-empty muted small">${items.length ? 'All done. Nice work.' : can.guest() ? 'No items yet.' : 'No items yet. Add the first one.'}</div>`}
          ${done.length ? `<details class="todo-done" ${open.has(s.id) ? 'open' : ''}><summary>Done (${done.length})</summary>${done.map(row).join('')}</details>` : ''}
        </section>`;
      }).join('')}
    </div>`;

    const rerender = () => this.render(el);
    const card = $('.claude-card', el);
    if (card) {
      card.addEventListener('toggle', () => localStorage.setItem(CLAUDE_KEY, card.open ? 'open' : 'closed'));
      $('[data-copy-claude]', card).onclick = async () => {
        const input = $('.claude-url input', card);
        try { await navigator.clipboard.writeText(input.value); } catch { input.select(); document.execCommand('copy'); }
        toast('Copied. Paste it in Claude.');
      };
    }
    const replace = (saved) => { S.todos = S.todos.map((t) => (t.id === saved.id ? saved : t)); rerender(); };
    $$('.todo-done', el).forEach((d) => d.addEventListener('toggle', () => {
      const id = d.closest('[data-space]').dataset.space;
      if (d.open) open.add(id); else open.delete(id);
    }));
    $$('[data-tick]', el).forEach((box) => box.onchange = async () => {
      const id = box.closest('[data-id]').dataset.id;
      box.disabled = true;
      const saved = await act('todos.save', { id, fields: { done: box.checked } });
      if (!saved) { box.checked = !box.checked; box.disabled = false; return; }
      replace(saved);
    });
    $$('[data-note]', el).forEach((b) => b.onclick = () => noteBox(S.todos.find((t) => t.id === b.closest('[data-id]').dataset.id), replace));
    $$('[data-edit]', el).forEach((b) => b.onclick = () => editBox(S.todos.find((t) => t.id === b.closest('[data-id]').dataset.id), null, rerender));
    $$('[data-add]', el).forEach((b) => b.onclick = () => editBox(null, b.closest('[data-space]').dataset.space, rerender));
  },
};

// Clients: their own note on an item.
function noteBox(t, done) {
  const box = openModal(`
    <form class="stack">
      <div class="modal-head"><h2>Note on: ${esc(t.title)}</h2><button type="button" class="icon-btn" data-close aria-label="Close">✕</button></div>
      <label>Your note <span class="muted small">(the Scinth team sees it)</span>
        <textarea class="input" name="note" rows="4" maxlength="2000" placeholder="e.g. Waiting on the bank, should hear by Friday.">${esc(t.clientNote)}</textarea></label>
      <div class="row end"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Save note</button></div>
    </form>`);
  $('form', box).onsubmit = async (e) => {
    e.preventDefault();
    const saved = await act('todos.save', { id: t.id, fields: { clientNote: e.target.elements.note.value } });
    if (!saved) return;
    box.close();
    toast('Note saved.');
    done(saved);
  };
}

// The team: add or edit an item.
function editBox(t, space, done) {
  const sp = t ? t.space : space;
  const owners = [...new Set([
    ...S.team.filter((p) => p.role === 'guest' && String(p.spaces).split(',').map((x) => x.trim()).includes(sp)).map((p) => p.name),
    'Scinth', 'Both',
  ])];
  const v = t || { title: '', owner: '', due: '', doneLooks: '', note: '', link: '', clientNote: '' };
  const box = openModal(`
    <form class="stack">
      <div class="modal-head"><h2>${t ? 'Edit item' : `New item for ${esc(spaceName(sp))}`}</h2><button type="button" class="icon-btn" data-close aria-label="Close">✕</button></div>
      <label>What needs doing<input class="input" name="title" required maxlength="300" value="${esc(v.title)}" placeholder="e.g. Decide on the loan"></label>
      <div class="row wrap">
        <label class="grow">Owner <span class="muted small">(who does it)</span>
          <input class="input" name="owner" maxlength="100" list="todo-owners" value="${esc(v.owner)}" placeholder="e.g. ${esc(owners[0])}">
          <datalist id="todo-owners">${owners.map((o) => `<option value="${esc(o)}">`).join('')}</datalist></label>
        <label>Due<input class="input" type="date" name="due" value="${esc(v.due)}"></label>
      </div>
      <label>Done looks like <span class="muted small">(one line)</span><input class="input" name="doneLooks" maxlength="300" value="${esc(v.doneLooks)}" placeholder="e.g. A yes or no on the 5L loan, with the reason"></label>
      <label>Link <span class="muted small">(optional)</span><input class="input" name="link" type="url" value="${esc(v.link)}" placeholder="https://…"></label>
      <label>Note <span class="muted small">(optional, the client sees it)</span><textarea class="input" name="note" rows="3" maxlength="2000">${esc(v.note)}</textarea></label>
      ${t?.clientNote ? `<div class="todo-note client"><span>Note from ${esc(clientName(sp))}</span>${esc(t.clientNote)}</div>` : ''}
      <div class="row">
        ${t ? '<button type="button" class="btn danger" data-delete>Delete</button>' : ''}
        <span class="grow"></span>
        <button type="button" class="btn" data-close>Cancel</button><button class="btn primary">${t ? 'Save' : 'Add item'}</button>
      </div>
    </form>`);
  const form = $('form', box);
  form.onsubmit = async (e) => {
    e.preventDefault();
    const f = form.elements;
    const link = f.link.value.trim();
    if (link && !/^https:\/\/[^\s/]+\.[^\s/]+/.test(link)) return toast('The link must be a full address, starting with https://', 'error');
    const fields = { title: f.title.value, owner: f.owner.value, due: f.due.value, doneLooks: f.doneLooks.value, link, note: f.note.value };
    const saved = await act('todos.save', t ? { id: t.id, fields } : { space: sp, fields });
    if (!saved) return;
    S.todos = t ? S.todos.map((x) => (x.id === saved.id ? saved : x)) : [...S.todos, saved];
    box.close();
    done();
  };
  $('[data-delete]', box)?.addEventListener('click', async () => {
    if (!(await confirmBox(`Delete "${t.title}"? This can't be undone.`))) return;
    const ok = await act('todos.delete', { id: t.id });
    if (!ok) return;
    S.todos = S.todos.filter((x) => x.id !== t.id);
    box.close();
    done();
  });
}
