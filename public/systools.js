// System page: tabs, Database tools, SSL certificate manager.
'use strict';
let _sslPoll = null, _dbPending = null;
const xh = { 'X-Requested-With': 'BattStat' };

function sysTab(t) {
  _sys.tab = t;
  if (_sysTimer) { clearInterval(_sysTimer); _sysTimer = null; }
  if (_sslPoll) { clearInterval(_sslPoll); _sslPoll = null; }
  for (const k of ['overview', 'database', 'ssl']) {
    const b = document.getElementById('sys-tab-' + k);
    if (b) b.classList.toggle('primary', k === t);
  }
  document.getElementById('sys-body').style.display = t === 'overview' ? 'grid' : 'none';
  document.getElementById('sys-db').style.display  = t === 'database' ? 'block' : 'none';
  document.getElementById('sys-ssl').style.display = t === 'ssl' ? 'block' : 'none';
  if (t === 'overview') { loadSystem(); _sysTimer = setInterval(() => loadSystem(true), 10000); }
  if (t === 'database') loadDbTools();
  if (t === 'ssl') loadSsl();
}

const card = (title, body, sub) => `<div class="settings-card" style="margin-bottom:16px"><div class="settings-card-title">${esc(title)}</div>${sub ? `<div style="font-size:12px;color:var(--text3);margin:-4px 0 10px">${sub}</div>` : ''}${body}</div>`;
const note = (t, c) => `<div style="font-size:12px;color:${c || 'var(--text2)'};margin-top:8px">${t}</div>`;

