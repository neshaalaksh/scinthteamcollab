// The "teamspace-mcp" function: a small MCP server so a client can use their own Teamspace space
// from Claude (as a custom connector). Setup: SETUP.md, "Claude connector".
//
//   To-do list:  list_todos, mark_todo (tick or untick), set_todo_note (the client's own note)
//   Drive:       list_files, read_file (what's inside an uploaded file), add_link
//   Calendar:    list_calendar (events made for them, and their calls)
//   Calls:       request_call
//
// Sign-in is Supabase Auth's OAuth 2.1 server: Claude finds it from this function's
// /.well-known/oauth-protected-resource, the person signs in on Teamspace's /connect.html page
// and approves, and Claude then sends that person's token with every call.
//
// This function never uses the database's server key. It passes the person's own token to the database,
// so the database decides everything (migration …01_claude_connector): a connector token sees
// only the one space the owner turned the connector on for, gets a client's rights there at most
// (tick and note to-dos, add links, ask for calls), and is shut out of everything else.
// read_file is the one place it uses the Drive function's Google credentials (the shared function
// secrets): only after the database has shown it the file's row, and only for files Teamspace
// uploaded itself (only the "drive" function can add those rows). It never opens links.
//
// Stateless "Streamable HTTP": each POST is one JSON-RPC message, answered with plain JSON.

import { createClient } from 'npm:@supabase/supabase-js@2';
import { downloadFile } from '../drive/google.js';
import { readable, MAX_TEXT } from './read.ts';

const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const SERVER = { name: 'teamspace', title: 'Teamspace', version: '1.0.0' };

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type, mcp-protocol-version, mcp-session-id',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Expose-Headers': 'WWW-Authenticate, Mcp-Session-Id',
};

