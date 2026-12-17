// The live backend: each action the screens use, done with Supabase.
// Permissions are enforced by the database (supabase/migrations); this file
// only turns rows into the shapes the screens expect, and back.

import { CONFIG, MAIN_SPACE } from './config.js';

let sb = null;

export async function connect() {
  if (sb) return sb;
  if (!window.supabase) {
    await new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'vendor/supabase.min.js';
      s.onload = resolve;
      s.onerror = () => reject(new Error("Couldn't load the app. Check your internet and refresh."));
      document.head.append(s);
    });
  }
  sb = window.supabase.createClient(CONFIG.supabaseUrl, CONFIG.supabaseKey, {
    auth: { persistSession: true, autoRefreshToken: true, storageKey: 'teamspace.auth' },
  });
  return sb;
}

// ---- rows <-> app shapes (the screens use '' for "none", the database uses null)

const blank = (v) => (v === '' || v === undefined ? null : v);
const str = (v) => v ?? '';

// spaces: the client spaces someone sees ('*' = all, '' = none: members still see the main space).
const personOut = (p) => ({ email: p.email, name: p.name, role: p.role, spaces: p.spaces ?? '', connectorSpace: str(p.connector_space), lastActive: str(p.last_active) });
const spaceOut = (s) => ({ id: s.id, name: s.name, color: s.color, createdAt: s.created_at });

const taskOut = (t) => ({
  id: t.id, title: t.title, description: t.description, status: t.status,
  assignee: str(t.assignee), due: str(t.due), priority: str(t.priority), space: t.space || MAIN_SPACE,
  checklist: t.checklist || [], comments: t.comments || [], order: t.sort_order || 0,
  createdAt: t.created_at, createdBy: str(t.created_by), updatedAt: t.updated_at,
  completedAt: str(t.completed_at), completedBy: str(t.completed_by),
});

const routineOut = (r) => ({
  id: r.id, title: r.title, notes: r.notes, assignees: r.assignees ?? 'everyone', days: r.days || [],
  space: r.space || MAIN_SPACE, active: r.active, createdAt: r.created_at, createdBy: str(r.created_by),
  removedAt: str(r.removed_at), history: r.history || [],
});

const DOC_META = 'id,title,space,folder,pinned,version,updated_at,updated_by,locked_by,locked_at,created_by';
const docOut = (d) => {
  const o = {
    id: d.id, title: d.title, space: d.space || MAIN_SPACE, folder: d.folder, pinned: d.pinned, version: d.version,
    updatedAt: d.updated_at, updatedBy: str(d.updated_by), lockedBy: str(d.locked_by), lockedAt: str(d.locked_at),
    createdBy: str(d.created_by),
  };
  if (d.body !== undefined) o.body = d.body;
  if (d.ydoc !== undefined) o.ydoc = d.ydoc ?? '';
  return o;
};

const sheetOut = (s) => ({
  id: s.id, name: s.name, url: s.url, mode: s.mode, space: s.space || MAIN_SPACE, height: s.height || 0,
  pinned: !!s.pinned, order: s.sort_order || 0, addedBy: str(s.added_by), addedAt: s.added_at,
});