// ── Database ────────────────────────────────────────────────────────────────
async function loadDbTools() {
  const el = document.getElementById('sys-db');
  try {
    const s = await apiFetch('/system/db');
    const rows = s.backups.map(b => `<tr>
      <td class="mono">${esc(b.name)}</td><td>${pillHtml(b.kind === 'manual' ? 'gray' : b.kind === 'auto' ? 'green' : 'yellow', esc(b.kind))}</td>
      <td>${fmtBytes(b.size)}</td><td>${fmtTs(b.created)}</td>
      <td style="white-space:nowrap"><a class="sm" href="/api/system/db/backup/${encodeURIComponent(b.name)}" download><button class="sm">Download</button></a>
        <button class="sm" onclick="dbRestore('${esc(b.name)}')">Restore</button>
        <button class="sm danger" onclick="dbDelBackup('${esc(b.name)}')">Delete</button></td></tr>`).join('');
    el.innerHTML =
      card('Database', sysRow('Size', fmtBytes(s.size) + (s.wal_size ? ` + ${fmtBytes(s.wal_size)} journal` : ''))
        + sysRow('Reclaimable space', fmtBytes(s.free_bytes)) + sysRow('Disk free', fmtBytes(s.disk_free))
        + sysRow('Automatic backups', s.auto_backup ? `Daily, keeping the last ${s.keep}` : 'Disabled')
        + note('Backups contain no login sessions. Stored passwords and SNMP/LDAP/SMTP credentials are encrypted with the key file <span class="mono">data/.secret.key</span>, which is <b>not</b> in the backup. Keep a safe copy of that file or restored credentials cannot be read.'))
      + card('Backups',
          `<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px"><button class="primary" onclick="dbBackup(this)">Create backup now</button>
           <label class="sm" style="display:inline-block"><button class="sm" onclick="this.nextElementSibling.click()">Upload a backup…</button><input type="file" accept=".db" style="display:none" onchange="dbUpload(this)"></label></div>`
          + (rows ? `<div style="overflow-x:auto"><table class="data-table"><thead><tr><th>File</th><th>Type</th><th>Size</th><th>Created</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>` : '<div style="font-size:12px;color:var(--text3)">No backups yet.</div>')
          + note('Restore replaces ALL current data with the backup. A safety copy of the current database is made first, the service restarts (about 10 seconds) and everyone is signed out.'))
      + card('Maintenance',
          `<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
             <button onclick="dbCompact(this)">Compact database</button>
             <label style="font-size:12px;color:var(--text2)">Also delete poll history older than
               <input id="db-prune" type="number" min="0" max="3650" placeholder="days (optional)" style="width:130px"></label>
             <button onclick="dbCheck(this)">Check integrity</button></div>
           <div id="db-msg" style="margin-top:10px;font-size:12px"></div>`
          + note('Compacting reclaims unused space and defragments the file. Runs while the app is online; takes a few seconds.'));
  } catch (e) { el.innerHTML = card('Database', `<div style="color:var(--red)">${esc(e.message)}</div>`); }
}
const dbMsg = (t, bad) => { const m = document.getElementById('db-msg'); if (m) { m.style.color = bad ? 'var(--red)' : 'var(--green)'; m.textContent = t; } };
async function busyBtn(btn, label, fn) {
  const old = btn.textContent; btn.disabled = true; btn.textContent = label;
  try { return await fn(); } finally { btn.disabled = false; btn.textContent = old; }
}
async function dbBackup(btn) {
  try { const r = await busyBtn(btn, 'Working…', () => apiFetch('/system/db/backup', { method: 'POST', body: {} })); toast('Backup created: ' + r.name, 'success'); loadDbTools(); }
  catch (e) { toast(e.message, 'error'); }
}
async function dbDelBackup(n) {
  if (!confirm('Delete ' + n + '?')) return;
  try { await apiFetch('/system/db/backup/' + encodeURIComponent(n), { method: 'DELETE' }); loadDbTools(); } catch (e) { toast(e.message, 'error'); }
}
async function dbUpload(inp) {
  const f = inp.files[0]; inp.value = '';
  if (!f) return;
  try {
    toast('Uploading ' + f.name + '…');
    const res = await fetch(API + '/system/db/upload', { method: 'POST', headers: { ...xh, 'Content-Type': 'application/octet-stream' }, body: f });
    const j = await res.json();
    if (!j.ok) throw new Error(j.error);
    toast(`Backup uploaded and verified (${j.data.devices} devices, ${j.data.sites} sites). Click Restore to use it.`, 'success', 7000);
    loadDbTools();
  } catch (e) { toast('Upload failed: ' + e.message, 'error', 7000); }
}
async function dbRestore(name) {
  const t = prompt(`Restore ${name}?\n\nThis REPLACES all current data and signs everyone out.\nA safety copy is made first.\n\nType RESTORE to continue:`);
  if (t !== 'RESTORE') return;
  try {
    const r = await apiFetch('/system/db/restore', { method: 'POST', body: { name, confirm: 'RESTORE' } });
    document.body.innerHTML = '<div style="font-family:sans-serif;max-width:480px;margin:20vh auto;text-align:center"><h2>Restoring database…</h2><p id="rs">The service is restarting. This page will reload when it is back.</p></div>';
    const t0 = Date.now();
    const tick = setInterval(async () => {
      try { const x = await fetch('/api/status', { cache: 'no-store' }); if (x.status < 500 && Date.now() - t0 > 4000) { clearInterval(tick); location.reload(); } } catch (_) {}
      if (Date.now() - t0 > 120000) { clearInterval(tick); document.getElementById('rs').textContent = 'Taking longer than expected. Check: sudo systemctl status battstat'; }
    }, 2000);
  } catch (e) { toast(e.message, 'error', 7000); }
}
async function dbCompact(btn) {
  try {
    const d = document.getElementById('db-prune').value;
    if (d && !confirm(`Permanently delete poll history older than ${d} days?`)) return;
    const r = await busyBtn(btn, 'Compacting…', () => apiFetch('/system/db/compact', { method: 'POST', body: { prune_days: d ? +d : 0 } }));
    dbMsg(`Done: ${fmtBytes(r.before)} → ${fmtBytes(r.after)}` + (r.pruned_rows ? `, ${r.pruned_rows} old poll rows removed` : '')); loadDbTools();
    setTimeout(() => dbMsg(`Last compact: ${fmtBytes(r.before)} → ${fmtBytes(r.after)}`), 100);
  } catch (e) { dbMsg(e.message, true); }
}
async function dbCheck(btn) {
  try {
    const r = await busyBtn(btn, 'Checking…', () => apiFetch('/system/db/check', { method: 'POST', body: {} }));
    dbMsg(r.ok ? 'Database integrity: OK' : 'Problems found: ' + r.messages.join('; ') + (r.foreign_key_problems ? ` (${r.foreign_key_problems} foreign-key issues)` : ''), !r.ok);
  } catch (e) { dbMsg(e.message, true); }
}

