// The page Claude sends a client to when they add the Teamspace connector (connect.html).
// The person signs in with Google (the same sign-in as Teamspace), sees what Claude will be able
// to do, and allows or denies it. Supabase Auth then hands Claude a token for this person only.
// What that token can reach is decided by the database (migration …01_claude_connector), not here.

import { CONFIG } from './config.js';
import { esc } from './util.js';

const box = document.getElementById('connect');
const authId = new URLSearchParams(location.search).get('authorization_id');
const show = (html) => { box.innerHTML = html; };
const problem = (msg) => show(`<p class="login-msg">${esc(msg)}</p>`);

let sb;

async function load() {
  if (!authId) return problem('This page opens from Claude when you add the Teamspace connector. Start from Claude.');
  if (!CONFIG.supabaseUrl || !CONFIG.supabaseKey) return problem('Teamspace is not set up yet.');
  await new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'vendor/supabase.min.js';
    s.onload = resolve;
    s.onerror = () => reject(new Error("Couldn't load the page. Check your internet and refresh."));
    document.head.append(s);
  });
  // Same storage key as the app, so someone already signed in to Teamspace doesn't sign in again.
  sb = window.supabase.createClient(CONFIG.supabaseUrl, CONFIG.supabaseKey, {
    auth: { persistSession: true, autoRefreshToken: true, storageKey: 'teamspace.auth' },
  });
  const { data } = await sb.auth.getSession();
  if (data.session) return ask();
  signIn();
}

function signIn(message = '') {
  show(`
    ${message ? `<p class="login-msg">${esc(message)}</p>` : ''}
    <p>Claude wants to connect to your Teamspace. Sign in with the Google account you use for Teamspace.</p>
    <div id="gsi-button" style="display:flex;justify-content:center;margin-top:12px"></div>`);
  const ready = () => {
    window.google.accounts.id.initialize({
      client_id: CONFIG.googleClientId,
      callback: async (resp) => {
        const { error } = await sb.auth.signInWithIdToken({ provider: 'google', token: resp.credential });
        if (error) return signIn(`Sign-in didn't work: ${error.message}`);
        ask();
      },
    });
    window.google.accounts.id.renderButton(document.getElementById('gsi-button'), { theme: 'outline', size: 'large', shape: 'pill', text: 'signin_with' });
  };
  if (window.google?.accounts?.id) return ready();
  const s = document.createElement('script');
  s.src = 'https://accounts.google.com/gsi/client';
  s.async = true;
  s.onload = ready;
  s.onerror = () => problem("Couldn't load Google sign-in. Check your internet and refresh.");
  document.head.append(s);
}

async function ask() {
  const { data: user } = await sb.auth.getUser();
  const email = user?.user?.email || '';

  const { data: details, error } = await sb.auth.oauth.getAuthorizationDetails(authId);
  if (error) return problem(`This request has expired or was already used. Go back to Claude and connect again. (${error.message})`);
  // Already approved earlier: Supabase sends us straight back.
  if (details?.redirect_url && !details?.client) return location.assign(details.redirect_url);

  const { data: status } = await sb.rpc('connector_status');
  const app = details?.client?.client_name || 'Claude';
  if (!status?.space) {
    show(`
      <p class="login-msg">The Claude connector isn't turned on for ${esc(email || 'your account')} yet.</p>
      <p>Ask the Scinth team to turn it on for you, then connect again from ${esc(app)}.</p>
      <div class="connect-actions" style="margin-top:12px">
        <button class="btn" id="deny">Go back</button>
        <button class="btn" id="switch">Use another account</button>
      </div>`);
    document.getElementById('deny').onclick = deny;
    document.getElementById('switch').onclick = switchAccount;
    return;
  }

  show(`
    <p><b>${esc(app)}</b> wants to connect to your Teamspace space, <b>${esc(status.spaceName)}</b>.</p>
    <p style="margin-top:10px">It will be able to:</p>
    <ul class="connect-list">
      <li>see your to-do list, tick items done or not done, and add your own note on an item</li>
      <li>see the names and links of the files in your Drive, and add a link there</li>
      <li>see your calendar and your calls, and ask Scinth for a call</li>
    </ul>
    <p style="margin-top:10px" class="small muted">It can't open what is inside your files, upload, rename or remove anything, change to-do items Scinth set, or see anything outside your space. You can disconnect any time in Claude's settings.</p>
    <p style="margin-top:10px" class="small muted">Signed in as ${esc(email)}. <a href="#" id="switch">Not you?</a></p>
    <div class="connect-actions" style="margin-top:16px">
      <button class="btn" id="deny">Deny</button>
      <button class="btn primary" id="allow">Allow</button>
    </div>`);
  document.getElementById('allow').onclick = allow;
  document.getElementById('deny').onclick = deny;
  document.getElementById('switch').onclick = (e) => { e.preventDefault(); switchAccount(); };
}

async function allow() {
  const { data, error } = await sb.auth.oauth.approveAuthorization(authId);
  if (error) return problem(`Couldn't connect: ${error.message}`);
  location.assign(data.redirect_url);
}

async function deny() {
  const { data, error } = await sb.auth.oauth.denyAuthorization(authId);
  if (error) return problem(`Couldn't send your answer: ${error.message}`);
  location.assign(data.redirect_url);
}

async function switchAccount() {
  window.google?.accounts?.id?.disableAutoSelect();
  await sb.auth.signOut().catch(() => {});
  signIn();
}

load().catch((err) => problem(err.message));