const checkOut = (c) => ({ date: c.date, routineId: c.routine_id, email: c.email, at: c.at, by: str(c.ticked_by) });
// folder: a folder inside the space ('' = none). sorted: false for files still loose in the
// main Google Drive folder (uploaded before each space had its own). link: a link someone added
// (a Google Doc, Sheet or any web page), not a file in our Google Drive.
const fileOut = (f) => ({
  id: f.id, name: f.name, url: f.url, mime: f.mime, size: Number(f.size) || 0, space: f.space || MAIN_SPACE,
  folder: str(f.folder), link: f.source === 'link', sorted: !!f.drive_folder || f.source === 'link',
  uploadedBy: str(f.uploaded_by), uploadedAt: f.uploaded_at, updatedBy: str(f.updated_by), updatedAt: str(f.updated_at),
});
// A client to-do item. owner: who does it (free text, e.g. "Sanjay" or "Scinth").
const todoOut = (t) => ({
  id: t.id, space: t.space, title: t.title, owner: str(t.owner), due: str(t.due), done: !!t.done,
  doneAt: str(t.done_at), doneBy: str(t.done_by), doneLooks: str(t.done_looks), note: str(t.note), clientNote: str(t.client_note), link: str(t.link),
  order: Number(t.sort_order) || 0, createdBy: str(t.created_by), createdAt: t.created_at,
  updatedBy: str(t.updated_by), updatedAt: str(t.updated_at),
});
const callOut = (c) => ({
  id: c.id, email: c.email, space: c.space || MAIN_SPACE, topic: c.topic, notes: c.notes, preferred: c.preferred,
  status: c.status, meetingAt: str(c.meeting_at), duration: c.duration_min || 0, link: str(c.meeting_link),
  reply: c.reply, handledBy: str(c.handled_by), attendees: c.attendees || [], createdAt: c.created_at, updatedAt: c.updated_at,
});
// A calendar event or deadline. time '' = all day; client = the guest it is for.
const eventOut = (e) => ({
  id: e.id, title: e.title, kind: e.kind, date: e.date, time: e.time ? String(e.time).slice(0, 5) : '',
  duration: e.duration_min || 0, notes: e.notes, client: str(e.client), attendees: e.attendees || [],
  space: e.space || MAIN_SPACE, createdBy: str(e.created_by), createdAt: e.created_at,
});
// A reminder: date '' = no date, time '' = any time that day. forEmail = who it is for.
const reminderOut = (r) => ({
  id: r.id, text: r.text, date: str(r.date), time: r.time ? String(r.time).slice(0, 5) : '',
  forEmail: r.for_email, createdBy: str(r.created_by), createdAt: r.created_at, doneAt: str(r.done_at),
});
// Ticked-off reminders stay on Home for the rest of the day (to undo a mis-tick), so load a couple of days of them.
const REMINDERS_DONE_SINCE = () => new Date(Date.now() - 2 * 86400000).toISOString();
const activityOut = (a) => ({
  at: a.at, email: a.email, action: a.action, type: a.type, itemId: str(a.item_id),
  title: str(a.title), space: str(a.space), detail: str(a.detail),
});

// Columns where the screens send '' for "none".
const NULLABLE = new Set(['assignee', 'due', 'priority']);

// Copies only the given keys, renaming app names to column names.
// Every item has a space: '' (or nothing picked) means the main space.
function columns(fields, map) {
  const out = {};
  for (const [key, col] of Object.entries(map)) {
    if (fields[key] === undefined) continue;
    if (col === 'space') out[col] = fields[key] || MAIN_SPACE;
    else out[col] = NULLABLE.has(col) ? blank(fields[key]) : fields[key];
  }
  return out;
}

function fail(message, code = 'ERROR') {
  throw Object.assign(new Error(message), { code });
}

// Unwraps a Supabase result, turning database errors into readable messages.
function check({ data, error }, emptyMessage) {
  if (error) {
    const m = error.message || '';
    if (/row-level security|permission denied/i.test(m)) fail('Your role does not allow this.', 'FORBIDDEN');
    if (/JWT|not authenticated/i.test(m)) fail('Your sign-in expired. Please sign in again.', 'AUTH');
    if (/violates check constraint/i.test(m)) fail("Something in that isn't valid. Check the fields and try again.");
    if (/duplicate key/i.test(m)) fail('That already exists.');
    if (error.code === 'P0001') fail(m);   // our own messages from the database
    fail(m || 'Something went wrong.');
  }
  if (emptyMessage && (data == null || (Array.isArray(data) && !data.length))) fail(emptyMessage, 'FORBIDDEN');
  return data;
}

const one = (rows) => (Array.isArray(rows) ? rows[0] : rows);

// Supabase returns at most 1,000 rows per request (its default "max rows"), so read in pages.
// `query(from, to)` builds the request for one page; it needs a stable order.
const PAGE = 1000;
async function allRows(query, max = Infinity) {
  const out = [];
  while (out.length < max) {
    const from = out.length;
    const to = Math.min(from + PAGE, max) - 1;
    const rows = check(await query(from, to));
    out.push(...rows);
    if (rows.length < to - from + 1) break;   // a short page: that was the last one
  }
  return out;
}

function slug(name) {
  const base = String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'space';
  return `${base}-${Math.random().toString(36).slice(2, 6)}`;
}