// ── SSL ─────────────────────────────────────────────────────────────────────
async function loadSsl(keepForm) {
  const el = document.getElementById('sys-ssl');
  try {
    const s = await apiFetch('/system/ssl');
    _sys.ssl = s;
    if (!s.managed) {
      el.innerHTML = card('SSL Certificate', `<div style="font-size:13px">Certificate management isn't set up on this server (nginx or the helper is missing).<br>On the server run: <span class="mono">cd ~/battstat &amp;&amp; git pull &amp;&amp; sudo bash upgrade.sh</span></div>`);
      return;
    }
    const opts = s.certs.map(c => `<option value="${c.id}" ${c.id === s.selected ? 'selected' : ''}>${esc(c.name)} — ${esc(c.names.slice(0, 2).join(', '))} — expires ${new Date(c.not_after * 1000).toLocaleDateString()}${c.active ? ' [IN USE]' : ''}</option>`).join('');
    const sel = s.certs.find(c => c.id === s.selected);
    const needsReload = sel && !sel.active;
    const a = s.active;
    const act = a ? sysRow('Currently served', esc(a.cn || a.names[0] || '') + ' ' + (a.self_signed ? pillHtml('yellow', 'self-signed') : pillHtml('green', 'CA-signed')))
      + sysRow('Names', esc(a.names.join(', '))) + sysRow('Issuer', esc(a.issuer)) + sysRow('Expires', new Date(a.not_after * 1000).toLocaleString())
      + (s.live.checked ? sysRow('Live check', s.live.matches_active ? pillHtml('green', 'Web server is serving this certificate') : pillHtml('yellow', 'Web server is serving a different certificate - reload it')) : '')
      : '<div style="font-size:12px;color:var(--text3)">No active certificate found.</div>';
    const lr = s.last_result;
    const rows = s.certs.map(c => `<tr><td>${esc(c.name)}${c.active ? ' ' + pillHtml('green', 'in use') : ''}</td><td>${esc(c.names.slice(0, 3).join(', '))}${s.host && !c.covers_host ? ' ' + pillHtml('yellow', 'does not cover ' + esc(s.host)) : ''}</td><td>${esc(c.issuer.slice(0, 60))}</td><td>${new Date(c.not_after * 1000).toLocaleDateString()} ${c.days_left < 30 ? pillHtml(c.days_left < 0 ? 'red' : 'yellow', c.days_left + ' d') : ''}</td><td><button class="sm danger" ${c.active ? 'disabled' : ''} onclick="sslDelete('${c.id}')">Remove</button></td></tr>`).join('');
    el.innerHTML =
      card('Current certificate', act)
      + card('Use a certificate', `<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
          <select id="ssl-sel" style="min-width:320px;max-width:100%" ${s.certs.length ? '' : 'disabled'}>${opts || '<option>No certificates installed</option>'}</select>
          <button onclick="sslSelect(this)" ${s.certs.length ? '' : 'disabled'}>Use selected certificate</button>
          <button class="primary" onclick="sslReload(this)" ${s.certs.length ? '' : 'disabled'}>Reload web server</button></div>`
          + note('Step 1: pick a certificate and click <b>Use selected certificate</b>. Step 2: click <b>Reload web server</b> to make it live. Your browser reconnects automatically; the dashboard is unavailable for under a second.')
          + (needsReload ? note('The selected certificate is not live yet. Click <b>Reload web server</b>.', 'var(--yellow)') : '')
          + (lr ? note(`Last apply: ${lr.ok ? pillHtml('green', 'OK') : pillHtml('red', 'Failed')} ${esc(lr.message)} (${fmtTs(lr.time)})`) : '')
          + '<div id="ssl-msg" style="font-size:12px;margin-top:8px"></div>')
      + card('Installed certificates', rows ? `<div style="overflow-x:auto"><table class="data-table"><thead><tr><th>Name</th><th>Covers</th><th>Issuer</th><th>Expires</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>` : '<div style="font-size:12px;color:var(--text3)">None yet.</div>')
      + card('Import a certificate', `
          <div style="display:flex;gap:8px;margin-bottom:12px"><button class="sm primary" id="imp-t-pem" onclick="impTab('pem')">Certificate + key (PEM)</button><button class="sm" id="imp-t-pfx" onclick="impTab('pfx')">PFX / PKCS#12</button></div>
          <div id="imp-pem">
            <div class="form-group"><label>Display name (optional)</label><input id="imp-name" placeholder="e.g. Wildcard 2027"></div>
            <div class="form-group"><label>Certificate file (.crt / .pem)</label><input type="file" id="imp-cert" accept=".crt,.pem,.cer"></div>
            <div class="form-group"><label>Private key file (.key / .pem)</label><input type="file" id="imp-key" accept=".key,.pem"></div>
            <div class="form-group"><label>Key password (only if the key is encrypted)</label><input type="password" id="imp-kpass" autocomplete="off"></div>
            <div class="form-group"><label>Intermediate / chain file (optional)</label><input type="file" id="imp-chain" accept=".crt,.pem,.cer"></div>
            <button class="primary" onclick="sslImportPem(this)">Import</button></div>
          <div id="imp-pfx" style="display:none">
            <div class="form-group"><label>Display name (optional)</label><input id="pfx-name"></div>
            <div class="form-group"><label>PFX file (.pfx / .p12)</label><input type="file" id="pfx-file" accept=".pfx,.p12"></div>
            <div class="form-group"><label>PFX password</label><input type="password" id="pfx-pass" autocomplete="off"></div>
            <button class="primary" onclick="sslImportPfx(this)">Import</button></div>
          <div id="imp-msg" style="font-size:12px;margin-top:8px"></div>`
          + note('The private key is stored only on this server (restricted file permissions) and is never sent back to the browser. Expired certificates and cert/key mismatches are rejected.'));
  } catch (e) { el.innerHTML = card('SSL Certificate', `<div style="color:var(--red)">${esc(e.message)}</div>`); }
}
function impTab(t) {
  document.getElementById('imp-pem').style.display = t === 'pem' ? 'block' : 'none';
  document.getElementById('imp-pfx').style.display = t === 'pfx' ? 'block' : 'none';
  document.getElementById('imp-t-pem').classList.toggle('primary', t === 'pem');
  document.getElementById('imp-t-pfx').classList.toggle('primary', t === 'pfx');
}
const readText = (inp) => new Promise((ok, no) => { const f = inp.files[0]; if (!f) return ok(''); if (f.size > 60000) return no(new Error(f.name + ' is too large')); const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = () => no(new Error('Could not read file')); r.readAsText(f); });
const readB64 = (inp) => new Promise((ok, no) => { const f = inp.files[0]; if (!f) return ok(''); if (f.size > 70000) return no(new Error(f.name + ' is too large')); const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1] || ''); r.onerror = () => no(new Error('Could not read file')); r.readAsDataURL(f); });
const impMsg = (t, bad) => { const m = document.getElementById('imp-msg'); if (m) { m.style.color = bad ? 'var(--red)' : 'var(--green)'; m.textContent = t; } };
function impDone(r) {
  toast('Certificate imported: ' + r.name, 'success');
  loadSsl().then(() => impMsg(`Imported "${r.name}" (${(r.names || []).join(', ')}). ${(r.warnings || []).join(' ')} Now select it above and reload the web server.`));
}
async function sslImportPem(btn) {
  try {
    const body = { name: document.getElementById('imp-name').value, cert: await readText(document.getElementById('imp-cert')), key: await readText(document.getElementById('imp-key')), chain: await readText(document.getElementById('imp-chain')), key_password: document.getElementById('imp-kpass').value };
    if (!body.cert || !body.key) throw new Error('Choose both a certificate file and a private key file');
    impDone(await busyBtn(btn, 'Importing…', () => apiFetch('/system/ssl/import', { method: 'POST', body })));
  } catch (e) { impMsg(e.message, true); }
}
async function sslImportPfx(btn) {
  try {
    const b64 = await readB64(document.getElementById('pfx-file'));
    if (!b64) throw new Error('Choose a PFX file');
    impDone(await busyBtn(btn, 'Importing…', () => apiFetch('/system/ssl/import', { method: 'POST', body: { name: document.getElementById('pfx-name').value, pfx_base64: b64, password: document.getElementById('pfx-pass').value } })));
  } catch (e) { impMsg(e.message, true); }
}
async function sslSelect(btn) {
  try { await busyBtn(btn, 'Saving…', () => apiFetch('/system/ssl/select', { method: 'POST', body: { id: document.getElementById('ssl-sel').value } })); toast('Selected. Now click "Reload web server".', 'success'); loadSsl(); }
  catch (e) { toast(e.message, 'error'); }
}
async function sslDelete(id) {
  if (!confirm('Remove this certificate and its private key from the server?')) return;
  try { await apiFetch('/system/ssl/' + id, { method: 'DELETE' }); loadSsl(); } catch (e) { toast(e.message, 'error'); }
}
async function sslReload(btn) {
  const m = document.getElementById('ssl-msg');
  if (!confirm('Apply the selected certificate and reload the web server now?')) return;
  try {
    const sent = await apiFetch('/system/ssl/reload', { method: 'POST', body: {} });
    btn.disabled = true; m.style.color = 'var(--text2)'; m.textContent = 'Applying certificate…';
    let n = 0;
    _sslPoll = setInterval(async () => {
      n++;
      try {
        const s = await apiFetch('/system/ssl');
        const r = s.last_result;
        if (r && r.nonce === sent.nonce) {
          clearInterval(_sslPoll); _sslPoll = null; btn.disabled = false;
          await loadSsl();
          const mm = document.getElementById('ssl-msg');
          if (mm) { mm.style.color = r.ok ? 'var(--green)' : 'var(--red)'; mm.textContent = r.ok ? 'Done. The new certificate is live. Refresh your browser tab (Ctrl+F5) to see it.' : 'Failed: ' + r.message; }
        }
      } catch (_) {}
      if (n > 30) { clearInterval(_sslPoll); _sslPoll = null; btn.disabled = false; m.style.color = 'var(--red)'; m.textContent = 'No response from the helper. On the server run: systemctl status battstat-ssl.path'; }
    }, 1000);
  } catch (e) { m.style.color = 'var(--red)'; m.textContent = e.message; }
}
