/**
 * QuantAI (Quanty Personal AI OS) — Standalone Luxury Industrial Obsidian UI (Port: 4240)
 *
 * Wired 100% live to:
 *  - GET  /v1/mcp/tools (live discovered cross-app MCP tools)
 *  - POST /v1/agent/execute-tool (read/write direct OR 202 PENDING_APPROVAL consent card)
 *  - GET  /v1/approvals & POST /v1/approvals/:id/approve & /reject
 *  - POST /v1/memory & GET /v1/memory/recall & GET /v1/skills
 *  - POST /v1/heartbeats & POST /v1/heartbeats/tick & GET /v1/notifications/:ownerId
 */

export function renderQuantAiHtml(): string {
  return `<!DOCTYPE html>
<html lang="en" class="dark">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <meta name="theme-color" content="#090A0E" />
  <title>Quanty AI OS — Sovereign Personal Agent &amp; MCP Hub</title>
  <style>
    :root {
      --bg-canvas: #090A0E; --bg-panel: #111318; --bg-elevated: #161922;
      --border: #1C1F26; --border-strong: #2A2F3D; --accent: #FF7A00;
      --accent-dim: rgba(255,122,0,0.14); --text-primary: #F3F4F6;
      --text-secondary: #9CA3AF; --text-muted: #6B7280;
      --green: #10B981; --amber: #F59E0B; --red: #EF4444;
      --font-sans: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      --font-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body { min-height: 100%; max-width: 100vw; overflow-x: hidden; background: var(--bg-canvas); color: var(--text-primary); font-family: var(--font-sans); font-size: 13px; line-height: 1.5; }
    button, input, select, textarea { font-family: inherit; color: inherit; }

    .topbar { position: sticky; top: 0; z-index: 40; height: 52px; padding: 0 14px; background: rgba(17,19,24,0.95); backdrop-filter: blur(12px); border-bottom: 1px solid var(--border); display: flex; align-items: center; justify-content: space-between; gap: 10px; }
    .brand { display: flex; align-items: center; gap: 9px; font-weight: 700; font-size: 13.5px; }
    .orb { width: 28px; height: 28px; border-radius: 999px; background: radial-gradient(circle at 35% 35%, #FFA34D, #FF7A00 55%, #8F3700); box-shadow: 0 0 18px rgba(255,122,0,0.45); display: grid; place-items: center; color: #090A0E; font-weight: 800; }
    .tabs { display: flex; gap: 4px; overflow-x: auto; }
    .tab-btn { height: 32px; padding: 0 11px; border-radius: 6px; border: 1px solid transparent; background: transparent; color: var(--text-secondary); font-size: 12px; font-weight: 600; cursor: pointer; white-space: nowrap; }
    .tab-btn.active { background: var(--bg-elevated); color: var(--text-primary); border-color: var(--accent); }

    .shell { max-width: 1380px; margin: 0 auto; padding: 16px; }
    .grid-2 { display: grid; grid-template-columns: minmax(300px, 410px) minmax(0, 1fr); gap: 16px; align-items: start; }
    @media (max-width: 900px) { .grid-2 { grid-template-columns: 1fr; } }

    .card { background: var(--bg-panel); border: 1px solid var(--border); border-radius: 10px; overflow: hidden; min-width: 0; }
    .card-head { padding: 11px 14px; border-bottom: 1px solid var(--border); background: rgba(22,25,34,0.6); display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
    .card-title { font-size: 13px; font-weight: 700; }
    .card-body { padding: 14px; display: flex; flex-direction: column; gap: 10px; }

    .input, .textarea { width: 100%; padding: 7px 10px; border-radius: 7px; border: 1px solid var(--border-strong); background: var(--bg-canvas); font-size: 12.5px; outline: none; }
    .input:focus, .textarea:focus { border-color: var(--accent); }
    .btn { height: 32px; padding: 0 11px; border-radius: 7px; border: 1px solid var(--border-strong); background: var(--bg-elevated); font-size: 12px; font-weight: 600; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; gap: 6px; white-space: nowrap; }
    .btn:hover { border-color: var(--accent); }
    .btn.primary { background: var(--accent); color: #090A0E; border-color: var(--accent); font-weight: 700; }
    .btn.green { background: var(--green); color: #05160E; border-color: var(--green); font-weight: 700; }

    .badge { font-family: var(--font-mono); font-size: 10px; padding: 2px 7px; border-radius: 4px; border: 1px solid var(--border-strong); text-transform: uppercase; }
    .badge.green { color: #34D399; border-color: rgba(16,185,129,0.4); background: rgba(16,185,129,0.12); }
    .badge.orange { color: #FFA34D; border-color: rgba(255,122,0,0.45); background: var(--accent-dim); }
    .badge.red { color: #F87171; border-color: rgba(239,68,68,0.5); background: rgba(239,68,68,0.14); }

    .row { background: var(--bg-canvas); border: 1px solid var(--border); border-radius: 8px; padding: 10px 12px; display: flex; flex-direction: column; gap: 5px; }
    .mono { font-family: var(--font-mono); font-size: 11px; color: var(--text-muted); word-break: break-all; }
    .view { display: none; }
    .view.active { display: block; }
    .toast { position: fixed; bottom: 16px; right: 16px; z-index: 90; background: var(--bg-elevated); border: 1px solid var(--accent); padding: 9px 14px; border-radius: 8px; font-size: 12px; display: none; }
    .toast.show { display: block; }
  </style>
</head>
<body data-app="quant-ai">
  <header class="topbar">
    <div class="brand"><div class="orb">Q</div><span>Quanty AI OS</span></div>
    <nav class="tabs" role="tablist">
      <button class="tab-btn active" data-view="mcp" type="button">Live MCP Hub</button>
      <button class="tab-btn" data-view="approvals" type="button">Consent Cards</button>
      <button class="tab-btn" data-view="memory" type="button">Hermes Memory</button>
      <button class="tab-btn" data-view="daemon" type="button">OpenClaw Daemon</button>
    </nav>
    <input class="input" id="owner-input" value="founder-1" style="width:110px;height:30px;font-family:var(--font-mono);font-size:11px;" aria-label="Owner ID" />
  </header>

  <main class="shell">
    <!-- TAB 1: Live MCP Hub -->
    <section class="view active" id="view-mcp">
      <div class="grid-2">
        <div class="card">
          <div class="card-head"><span class="card-title">Execute Any Live MCP Tool</span><span class="badge orange">FAIL-CLOSED</span></div>
          <div class="card-body">
            <input class="input" id="exec-server" placeholder="serverId (e.g. quant-mail)" />
            <input class="input" id="exec-tool" placeholder="toolName (e.g. mail_search or mail_send)" />
            <textarea class="textarea" id="exec-args" rows="4" style="font-family:var(--font-mono);font-size:11.5px;">{"ownerId":"founder-1","q":""}</textarea>
            <button class="btn primary" id="exec-btn" type="button">Invoke Live MCP Tool</button>
            <pre class="mono" id="exec-out" style="white-space:pre-wrap;max-height:240px;overflow:auto;">Ready. Destructive tools automatically pause with HTTP 202 PENDING_APPROVAL.</pre>
          </div>
        </div>
        <div class="card">
          <div class="card-head">
            <span class="card-title">Discovered Cross-App MCP Catalog</span>
            <span class="badge green" id="mcp-count">0 tools</span>
          </div>
          <div class="card-body" id="mcp-list" style="max-height:70vh;overflow-y:auto;"></div>
        </div>
      </div>
    </section>

    <!-- TAB 2: Consent Cards -->
    <section class="view" id="view-approvals">
      <div class="card">
        <div class="card-head">
          <span class="card-title">Fail-Closed Human Consent Cards</span>
          <button class="btn" id="refresh-approvals" type="button" style="height:26px;font-size:11px;">Refresh</button>
        </div>
        <div class="card-body" id="approvals-list"></div>
      </div>
    </section>

    <!-- TAB 3: Hermes Memory -->
    <section class="view" id="view-memory">
      <div class="grid-2">
        <div class="card">
          <div class="card-head"><span class="card-title">Store Isolated Hermes Memory</span></div>
          <div class="card-body">
            <textarea class="textarea" id="mem-content" rows="3" placeholder="Remember my preference, project context, or fact..."></textarea>
            <input class="input" id="mem-topic" placeholder="optional topicKey (e.g. timezone)" />
            <button class="btn primary" id="mem-save-btn" type="button">Save to Hermes Brain</button>
          </div>
        </div>
        <div class="card">
          <div class="card-head"><span class="card-title">Semantic Recall</span><input class="input" id="mem-q" placeholder="Search memories..." style="width:200px;height:28px;" /></div>
          <div class="card-body" id="mem-list"></div>
        </div>
      </div>
    </section>

    <!-- TAB 4: OpenClaw Anti-Fatigue Daemon -->
    <section class="view" id="view-daemon">
      <div class="grid-2">
        <div class="card">
          <div class="card-head"><span class="card-title">Register OpenClaw Heartbeat</span></div>
          <div class="card-body">
            <input class="input" id="hb-name" placeholder="Inbox & Server Monitor" value="Sovereign Health Check" />
            <button class="btn primary" id="hb-add-btn" type="button">Register Routine Heartbeat</button>
            <button class="btn" id="hb-tick-btn" type="button">Run Daemon Tick Now</button>
          </div>
        </div>
        <div class="card">
          <div class="card-head"><span class="card-title">Anti-Fatigue Notification Buckets</span></div>
          <div class="card-body" id="notif-box"></div>
        </div>
      </div>
    </section>
  </main>

  <div class="toast" id="toast" role="status"></div>

  <script>
    (function () {
      const esc = (v) => String(v == null ? '' : v).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
      const ownerId = () => document.getElementById('owner-input').value.trim() || 'founder-1';
      function toast(msg) {
        const el = document.getElementById('toast');
        el.textContent = msg; el.classList.add('show');
        clearTimeout(el._t); el._t = setTimeout(() => el.classList.remove('show'), 2600);
      }
      async function reqJson(url, opts) {
        const res = await fetch(url, Object.assign({ headers: { 'content-type': 'application/json' } }, opts || {}));
        const data = await res.json().catch(() => ({}));
        return { status: res.status, ok: res.ok, data };
      }

      document.querySelectorAll('.tab-btn').forEach((b) => b.addEventListener('click', () => {
        document.querySelectorAll('.tab-btn').forEach((x) => x.classList.remove('active'));
        document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
        b.classList.add('active');
        document.getElementById('view-' + b.getAttribute('data-view')).classList.add('active');
      }));

      async function loadTools() {
        const { data } = await reqJson('/v1/mcp/tools');
        const tools = data.tools || [];
        document.getElementById('mcp-count').textContent = tools.length + ' tools · ' + (data.servers || []).length + ' servers';
        const el = document.getElementById('mcp-list');
        if (tools.length === 0) {
          el.innerHTML = '<div class="mono">0 sibling MCP servers registered yet.</div>';
          return;
        }
        el.innerHTML = tools.map((t) => {
          const cls = t.approvalRequired ? 'red' : t.category === 'write' ? 'orange' : 'green';
          return '<div class="row" style="cursor:pointer;" data-pick-srv="' + esc(t.serverId) + '" data-pick-tool="' + esc(t.name) + '">' +
            '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;"><strong>' + esc(t.name) + '</strong><span class="badge ' + cls + '">' + esc(t.approvalRequired ? 'APPROVAL GATED' : (t.category || 'read')) + '</span></div>' +
            '<div class="mono">' + esc(t.serverId || t.serviceName) + ' · ' + esc(t.description || '') + '</div></div>';
        }).join('');
        el.querySelectorAll('[data-pick-tool]').forEach((r) => r.addEventListener('click', () => {
          document.getElementById('exec-server').value = r.getAttribute('data-pick-srv') || '';
          document.getElementById('exec-tool').value = r.getAttribute('data-pick-tool') || '';
        }));
      }

      async function loadApprovals() {
        const { data } = await reqJson('/v1/approvals?ownerId=' + encodeURIComponent(ownerId()));
        const list = data.approvals || [];
        const el = document.getElementById('approvals-list');
        if (list.length === 0) {
          el.innerHTML = '<div class="mono">0 consent cards yet. Invoke a destructive tool (like mail_send) to generate a live fail-closed approval card.</div>';
          return;
        }
        el.innerHTML = list.map((c) =>
          '<div class="row"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px;"><strong>' + esc(c.toolName) + ' (' + esc(c.serverId) + ')</strong><span class="badge ' + (c.status === 'PENDING_APPROVAL' ? 'orange' : c.status === 'APPROVED' ? 'green' : 'red') + '">' + esc(c.status) + '</span></div>' +
          '<div class="mono">ID: ' + esc(c.approvalId) + '</div>' +
          (c.status === 'PENDING_APPROVAL' ? '<div style="display:flex;gap:8px;"><button class="btn green" data-app="' + esc(c.approvalId) + '" type="button">Approve &amp; Execute</button><button class="btn" data-rej="' + esc(c.approvalId) + '" type="button">Reject</button></div>' : '') +
          '</div>'
        ).join('');
        el.querySelectorAll('[data-app]').forEach((b) => b.addEventListener('click', async () => {
          await reqJson('/v1/approvals/' + encodeURIComponent(b.getAttribute('data-app')) + '/approve', { method: 'POST', body: JSON.stringify({ ownerId: ownerId() }) });
          toast('Consent Card Approved'); loadApprovals();
        }));
        el.querySelectorAll('[data-rej]').forEach((b) => b.addEventListener('click', async () => {
          await reqJson('/v1/approvals/' + encodeURIComponent(b.getAttribute('data-rej')) + '/reject', { method: 'POST', body: JSON.stringify({ ownerId: ownerId(), reason: 'Rejected in Quanty UI' }) });
          toast('Consent Card Rejected'); loadApprovals();
        }));
      }

      async function loadMemory() {
        const q = document.getElementById('mem-q').value.trim();
        const { data } = await reqJson('/v1/memory/recall?ownerId=' + encodeURIComponent(ownerId()) + '&q=' + encodeURIComponent(q));
        const list = data.results || [];
        const el = document.getElementById('mem-list');
        if (list.length === 0) { el.innerHTML = '<div class="mono">0 stored memories for "' + esc(ownerId()) + '".</div>'; return; }
        el.innerHTML = list.map((r) => {
          const m = r.memory || r;
          return '<div class="row"><strong>' + esc(m.topicKey || m.category || 'memory') + '</strong><div>' + esc(m.content) + '</div></div>';
        }).join('');
      }

      async function loadNotifs() {
        const { data } = await reqJson('/v1/notifications/' + encodeURIComponent(ownerId()));
        document.getElementById('notif-box').innerHTML = '<pre class="mono" style="white-space:pre-wrap;">' + esc(JSON.stringify(data, null, 2)) + '</pre>';
      }

      document.getElementById('exec-btn').addEventListener('click', async () => {
        try {
          const args = JSON.parse(document.getElementById('exec-args').value || '{}');
          const res = await reqJson('/v1/agent/execute-tool', {
            method: 'POST',
            body: JSON.stringify({ ownerId: ownerId(), serverId: document.getElementById('exec-server').value.trim() || undefined, toolName: document.getElementById('exec-tool').value.trim(), arguments: args }),
          });
          document.getElementById('exec-out').textContent = 'HTTP ' + res.status + '\\n' + JSON.stringify(res.data, null, 2);
          if (res.status === 202) { toast('Paused for Human Approval (202) -> Check Consent Cards!'); loadApprovals(); }
        } catch (err) { document.getElementById('exec-out').textContent = String(err); }
      });

      document.getElementById('mem-save-btn').addEventListener('click', async () => {
        const content = document.getElementById('mem-content').value.trim();
        if (!content) return;
        await reqJson('/v1/memory', { method: 'POST', body: JSON.stringify({ ownerId: ownerId(), content, topicKey: document.getElementById('mem-topic').value.trim() || undefined }) });
        document.getElementById('mem-content').value = '';
        toast('Saved to Hermes Memory'); loadMemory();
      });

      document.getElementById('hb-add-btn').addEventListener('click', async () => {
        await reqJson('/v1/heartbeats', { method: 'POST', body: JSON.stringify({ ownerId: ownerId(), name: document.getElementById('hb-name').value.trim(), intervalMs: 60000, notificationTier: 'ROUTINE' }) });
        toast('Routine heartbeat registered'); loadNotifs();
      });
      document.getElementById('hb-tick-btn').addEventListener('click', async () => {
        await reqJson('/v1/heartbeats/tick', { method: 'POST', body: JSON.stringify({ ownerId: ownerId(), force: true }) });
        toast('OpenClaw tick executed (0 spam!)'); loadNotifs();
      });

      document.getElementById('refresh-approvals').addEventListener('click', loadApprovals);
      document.getElementById('mem-q').addEventListener('input', loadMemory);
      document.getElementById('owner-input').addEventListener('change', () => { loadApprovals(); loadMemory(); loadNotifs(); });

      loadTools(); loadApprovals(); loadMemory(); loadNotifs();
    })();
  </script>
</body>
</html>`;
}