// ---- actions (same names and shapes as backend/Code.gs)

const ACTIONS = {
  async bootstrap(me) {
    const meRow = check(await sb.from('team').select('*').eq('email', me).maybeSingle());
    if (!meRow) fail(`You are not on this team yet. Ask the owner to add ${me}.`, 'NOT_MEMBER');
    sb.rpc('touch_last_active').then(() => {}, () => {});
    // The database returns only what this person may see (guests get no tasks, docs or sheets, and so on).
    const [team, spaces, tasks, routines, docs, sheets, files, calls, events, reminders, todos] = await Promise.all([
      sb.from('team').select('*').order('name'),
      sb.from('spaces').select('*').order('name'),
      allRows((a, b) => sb.from('tasks').select('*').order('id').range(a, b)),
      allRows((a, b) => sb.from('routines').select('*').order('created_at').order('id').range(a, b)),   // removed ones too: past days count them
      allRows((a, b) => sb.from('docs').select(DOC_META).order('id').range(a, b)),
      allRows((a, b) => sb.from('sheet_links').select('*').order('sort_order').order('id').range(a, b)),
      allRows((a, b) => sb.from('drive_files').select('*').order('uploaded_at', { ascending: false }).order('id').range(a, b)),
      allRows((a, b) => sb.from('call_requests').select('*').order('created_at', { ascending: false }).order('id').range(a, b)),
      allRows((a, b) => sb.from('events').select('*').order('date').order('id').range(a, b)),
      // Your own reminders and the ones you set for others. Before the reminders migration is run
      // the table isn't there: carry on without them rather than not loading at all.
      allRows((a, b) => sb.from('reminders').select('*').or(`done_at.is.null,done_at.gte."${REMINDERS_DONE_SINCE()}"`)
        .order('created_at').order('id').range(a, b)).catch((err) => { console.warn('Reminders not loaded:', err.message); return []; }),
      // Client to-do lists (likewise empty until their migration is run).
      allRows((a, b) => sb.from('client_todos').select('*').order('sort_order').order('created_at').order('id').range(a, b))
        .catch((err) => { console.warn('To-do lists not loaded:', err.message); return []; }),
    ]);
    return {
      me: personOut(meRow),
      team: check(team).map(personOut),
      spaces: check(spaces).map(spaceOut),
      tasks: tasks.map(taskOut),
      routines: routines.map(routineOut),
      docs: docs.map(docOut),
      sheets: sheets.map(sheetOut),
      files: files.map(fileOut),
      calls: calls.map(callOut),
      events: events.map(eventOut),
      reminders: reminders.map(reminderOut),
      todos: todos.map(todoOut),
    };
  },

  async ping() { return {}; },

  // ---- tasks
  async 'tasks.save'(me, d) {
    const row = columns(d.fields || {}, {
      title: 'title', description: 'description', status: 'status', assignee: 'assignee', due: 'due',
      priority: 'priority', space: 'space', checklist: 'checklist', order: 'sort_order',
    });
    if (row.title !== undefined) row.title = String(row.title).trim().slice(0, 300);
    if (!d.id) {
      if (!row.title) fail('A task needs a name.');
      return taskOut(one(check(await sb.from('tasks').insert(row).select())));
    }
    return taskOut(one(check(await sb.from('tasks').update(row).eq('id', d.id).select(), 'You cannot edit tasks in this space.')));
  },

  async 'tasks.delete'(me, d) {
    check(await sb.from('tasks').delete().eq('id', d.id).select('id'), 'Only admins, or the person who made it, can delete this.');
    return { id: d.id };
  },

  async 'tasks.comment'(me, d) {
    return taskOut(one(check(await sb.rpc('add_task_comment', { p_task_id: d.id, p_text: d.text }))));
  },

  // ---- routines
  async 'routines.save'(me, d) {
    const f = d.fields || {};
    const row = columns(f, { title: 'title', notes: 'notes', days: 'days', space: 'space' });
    if (f.assignees !== undefined) row.assignees = f.assignees === 'everyone' ? null : f.assignees;
    if (!d.id) {
      if (!row.title) fail('A routine needs a name.');
      return routineOut(one(check(await sb.from('routines').insert(row).select())));
    }
    return routineOut(one(check(await sb.from('routines').update(row).eq('id', d.id).select(), 'Only the owner and admins can set up routines.')));
  },

  async 'routines.delete'(me, d) {
    // Kept (inactive) so old ticks still have a name in History.
    check(await sb.from('routines').update({ active: false }).eq('id', d.id).select('id'), 'Only the owner and admins can remove routines.');
    return { id: d.id };
  },

  // ---- daily
  async 'daily.get'(me, d, ctx) {
    if (ctx.role === 'guest') return { checks: [] };
    // Members get only their own ticks; owner and admins everyone's (the database decides).
    const checks = await allRows((a, b) => sb.from('daily_checks').select('*').gte('date', d.from).lte('date', d.to)
      .order('date').order('routine_id').order('email').range(a, b));
    return { checks: checks.map(checkOut) };
  },

  async 'daily.toggle'(me, d) {
    const email = String(d.email || me).toLowerCase();
    if (d.on) {
      check(await sb.from('daily_checks').upsert({ date: d.date, routine_id: d.routineId, email }, { onConflict: 'date,routine_id,email', ignoreDuplicates: true }));
    } else {
      const key = { date: d.date, routine_id: d.routineId, email };
      const gone = check(await sb.from('daily_checks').delete().match(key).select('email'));
      // Nothing deleted: either it wasn't ticked, or the database refused. Only the second is a problem.
      if (!gone.length && check(await sb.from('daily_checks').select('email').match(key)).length) {
        fail('Your role does not allow this.', 'FORBIDDEN');
      }
    }
    return { on: !!d.on };
  },


  // ---- docs
  async 'docs.get'(me, d) {
    const row = check(await sb.from('docs').select('*').eq('id', d.id).maybeSingle());
    if (!row) fail('That doc is gone. It may have been deleted.');
    return docOut(row);
  },

  async 'docs.save'(me, d) {
    const row = columns(d.fields || {}, { title: 'title', space: 'space', folder: 'folder', pinned: 'pinned', body: 'body', ydoc: 'ydoc' });
    if (row.title !== undefined) row.title = String(row.title).trim() || 'Untitled';
    if (!d.id) {
      return docOut(one(check(await sb.from('docs').insert(row).select())));
    }
    // Several people edit at once and the editor merges their changes (see js/collab.js),
    // so there is no lock and no version check: the newest merged copy wins.
    const rows = check(await sb.from('docs').update(row).eq('id', d.id).select(DOC_META));
    if (!rows.length) fail('You cannot edit docs in this space.', 'FORBIDDEN');
    return docOut(rows[0]);
  },

  async 'docs.lock'(me, d) {
    const rows = check(await sb.from('docs').update({ locked_by: d.on ? me : null }).eq('id', d.id).select(DOC_META), 'You cannot edit docs in this space.');
    return docOut(rows[0]);
  },

  async 'docs.delete'(me, d) {
    check(await sb.from('docs').delete().eq('id', d.id).select('id'), 'Only admins, or the person who made it, can delete this.');
    return { id: d.id };
  },

  async 'docs.search'(me, d) {
    const q = String(d.q || '').trim();
    if (!q) return [];
    return check(await sb.rpc('search_docs', { q }));
  },

  async 'docs.versions'(me, d) {
    const rows = check(await sb.from('doc_versions').select('*').eq('doc_id', d.id).order('version', { ascending: false }));
    return rows.map((v) => ({ version: v.version, title: v.title, savedAt: v.saved_at, savedBy: str(v.saved_by), body: v.body }));
  },

  // ---- sheet links
  async 'sheets.save'(me, d) {
    const f = d.fields || {};
    if (f.url !== undefined && !/^https:\/\/docs\.google\.com\//.test(f.url)) fail('That is not a Google Sheets link.');
    const row = columns(f, { name: 'name', url: 'url', mode: 'mode', space: 'space', height: 'height', pinned: 'pinned', order: 'sort_order' });
    if (row.mode !== undefined && row.mode !== 'edit' && row.mode !== 'view') row.mode = 'edit';
    if (row.height !== undefined) row.height = Number(row.height) || 0;
    if (!d.id) {
      if (!row.name || !row.url) fail('A sheet needs a name and a link.');
      return sheetOut(one(check(await sb.from('sheet_links').insert(row).select())));
    }
    return sheetOut(one(check(await sb.from('sheet_links').update(row).eq('id', d.id).select(), 'You cannot edit sheets in this space.')));
  },

  async 'sheets.delete'(me, d) {
    check(await sb.from('sheet_links').delete().eq('id', d.id).select('id'), 'Only admins, or the person who added it, can remove this.');
    return { id: d.id };
  },

  // ---- Drive: the "drive" function puts the file in Google Drive and adds it to the list
  async 'drive.upload'(me, d) {
    const form = new FormData();
    form.append('file', d.file);
    form.append('space', d.space || MAIN_SPACE);
    form.append('folder', d.folder || '');
    return fileOut(await driveFunction(form));
  },

  // A link (a Google Doc, Sheet or any web page) next to the files. The database works out what
  // kind of link it is and who added it; nothing in Google Drive changes.
  async 'drive.link'(me, d) {
    const url = String(d.url || '').trim();
    if (!/^https:\/\/[^\s/]+\.[^\s/]+/.test(url)) fail('Paste a full link, starting with https://');
    const name = String(d.name || '').trim().slice(0, 255);
    if (!name) fail('Give the link a name.');
    const row = { name, url, space: d.space || MAIN_SPACE, folder: d.folder || '', drive_id: url.slice(0, 500), mime: '' };
    return fileOut(one(check(await sb.from('drive_files').insert(row).select(), 'You cannot add links to that space.')));
  },

  // Rename and/or move (to another space or folder); the file in Google Drive changes too
  // (for a link, only the list changes).
  async 'drive.update'(me, d) {
    const f = d.fields || {};
    if (d.link) {
      const row = {};
      if (f.name !== undefined) row.name = String(f.name).trim().slice(0, 255);
      if (f.space !== undefined) row.space = f.space || MAIN_SPACE;
      if (f.folder !== undefined) row.folder = f.folder;
      if (row.name === '') fail('A link needs a name.');
      return fileOut(one(check(await sb.from('drive_files').update(row).eq('id', d.id).select(), 'Only admins, or the person who added it, can change this.')));
    }
    return fileOut(await driveFunction(JSON.stringify({ action: 'update', id: d.id, name: f.name, space: f.space, folder: f.folder }), 'application/json'));
  },

  // Owner and admins: moves older files into their space folders in Google Drive, a batch at a time.
  async 'drive.organize'() {
    return driveFunction(JSON.stringify({ action: 'organize' }), 'application/json');
  },

  async 'drive.delete'(me, d) {
    if (d.link) {   // only leaves the list; what it points to is left alone
      check(await sb.from('drive_files').delete().eq('id', d.id).select('id'), 'Only admins, or the person who added it, can remove this.');
      return { id: d.id };
    }
    await driveFunction(JSON.stringify({ action: 'delete', id: d.id }), 'application/json');
    return { id: d.id };
  },

  // ---- client to-do lists: the database decides who may add, change and delete
  async 'todos.save'(me, d) {
    const f = d.fields || {};
    const row = {};
    if (f.title !== undefined) row.title = String(f.title || '').trim().slice(0, 300);
    if (f.owner !== undefined) row.owner = String(f.owner || '').trim().slice(0, 100);
    if (f.due !== undefined) row.due = f.due || null;
    if (f.done !== undefined) row.done = !!f.done;
    if (f.doneLooks !== undefined) row.done_looks = String(f.doneLooks || '').trim().slice(0, 300);
    if (f.note !== undefined) row.note = String(f.note || '').trim().slice(0, 2000);
    if (f.link !== undefined) row.link = String(f.link || '').trim();
    if (f.clientNote !== undefined) row.client_note = String(f.clientNote || '').trim().slice(0, 2000);
    if (f.order !== undefined) row.sort_order = Number(f.order) || 0;
    if (row.title === '') fail('Give the item a title.');
    if (row.link && !/^https:\/\/[^\s/]+\.[^\s/]+/.test(row.link)) fail('The link must be a full address, starting with https://');
    if (d.id) {
      return todoOut(one(check(await sb.from('client_todos').update(row).eq('id', d.id).select(), 'You cannot change this item.')));
    }
    if (!row.title) fail('Give the item a title.');
    row.space = d.space;
    return todoOut(one(check(await sb.from('client_todos').insert(row).select(), 'You cannot add to that list.')));
  },

  async 'todos.delete'(me, d) {
    check(await sb.from('client_todos').delete().eq('id', d.id).select('id'), 'Only the Scinth team can delete items.');
    return { id: d.id };
  },

  // ---- calls: guests ask, owner and admins schedule or decline
  async 'calls.request'(me, d) {
    const row = {
      topic: String(d.topic || '').trim().slice(0, 200), notes: String(d.notes || '').trim().slice(0, 2000),
      preferred: String(d.preferred || '').trim().slice(0, 500), space: d.space || MAIN_SPACE,
    };
    if (!row.topic) fail('Say what the call is about.');
    return callOut(one(check(await sb.from('call_requests').insert(row).select())));
  },

  async 'calls.update'(me, d) {
    const f = d.fields || {};
    const row = {};
    if (f.status !== undefined) row.status = f.status;
    if (f.meetingAt !== undefined) row.meeting_at = f.meetingAt || null;
    if (f.duration !== undefined) row.duration_min = Number(f.duration) || null;
    if (f.link !== undefined) row.meeting_link = String(f.link || '').trim() || null;
    if (f.reply !== undefined) row.reply = String(f.reply || '').trim().slice(0, 1000);
    if (f.attendees !== undefined) row.attendees = f.attendees || [];
    if (row.meeting_link && !/^https:\/\//.test(row.meeting_link)) fail('The meeting link must start with https://');
    return callOut(one(check(await sb.from('call_requests').update(row).eq('id', d.id).select(), 'You cannot change this call.')));
  },

  // ---- calendar events and deadlines
  async 'events.save'(me, d) {
    const f = d.fields || {};
    const row = {};
    if (f.title !== undefined) row.title = String(f.title || '').trim().slice(0, 200);
    if (f.kind !== undefined) row.kind = f.kind === 'deadline' ? 'deadline' : 'event';
    if (f.date !== undefined) row.date = f.date;
    if (f.time !== undefined) row.time = f.time || null;
    if (f.duration !== undefined) row.duration_min = Number(f.duration) || null;
    if (f.notes !== undefined) row.notes = String(f.notes || '').slice(0, 2000);
    if (f.client !== undefined) row.client = f.client || null;
    if (f.attendees !== undefined) row.attendees = f.attendees || [];
    if (f.space !== undefined) row.space = f.space || MAIN_SPACE;
    if (!d.id) {
      if (!row.title) fail('Give it a name.');
      if (!row.date) fail('Pick a date.');
      return eventOut(one(check(await sb.from('events').insert(row).select())));
    }
    return eventOut(one(check(await sb.from('events').update(row).eq('id', d.id).select(), 'Only the person who added it, or an admin, can change this.')));
  },

  async 'events.delete'(me, d) {
    check(await sb.from('events').delete().eq('id', d.id).select('id'), 'Only the person who added it, or an admin, can delete this.');
    return { id: d.id };
  },

  // ---- reminders (Home): the database lets the person it's for only tick it off
  async 'reminders.save'(me, d) {
    const f = d.fields || {};
    const row = {};
    if (f.text !== undefined) row.text = String(f.text || '').trim().slice(0, 300);
    if (f.date !== undefined) row.date = f.date || null;
    if (f.time !== undefined) row.time = f.time || null;
    if (f.forEmail !== undefined) row.for_email = String(f.forEmail || me).trim().toLowerCase();
    if (f.done !== undefined) row.done_at = f.done ? new Date().toISOString() : null;
    if (!d.id) {
      if (!row.text) fail('Write what to be reminded about.');
      return reminderOut(one(check(await sb.from('reminders').insert(row).select())));
    }
    if (row.text === '') fail('Write what to be reminded about.');
    return reminderOut(one(check(await sb.from('reminders').update(row).eq('id', d.id).select(), 'That reminder is gone. It may have been deleted.')));
  },

  async 'reminders.delete'(me, d) {
    check(await sb.from('reminders').delete().eq('id', d.id).select('id'), 'That reminder is gone. It may have been deleted.');
    return { id: d.id };
  },

  // ---- team and spaces
  async 'team.save'(me, d) {
    const email = String(d.email || '').trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) fail('That email address does not look right.');
    const spaces = Array.isArray(d.spaces) ? d.spaces.join(',') : String(d.spaces || '') || '*';
    const name = String(d.name || '').trim().slice(0, 100);
    const existing = check(await sb.from('team').select('name').eq('email', email).maybeSingle());
    const row = { name: name || existing?.name || email.split('@')[0], role: d.role || 'member', spaces };
    if (d.connectorSpace !== undefined) row.connector_space = d.connectorSpace || null;   // the owner only (the database checks)
    const res = existing
      ? await sb.from('team').update(row).eq('email', email).select()
      : await sb.from('team').insert({ email, ...row }).select();
    return personOut(one(check(res, 'Only the owner and admins can manage people.')));
  },

  async 'team.remove'(me, d) {
    const email = String(d.email || '').toLowerCase();
    check(await sb.from('team').delete().eq('email', email).select('email'), 'Only the owner and admins can remove people.');
    return { email };
  },

  async 'spaces.save'(me, d) {
    const row = columns(d, { name: 'name', color: 'color' });
    if (!d.id) {
      if (!row.name) fail('A space needs a name.');
      return spaceOut(one(check(await sb.from('spaces').insert({ id: slug(row.name), ...row }).select())));
    }
    return spaceOut(one(check(await sb.from('spaces').update(row).eq('id', d.id).select(), 'Only the owner and admins can manage spaces.')));
  },

  async 'spaces.delete'(me, d) {
    check(await sb.from('spaces').delete().eq('id', d.id).select('id'), 'Only the owner and admins can manage spaces.');
    return { id: d.id };
  },

  // ---- history (newest first; the database limits it to what you may see)
  async 'history.get'(me, d) {
    const rows = await allRows((a, b) => sb.from('activity').select('*').gte('at', d.from).lte('at', d.to)
      .order('at', { ascending: false }).order('id', { ascending: false }).range(a, b), 2000);
    return rows.map(activityOut);
  },
};

// ctx.role is the signed-in person's role, when known.
export async function supabaseCall(email, action, data, ctx = {}) {
  const fn = ACTIONS[action];
  if (!fn) fail(`Unknown action: ${action}`);
  return fn(email, data, ctx);
}

// Calls the "drive" server function as the signed-in person.
async function driveFunction(body, contentType) {
  const { data } = await sb.auth.getSession();
  const token = data.session?.access_token;
  if (!token) fail('Your sign-in expired. Please sign in again.', 'AUTH');
  const res = await fetch(`${CONFIG.supabaseUrl}/functions/v1/drive`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, apikey: CONFIG.supabaseKey, ...(contentType ? { 'Content-Type': contentType } : {}) },
    body,
  });
  const out = await res.json().catch(() => ({}));
  if (res.status === 404 && !out.error) fail('Drive is not set up yet: the "drive" function is not deployed (see SETUP.md).');
  if (!res.ok) fail(out.error || `Drive request failed (${res.status}).`, res.status === 401 ? 'AUTH' : res.status === 403 ? 'FORBIDDEN' : 'ERROR');
  return out;
}

// A private broadcast channel for one doc's live edits (the database checks who may join).
export async function docChannel(docId) {
  const client = await connect();
  const { data } = await client.auth.getSession();
  if (data.session) client.realtime.setAuth(data.session.access_token);
  return client.channel(`doc:${docId}`, { config: { private: true, broadcast: { self: false, ack: false } } });
}

// Calls fn (at most every half second) whenever a teammate changes something.
export function onChanges(fn) {
  let timer = null;
  const fire = () => { clearTimeout(timer); timer = setTimeout(fn, 500); };
  // Doc edits save every few seconds while people type; they are already live in the editor,
  // so the rest of the app only needs to catch up now and then.
  let slow = null;
  const fireSlow = () => { slow ??= setTimeout(() => { slow = null; fn(); }, 15000); };
  sb.channel('teamspace')
    .on('postgres_changes', { event: '*', schema: 'public' }, (p) => (p.table === 'docs' && p.eventType === 'UPDATE' ? fireSlow() : fire()))
    .subscribe();
}
