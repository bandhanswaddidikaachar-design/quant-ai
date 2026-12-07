/* Quanti admin stats page. Served only to admins at /admin under a strict CSP (no inline script/style). */
'use strict';
(() => {
  const $ = (id) => document.getElementById(id);
  const fmt = (n) => (Number.isFinite(n) ? n.toLocaleString('en-US') : '–');

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function card(label, value, sub) {
    const c = el('div', 'ad-card');
    c.append(el('div', 'ad-label', label), el('div', 'ad-num', fmt(value)));
    if (sub) c.append(el('div', 'ad-sub', sub));
    return c;
  }

  function render(s) {
    const cards = $('cards');
    cards.replaceChildren(
      card('Users', s.users.total, `+${fmt(s.users.new24h)} in 24h · +${fmt(s.users.new7d)} in 7d`),
      card('Active users (24h)', s.users.active24h, `${fmt(s.users.active7d)} in 7d`),
      card('Conversations', s.conversations.total),
      card('Messages', s.messages.total, `${fmt(s.messages.last24h)} in 24h`),
      card('API keys', s.apiKeys.active, `${fmt(s.apiKeys.total)} created`),
      card('Share links', s.shares.active, `${fmt(s.shares.total)} created`),
    );
    const max = Math.max(1, ...s.messagesPerDay.map((d) => d.messages));
    const bars = $('bars');
    bars.replaceChildren(...s.messagesPerDay.map((d) => {
      const li = el('li', 'ad-row');
      const track = el('span', 'ad-track');
      const bar = el('span', 'ad-bar');
      bar.style.width = ((d.messages / max) * 100).toFixed(1) + '%'; // CSSOM, allowed under style-src 'self'
      track.append(bar);
      li.append(el('span', 'ad-date', d.date.slice(5)), track, el('span', 'ad-count', fmt(d.messages)));
      li.title = `${d.date}: ${d.messages} messages`;
      return li;
    }));
    cards.hidden = false;
    $('days').hidden = false;
    $('status').textContent = 'Updated ' + new Date(s.generatedAt).toLocaleString();
  }

  async function load() {
    const st = $('status');
    st.textContent = 'Loading…';
    try {
      const r = await fetch('/api/admin/stats', { credentials: 'same-origin', cache: 'no-store' });
      if (!r.ok) throw new Error(r.status === 404 ? 'Not available.' : 'Request failed (' + r.status + ').');
      render(await r.json());
    } catch (e) {
      st.textContent = 'Could not load stats. ' + (e && e.message ? e.message : '');
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    $('refresh').addEventListener('click', load);
    load();
  });
})();
