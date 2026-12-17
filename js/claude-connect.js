// Clients the owner switched the Claude connector on for get a "Connect with Claude" button in the
// sidebar. It opens the steps to add Teamspace in Claude. One address for every client:
// signing in decides whose space Claude sees.

import { CONFIG } from './config.js';
import { S, can } from './state.js';
import { $, esc, openModal, toast } from './util.js';

export const claudeOn = () => can.guest() && !!S.me?.connectorSpace && !!CONFIG.supabaseUrl;

export function openClaudeSteps() {
  const url = `${CONFIG.supabaseUrl.replace(/\/$/, '')}/functions/v1/teamspace-mcp`;
  const box = openModal(`
    <div class="stack claude-steps-box">
      <div class="modal-head"><h2>Connect with Claude</h2><button type="button" class="icon-btn" data-close aria-label="Close">✕</button></div>
      <p class="muted">See and tick your to-do list, read your Drive files, check your calendar and ask for a call, all by chatting with Claude.</p>
      <ol class="claude-steps">
        <li>In Claude (claude.ai or the Claude app), open <b>Settings → Connectors</b> and click <b>Add custom connector</b>.</li>
        <li>Name it <b>Teamspace</b> and paste this address:
          <div class="row claude-url"><input class="input" readonly value="${esc(url)}" aria-label="Connector address"><button type="button" class="btn small" data-copy>Copy</button></div></li>
        <li>Click <b>Connect</b>, sign in with this Google account (${esc(S.me.email)}), and click <b>Allow</b>.</li>
      </ol>
      <p class="small muted">Then ask Claude things like "What's left on my Scinth to-do list?" Claude only sees your own space, and you can disconnect any time in Claude's settings. <a href="privacy.html" target="_blank" rel="noopener">Privacy</a></p>
    </div>`);
  $('[data-copy]', box).onclick = async () => {
    const input = $('.claude-url input', box);
    try { await navigator.clipboard.writeText(input.value); } catch { input.select(); document.execCommand('copy'); }
    toast('Copied. Paste it in Claude.');
  };
}
