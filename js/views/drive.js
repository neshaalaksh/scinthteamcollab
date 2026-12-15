// Drive: the team's and clients' files and links. Uploaded files live in Google Drive, where each
// space has its own folder (and each folder made in a space is a folder inside it); the app
// keeps the list (name, space, folder, who uploaded it). Links (a Google Doc, Sheet, Slides or any
// web page) sit in the same list: Teamspace keeps only the address and never changes what it points to.
//
//   #/drive                  every space you can see, as folders, plus the latest uploads
//   #/drive/<space>          a space's folders and files
//   #/drive/<space>/<folder> one folder's files
//
// Everyone uploads and adds links to spaces they can see; guests (clients) see their client space only.
// The person who added it, the owner and admins can rename, move and delete a file or link.

import { S, act, can, inSpace, person, spaceName, spaceById, defaultSpace, loadAll } from '../state.js';
import { isDemo } from '../config.js';
import { toEmbed, embedHtml } from '../embed.js';
import { $, $$, esc, avatar, timeAgo, fmtSize, fmtStamp, confirmBox, toast, openModal, openLink } from '../util.js';
import { demoFileUrl } from '../demo.js';

let query = '';
let uploading = 0;
let here = { space: '', folder: '' };   // where you are ('' = all spaces)
let rerender = () => {};