const json = (body: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json', ...extra } });

const INSTRUCTIONS =
  "This is the client's own space in Teamspace, the workspace they share with Scinth (an advisory firm). " +
  'From here the client can: see their to-do list, tick items done or not done and add their own note; ' +
  'see the files and links in their Drive, read what is inside files uploaded to Teamspace, and add a link; see their calendar (events made for them and their calls); ' +
  'and ask Scinth for a call. Only the Scinth team adds, edits or removes to-do items, schedules calls, and renames, ' +
  'moves or removes files; for those, suggest the client asks Scinth or uses Teamspace (https://workspace.scinth.co). ' +
  'Use ids from the list tools; never guess an id. Confirm with the client before adding a link or asking for a call.';

const TOOLS = [
  {
    name: 'list_todos',
    title: 'List my to-dos',
    description:
      "Shows the client's to-do list: each item's id, title, who does it, due date, whether it is done, " +
      "what done looks like, Scinth's note, a link, and the client's own note.",
    inputSchema: {
      type: 'object',
      properties: {
        include_done: { type: 'boolean', description: 'Include items already done (default true).' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'mark_todo',
    title: 'Tick or untick a to-do',
    description: 'Marks one to-do item done (done: true) or not done (done: false). Get the id from list_todos.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The item id from list_todos.' },
        done: { type: 'boolean', description: 'true = done, false = not done.' },
      },
      required: ['id', 'done'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'set_todo_note',
    title: 'Write my note on a to-do',
    description:
      "Sets the client's own note on one to-do item (replaces their previous note; empty text clears it). " +
      "Scinth's note on the item is separate and can't be changed here. Get the id from list_todos.",
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The item id from list_todos.' },
        note: { type: 'string', maxLength: 2000, description: 'The note, up to 2000 characters.' },
      },
      required: ['id', 'note'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'list_files',
    title: 'List my Drive',
    description:
      "Lists the files and links in the client's Drive in Teamspace: name, folder, type, who added it, when, and its web address. " +
      'Use read_file with an id to see what is inside an uploaded file.',
    inputSchema: {
      type: 'object',
      properties: { folder: { type: 'string', description: 'Only this folder (default: everything).' } },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'read_file',
    title: 'Read a file in my Drive',
    description:
      "Reads what is inside a file uploaded to the client's Drive in Teamspace (Word, Excel, PowerPoint, PDF, text, CSV, " +
      'or an image). Long files are cut at 100,000 characters. Links (Google Docs, web pages added as links) are not opened ' +
      'here: give the client the link instead. Get the id from list_files.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: 'The file id from list_files.' } },
      required: ['id'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'add_link',
    title: 'Add a link to my Drive',
    description:
      "Adds a link (a Google Doc, Sheet, Slides, or any https web page) to the client's Drive in Teamspace, so Scinth sees it there. " +
      'It only saves the name and address. Ask the client first.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', maxLength: 255, description: 'What to call it in Drive.' },
        url: { type: 'string', maxLength: 2000, description: 'The full address, starting with https://' },
        folder: { type: 'string', maxLength: 100, description: 'Optional folder name in their Drive (no slashes).' },
      },
      required: ['name', 'url'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'list_calendar',
    title: 'My calendar and calls',
    description:
      "Shows the client's calendar in Teamspace: events and deadlines Scinth added for them, and their call requests " +
      '(asked for, scheduled with date, time and meeting link, declined or cancelled).',
    inputSchema: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'Earliest date to show, YYYY-MM-DD (default: 30 days ago).' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'request_call',
    title: 'Ask Scinth for a call',
    description:
      'Asks the Scinth team for a call, the same as "Request a call" in Teamspace. Scinth then schedules or declines it, ' +
      'and the client sees it in list_calendar. Ask the client first.',
    inputSchema: {
      type: 'object',
      properties: {
        topic: { type: 'string', maxLength: 200, description: 'What the call is about.' },
        notes: { type: 'string', maxLength: 2000, description: 'Optional details for Scinth.' },
        preferred: { type: 'string', maxLength: 500, description: 'Optional: when suits the client (days, times, time zone).' },
      },
      required: ['topic'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
];

const NOT_ON =
  "The Claude connector isn't turned on for your Teamspace account yet, or you no longer have that space. " +
  'Ask the Scinth team to turn it on.';

// The middle part of a JWT, unchecked (the database checks the token itself on every call).
function claims(token: string): Record<string, unknown> {
  try {
    const part = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(atob(part + '='.repeat((4 - (part.length % 4)) % 4)));
  } catch {
    return {};
  }
}

type Row = {
  id: string; title: string; owner: string; due: string | null; done: boolean; done_at: string | null;
  done_looks: string; note: string; client_note: string; link: string; sort_order: number;
};
const COLS = 'id, title, owner, due, done, done_at, done_looks, note, client_note, link, sort_order';

const itemOut = (r: Row) => ({
  id: r.id, title: r.title, owner: r.owner || null, due: r.due, done: r.done, done_at: r.done_at,
  done_looks_like: r.done_looks || null, scinth_note: r.note || null, link: r.link || null,
  your_note: r.client_note || null,
});

const line = (r: Row) =>
  [
    `- [${r.done ? 'x' : ' '}] ${r.title}  (id: ${r.id})`,
    r.owner && `    Who: ${r.owner}`,
    r.due && `    Due: ${r.due}`,
    r.done_looks && `    Done looks like: ${r.done_looks}`,
    r.note && `    Note from Scinth: ${r.note}`,
    r.link && `    Link: ${r.link}`,
    r.client_note && `    Your note: ${r.client_note}`,
  ].filter(Boolean).join('\n');

const text = (t: string, structured?: unknown, isError = false) => ({
  content: [{ type: 'text', text: t }],
  ...(structured ? { structuredContent: structured } : {}),
  ...(isError ? { isError: true } : {}),
});

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
type Space = { id: string; name: string };

const KINDS: Record<string, string> = {
  'application/vnd.google-apps.document': 'Google Doc',
  'application/vnd.google-apps.spreadsheet': 'Google Sheet',
  'application/vnd.google-apps.presentation': 'Google Slides',
  'application/vnd.google-apps.form': 'Google Form',
  'application/vnd.google-apps.folder': 'Google Drive folder',
  'text/x-uri': 'Web link',
};
// deno-lint-ignore no-explicit-any
const fileOut = (f: any) => ({
  id: f.id, name: f.name, folder: f.folder || null, kind: f.source === 'link' ? (KINDS[f.mime] || 'Link') : 'Uploaded file',
  type: f.mime || null, url: f.url, added_by: f.uploaded_by, added_at: f.uploaded_at,
});

// deno-lint-ignore no-explicit-any
async function listFiles(sb: any, space: Space, args: Record<string, unknown>) {
  let q = sb.from('drive_files').select('id, name, folder, source, mime, url, uploaded_by, uploaded_at').eq('space', space.id);
  if (str(args.folder)) q = q.eq('folder', str(args.folder));
  const { data, error } = await q.order('folder').order('name');
  if (error) return text(`Couldn't load Drive: ${error.message}`, undefined, true);
  const files = (data ?? []).map(fileOut);
  const head = `${space.name} Drive: ${files.length} item${files.length === 1 ? '' : 's'}.`;
  const body = files.map((f: ReturnType<typeof fileOut>) =>
    `- ${f.folder ? `${f.folder} / ` : ''}${f.name}  (id: ${f.id}; ${f.kind}, added by ${f.added_by || 'someone'}${f.added_at ? ` on ${String(f.added_at).slice(0, 10)}` : ''})\n    ${f.url}`).join('\n');
  return text(files.length ? `${head}\n\n${body}` : `${head} Nothing here yet.`, { space: space.name, files });
}

// deno-lint-ignore no-explicit-any
async function readFile(sb: any, space: Space, env: Record<string, string>, args: Record<string, unknown>) {
  const id = str(args.id);
  if (!id) return text('Give the file id from list_files.', undefined, true);
  // The database decides whether this person may see it (their space only).
  const { data, error } = await sb.from('drive_files').select('id, name, source, mime, url, drive_id').eq('id', id).eq('space', space.id).maybeSingle();
  if (error) return text(`Couldn't load Drive: ${error.message}`, undefined, true);
  if (!data) return text('No file with that id in your Drive. Run list_files to see the ids.', undefined, true);
  if (data.source !== 'upload') {
    return text(`"${data.name}" is a link, not a file uploaded to Teamspace, so it isn't opened here. Open it directly: ${data.url}`);
  }
  let file;
  try {
    file = await downloadFile(env, data.drive_id);
  } catch (err) {
    return text(`Couldn't read "${data.name}": ${err instanceof Error ? err.message : 'Google Drive did not answer.'}`, undefined, true);
  }
  let out;
  try {
    out = await readable(data.name, data.mime || file.mime, file.bytes);
  } catch {
    out = { kind: 'unsupported' as const };
  }
  if (out.kind === 'image') {
    return { content: [{ type: 'text', text: `"${data.name}" (image):` }, { type: 'image', data: out.base64, mimeType: out.mime }] };
  }
  if (out.kind === 'unsupported') {
    return text(`"${data.name}" is a kind of file that can't be read here (${data.mime || 'unknown type'}). Open it from its link: ${data.url}`);
  }
  const note = out.truncated ? `\n\n[Cut at ${MAX_TEXT.toLocaleString('en')} characters. Open the full file: ${data.url}]` : '';
  return text(out.text ? `"${data.name}":\n\n${out.text}${note}` : `"${data.name}" has no text in it (it may be scanned images). Open it: ${data.url}`);
}

// deno-lint-ignore no-explicit-any
async function addLink(sb: any, space: Space, email: string, args: Record<string, unknown>) {
  const name = str(args.name).slice(0, 255);
  const url = str(args.url);
  const folder = str(args.folder).replace(/[\/\\]+/g, '-').replace(/\s+/g, ' ').slice(0, 100);
  if (!name) return text('Give the link a name.', undefined, true);
  if (!/^https:\/\/[^\s/]+\.[^\s/]+/.test(url) || url.length > 2000) return text('Give a full link, starting with https://', undefined, true);
  const { data, error } = await sb.from('drive_files')
    .insert({ name, url, space: space.id, folder, drive_id: url.slice(0, 500), mime: '', uploaded_by: email })
    .select('id, name, folder, source, mime, url, uploaded_by, uploaded_at');
  if (error) return text(`Couldn't add the link: ${error.message}`, undefined, true);
  const f = fileOut((data ?? [])[0]);
  return text(`Added "${f.name}" (${f.kind}) to ${space.name} Drive${f.folder ? ` in ${f.folder}` : ''}.`, { file: f });
}

// deno-lint-ignore no-explicit-any
async function listCalendar(sb: any, args: Record<string, unknown>) {
  const asked = str(args.from);
  if (asked && !/^\d{4}-\d{2}-\d{2}$/.test(asked)) return text('Give the date as YYYY-MM-DD.', undefined, true);
  const from = asked || new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
  const [ev, calls] = await Promise.all([
    sb.from('events').select('id, title, kind, date, time, duration_min, notes').gte('date', from).order('date').order('time'),
    sb.from('call_requests').select('id, topic, notes, preferred, status, meeting_at, duration_min, meeting_link, reply, created_at')
      .order('created_at', { ascending: false }).limit(200),
  ]);
  if (ev.error || calls.error) return text(`Couldn't load the calendar: ${(ev.error || calls.error).message}`, undefined, true);
  // deno-lint-ignore no-explicit-any
  const events = (ev.data ?? []).map((e: any) => ({
    id: e.id, title: e.title, kind: e.kind, date: e.date, time: e.time ? String(e.time).slice(0, 5) : null,
    duration_min: e.duration_min, notes: e.notes || null,
  }));
  // deno-lint-ignore no-explicit-any
  const callList = (calls.data ?? []).filter((c: any) => String(c.meeting_at || c.created_at).slice(0, 10) >= from).map((c: any) => ({
    id: c.id, topic: c.topic, status: c.status, meeting_at: c.meeting_at, duration_min: c.duration_min,
    meeting_link: c.meeting_link, reply_from_scinth: c.reply || null, your_notes: c.notes || null,
    preferred: c.preferred || null, asked_at: c.created_at,
  }));
  const lines = [
    `Events and deadlines from ${from} (times are as Scinth entered them):`,
    ...(events.length ? events.map((e: typeof events[number]) =>
      `- ${e.date}${e.time ? ` ${e.time}` : ''}${e.duration_min ? ` (${e.duration_min} min)` : ''}: ${e.title}${e.kind === 'deadline' ? ' [deadline]' : ''}${e.notes ? `\n    ${e.notes}` : ''}`) : ['- none']),
    '',
    'Calls (meeting times in UTC):',
    ...(callList.length ? callList.map((c: typeof callList[number]) =>
      `- ${c.topic}: ${c.status}${c.meeting_at ? `, ${String(c.meeting_at).slice(0, 16).replace('T', ' ')} UTC` : ''}${c.duration_min ? ` (${c.duration_min} min)` : ''}${c.meeting_link ? `\n    Link: ${c.meeting_link}` : ''}${c.reply_from_scinth ? `\n    Scinth: ${c.reply_from_scinth}` : ''}`) : ['- none']),
  ];
  return text(lines.join('\n'), { from, events, calls: callList });
}

// deno-lint-ignore no-explicit-any
async function requestCall(sb: any, space: Space, email: string, args: Record<string, unknown>) {
  const row = {
    topic: str(args.topic).slice(0, 200), notes: str(args.notes).slice(0, 2000), preferred: str(args.preferred).slice(0, 500),
    space: space.id, email,
  };
  if (!row.topic) return text('Say what the call is about.', undefined, true);
  const { data, error } = await sb.from('call_requests').insert(row).select('id, topic, status, created_at');
  if (error) {
    const msg = /row-level security/i.test(error.message) ? 'Only clients can ask for a call this way.' : error.message;
    return text(`Couldn't ask for the call: ${msg}`, undefined, true);
  }
  const c = (data ?? [])[0];
  return text(`Asked Scinth for a call about "${c.topic}". They'll schedule it or reply in Teamspace; check list_calendar for the time and link.`, { call: c });
}

// deno-lint-ignore no-explicit-any
async function callTool(sb: any, email: string, name: string, args: Record<string, unknown>) {
  // The one space this token may see (the database shows no other), or none if the connector is off.
  const { data: space, error: spErr } = await sb.from('spaces').select('id, name').maybeSingle();
  if (spErr) return text(`Couldn't reach Teamspace: ${spErr.message}`, undefined, true);
  if (!space) return text(NOT_ON, undefined, true);

  if (name === 'list_todos') {
    let q = sb.from('client_todos').select(COLS).eq('space', space.id);
    if (args.include_done === false) q = q.eq('done', false);
    const { data, error } = await q.order('done').order('sort_order').order('created_at');
    if (error) return text(`Couldn't load the list: ${error.message}`, undefined, true);
    const rows = (data ?? []) as Row[];
    const open = rows.filter((r) => !r.done).length;
    const head = `${space.name}: ${rows.length} item${rows.length === 1 ? '' : 's'}, ${open} not done.`;
    return text(rows.length ? `${head}\n\n${rows.map(line).join('\n')}` : `${head} The list is empty.`,
      { space: space.name, items: rows.map(itemOut) });
  }

  if (name === 'list_files') return listFiles(sb, space, args);
  if (name === 'read_file') return readFile(sb, space, Deno.env.toObject(), args);
  if (name === 'add_link') return addLink(sb, space, email, args);
  if (name === 'list_calendar') return listCalendar(sb, args);
  if (name === 'request_call') return requestCall(sb, space, email, args);

  const id = typeof args.id === 'string' ? args.id.trim() : '';
  if (!id) return text('Give the item id from list_todos.', undefined, true);

  let patch: Record<string, unknown>;
  if (name === 'mark_todo') {
    if (typeof args.done !== 'boolean') return text('Say done: true or done: false.', undefined, true);
    patch = { done: args.done };
  } else if (name === 'set_todo_note') {
    if (typeof args.note !== 'string') return text('Give the note as text.', undefined, true);
    const note = args.note.trim();
    if (note.length > 2000) return text('That note is over 2000 characters. Please shorten it.', undefined, true);
    patch = { client_note: note };
  } else {
    return null;
  }

  const { data, error } = await sb.from('client_todos').update(patch).eq('id', id).eq('space', space.id).select(COLS);
  if (error) return text(error.message, undefined, true);
  const row = (data ?? [])[0] as Row | undefined;
  if (!row) return text('No item with that id on your list. Run list_todos to see the ids.', undefined, true);
  const what = name === 'mark_todo'
    ? `Marked "${row.title}" as ${row.done ? 'done' : 'not done'}.`
    : row.client_note ? `Saved your note on "${row.title}".` : `Cleared your note on "${row.title}".`;
  return text(`${what}\n\n${line(row)}`, { item: itemOut(row) });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });

  const env = Deno.env.toObject();
  const base = (env.SUPABASE_URL || '').replace(/\/$/, '');
  const resource = `${base}/functions/v1/teamspace-mcp`;
  const metadataUrl = `${resource}/.well-known/oauth-protected-resource`;
  const path = new URL(req.url).pathname;

  // Where Claude finds how to sign in (RFC 9728).
  if (path.endsWith('/.well-known/oauth-protected-resource')) {
    return json({
      resource,
      authorization_servers: [`${base}/auth/v1`],
      scopes_supported: ['email'],
      bearer_methods_supported: ['header'],
      resource_name: 'Teamspace to-do list',
      resource_documentation: 'https://workspace.scinth.co/privacy.html',
    });
  }

  const challenge = {
    'WWW-Authenticate': `Bearer resource_metadata="${metadataUrl}", scope="email"`,
  };
  const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (!token) return json({ error: 'Sign in to use this connector.' }, 401, challenge);

  // Only connector (OAuth) tokens: a normal Teamspace sign-in token is not accepted here.
  if (!claims(token).client_id) {
    return json({ error: 'invalid_token', error_description: 'Use the Claude connector sign-in.' }, 401, challenge);
  }
  const sb = createClient(base, env.SUPABASE_ANON_KEY, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: who, error: whoErr } = await sb.auth.getUser(token);
  if (whoErr || !who?.user) {
    return json({ error: 'invalid_token', error_description: 'Your sign-in expired.' }, 401, {
      'WWW-Authenticate': `Bearer error="invalid_token", resource_metadata="${metadataUrl}"`,
    });
  }

  if (req.method === 'GET') return new Response('This server does not stream. Use POST.', { status: 405, headers: { ...CORS, Allow: 'POST, OPTIONS' } });
  if (req.method === 'DELETE') return new Response(null, { status: 405, headers: CORS });
  if (req.method !== 'POST') return json({ error: 'Use POST.' }, 405);

  let msg: { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };
  try {
    msg = await req.json();
  } catch {
    return json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, 400);
  }
  if (Array.isArray(msg) || typeof msg !== 'object' || msg === null || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    return json({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid request' } }, 400);
  }

  // Notifications (no id) need no answer.
  if (msg.id === undefined || msg.id === null) return new Response(null, { status: 202, headers: CORS });

  const ok = (result: unknown) => json({ jsonrpc: '2.0', id: msg.id, result });
  const fail = (code: number, message: string) => json({ jsonrpc: '2.0', id: msg.id, error: { code, message } });
  const params = msg.params ?? {};

  try {
    switch (msg.method) {
      case 'initialize': {
        const asked = String(params.protocolVersion ?? '');
        return ok({
          protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: SERVER,
          instructions: INSTRUCTIONS,
        });
      }
      case 'ping':
        return ok({});
      case 'tools/list':
        return ok({ tools: TOOLS });
      case 'tools/call': {
        const name = String(params.name ?? '');
        const args = (params.arguments && typeof params.arguments === 'object' ? params.arguments : {}) as Record<string, unknown>;
        const result = await callTool(sb, (who.user.email ?? '').toLowerCase(), name, args);
        return result ? ok(result) : fail(-32602, `Unknown tool: ${name}`);
      }
      default:
        return fail(-32601, `Method not found: ${msg.method}`);
    }
  } catch (err) {
    return fail(-32603, err instanceof Error ? err.message : 'Something went wrong.');
  }
});
