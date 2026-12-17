import { CONFIG, isDemo } from './config.js';
import { call, initAuth, getSession, setSession, signOut, signInWithGoogle, setAuthLostHandler, setRole, watchChanges, lastRev } from './api.js';
import { S, loadAll, setSpace, can, allowedViews } from './state.js';
import { DEMO_PEOPLE, resetDemo } from './demo.js';
import { $, $$, esc, avatar, isModalOpen, toast } from './util.js';
import { remindDue } from './reminders.js';
import { claudeOn, openClaudeSteps } from './claude-connect.js';
import home from './views/home.js';
import tasks from './views/tasks.js';
import calendar from './views/calendar.js';
import daily from './views/daily.js';
import history from './views/history.js';
import docs from './views/docs.js';
import sheets from './views/sheets.js';
import team from './views/team.js';
import drive from './views/drive.js';
import calls from './views/calls.js';
import todos from './views/todos.js';

window.TEAMSPACE_LINK_EMBEDS = !!CONFIG.demoSite;   // read by embed.js (also inside the editor bundle)

const views = { home, tasks, todos, calendar, daily, history, docs, sheets, team, drive, calls };
let current = null;

// Only pages this person's role has; anything else goes to their first page.
function parseHash() {
  const allowed = allowedViews();
  const [name = '', ...rest] = location.hash.replace(/^#\/?/, '').split('/');
  if (views[name] && allowed.includes(name)) return { name, params: rest.map(decodeURIComponent) };
  if (location.hash) window.history.replaceState(null, '', `#/${allowed[0]}`);   // (`history` here is the History page)
  return { name: allowed[0], params: [] };
}

export async function render() {
  if (!S.me) return;
  const { name, params } = parseHash();
  const view = views[name];
  if (current?.view !== view) current?.view.leave?.();
  current = { view, name, params };
  S.view++;
  $$('[data-nav]').forEach((a) => {
    a.classList.toggle('active', a.dataset.nav === name);
    a.setAttribute('aria-current', a.dataset.nav === name ? 'page' : 'false');
  });
  $('#sidebar').classList.remove('open');
  $('#page-title').textContent = typeof view.title === 'function' ? view.title() : view.title;
  $('#topbar-slot').innerHTML = '';
  try {
    await view.render($('#view'), params);
  } catch (err) {
    console.error(err);
    $('#view').innerHTML = `<div class="empty"><h2>Something went wrong</h2><p>${esc(err.message)}</p></div>`;
  }
}

function renderChrome() {
  document.title = CONFIG.workspaceName;
  // The logo already says Scinth; the line under it names the app.
  $('#workspace-name').textContent = 'Teamspace';
  const select = $('#space-select');
  select.innerHTML = `<option value="all">All spaces</option>${S.spaces.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('')}`;
  select.value = S.space;
  // The menu shows only this role's pages, in its order.
  const allowed = allowedViews();
  const nav = $('#nav');
  allowed.forEach((v) => { const a = $(`[data-nav="${v}"]`, nav); if (a) nav.append(a); });
  $$('[data-nav]', nav).forEach((a) => { a.hidden = !allowed.includes(a.dataset.nav); });
  $('[data-nav="calls"]', nav).textContent = can.guest() ? 'Request a call' : 'Calls';
  $('[data-nav="todos"]', nav).textContent = can.guest() ? 'To-do list' : 'Client to-dos';
  // Clients with the Claude connector on: how to add it in Claude.
  $('#claude-link').hidden = !claudeOn();
  // Guests only ever see their own client space(s), so the picker would add nothing.
  $('.space-picker').hidden = can.guest() || S.spaces.length < 2;
  const roleLabel = { owner: 'Owner', admin: 'Admin', member: 'Member', guest: 'Guest' }[S.me.role];
  $('#me').innerHTML = `
    ${avatar(S.me, 32)}
    <div class="me-text"><b>${esc(S.me.name)}</b><span>${roleLabel}${isDemo() ? ' · demo' : ''}</span></div>
    <button class="icon-btn small" id="sign-out" title="Sign out" aria-label="Sign out">⎋</button>`;
  $('#sign-out').onclick = async () => { await signOut(); location.reload(); };
}

$('#space-select').addEventListener('change', (e) => { setSpace(e.target.value); render(); });
$('#menu-btn').addEventListener('click', () => $('#sidebar').classList.toggle('open'));
$('#claude-link').addEventListener('click', (e) => { e.preventDefault(); $('#sidebar').classList.remove('open'); openClaudeSteps(); });
window.addEventListener('hashchange', render);

// ---- sign-in

function showLogin(message = '') {
  S.me = null;
  $('#app').hidden = true;
  const box = $('#login');
  box.hidden = false;
  box.innerHTML = `
    <div class="login-card">
      <div class="login-head">
        <img class="logo-img" src="img/scinth-logo-light.png" alt="Scinth" width="102" height="30">
        <h1>Teamspace</h1>
        <p>${esc(CONFIG.workspaceName)}</p>
      </div>
      ${message ? `<p class="login-msg">${esc(message)}</p>` : ''}
      ${isDemo() ? `
        <p>Demo mode: nothing is shared yet. Pick who to be, to see what each role can do.</p>
        <div class="demo-people">
          ${DEMO_PEOPLE.map((p) => `<button class="btn" data-demo="${esc(p.email)}"><b>${esc(p.name)}</b><span>${p.role[0].toUpperCase() + p.role.slice(1)}</span></button>`).join('')}
        </div>
        <button class="link-btn" id="demo-reset">Reset demo data</button>
        <p class="muted small">To go live, follow SETUP.md in the repo.</p>
      ` : `
        <p>Sign in with your work Google account.</p>
        <div id="gsi-button"></div>
      `}
      <p class="muted small"><a href="privacy.html">Privacy Policy</a></p>
    </div>`;
  if (isDemo()) {
    $$('[data-demo]', box).forEach((b) => b.onclick = () => {
      const p = DEMO_PEOPLE.find((x) => x.email === b.dataset.demo);
      setSession({ mode: 'demo', email: p.email, name: p.name });
      start();
    });
    $('#demo-reset').onclick = () => { resetDemo(); toast('Demo data reset'); };
  } else {
    withGoogle(() => {
      window.google.accounts.id.renderButton($('#gsi-button'), { theme: 'outline', size: 'large', shape: 'pill', text: 'signin_with' });
      window.google.accounts.id.prompt();
    });
  }
}

function withGoogle(fn) {
  const ready = () => {
    window.google.accounts.id.initialize({
      client_id: CONFIG.googleClientId,
      auto_select: true,
      callback: async (resp) => {
        try {
          await signInWithGoogle(resp.credential);
          start();
        } catch (err) {
          showLogin(err.message);
        }
      },
    });
    fn();
  };
  if (window.google?.accounts?.id) return ready();
  const s = document.createElement('script');
  s.src = 'https://accounts.google.com/gsi/client';
  s.async = true;
  s.onload = ready;
  s.onerror = () => toast("Couldn't load Google sign-in. Check your internet.", 'error');
  document.head.append(s);
}

setAuthLostHandler(() => showLogin('Your sign-in expired. Please sign in again.'));

async function start() {
  try {
    await initAuth();
  } catch (err) {
    $('#login').hidden = false;
    $('#login').innerHTML = `<div class="login-card"><div class="login-head"><img class="logo-img" src="img/scinth-logo-light.png" alt="Scinth" width="102" height="30"><h1>Teamspace</h1></div><p class="login-msg">${esc(err.message)}</p></div>`;
    return;
  }
  if (!getSession()) return showLogin();
  $('#login').hidden = true;
  $('#app').hidden = false;
  $('#view').innerHTML = '<div class="loading">Loading…</div>';
  try {
    await loadAll();
  } catch (err) {
    if (err.code === 'AUTH') return;
    await signOut();
    return showLogin(err.message);
  }
  setRole(S.me.role);
  renderChrome();
  watch();
  await render();
  remindDue();
}

// ---- keep in sync with teammates

// Reloads everything and redraws, unless the person is in the middle of typing.
async function refresh() {
  if (!S.me) return;
  await loadAll();
  setRole(S.me.role);
  renderChrome();
  const busy = isModalOpen() || current?.view.busy?.() || document.activeElement?.matches('input, textarea, select, [contenteditable]');
  if (!busy) await render();
  remindDue();
}

let polling = false;
let live = false;
async function poll() {
  if (polling || !S.me || document.hidden) return;
  polling = true;
  try {
    if (live) {
      await refresh();   // back on the tab: catch up on anything missed while away
    } else {
      const before = lastRev;
      await call('ping');
      if (lastRev !== before) await refresh();
    }
  } catch { /* offline: try again next time */ }
  polling = false;
}

// Live: the database tells us about teammates' changes. Demo: check every so often.
let watching = false;
function watch() {
  if (watching) return;
  watching = true;
  live = watchChanges(() => { if (!document.hidden) refresh().catch(() => {}); });
  if (!live) setInterval(poll, CONFIG.pollSeconds * 1000);
  setInterval(remindDue, 20000);   // reminders pop up when their time comes, on any page
}
document.addEventListener('visibilitychange', poll);

start();