const TYPES = [
  [/google-apps\.document/, 'DOC', 'Google Doc', '#1A73E8'], [/google-apps\.spreadsheet/, 'SHEET', 'Google Sheet', '#188038'],
  [/google-apps\.presentation/, 'SLIDE', 'Google Slides', '#E37400'], [/google-apps\.form/, 'FORM', 'Google Form', '#7248B9'],
  [/google-apps\.folder/, 'DIR', 'Google Drive folder', '#5F6368'], [/x-uri/, 'LINK', 'Link', '#0F766E'],
  [/pdf/, 'PDF', 'PDF', '#B91C1C'], [/image\//, 'IMG', 'Image', '#7E22CE'], [/sheet|excel|csv/, 'XLS', 'Spreadsheet', '#15803D'],
  [/presentation|powerpoint/, 'PPT', 'Slides', '#C2410C'], [/word|document|text\//, 'DOC', 'Document', '#1D4ED8'],
  [/zip|compressed/, 'ZIP', 'Archive', '#57534E'], [/video\//, 'VID', 'Video', '#BE185D'], [/audio\//, 'AUD', 'Audio', '#0369A1'],
];
const typeOf = (mime) => TYPES.find(([re]) => re.test(mime || '')) || [null, 'FILE', 'File', '#62636D'];
const fileIcon = (mime) => {
  const [, label, , color] = typeOf(mime);
  return `<span class="file-ico" style="--c:${color}" aria-hidden="true">${label}</span>`;
};
const folderIcon = (color = 'var(--muted)') => `
  <svg class="folder-ico" width="22" height="22" viewBox="0 0 24 24" aria-hidden="true" style="color:${esc(color)}">
    <path fill="currentColor" d="M10 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-8l-2-2z"/>
  </svg>`;

const href = (space, folder) => `#/drive${space ? `/${encodeURIComponent(space)}` : ''}${folder ? `/${encodeURIComponent(folder)}` : ''}`;
const place = (f) => `${spaceName(f.space)}${f.folder ? ` / ${f.folder}` : ''}`;
const byNewest = (a, b) => String(b.uploadedAt).localeCompare(String(a.uploadedAt));

// Spaces shown on the Drive page: the one picked in the sidebar, or all you can see.
const shownSpaces = () => S.spaces.filter((s) => S.space === 'all' || s.id === S.space);
const visibleFiles = () => S.files.filter((f) => can.guest() || inSpace(f));
const filesIn = (space, folder) => S.files.filter((f) => f.space === space && (folder === undefined || f.folder === folder));
const foldersIn = (space) => [...new Set(filesIn(space).map((f) => f.folder).filter(Boolean))].sort((a, b) => a.localeCompare(b));
const sum = (files) => files.reduce((n, f) => n + (f.size || 0), 0);
const items = (n) => `${n} item${n === 1 ? '' : 's'}`;
// Google Docs, Sheets, Slides and Forms open in a viewer inside Teamspace; other links in a new tab.
const viewable = (f) => f.link && !isDemoSite() && toEmbed(f.url);
const isDemoSite = () => typeof window !== 'undefined' && window.TEAMSPACE_LINK_EMBEDS;

export default {
  title: 'Drive',
  busy: () => uploading > 0,
  async render(el, params = []) {
    const spaces = shownSpaces();
    let [space = '', folder = ''] = params;
    // Only one space to show (a client, or a space picked in the sidebar): open it straight away.
    if (!space && spaces.length === 1) space = spaces[0].id;
    if (space && !spaces.some((s) => s.id === space)) {
      el.innerHTML = `<div class="empty">That space isn't available. <a href="${href()}">Back to Drive</a></div>`;
      return;
    }
    here = { space, folder };
    rerender = () => this.render(el, params);
    const target = uploadTarget();

    $('#topbar-slot').innerHTML = `
      <input type="search" class="input" id="drive-q" placeholder="Search files…" aria-label="Search files" value="${esc(query)}">
      <span class="grow"></span>
      ${space && !folder && can.upload(space) ? '<button class="btn" id="new-folder">+ Folder</button>' : ''}
      ${!space && uploadSpaces().length > 1 ? `<label class="small muted upload-to">Upload to <select class="input" id="drive-space" aria-label="Upload to space">${uploadSpaces().map((s) => `<option value="${esc(s.id)}" ${s.id === target.space ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></label>` : ''}
      ${target.space ? '<button class="btn" id="add-link" title="Add a link to a Google Doc, Sheet or any web page">+ Link</button>' : ''}
      ${target.space ? '<label class="btn primary file-btn">↑ Upload<input type="file" id="drive-file" multiple hidden></label>' : ''}`;

    el.innerHTML = `
      <div class="drive-page" id="drive-drop">
        <nav class="crumbs" id="drive-crumbs" aria-label="Folder path"></nav>
        <div id="drive-banner"></div>
        <div id="drive-body"></div>
        ${target.space ? `<p class="small muted drop-hint" id="drive-hint"></p>` : ''}
      </div>`;
    draw();

    $('#drive-q').oninput = (e) => { query = e.target.value; draw(); };
    if ($('#drive-space')) $('#drive-space').onchange = () => drawHint();
    if ($('#new-folder')) $('#new-folder').onclick = newFolder;
    if ($('#add-link')) $('#add-link').onclick = () => addLink(uploadTarget());
    const input = $('#drive-file');
    if (input) input.onchange = () => { upload([...input.files], uploadTarget()); input.value = ''; };

    // Drop files anywhere on the page to upload them here, or onto a folder to upload into it.
    const drop = $('#drive-drop');
    if (target.space) {
      drop.ondragover = (e) => { if ([...e.dataTransfer.types].includes('Files')) { e.preventDefault(); drop.classList.add('drop'); } };
      drop.ondragleave = (e) => { if (!drop.contains(e.relatedTarget)) drop.classList.remove('drop'); };
      drop.ondrop = (e) => {
        e.preventDefault();
        drop.classList.remove('drop');
        const card = e.target.closest('[data-drop-space]');
        const to = card ? { space: card.dataset.dropSpace, folder: card.dataset.dropFolder || '' } : uploadTarget();
        upload([...e.dataTransfer.files], to);
      };
    }
  },
};

// Spaces this person can upload to (guests: their client spaces; members: Scinth and their clients).
const uploadSpaces = () => shownSpaces().filter((s) => can.upload(s.id));

// Where an upload goes: the space and folder you are in, or the space picked next to Upload.
function uploadTarget() {
  if (here.space) return can.upload(here.space) ? { ...here } : { space: '', folder: '' };
  const spaces = uploadSpaces();
  const picked = $('#drive-space')?.value;
  const space = spaces.some((s) => s.id === picked) ? picked
    : spaces.some((s) => s.id === defaultSpace()) ? defaultSpace() : spaces[0]?.id || '';
  return { space, folder: '' };
}

function drawHint() {
  const hint = $('#drive-hint');
  if (!hint) return;
  const t = uploadTarget();
  hint.innerHTML = `Drag files here to upload them to <b>${esc(place(t))}</b>${isDemo() ? ' (demo mode keeps them in this browser only)' : ' in Google Drive'}, or use <b>+ Link</b> to add a Google Doc, Sheet or any web link.`;
}

function draw() {
  const body = $('#drive-body');
  if (!body) return;
  drawCrumbs();
  drawBanner();
  drawHint();
  const busy = uploading ? `<div class="card upload-busy small">Uploading ${uploading} file${uploading === 1 ? '' : 's'}…</div>` : '';
  const q = query.trim().toLowerCase();

  // Searching: every match in what you are looking at, with where each one is.
  if (q) {
    const scope = here.space ? filesIn(here.space, here.folder || undefined) : visibleFiles();
    const hits = scope.filter((f) => f.name.toLowerCase().includes(q) || f.folder.toLowerCase().includes(q)).sort(byNewest);
    body.innerHTML = busy + (hits.length ? fileTable(hits, { where: true }) : '<div class="empty">No files match your search.</div>');
    return wire(body);
  }

  if (!here.space) {
    // All spaces: one folder per space, then the latest uploads so new files are easy to find.
    const spaces = shownSpaces();
    const recent = visibleFiles().sort(byNewest).slice(0, 10);
    body.innerHTML = `${busy}
      <h2 class="section-title">Spaces</h2>
      <div class="folder-grid">${spaces.map((s) => folderCard({ space: s.id, name: s.name, color: s.color, files: filesIn(s.id) })).join('')}</div>
      <h2 class="section-title">Latest added</h2>
      ${recent.length ? fileTable(recent, { where: true }) : '<div class="empty">Nothing here yet. Upload with <b>↑ Upload</b> or add a link with <b>+ Link</b>.</div>'}`;
    return wire(body);
  }

  const sp = spaceById(here.space);
  if (!here.folder) {
    const folders = foldersIn(here.space);
    const loose = filesIn(here.space, '').sort(byNewest);
    body.innerHTML = `${busy}
      ${folders.length ? `<h2 class="section-title">Folders</h2><div class="folder-grid">${folders.map((name) => folderCard({ space: here.space, folder: name, name, color: sp?.color, files: filesIn(here.space, name) })).join('')}</div>` : ''}
      ${folders.length && loose.length ? '<h2 class="section-title">Files</h2>' : ''}
      ${loose.length ? fileTable(loose) : folders.length ? '' : `<div class="empty">Nothing in ${esc(sp?.name || 'this space')} yet.${can.upload(here.space) ? ' Upload with <b>↑ Upload</b>, add a Google Doc, Sheet or other link with <b>+ Link</b>, or make a <b>+ Folder</b> first.' : ''}</div>`}`;
    return wire(body);
  }

  const files = filesIn(here.space, here.folder).sort(byNewest);
  body.innerHTML = busy + (files.length ? fileTable(files)
    : `<div class="empty">This folder is empty.${can.upload(here.space) ? ' Upload files into it with <b>↑ Upload</b>, or add a link with <b>+ Link</b>. A folder is kept once something is in it.' : ''}</div>`);
  wire(body);
}

function drawCrumbs() {
  const box = $('#drive-crumbs');
  if (!box) return;
  const parts = [];
  if (shownSpaces().length > 1) parts.push([href(), 'Drive']);
  if (here.space) parts.push([href(here.space), spaceName(here.space)]);
  if (here.folder) parts.push([href(here.space, here.folder), here.folder]);
  box.innerHTML = parts.map(([link, label], i) => (i === parts.length - 1
    ? `<b aria-current="page">${esc(label)}</b>` : `<a href="${link}">${esc(label)}</a><span class="muted" aria-hidden="true">›</span>`)).join('');
  box.hidden = !here.space;
}

// Owner and admins: files uploaded before each space had its own Google Drive folder.
function drawBanner() {
  const box = $('#drive-banner');
  if (!box) return;
  const loose = can.admin() && !isDemo() ? S.files.filter((f) => !f.sorted).length : 0;
  box.innerHTML = loose ? `<div class="card row drive-banner small">
      <span class="grow">${loose} file${loose === 1 ? ' is' : 's are'} still loose in the main Google Drive folder (uploaded before each space had its own folder).</span>
      <button class="btn small" id="drive-sort">Sort into folders</button></div>` : '';
  if (loose) $('#drive-sort').onclick = organize;
}

function folderCard({ space, folder = '', name, color, files }) {
  const last = files.slice().sort(byNewest)[0];
  return `<a class="folder-card" href="${href(space, folder)}" data-drop-space="${esc(space)}" data-drop-folder="${esc(folder)}">
    ${folderIcon(color)}
    <span class="folder-text"><b class="trunc">${esc(name)}</b>
      <span class="small muted trunc">${files.length ? `${items(files.length)}${sum(files) ? ` · ${esc(fmtSize(sum(files)))}` : ''}${last ? ` · ${esc(timeAgo(last.uploadedAt))}` : ''}` : 'Empty'}</span></span>
  </a>`;
}

function fileTable(files, { where = false } = {}) {
  return `<section class="card flush"><div class="table-wrap"><table class="table drive-table">
    <thead><tr><th>Name</th>${where ? '<th>Location</th>' : ''}<th>Added by</th><th>Added</th><th class="num">Size</th><th></th></tr></thead>
    <tbody>${files.map((f) => {
      const who = person(f.uploadedBy);
      return `<tr>
        <td><a class="file-name" href="${isDemo() && !f.link ? '#' : esc(f.url)}" data-open="${esc(f.id)}" target="_blank" rel="noopener">${fileIcon(f.mime)}<span class="trunc">${esc(f.name)}</span></a></td>
        ${where ? `<td><a class="muted" href="${href(f.space, f.folder)}">${esc(place(f))}</a></td>` : ''}
        <td>${who ? `<span class="row nowrap">${avatar(who, 20)} ${esc(who.email === S.me.email ? 'You' : who.name)}</span>` : ''}</td>
        <td class="muted nowrap" title="${esc(fmtStamp(f.uploadedAt))}">${esc(timeAgo(f.uploadedAt))}</td>
        <td class="muted num">${f.link ? 'Link' : esc(fmtSize(f.size))}</td>
        <td><button class="icon-btn small" data-info="${esc(f.id)}" aria-label="Details for ${esc(f.name)}" title="Details${can.editFile(f) ? ', rename, move' : ''}">⋮</button></td>
      </tr>`;
    }).join('')}</tbody></table></div></section>`;
}

function wire(box) {
  $$('[data-info]', box).forEach((b) => b.onclick = () => details(S.files.find((x) => x.id === b.dataset.info)));
  // Google Docs and Sheets links open in the viewer, demo uploads in the demo preview; the rest
  // follow their link into a new tab.
  $$('[data-open]', box).forEach((a) => a.onclick = (e) => {
    const f = S.files.find((x) => x.id === a.dataset.open);
    if (!f || e.metaKey || e.ctrlKey || e.shiftKey) return;
    if (viewable(f)) { e.preventDefault(); viewLink(f); } else if (isDemo() && !f.link) { e.preventDefault(); preview(f); }
  });
}

// ---- details: everything about a file, and renaming, moving and deleting it

function details(f) {
  if (!f) return;
  const edit = can.editFile(f);
  const who = person(f.uploadedBy);
  const changer = f.updatedAt ? person(f.updatedBy) : null;
  const [, , kind] = typeOf(f.mime);
  const spaces = S.spaces.filter((s) => can.upload(s.id) || s.id === f.space);
  const added = f.link ? 'Added' : 'Uploaded';
  const box = openModal(`
    <form class="stack file-details">
      <div class="modal-head"><h2 class="row">${fileIcon(f.mime)}<span class="trunc">${esc(f.name)}</span></h2><button type="button" class="icon-btn" data-close aria-label="Close">✕</button></div>
      ${edit ? `<label>Name<input class="input" name="name" required maxlength="255" value="${esc(f.name)}"></label>` : ''}
      <dl class="facts">
        <dt>Type</dt><dd>${esc(kind)}${f.mime ? ` <span class="muted small">(${esc(f.mime)})</span>` : ''}</dd>
        ${f.link ? `<dt>Link</dt><dd><a class="trunc" href="${esc(f.url)}" target="_blank" rel="noopener">${esc(f.url)}</a></dd>`
          : `<dt>Size</dt><dd>${esc(fmtSize(f.size) || '–')}</dd>`}
        <dt>Location</dt><dd>${esc(place(f))}</dd>
        <dt>${added} by</dt><dd>${who ? `<span class="row nowrap">${avatar(who, 20)} ${esc(who.name)} <span class="muted small trunc">${esc(who.email)}</span></span>` : '–'}</dd>
        <dt>${added}</dt><dd>${esc(fmtStamp(f.uploadedAt))}</dd>
        ${changer ? `<dt>Last changed</dt><dd>${esc(fmtStamp(f.updatedAt))} by ${esc(changer.name)}</dd>` : ''}
      </dl>
      ${edit ? `
        <fieldset class="stack move-box">
          <legend>Move</legend>
          <div class="row wrap">
            <label class="grow">Space<select class="input" name="space">${spaces.map((s) => `<option value="${esc(s.id)}" ${s.id === f.space ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></label>
            <label class="grow">Folder<input class="input" name="folder" maxlength="100" list="folder-names" value="${esc(f.folder)}" placeholder="none, straight in the space"></label>
            <datalist id="folder-names"></datalist>
          </div>
        </fieldset>` : ''}
      <div class="row wrap">
        ${can.removeFile(f) ? `<button type="button" class="btn danger" data-delete>${f.link ? 'Remove' : 'Delete'}</button>` : ''}
        <span class="grow"></span>
        <button type="button" class="btn" data-open>${f.link ? (viewable(f) ? 'View' : 'Open link') : isDemo() ? 'Preview' : 'Open in Google Drive'}</button>
        ${edit ? '<button class="btn primary">Save</button>' : ''}
      </div>
    </form>`);
  const form = $('form', box);
  const els = form.elements;
  $('[data-open]', box).onclick = () => (viewable(f) ? viewLink(f) : f.link ? openLink(f.url) : isDemo() ? preview(f) : openLink(f.url));

  if (edit) {
    const fillFolders = () => { $('#folder-names', box).innerHTML = foldersIn(els.space.value).map((n) => `<option value="${esc(n)}">`).join(''); };
    els.space.onchange = fillFolders;
    fillFolders();
    // Select the name without its extension, ready to type over.
    const dot = f.name.lastIndexOf('.');
    setTimeout(() => els.name.setSelectionRange(0, dot > 0 ? dot : f.name.length), 0);
    form.onsubmit = async (e) => {
      e.preventDefault();
      const fields = {};
      const name = els.name.value.trim();
      const folder = els.folder.value.replace(/[/\\]+/g, '-').replace(/\s+/g, ' ').trim();
      if (!name) return toast(f.link ? 'A link needs a name.' : 'A file needs a name.', 'error');
      if (name !== f.name) fields.name = name;
      if (els.space.value !== f.space) fields.space = els.space.value;
      if (folder !== f.folder) fields.folder = folder;
      if (!Object.keys(fields).length) return box.close();
      const btn = $('button.primary', form);
      btn.disabled = true;
      btn.textContent = 'Saving…';
      const saved = await act('drive.update', { id: f.id, link: f.link, fields });
      btn.disabled = false;
      btn.textContent = 'Save';
      if (!saved) return;
      S.files = S.files.map((x) => (x.id === saved.id ? saved : x));
      box.close();
      toast(fields.space || fields.folder !== undefined ? `Moved to ${place(saved)}` : 'Renamed');
      rerender();
    };
  }

  const del = $('[data-delete]', box);
  if (del) del.onclick = async () => {
    const ask = f.link ? `Remove the link "${f.name}" from Teamspace? Whatever it points to is not touched.`
      : `Delete "${f.name}"? It is removed from Google Drive too.`;
    if (!(await confirmBox(ask, f.link ? { ok: 'Remove' } : undefined))) return;
    if (await act('drive.delete', { id: f.id, link: f.link })) {
      S.files = S.files.filter((x) => x.id !== f.id);
      box.close();
      toast(f.link ? 'Link removed' : 'File deleted');
      draw();
    }
  };
}

// ---- links: a Google Doc, Sheet or any web page, listed with the files

// A name to start from, so pasting a link is often all it takes.
function guessName(url) {
  try {
    const u = new URL(url);
    const [, , kind] = typeOf(linkMime(url));
    return kind !== 'Link' ? kind : u.hostname.replace(/^www\./, '');
  } catch { return ''; }
}

// Same rules as private.link_mime in the database (the database has the final say).
function linkMime(url) {
  const m = String(url).match(/^https:\/\/docs\.google\.com\/(document|spreadsheets|presentation|forms)\//);
  if (m) return `application/vnd.google-apps.${{ document: 'document', spreadsheets: 'spreadsheet', presentation: 'presentation', forms: 'form' }[m[1]]}`;
  if (/^https:\/\/drive\.google\.com\/drive\/(u\/\d+\/)?folders\//.test(url)) return 'application/vnd.google-apps.folder';
  return 'text/x-uri';
}

function addLink(to) {
  const spaces = uploadSpaces();
  if (!to.space || !spaces.length) return toast('You cannot add links to that space.', 'error');
  const box = openModal(`
    <form class="stack">
      <div class="modal-head"><h2>Add a link</h2><button type="button" class="icon-btn" data-close aria-label="Close">✕</button></div>
      <label>Link<input class="input" name="url" type="url" required maxlength="2000" placeholder="https://docs.google.com/document/d/…" autofocus></label>
      <label>Name<input class="input" name="name" required maxlength="255" placeholder="e.g. Brand brief"></label>
      <div class="row wrap">
        <label class="grow">Space<select class="input" name="space">${spaces.map((s) => `<option value="${esc(s.id)}" ${s.id === to.space ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></label>
        <label class="grow">Folder<input class="input" name="folder" maxlength="100" list="link-folders" value="${esc(to.folder)}" placeholder="none, straight in the space"></label>
        <datalist id="link-folders"></datalist>
      </div>
      <p class="small muted">Google Docs, Sheets and Slides open right here in Teamspace. Teamspace only keeps the link: make sure the file is shared with the people in this space (in Google, <b>Share</b>), or they will see "Request access".</p>
      <div class="row end"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Add link</button></div>
    </form>`);
  const form = $('form', box);
  const els = form.elements;
  if (spaces.length < 2) els.space.closest('label').hidden = true;
  const fillFolders = () => { $('#link-folders', box).innerHTML = foldersIn(els.space.value).map((n) => `<option value="${esc(n)}">`).join(''); };
  els.space.onchange = fillFolders;
  fillFolders();
  let named = false;
  els.name.oninput = () => { named = !!els.name.value.trim(); };
  els.url.oninput = () => { if (!named) els.name.value = guessName(els.url.value.trim()); };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const url = els.url.value.trim();
    if (!/^https:\/\/[^\s/]+\.[^\s/]+/.test(url)) return toast('Paste a full link, starting with https://', 'error');
    const btn = $('button.primary', form);
    btn.disabled = true;
    const folder = els.folder.value.replace(/[/\\]+/g, '-').replace(/\s+/g, ' ').trim();
    const saved = await act('drive.link', { url, name: els.name.value.trim() || guessName(url), space: els.space.value, folder });
    btn.disabled = false;
    if (!saved) return;
    S.files = [saved, ...S.files.filter((x) => x.id !== saved.id)];
    box.close();
    toast(`Added to ${place(saved)}`);
    draw();
  };
}

// Google Docs, Sheets, Slides and Forms in a viewer. Editing inside it needs the viewer to be
// signed in to Google with access to the file; "Open" always works in a new tab.
function viewLink(f) {
  const info = toEmbed(f.url);
  if (!info) return openLink(f.url);
  const box = openModal(`
    <div class="modal-head"><h2 class="row">${fileIcon(f.mime)}<span class="trunc">${esc(f.name)}</span></h2>
      <span class="grow"></span>
      <button type="button" class="btn small" data-info>Details</button>
      <button type="button" class="icon-btn" data-close aria-label="Close">✕</button></div>
    <div class="sheet-frame">${embedHtml(info, 'fill')}</div>
    <p class="small muted">Asked to sign in or request access? The file's owner shares it in Google (<b>Share</b>), or open it with the link above.</p>`, { wide: true });
  $('[data-info]', box).onclick = () => { box.close(); details(f); };
}

// ---- folders, uploads and sorting

function newFolder() {
  const box = openModal(`
    <form class="stack">
      <div class="modal-head"><h2>New folder in ${esc(spaceName(here.space))}</h2><button type="button" class="icon-btn" data-close aria-label="Close">✕</button></div>
      <label>Name<input class="input" name="name" required maxlength="100" placeholder="e.g. Contracts"></label>
      <p class="small muted">Upload files into it next. It shows up in Google Drive with the first file.</p>
      <div class="row end"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Create</button></div>
    </form>`);
  $('form', box).onsubmit = (e) => {
    e.preventDefault();
    const name = e.target.elements.name.value.replace(/[/\\]+/g, '-').replace(/\s+/g, ' ').trim();
    if (!name) return;
    box.close();
    location.hash = href(here.space, name);
  };
}

async function upload(list, to) {
  if (!list.length) return;
  if (!to.space || !can.upload(to.space)) return toast('You cannot upload to that space.', 'error');
  uploading += list.length;
  draw();
  let ok = 0;
  for (const file of list) {
    const saved = await act('drive.upload', { file, space: to.space, folder: to.folder });
    uploading--;
    if (saved) { S.files = [saved, ...S.files.filter((x) => x.id !== saved.id)]; ok++; }
    draw();
  }
  if (ok) toast(`${ok === 1 ? 'Uploaded' : `Uploaded ${ok} files`} to ${place(to)}`);
}

async function organize() {
  const btn = $('#drive-sort');
  btn.disabled = true;
  btn.textContent = 'Sorting…';
  let sorted = 0;
  let failed = 0;
  for (;;) {
    const res = await act('drive.organize');
    if (!res) break;
    sorted += res.sorted;
    failed = res.failed.length;
    if (!res.sorted || !res.left) break;
  }
  if (sorted) toast(`Sorted ${sorted} file${sorted === 1 ? '' : 's'} into space folders`);
  if (failed) toast(`${failed} file${failed === 1 ? '' : 's'} couldn't be moved (missing from Google Drive?).`, 'error');
  await loadAll().catch(() => {});
  draw();
}

// Demo mode: files stay in this browser, so show them here instead of opening Google Drive.
async function preview(f) {
  if (!f) return;
  const url = await demoFileUrl(f.url);
  const body = !url ? `<p class="muted">${f.url.startsWith('demo-file:sample-') ? 'This is a sample file: in the demo, only files you upload have contents.' : 'This file is no longer in this browser (demo data was reset).'} On the real site, clicking a file opens it in Google Drive.</p>`
    : /^image\//.test(f.mime) ? `<img class="file-preview" src="${url}" alt="${esc(f.name)}">`
      : /^text\/|json|csv/.test(f.mime) ? `<pre class="file-preview">${esc(await (await fetch(url)).text())}</pre>`
        : '<p class="muted">Demo mode keeps files in this browser. On the real site this opens the file in Google Drive.</p>';
  openModal(`<div class="modal-head"><h2>${esc(f.name)}</h2><button class="icon-btn" data-close aria-label="Close">✕</button></div>${body}
    <p class="small muted">${esc(fmtSize(f.size))} · uploaded ${esc(timeAgo(f.uploadedAt))} by ${esc(person(f.uploadedBy)?.name || '')}</p>`, { wide: true });
}

