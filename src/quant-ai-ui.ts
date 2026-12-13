/**
 * Quanti Muse — Personal Agent Studio (QuantOS QuantAI, port 4240)
 *
 * Clean-room MIT UI. Zero external CDN, icon-font or framework dependency.
 * Wired only to live endpoints:
 *   /v1/muse/persona, /v1/muse/brain, /v1/muse/devices, /v1/muse/devices/:id/commands,
 *   /v1/muse/approvals, /v1/muse/approvals/:id/decide, /v1/muse/handoffs,
 *   /v1/muse/handoffs/:id/resume, /v1/muse/goals, /v1/muse/goals/:id/run,
 *   /v1/muse/feed, /v1/muse/feed/:id/read, /v1/muse/apps, /v1/muse/apps/:appId/invoke,
 *   /v1/muse/channels, /v1/muse/voice/sessions, /v1/muse/voice/sessions/:id/turn,
 *   /v1/muse/voice/sessions/:id/interrupt, /v1/muse/events (SSE),
 * plus /v1/mcp/tools, /v1/agent/execute-tool, /v1/agent/reason, /v1/approvals,
 * /v1/heartbeats, /v1/heartbeats/tick and /v1/memory/recall.
 */

export function renderQuantAiHtml(): string {
  return `<!DOCTYPE html>
<html lang="en" class="dark">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <meta name="theme-color" content="#090A0E" />
  <meta name="color-scheme" content="dark" />
  <link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Cdefs%3E%3CradialGradient id='g' cx='32%25' cy='32%25' r='70%25'%3E%3Cstop offset='0%25' stop-color='%23FFA34D'/%3E%3Cstop offset='55%25' stop-color='%23FF7A00'/%3E%3Cstop offset='100%25' stop-color='%2338BDF8'/%3E%3C/radialGradient%3E%3C/defs%3E%3Ccircle cx='16' cy='16' r='15' fill='url(%23g)'/%3E%3C/svg%3E" />
  <title>Quanti Muse — Personal Agent Studio · Quanty AI OS</title>
  <style>
    :root {
      --canvas:#090A0E; --panel:#111318; --elevated:#161922; --elevated-2:#1B1F29;
      --hairline:#1F2430; --hairline-strong:#2A3040; --solar:#FF7A00;
      --solar-soft:rgba(255,122,0,.14); --solar-line:rgba(255,122,0,.42);
      --azure:#38BDF8; --azure-soft:rgba(56,189,248,.13);
      --green:#10B981; --green-soft:rgba(16,185,129,.12);
      --amber:#F59E0B; --amber-soft:rgba(245,158,11,.12);
      --red:#EF4444; --red-soft:rgba(239,68,68,.12); --violet:#8B5CF6;
      --text:#F4F5F7; --text-2:#A7ADBB; --text-3:#6F7686;
      --font:ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;
      --mono:ui-monospace,SFMono-Regular,"SF Mono",Menlo,Consolas,"Liberation Mono",monospace;
      --r-md:12px; --shadow:0 18px 44px rgba(0,0,0,.42); --topbar-h:58px;
    }
    *{box-sizing:border-box;margin:0;padding:0}
    html,body{max-width:100vw;overflow-x:hidden}
    html{background:var(--canvas)}
    body{min-height:100dvh;color:var(--text);font-family:var(--font);font-size:13px;line-height:1.5;-webkit-font-smoothing:antialiased;
      background:radial-gradient(900px 520px at 82% -10%,rgba(255,122,0,.08),transparent 62%),radial-gradient(760px 520px at 8% 112%,rgba(56,189,248,.07),transparent 60%),var(--canvas)}
    button,input,select,textarea{font:inherit;color:inherit}
    button{cursor:pointer}
    svg{display:block}
    ::selection{background:rgba(255,122,0,.32)}
    ::-webkit-scrollbar{width:9px;height:9px}
    ::-webkit-scrollbar-thumb{background:#232836;border-radius:99px;border:2px solid var(--canvas)}
    :focus-visible{outline:2px solid var(--solar);outline-offset:2px}
    [hidden]{display:none!important}
    .topbar{position:sticky;top:0;z-index:60;height:var(--topbar-h);display:flex;align-items:center;gap:14px;padding:0 16px;
      background:rgba(9,10,14,.86);border-bottom:1px solid var(--hairline);backdrop-filter:blur(18px) saturate(140%);-webkit-backdrop-filter:blur(18px) saturate(140%)}
    .brand{display:flex;align-items:center;gap:11px;min-width:0;flex-shrink:0}
    .avatar-orb{position:relative;width:34px;height:34px;border-radius:50%;flex:0 0 auto;animation:orbSpin 9s linear infinite;
      background:conic-gradient(from 210deg,#FF7A00,#FFC46B,#38BDF8,#8B5CF6,#FF7A00);
      box-shadow:0 0 0 1px rgba(255,255,255,.1) inset,0 0 22px rgba(255,122,0,.38)}
    .avatar-orb::before{content:"";position:absolute;inset:3px;border-radius:50%;mix-blend-mode:screen;
      background:radial-gradient(circle at 32% 28%,rgba(255,255,255,.85),rgba(255,255,255,.06) 36%,#0B0D12 68%)}
    .avatar-orb::after{content:"";position:absolute;inset:-5px;border-radius:50%;z-index:-1;filter:blur(6px);animation:breathe 4.6s ease-in-out infinite;
      background:radial-gradient(circle,rgba(255,122,0,.35),transparent 66%)}
    .avatar-orb.preset-solar-spark{background:conic-gradient(from 90deg,#FF7A00,#FFD08A,#FF3D00,#FFB020,#FF7A00)}
    .avatar-orb.preset-cyber-dragon{background:conic-gradient(from 140deg,#38BDF8,#8B5CF6,#10B981,#38BDF8)}
    .avatar-orb.preset-minimal-ring{background:transparent;animation:none;box-shadow:0 0 0 2px var(--solar) inset,0 0 22px rgba(255,122,0,.35)}
    .avatar-orb.preset-minimal-ring::before{inset:7px;background:radial-gradient(circle at 40% 35%,rgba(255,122,0,.6),#0B0D12 72%)}
    @keyframes orbSpin{to{transform:rotate(360deg)}}
    @keyframes breathe{0%,100%{opacity:.55;transform:scale(.96)}50%{opacity:1;transform:scale(1.08)}}
    .brand-meta{min-width:0}
    .brand-title{display:flex;align-items:center;gap:7px;font-weight:700;font-size:14px;letter-spacing:-.01em}
    .brand-title span:first-child{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:150px}
    .brand-tagline{font-size:10.5px;color:var(--text-3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:250px}
    .live-chip{display:inline-flex;align-items:center;gap:4px;font-family:var(--mono);font-size:8.5px;letter-spacing:.1em;color:#6EE7B7;padding:2px 5px;border-radius:4px;background:var(--green-soft);border:1px solid rgba(16,185,129,.34)}
    .live-chip i,.dot{width:5px;height:5px;border-radius:50%;background:var(--green);display:inline-block;box-shadow:0 0 8px rgba(16,185,129,.9)}
    .app-switcher{display:flex;align-items:center;gap:5px;min-width:0;overflow-x:auto;scrollbar-width:none;padding:4px 2px}
    .app-switcher::-webkit-scrollbar{display:none}
    .app-pill{display:inline-flex;align-items:center;gap:6px;flex:0 0 auto;height:28px;padding:0 10px;border-radius:99px;border:1px solid var(--hairline);background:rgba(22,25,34,.62);color:var(--text-2);font-size:11px;font-weight:600;white-space:nowrap;transition:border-color .16s,color .16s,background .16s}
    .app-pill:hover{color:var(--text);border-color:var(--hairline-strong);background:var(--elevated)}
    .app-pill svg{width:13px;height:13px;color:var(--solar)}
    .top-actions{display:flex;align-items:center;gap:8px;margin-left:auto;flex:0 0 auto}
    .voice-cta{position:relative;display:inline-flex;align-items:center;gap:7px;height:34px;padding:0 14px;border-radius:99px;overflow:hidden;white-space:nowrap;
      border:1px solid rgba(255,122,0,.55);background:linear-gradient(135deg,rgba(255,122,0,.24),rgba(56,189,248,.16));color:#FFE3CC;font-size:12px;font-weight:700;
      box-shadow:0 0 22px rgba(255,122,0,.22),inset 0 0 18px rgba(255,122,0,.08)}
    .voice-cta::after{content:"";position:absolute;inset:0;border-radius:inherit;transform:translateX(-120%);animation:sheen 5.4s ease-in-out infinite;
      background:linear-gradient(110deg,transparent 30%,rgba(255,255,255,.18) 48%,transparent 64%)}
    @keyframes sheen{0%,55%{transform:translateX(-120%)}75%,100%{transform:translateX(130%)}}
    .voice-cta svg{width:15px;height:15px}
    .icon-btn{width:34px;height:34px;display:inline-grid;place-items:center;border-radius:10px;border:1px solid var(--hairline);background:var(--panel);color:var(--text-2);flex:0 0 auto}
    .icon-btn:hover{color:var(--text);border-color:var(--hairline-strong)}
    .icon-btn svg{width:16px;height:16px}
    .menu-btn{display:none}
    .scrim{position:fixed;inset:0;z-index:65;background:rgba(0,0,0,.62);opacity:0;pointer-events:none;transition:opacity .2s}
    body.drawer-open .scrim{opacity:1;pointer-events:auto}
    .app-body{display:grid;grid-template-columns:240px minmax(0,1fr) 380px;height:calc(100dvh - var(--topbar-h));min-height:0}
    .sidebar{display:flex;flex-direction:column;min-width:0;min-height:0;overflow-y:auto;overflow-x:hidden;background:rgba(17,19,24,.72);border-right:1px solid var(--hairline)}
    .side-nav{padding:12px 10px 6px;display:flex;flex-direction:column;gap:2px}
    .side-label{font-family:var(--mono);font-size:9px;letter-spacing:.14em;color:var(--text-3);padding:4px 10px 7px;text-transform:uppercase}
    .nav-item{display:flex;align-items:center;gap:9px;width:100%;padding:9px 10px;border-radius:9px;border:1px solid transparent;background:transparent;color:var(--text-2);font-size:12.5px;font-weight:550;text-align:left;transition:background .15s,color .15s,border-color .15s}
    .nav-item svg{width:16px;height:16px;flex:0 0 auto;color:var(--text-3)}
    .nav-item:hover{background:rgba(255,255,255,.03);color:var(--text)}
    .nav-item.active{background:linear-gradient(96deg,rgba(255,122,0,.16),rgba(255,122,0,.03));border-color:rgba(255,122,0,.3);color:var(--text);box-shadow:inset 2px 0 0 var(--solar)}
    .nav-item.active svg{color:var(--solar)}
    .nav-item .nav-text{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .nav-badge{font-family:var(--mono);font-size:9.5px;min-width:18px;height:17px;padding:0 5px;display:inline-flex;align-items:center;justify-content:center;border-radius:99px;background:var(--elevated);border:1px solid var(--hairline);color:var(--text-2)}
    .nav-badge.hot{background:var(--solar-soft);border-color:var(--solar-line);color:#FFB877}
    .nav-badge:empty{display:none}
    .side-section{padding:10px 10px 4px;border-top:1px solid var(--hairline);margin-top:8px}
    .side-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:2px 10px 8px}
    .side-head span{font-family:var(--mono);font-size:9px;letter-spacing:.13em;color:var(--text-3);text-transform:uppercase}
    .device-list{display:flex;flex-direction:column;gap:3px}
    .device-row{display:flex;align-items:center;gap:9px;width:100%;padding:7px 9px;border-radius:8px;border:1px solid transparent;background:transparent;color:var(--text-2);text-align:left;font-size:12px;min-width:0}
    .device-row:hover{background:rgba(255,255,255,.03);color:var(--text)}
    .device-row.active{background:var(--elevated);border-color:var(--hairline-strong);color:var(--text)}
    .device-row svg{width:15px;height:15px;flex:0 0 auto;color:var(--text-3)}
    .device-row.active svg{color:var(--azure)}
    .dev-meta{min-width:0;flex:1}
    .dev-name{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .dev-sub{display:block;font-family:var(--mono);font-size:9.5px;color:var(--text-3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .dot.online{background:var(--green)}
    .dot.busy{background:var(--amber);box-shadow:0 0 8px rgba(245,158,11,.9)}
    .dot.handoff_waiting_user{background:var(--red);box-shadow:0 0 8px rgba(239,68,68,.9)}
    .dot.offline{background:var(--text-3);box-shadow:none}
    .ghost-btn{width:100%;margin-top:5px;height:30px;border-radius:8px;border:1px dashed var(--hairline-strong);background:transparent;color:var(--text-2);font-size:11.5px;font-weight:600;display:inline-flex;align-items:center;justify-content:center;gap:6px}
    .ghost-btn:hover{color:var(--solar);border-color:var(--solar-line);background:var(--solar-soft)}
    .side-footer{margin-top:auto;padding:12px 12px 14px;border-top:1px solid var(--hairline);display:flex;flex-direction:column;gap:8px}
    .field-mini label{display:block;font-family:var(--mono);font-size:8.5px;letter-spacing:.1em;color:var(--text-3);text-transform:uppercase;margin-bottom:3px}
    .field-mini input{width:100%;height:27px;border-radius:7px;border:1px solid var(--hairline);background:var(--canvas);padding:0 8px;font-family:var(--mono);font-size:10.5px;color:var(--text-2)}
    .field-mini input:focus{border-color:var(--solar-line);outline:none}
    .sse-row{display:flex;align-items:center;gap:6px;font-family:var(--mono);font-size:9px;color:var(--text-3)}
    .sse-row .dot{width:5px;height:5px;background:var(--text-3);box-shadow:none}
    .sse-row.on .dot{background:var(--green);box-shadow:0 0 8px rgba(16,185,129,.9)}
    .sse-row.on{color:#6EE7B7}
    #main{display:flex;flex-direction:column;min-width:0;min-height:0;overflow:hidden}
    .view{display:none;min-width:0;height:100%;overflow-y:auto;overflow-x:hidden}
    .view.active{display:block}
    #view-chat.active,#view-voice.active{display:flex;flex-direction:column;overflow:hidden}
    .pane{padding:18px;min-width:0}
    .page-head{display:flex;align-items:flex-start;justify-content:space-between;gap:14px;flex-wrap:wrap;margin-bottom:16px}
    .page-head h1{font-size:18px;font-weight:700;letter-spacing:-.015em;line-height:1.25}
    .page-head p{color:var(--text-3);font-size:11.5px;margin-top:3px;max-width:620px}
    .head-badges{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
    .badge{display:inline-flex;align-items:center;gap:4px;font-family:var(--mono);font-size:9px;letter-spacing:.04em;padding:3px 7px;border-radius:5px;border:1px solid var(--hairline-strong);color:var(--text-2);background:var(--elevated);text-transform:uppercase;white-space:nowrap}
    .badge.green{color:#6EE7B7;border-color:rgba(16,185,129,.36);background:var(--green-soft)}
    .badge.azure{color:#7DD3FC;border-color:rgba(56,189,248,.36);background:var(--azure-soft)}
    .badge.orange{color:#FFB877;border-color:var(--solar-line);background:var(--solar-soft)}
    .badge.amber{color:#FCD34D;border-color:rgba(245,158,11,.4);background:var(--amber-soft)}
    .badge.red{color:#FCA5A5;border-color:rgba(239,68,68,.42);background:var(--red-soft)}
    .card{min-width:0;overflow:hidden;border:1px solid var(--hairline);border-radius:var(--r-md);background:linear-gradient(180deg,rgba(22,25,34,.72),rgba(17,19,24,.9))}
    .card.pad{padding:14px}
    .card-head{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:11px 14px;border-bottom:1px solid var(--hairline);flex-wrap:wrap}
    .card-title{font-size:12.5px;font-weight:700;display:flex;align-items:center;gap:7px;min-width:0}
    .card-title svg{width:14px;height:14px;color:var(--solar);flex:0 0 auto}
    .card-body{padding:13px 14px;display:flex;flex-direction:column;gap:10px;min-width:0}
    .btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:32px;padding:0 12px;border-radius:8px;border:1px solid var(--hairline-strong);background:var(--elevated);color:var(--text);font-size:11.5px;font-weight:600;white-space:nowrap;transition:border-color .15s,background .15s,transform .05s}
    .btn:hover{border-color:var(--solar-line);background:var(--elevated-2)}
    .btn:active{transform:translateY(1px)}
    .btn.primary{background:linear-gradient(135deg,#FF8A1F,#FF6A00);border-color:#FF8A1F;color:#160B02;font-weight:750}
    .btn.azure{background:rgba(56,189,248,.16);border-color:rgba(56,189,248,.45);color:#BAE6FD}
    .btn.green{background:var(--green);border-color:var(--green);color:#04140D;font-weight:750}
    .btn.deny{background:transparent;border-color:rgba(239,68,68,.36);color:#FCA5A5}
    .btn.sm{min-height:26px;padding:0 9px;font-size:10.5px;border-radius:6px}
    .btn.full{width:100%}
    .btn[disabled]{opacity:.45;cursor:not-allowed}
    .input,.textarea,.select{width:100%;min-width:0;border-radius:8px;border:1px solid var(--hairline-strong);background:var(--canvas);color:var(--text);padding:8px 10px;font-size:12px;transition:border-color .15s}
    .textarea{resize:vertical;min-height:74px;line-height:1.55}
    .input:focus,.textarea:focus,.select:focus{border-color:var(--solar-line);outline:none;box-shadow:0 0 0 3px rgba(255,122,0,.08)}
    .input::placeholder,.textarea::placeholder{color:var(--text-3)}
    .select{appearance:none;padding-right:28px;background-image:linear-gradient(45deg,transparent 50%,var(--text-3) 50%),linear-gradient(135deg,var(--text-3) 50%,transparent 50%);background-position:calc(100% - 15px) 13px,calc(100% - 10px) 13px;background-size:5px 5px,5px 5px;background-repeat:no-repeat}
    .mono{font-family:var(--mono);font-size:10.5px;color:var(--text-3);overflow-wrap:anywhere}
    .muted{color:var(--text-3);font-size:11.5px}
    .grid-2{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:14px;align-items:start}
    .stack{display:flex;flex-direction:column;gap:10px;min-width:0}
    .row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0}
    .spread{display:flex;align-items:center;justify-content:space-between;gap:10px;min-width:0}
    .chat-col{display:flex;flex-direction:column;min-height:0;flex:1}
    .chat-head{padding:15px 18px 12px;display:flex;align-items:flex-start;justify-content:space-between;gap:12px;border-bottom:1px solid rgba(31,36,48,.6);flex-wrap:wrap}
    .chat-head h1{font-size:16px;font-weight:700;letter-spacing:-.01em}
    .chat-head p{font-size:11px;color:var(--text-3);margin-top:2px}
    .chat-scroll{flex:1;min-height:0;overflow-y:auto;padding:16px 18px 18px;display:flex;flex-direction:column;gap:14px;scroll-behavior:smooth}
    .inbox{display:flex;flex-direction:column;gap:10px}
    .approval-card{border:1px solid rgba(245,158,11,.42);border-radius:var(--r-md);padding:13px;min-width:0;background:linear-gradient(160deg,rgba(245,158,11,.1),rgba(17,19,24,.92) 55%);box-shadow:0 0 0 1px rgba(245,158,11,.06) inset}
    .approval-top{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px;flex-wrap:wrap}
    .approval-kind{display:inline-flex;align-items:center;gap:6px;font-family:var(--mono);font-size:9.5px;letter-spacing:.06em;color:#FCD34D;text-transform:uppercase}
    .approval-kind svg{width:13px;height:13px}
    .approval-title{font-weight:700;font-size:12.5px;margin-bottom:3px;overflow-wrap:anywhere}
    .approval-detail{color:var(--text-2);font-size:11.5px;overflow-wrap:anywhere}
    .approval-actions{display:flex;gap:6px;flex-wrap:wrap;margin-top:11px}
    .approval-note{margin-top:8px;font-family:var(--mono);font-size:9px;color:var(--text-3)}
    .handoff-banner{border:1px solid rgba(245,158,11,.65);border-left:3px solid var(--amber);border-radius:var(--r-md);padding:14px;min-width:0;background:linear-gradient(120deg,rgba(245,158,11,.16),rgba(17,19,24,.9))}
    .handoff-head{display:flex;align-items:center;gap:8px;color:#FCD34D;font-weight:700;font-size:12.5px}
    .handoff-head svg{width:16px;height:16px}
    .handoff-copy{margin-top:5px;font-size:11.5px;color:var(--text-2)}
    .handoff-label{display:inline-block;margin-top:7px;font-family:var(--mono);font-size:9.5px;color:#FCD34D;background:rgba(245,158,11,.12);border:1px solid rgba(245,158,11,.3);padding:2px 6px;border-radius:4px}
    .msg{display:flex;gap:10px;max-width:100%;min-width:0}
    .msg-avatar{width:26px;height:26px;border-radius:50%;flex:0 0 auto;display:grid;place-items:center;color:#160B02;font-size:11px;font-weight:800;background:radial-gradient(circle at 35% 30%,#FFC46B,#FF7A00 56%,#7A2E00)}
    .msg.user .msg-avatar{background:var(--elevated-2);color:var(--azure);border:1px solid var(--hairline-strong)}
    .msg-body{min-width:0;max-width:min(680px,88%)}
    .msg-meta{display:flex;align-items:center;gap:7px;margin-bottom:3px;font-size:10px;color:var(--text-3)}
    .msg-name{color:var(--text-2);font-weight:700}
    .msg-text{background:var(--panel);border:1px solid var(--hairline);border-radius:4px 12px 12px 12px;padding:9px 12px;font-size:12.5px;white-space:pre-wrap;overflow-wrap:anywhere}
    .msg.user .msg-text{background:rgba(56,189,248,.08);border-color:rgba(56,189,248,.22);border-radius:12px 4px 12px 12px}
    .timeline{border-top:1px dashed var(--hairline-strong);padding-top:12px;margin-top:2px}
    .timeline-head{font-family:var(--mono);font-size:9px;letter-spacing:.14em;text-transform:uppercase;color:var(--text-3);margin-bottom:8px;display:flex;align-items:center;gap:6px}
    .timeline-head svg{width:12px;height:12px;flex:0 0 auto;color:var(--text-3)}
    .step{display:flex;gap:10px;padding:6px 0;min-width:0}
    .step-rail{width:18px;flex:0 0 auto;display:flex;flex-direction:column;align-items:center}
    .step-dot{width:16px;height:16px;border-radius:50%;border:1px solid var(--hairline-strong);background:var(--elevated);display:grid;place-items:center;color:var(--text-3)}
    .step-dot svg{width:9px;height:9px}
    .step.done .step-dot{border-color:rgba(16,185,129,.5);background:var(--green-soft);color:#6EE7B7}
    .step.pending .step-dot{border-color:var(--solar-line);background:var(--solar-soft);color:var(--solar);animation:breathe 2.4s ease-in-out infinite}
    .step.fail .step-dot{border-color:rgba(239,68,68,.5);background:var(--red-soft);color:#FCA5A5}
    .step-content{min-width:0;flex:1;padding-bottom:5px}
    .step-title{font-size:11.5px;font-weight:600;color:var(--text-2);overflow-wrap:anywhere}
    .step-meta{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:2px;font-family:var(--mono);font-size:9px;color:var(--text-3)}
    .composer{border-top:1px solid var(--hairline);padding:10px 14px 13px;background:rgba(17,19,24,.88);backdrop-filter:blur(10px);flex:0 0 auto}
    .composer-chips{display:flex;align-items:center;gap:5px;margin-bottom:7px;overflow-x:auto;scrollbar-width:none}
    .composer-chips::-webkit-scrollbar{display:none}
    .chip{display:inline-flex;align-items:center;gap:4px;flex:0 0 auto;height:23px;padding:0 8px;border-radius:99px;border:1px solid var(--hairline-strong);background:var(--elevated);color:var(--text-2);font-family:var(--mono);font-size:9.5px}
    .chip:hover{border-color:var(--azure);color:var(--azure)}
    .chip svg{width:11px;height:11px}
    .composer-row{display:flex;align-items:flex-end;gap:8px;min-width:0}
    .composer-input{flex:1;min-width:0}
    .composer-input textarea{width:100%;min-height:38px;max-height:140px;resize:none;border-radius:11px;padding:9px 12px;font-size:12.5px}
    .send-btn{width:38px;height:38px;border-radius:50%;border:1px solid #FF8A1F;background:linear-gradient(135deg,#FF8A1F,#FF6A00);color:#160B02;display:grid;place-items:center;flex:0 0 auto}
    .send-btn svg{width:16px;height:16px}
    .mic-btn{width:38px;height:38px;border-radius:50%;border:1px solid var(--hairline-strong);background:var(--elevated);color:var(--azure);display:grid;place-items:center;flex:0 0 auto}
    .mic-btn svg{width:16px;height:16px}
    .composer-hint{margin-top:6px;font-size:9.5px;color:var(--text-3);display:flex;gap:8px;align-items:center;flex-wrap:wrap}
    .empty{border:1px dashed var(--hairline-strong);border-radius:var(--r-md);padding:18px;text-align:center;color:var(--text-3);font-size:11.5px}
    .empty strong{display:block;color:var(--text-2);font-size:12px;margin-bottom:3px}
    #rightPane{display:flex;flex-direction:column;min-width:0;min-height:0;overflow:hidden;background:rgba(13,15,20,.9);border-left:1px solid var(--hairline)}
    .rp-head{padding:12px 14px;border-bottom:1px solid var(--hairline);display:flex;flex-direction:column;gap:8px;flex:0 0 auto}
    .rp-title{display:flex;align-items:center;gap:7px;font-size:12.5px;font-weight:700}
    .rp-title svg{width:15px;height:15px;color:var(--azure)}
    .rp-title .badge{margin-left:auto}
    .rp-body{padding:12px 14px 18px;overflow-y:auto;min-height:0;display:flex;flex-direction:column;gap:12px}
    .pair-row{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:6px}
    .pair-form{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:6px;padding:9px;border:1px solid var(--hairline);border-radius:9px;background:var(--panel)}
    .pair-form .full{grid-column:1/-1}
    .pair-form input,.pair-form select{height:30px;font-size:11px}
    .screen-shell{position:relative;border-radius:18px;border:1px solid var(--hairline-strong);background:#06070A;min-height:300px;height:318px;display:grid;place-items:center;overflow:hidden}
    .screen-frame{position:relative;height:100%;max-width:100%;aspect-ratio:9/19.5;border-radius:16px;overflow:hidden;background:#0B0D12;box-shadow:0 0 0 5px #14161C,0 18px 40px rgba(0,0,0,.6);cursor:crosshair;touch-action:manipulation}
    .screen-frame.desktop{aspect-ratio:16/10;border-radius:10px;box-shadow:0 0 0 4px #14161C}
    .screen-frame img{width:100%;height:100%;object-fit:contain;display:block;background:#06070A}
    .screen-svg{width:100%;height:100%;display:block}
    .screen-empty{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:7px;padding:22px;text-align:center;color:var(--text-3);font-size:11px}
    .screen-empty svg{width:34px;height:34px;color:var(--hairline-strong)}
    .ripple-layer{position:absolute;inset:0;pointer-events:none}
    .tap-ripple{position:absolute;width:14px;height:14px;margin:-7px 0 0 -7px;border-radius:50%;border:2px solid var(--solar);box-shadow:0 0 20px rgba(255,122,0,.9);animation:tapRipple .64s ease-out forwards}
    @keyframes tapRipple{from{opacity:1;transform:scale(.35)}to{opacity:0;transform:scale(3.4)}}
    .screen-meta{display:flex;align-items:center;justify-content:space-between;gap:8px;font-family:var(--mono);font-size:9.5px;color:var(--text-3)}
    .hw-bar{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:5px}
    .hw-btn{height:30px;border-radius:7px;border:1px solid var(--hairline-strong);background:var(--elevated);color:var(--text-2);font-size:10px;font-weight:600;display:inline-flex;align-items:center;justify-content:center;gap:4px;min-width:0}
    .hw-btn:hover{color:var(--text);border-color:var(--azure)}
    .hw-btn svg{width:12px;height:12px}
    .hw-btn.gate{color:#FCD34D;border-color:rgba(245,158,11,.34)}
    .type-row{display:flex;gap:5px}
    .type-row input{flex:1;min-width:0;height:30px;font-size:11px}
    .rp-section-title{font-family:var(--mono);font-size:9px;letter-spacing:.13em;text-transform:uppercase;color:var(--text-3);display:flex;align-items:center;justify-content:space-between;gap:6px}
    .audit-list{display:flex;flex-direction:column;gap:5px;max-height:240px;overflow-y:auto}
    .audit-row{border:1px solid var(--hairline);border-radius:8px;background:var(--panel);padding:7px 9px;min-width:0}
    .audit-top{display:flex;align-items:center;justify-content:space-between;gap:6px}
    .audit-kind{font-family:var(--mono);font-size:9.5px;color:var(--text-2);text-transform:uppercase;letter-spacing:.05em}
    .audit-detail{font-size:10px;color:var(--text-3);margin-top:2px;overflow-wrap:anywhere}
    .audit-row .badge{font-size:8px;padding:2px 5px}
    .voice-stage{position:relative;flex:1;min-height:0;display:flex;flex-direction:column;padding:16px 18px 18px;overflow-y:auto;
      background:radial-gradient(760px 500px at 50% 20%,rgba(56,189,248,.09),transparent 66%),radial-gradient(600px 420px at 52% 75%,rgba(255,122,0,.07),transparent 62%)}
    .voice-top{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap;flex:0 0 auto}
    .voice-top h2{font-size:16px;font-weight:700}
    .voice-top p{font-size:11px;color:var(--text-3);margin-top:2px}
    .voice-selects{display:flex;gap:6px;flex-wrap:wrap}
    .voice-selects select{height:30px;font-size:11px;width:auto;min-width:105px}
    .voice-center{flex:1;min-height:330px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;padding:18px 0;text-align:center}
    .orb-wrap{position:relative;width:190px;height:190px;display:grid;place-items:center;flex:0 0 auto}
    .orb-halo{position:absolute;inset:-26px;border-radius:50%;filter:blur(12px);animation:breathe 5.2s ease-in-out infinite;background:radial-gradient(circle,rgba(56,189,248,.18),rgba(255,122,0,.1) 42%,transparent 68%)}
    .voice-orb{position:relative;width:158px;height:158px;border-radius:50%;animation:orbSpin 14s linear infinite;transform:scale(calc(1 + (var(--amp,0) * .16)));transition:transform .12s linear;
      background:conic-gradient(from 120deg,#FF7A00,#FFC46B,#38BDF8,#8B5CF6,#10B981,#FF7A00);
      box-shadow:0 0 0 1px rgba(255,255,255,.14) inset,0 0 70px rgba(56,189,248,.3),0 0 120px rgba(255,122,0,.16)}
    .voice-orb::before{content:"";position:absolute;inset:5px;border-radius:50%;mix-blend-mode:screen;background:radial-gradient(circle at 34% 28%,rgba(255,255,255,.72),rgba(255,255,255,.04) 34%,rgba(6,7,10,.86) 70%)}
    .voice-orb::after{content:"";position:absolute;inset:0;border-radius:50%;border:1px solid rgba(255,255,255,.16);animation:orbRing 3.2s ease-out infinite}
    @keyframes orbRing{0%{transform:scale(1);opacity:.7}100%{transform:scale(1.32);opacity:0}}
    .voice-stage.state-listening .voice-orb{box-shadow:0 0 0 1px rgba(16,185,129,.36) inset,0 0 80px rgba(16,185,129,.26)}
    .voice-stage.state-thinking .voice-orb{animation-duration:2.4s}
    .voice-stage.state-speaking .voice-orb{box-shadow:0 0 0 1px rgba(255,122,0,.4) inset,0 0 90px rgba(255,122,0,.32)}
    .voice-stage.state-interrupted .voice-orb{box-shadow:0 0 0 1px rgba(239,68,68,.5) inset,0 0 80px rgba(239,68,68,.3)}
    .voice-state{display:inline-flex;align-items:center;gap:7px;font-family:var(--mono);font-size:10px;letter-spacing:.14em;text-transform:uppercase;color:var(--text-2)}
    .voice-state .dot{background:var(--solar);box-shadow:0 0 8px rgba(255,122,0,.9)}
    .captions{width:min(720px,100%);min-height:54px;display:flex;flex-direction:column;gap:5px;align-items:center}
    .caption-line{font-size:14px;line-height:1.55;color:var(--text);max-width:100%;overflow-wrap:anywhere}
    .caption-line.dim{color:var(--text-3);font-size:12px}
    .caption-line.user{color:#BAE6FD;font-size:12px}
    .voice-device-badge{min-height:18px}
    .voice-input-row{display:flex;gap:7px;width:min(640px,100%);margin:0 auto 12px;flex:0 0 auto}
    .voice-input-row input{flex:1;min-width:0;height:36px;border-radius:99px}
    .voice-input-row .btn{border-radius:99px;min-width:64px}
    .voice-controls{display:flex;align-items:center;justify-content:center;gap:10px;flex-wrap:wrap;flex:0 0 auto}
    .vc-btn{width:58px;height:58px;border-radius:50%;border:1px solid var(--hairline-strong);background:var(--elevated);color:var(--text-2);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;font-size:8.5px;font-weight:700}
    .vc-btn svg{width:17px;height:17px}
    .vc-btn:hover{border-color:var(--azure);color:var(--text)}
    .vc-btn.active{background:linear-gradient(135deg,rgba(255,122,0,.26),rgba(56,189,248,.2));border-color:var(--solar-line);color:#FFE3CC;box-shadow:0 0 26px rgba(255,122,0,.2)}
    .vc-btn.danger{background:var(--red);border-color:var(--red);color:#1A0505;width:62px}
    .voice-preview{flex:0 0 auto;margin:10px auto 0;width:min(360px,100%);border:1px solid var(--hairline);border-radius:10px;background:var(--panel);padding:7px}
    .voice-preview img{width:100%;border-radius:6px;display:block}
    .voice-preview .mono{text-align:center;padding:6px}
    .voice-note{text-align:center;font-size:9.5px;color:var(--text-3);margin-top:12px;flex:0 0 auto}
    .persona-grid{display:grid;grid-template-columns:minmax(0,340px) minmax(0,1fr);gap:14px;align-items:start}
    .form-grid{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:9px}
    .form-grid .full{grid-column:1/-1}
    .field label{display:block;font-family:var(--mono);font-size:9px;letter-spacing:.1em;text-transform:uppercase;color:var(--text-3);margin-bottom:4px}
    .brain-tabs{display:flex;gap:4px;padding:5px;background:var(--canvas);border:1px solid var(--hairline);border-radius:9px;overflow-x:auto;scrollbar-width:none}
    .brain-tabs::-webkit-scrollbar{display:none}
    .brain-tab{flex:0 0 auto;height:27px;padding:0 10px;border-radius:6px;border:1px solid transparent;background:transparent;color:var(--text-3);font-family:var(--mono);font-size:10px;font-weight:600}
    .brain-tab.active{background:var(--elevated-2);border-color:var(--hairline-strong);color:var(--text)}
    .brain-editor{font-family:var(--mono);font-size:11.5px;min-height:330px;line-height:1.65;white-space:pre}
    .brain-meta{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
    .feed-item{border:1px solid var(--hairline);border-radius:10px;background:var(--panel);padding:10px 12px;min-width:0}
    .feed-item.unread{border-color:rgba(255,122,0,.24);background:linear-gradient(150deg,rgba(255,122,0,.06),var(--panel))}
    .feed-top{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
    .feed-title{font-weight:650;font-size:12px;min-width:0;overflow-wrap:anywhere}
    .feed-summary{color:var(--text-2);font-size:11.5px;margin-top:4px;overflow-wrap:anywhere}
    .feed-meta{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:7px;font-family:var(--mono);font-size:9px;color:var(--text-3)}
    .goal-item{border:1px solid var(--hairline);border-radius:10px;background:var(--panel);padding:10px 12px;min-width:0}
    .goal-title{font-weight:650;font-size:12px;overflow-wrap:anywhere}
    .goal-meta{display:flex;gap:6px;flex-wrap:wrap;margin-top:5px;font-family:var(--mono);font-size:9px;color:var(--text-3)}
    .apps-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;align-items:start}
    .app-card{border:1px solid var(--hairline);border-radius:12px;background:linear-gradient(170deg,rgba(22,25,34,.86),rgba(17,19,24,.94));padding:13px;min-width:0}
    .app-head{display:flex;align-items:center;gap:9px;min-width:0}
    .app-logo{width:32px;height:32px;border-radius:9px;display:grid;place-items:center;background:var(--solar-soft);border:1px solid var(--solar-line);color:var(--solar);flex:0 0 auto}
    .app-logo svg{width:16px;height:16px}
    .app-name{font-weight:700;font-size:12.5px;min-width:0;overflow-wrap:anywhere}
    .app-cap{font-family:var(--mono);font-size:9px;color:var(--text-3);margin-top:6px;overflow-wrap:anywhere}
    .action-row{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 0;border-top:1px dashed var(--hairline);min-width:0}
    .action-row:first-of-type{margin-top:8px}
    .action-name{min-width:0}
    .action-name code{font-family:var(--mono);font-size:10px;color:var(--text-2);overflow-wrap:anywhere}
    .action-desc{font-size:9.5px;color:var(--text-3)}
    .action-btns{display:flex;gap:4px;flex:0 0 auto}
    .channel-row{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 0;border-top:1px dashed var(--hairline);min-width:0}
    .channel-row:first-child{border-top:0}
    .channel-name{font-weight:600;font-size:11.5px;text-transform:capitalize}
    .channel-sub{font-family:var(--mono);font-size:9px;color:var(--text-3);overflow-wrap:anywhere}
    .mcp-tool{display:flex;align-items:flex-start;justify-content:space-between;gap:8px;border:1px solid var(--hairline);border-radius:8px;background:var(--panel);padding:8px 10px;min-width:0;cursor:pointer}
    .mcp-tool:hover{border-color:var(--azure)}
    .mcp-name{font-family:var(--mono);font-size:10.5px;color:var(--text);overflow-wrap:anywhere}
    .mcp-desc{font-size:9.5px;color:var(--text-3);margin-top:2px;overflow-wrap:anywhere}
    .pre{font-family:var(--mono);font-size:10px;color:var(--text-2);background:var(--canvas);border:1px solid var(--hairline);border-radius:8px;padding:9px;white-space:pre-wrap;overflow-wrap:anywhere;max-height:220px;overflow:auto}
    .toast{position:fixed;right:16px;bottom:16px;z-index:100;max-width:min(360px,calc(100vw - 32px));padding:10px 13px;border-radius:10px;border:1px solid var(--solar-line);background:rgba(22,25,34,.97);color:var(--text);font-size:11.5px;box-shadow:var(--shadow);opacity:0;transform:translateY(12px);pointer-events:none;transition:opacity .2s,transform .2s;overflow-wrap:anywhere}
    .toast.show{opacity:1;transform:translateY(0)}
    .toast.error{border-color:rgba(239,68,68,.55)}
    .toast.warn{border-color:rgba(245,158,11,.55)}
    @media (max-width:1279px){.app-body{grid-template-columns:220px minmax(0,1fr) 340px}.brand-tagline{max-width:190px}}
    @media (max-width:1119px){.app-body{grid-template-columns:220px minmax(0,1fr)}#rightPane{display:none}body.hands-focus #main{display:none}body.hands-focus #rightPane{display:flex;grid-column:1/-1;border-left:0}.apps-grid{grid-template-columns:minmax(0,1fr)}.persona-grid{grid-template-columns:minmax(0,1fr)}}
    @media (max-width:900px){.topbar{gap:9px;padding:0 10px}.menu-btn{display:inline-grid}.app-switcher{display:none}.brand-tagline{display:none}.brand-title span:first-child{max-width:96px}.voice-cta{padding:0 10px;height:32px;font-size:11px}.app-body{grid-template-columns:minmax(0,1fr)}.sidebar{position:fixed;top:0;left:0;bottom:0;width:276px;z-index:70;transform:translateX(-102%);transition:transform .22s cubic-bezier(.4,0,.2,1);box-shadow:var(--shadow)}body.drawer-open .sidebar{transform:translateX(0)}.grid-2{grid-template-columns:minmax(0,1fr)}.pane{padding:14px}.chat-scroll{padding:13px 14px 16px}.chat-head{padding:13px 14px 10px}.form-grid{grid-template-columns:minmax(0,1fr)}.screen-shell{height:340px}}
    @media (max-width:560px){.voice-cta span{display:none}.voice-cta{width:34px;padding:0;justify-content:center;border-radius:10px}.voice-cta::after{display:none}.avatar-orb{width:30px;height:30px}.brand-title{font-size:13px}.live-chip{display:none}.msg-body{max-width:92%}.voice-controls{gap:7px}.vc-btn{width:52px;height:52px}.vc-btn.danger{width:56px}.voice-selects{width:100%}.voice-selects select{flex:1;min-width:0}.hw-bar{grid-template-columns:repeat(2,minmax(0,1fr))}.composer-hint .optional{display:none}}
    @media (prefers-reduced-motion:reduce){*,*::before,*::after{animation-duration:.001ms!important;animation-iteration-count:1!important;transition-duration:.001ms!important;scroll-behavior:auto!important}}
  </style>
</head>
<body data-app="quanti-muse">
  <header class="topbar">
    <button class="icon-btn menu-btn" id="menuBtn" type="button" aria-label="Open navigation" aria-expanded="false">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h16"/></svg>
    </button>
    <div class="brand">
      <div class="avatar-orb" id="topOrb" aria-hidden="true"></div>
      <div class="brand-meta">
        <div class="brand-title"><span id="personaName">Quanti</span><span class="live-chip"><i></i>LIVE</span></div>
        <div class="brand-tagline" id="personaTagline">Personal agent studio</div>
      </div>
    </div>
    <nav class="app-switcher" id="appSwitcher" aria-label="QuantOS apps"></nav>
    <div class="top-actions">
      <button class="voice-cta" type="button" data-act="view" data-view="voice" aria-label="Open Live Voice">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M12 3v18M8 7v10M4 10v4M16 7v10M20 10v4"/></svg>
        <span>Live Voice</span>
      </button>
      <button class="icon-btn" type="button" data-act="refresh-all" aria-label="Refresh live state">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M20 11a8 8 0 1 0-2.34 5.66"/><path d="M20 4v7h-7"/></svg>
      </button>
    </div>
  </header>
  <div class="scrim" id="scrim"></div>
  <div class="app-body">
    <aside class="sidebar" id="sidebar" aria-label="Primary">
      <div class="side-nav" id="sideNav"></div>
      <div class="side-section">
        <div class="side-head"><span>Connected devices</span><span id="deviceCountLabel">0</span></div>
        <div class="device-list" id="deviceList"></div>
        <button class="ghost-btn" type="button" data-act="pair-jump">
          <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>
          Pair Device
        </button>
      </div>
      <div class="side-footer">
        <div class="field-mini"><label for="tenantInput">Tenant</label><input id="tenantInput" value="quant-foundation" spellcheck="false" /></div>
        <div class="field-mini"><label for="ownerInput">Owner</label><input id="ownerInput" value="founder-1" spellcheck="false" /></div>
        <div class="sse-row" id="sseRow"><span class="dot"></span><span id="sseText">events connecting…</span></div>
      </div>
    </aside>
    <main id="main">
      <section class="view active" id="view-chat" aria-label="Chat and Timeline">
        <div class="chat-col">
          <div class="chat-head">
            <div><h1>Chat &amp; Timeline</h1><p>Quanti plans, acts through your devices, and pauses for consent.</p></div>
            <div class="head-badges">
              <span class="badge azure" id="chatDeviceBadge">no device</span>
              <span class="badge green"><span class="dot"></span>MCP live</span>
            </div>
          </div>
          <div class="chat-scroll" id="chatScroll">
            <div class="inbox" id="inboxCards"></div>
            <div class="stack" id="chatMessages"></div>
            <div class="timeline" id="timeline"></div>
          </div>
          <div class="composer">
            <div class="composer-chips">
              <button class="chip" type="button" data-act="mention" data-alias="phone"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="7" y="2" width="10" height="20" rx="2"/><path d="M11 18h2"/></svg>@Phone</button>
              <button class="chip" type="button" data-act="mention" data-alias="pc"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/></svg>@PC</button>
              <button class="chip" type="button" data-act="mention" data-alias="browser"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a15 15 0 0 1 0 18M12 3a15 15 0 0 0 0 18"/></svg>@Browser</button>
            </div>
            <div class="composer-row">
              <div class="composer-input"><textarea id="chatInput" rows="1" placeholder="Ask Quanti… use @Phone or @PC to target a device" aria-label="Message Quanti"></textarea></div>
              <button class="mic-btn" type="button" data-act="view" data-view="voice" aria-label="Switch to Live Voice">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>
              </button>
              <button class="send-btn" type="button" data-act="chat-send" aria-label="Send message">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12l16-8-6 16-2.5-6L4 12z"/></svg>
              </button>
            </div>
            <div class="composer-hint"><span>Enter to send · Shift+Enter for a new line</span><span class="optional">Approvals stay scoped to you.</span></div>
          </div>
        </div>
      </section>
      <section class="view" id="view-voice" aria-label="Live Voice">
        <div class="voice-stage state-idle" id="voiceStage">
          <div class="voice-top">
            <div><h2>Live Voice</h2><p>Full-duplex conversation with real barge-in and device commands.</p></div>
            <div class="voice-selects">
              <select id="voicePreset" class="select" aria-label="Voice preset">
                <option value="preset:nova">Nova</option><option value="preset:aria">Aria</option>
                <option value="preset:rohan">Rohan</option><option value="preset:priya">Priya</option>
              </select>
              <select id="voiceLanguage" class="select" aria-label="Language">
                <option value="en-IN">English</option><option value="hi-Latn">Hinglish</option><option value="hi-IN">Hindi</option>
              </select>
            </div>
          </div>
          <div class="voice-center">
            <div class="orb-wrap"><div class="orb-halo" aria-hidden="true"></div><div class="voice-orb" id="voiceOrb" aria-hidden="true"></div></div>
            <div class="voice-state"><span class="dot"></span><span id="voiceStateText">Idle · tap mic to begin</span></div>
            <div class="captions" id="voiceCaptions" aria-live="polite"></div>
            <div class="voice-device-badge" id="voiceDeviceBadge"></div>
          </div>
          <div class="voice-input-row">
            <input class="input" id="voiceText" placeholder="Talk or type…" aria-label="Type a voice turn" />
            <button class="btn primary" type="button" data-act="voice-send-text">Send</button>
          </div>
          <div class="voice-controls">
            <button class="vc-btn" type="button" data-act="voice-mic" id="voiceMicBtn" aria-label="Toggle microphone">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg><span>Mic</span>
            </button>
            <button class="vc-btn" type="button" data-act="voice-interrupt" aria-label="Interrupt Quanti">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg><span>Barge-in</span>
            </button>
            <button class="vc-btn" type="button" data-act="voice-preview" aria-label="Toggle hands preview">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><rect x="7" y="2" width="10" height="20" rx="2"/><path d="M11 18h2"/></svg><span>Hands</span>
            </button>
            <button class="vc-btn danger" type="button" data-act="voice-end" aria-label="End voice call">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M4 14c4-3 12-3 16 0l-2 3-3-1-1 3h-4l-1-3-3 1-2-3z"/></svg><span>End</span>
            </button>
          </div>
          <div class="voice-preview" id="voicePreview" hidden></div>
          <div class="voice-note">Browser speech recognition and synthesis run locally. Audio is never uploaded by this page.</div>
        </div>
      </section>
      <section class="view" id="view-hands" aria-label="Device Hands">
        <div class="pane">
          <div class="page-head">
            <div><h1>Device Hands</h1><p>Live screen control across paired phones and desktops. Every tap is a real command, and irreversible actions stop for consent.</p></div>
            <div class="head-badges"><span class="badge orange">consent gated</span><span class="badge azure" id="handsDeviceBadge">no device</span></div>
          </div>
          <div id="handsOverview" class="grid-2"></div>
          <div class="card" style="margin-top:14px;">
            <div class="card-head"><span class="card-title">Command audit</span><button class="btn sm" type="button" data-act="refresh-commands">Refresh</button></div>
            <div class="card-body" id="handsAuditFull"></div>
          </div>
        </div>
      </section>
      <section class="view" id="view-goals" aria-label="Goals and Feed">
        <div class="pane">
          <div class="page-head">
            <div><h1>Goals &amp; Feed</h1><p>Background routines run through OpenClaw heartbeats. The morning briefing collects what changed.</p></div>
            <div class="head-badges"><span class="badge orange" id="feedUnreadBadge">0 unread</span></div>
          </div>
          <div class="grid-2">
            <div class="card">
              <div class="card-head"><span class="card-title">Morning briefing</span><button class="btn sm" type="button" data-act="refresh-feed">Refresh</button></div>
              <div class="card-body" id="feedList"></div>
            </div>
            <div class="card">
              <div class="card-head"><span class="card-title">Autonomous goals</span><span class="badge" id="goalCountBadge">0</span></div>
              <div class="card-body">
                <div id="goalList" class="stack"></div>
                <div style="border-top:1px dashed var(--hairline);padding-top:10px;">
                  <div class="field" style="margin-bottom:6px;"><label for="goalTitle">New goal</label><input class="input" id="goalTitle" placeholder="Morning inbox brief" /></div>
                  <div class="field" style="margin-bottom:6px;"><textarea class="textarea" id="goalInstruction" rows="2" placeholder="Summarize unread mail and post a digest."></textarea></div>
                  <div class="form-grid">
                    <div class="field"><label for="goalInterval">Every (seconds)</label><input class="input" id="goalInterval" type="number" min="1" value="3600" inputmode="numeric" /></div>
                    <div class="field"><label for="goalAlias">Device alias</label><input class="input" id="goalAlias" placeholder="phone" /></div>
                  </div>
                  <button class="btn primary full" type="button" data-act="goal-create" style="margin-top:8px;">Create goal</button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>
      <section class="view" id="view-brain" aria-label="Markdown Brain">
        <div class="pane">
          <div class="page-head">
            <div><h1>Markdown Brain</h1><p>Editable SOUL, USER, MEMORY and GOALS files sync into Hermes semantic recall on every save.</p></div>
            <div class="head-badges"><span class="badge green">Hermes synced</span></div>
          </div>
          <div class="persona-grid">
            <div class="card">
              <div class="card-head"><span class="card-title">Persona</span><span class="badge orange" id="personaBadge">live</span></div>
              <div class="card-body">
                <div class="field"><label for="personaNameInput">Agent name</label><input class="input" id="personaNameInput" value="Quanti" /></div>
                <div class="field"><label for="personaTaglineInput">Tagline</label><input class="input" id="personaTaglineInput" value="A calm, curious, and capable personal AI companion." /></div>
                <div class="field"><label for="personaAvatarInput">Avatar preset</label>
                  <select class="select" id="personaAvatarInput">
                    <option value="iridescent-orb">Iridescent Orb</option><option value="solar-spark">Solar Spark</option>
                    <option value="cyber-dragon">Cyber Dragon</option><option value="minimal-ring">Minimal Ring</option>
                  </select>
                </div>
                <div class="form-grid">
                  <div class="field"><label for="personaVoiceInput">Voice</label>
                    <select class="select" id="personaVoiceInput">
                      <option value="preset:nova">Nova</option><option value="preset:aria">Aria</option>
                      <option value="preset:rohan">Rohan</option><option value="preset:priya">Priya</option>
                    </select>
                  </div>
                  <div class="field"><label for="personaProactivityInput">Proactivity</label>
                    <select class="select" id="personaProactivityInput">
                      <option value="quiet">Quiet</option><option value="balanced">Balanced</option><option value="proactive">Proactive</option>
                    </select>
                  </div>
                </div>
                <button class="btn primary full" type="button" data-act="persona-save">Save persona</button>
                <div class="mono" id="personaMeta"></div>
              </div>
            </div>
            <div class="card">
              <div class="card-head"><span class="card-title">Brain files</span><span class="badge" id="brainMetaBadge">v1</span></div>
              <div class="card-body">
                <div class="brain-tabs" id="brainTabs">
                  <button class="brain-tab active" type="button" data-act="brain-tab" data-name="SOUL.md">SOUL.md</button>
                  <button class="brain-tab" type="button" data-act="brain-tab" data-name="USER.md">USER.md</button>
                  <button class="brain-tab" type="button" data-act="brain-tab" data-name="MEMORY.md">MEMORY.md</button>
                  <button class="brain-tab" type="button" data-act="brain-tab" data-name="GOALS.md">GOALS.md</button>
                </div>
                <textarea class="textarea brain-editor" id="brainEditor" spellcheck="false" aria-label="Brain markdown editor"></textarea>
                <div class="spread">
                  <div class="brain-meta"><span class="badge" id="brainVersionBadge">v1</span><span class="mono" id="brainSha">sha256 —</span></div>
                  <button class="btn primary" type="button" data-act="brain-save">Save to Brain</button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>
      <section class="view" id="view-apps" aria-label="QuantOS and Channels">
        <div class="pane">
          <div class="page-head">
            <div><h1>QuantOS &amp; Channels</h1><p>Five first-party apps with live read testers and approval-gated write actions. Chat bridges register signed webhooks.</p></div>
            <div class="head-badges"><span class="badge azure" id="appsCountBadge">0 apps</span></div>
          </div>
          <div class="apps-grid" id="appsGrid"></div>
          <div class="card" style="margin-top:14px;">
            <div class="card-head"><span class="card-title">Chat bridges</span><span class="badge" id="channelCountBadge">0</span></div>
            <div class="card-body">
              <div id="channelsList" class="stack"></div>
              <div class="form-grid" style="margin-top:8px;">
                <div class="field"><label for="channelSelect">Channel</label>
                  <select class="select" id="channelSelect"><option value="telegram">Telegram</option><option value="quantchat">QuantChat</option><option value="quantmail">QuantMail</option></select>
                </div>
                <div class="field"><label for="channelChatId">External chat id</label><input class="input" id="channelChatId" placeholder="chat-1234" /></div>
                <div class="field full"><label for="channelSecret">Webhook secret</label><input class="input" id="channelSecret" type="password" placeholder="stored as a SHA-256 hash" autocomplete="off" /></div>
              </div>
              <button class="btn primary" type="button" data-act="channel-create">Register bridge</button>
            </div>
          </div>
        </div>
      </section>
      <section class="view" id="view-approvals" aria-label="Approvals and MCP">
        <div class="pane">
          <div class="page-head">
            <div><h1>Approvals &amp; MCP</h1><p>Scoped consent for device actions, plus the live cross-app MCP catalog and OpenClaw daemon controls.</p></div>
            <div class="head-badges"><span class="badge amber" id="approvalCountBadge">0 pending</span><button class="btn sm" type="button" data-act="refresh-approvals">Refresh</button></div>
          </div>
          <div class="grid-2">
            <div class="stack">
              <div class="card"><div class="card-head"><span class="card-title">Device approvals</span><span class="badge" id="museApprovalBadge">0</span></div><div class="card-body" id="approvalsList"></div></div>
              <div class="card"><div class="card-head"><span class="card-title">MCP consent cards</span><span class="badge" id="mcpApprovalBadge">0</span></div><div class="card-body" id="mcpApprovalsList"></div></div>
              <div class="card">
                <div class="card-head"><span class="card-title">OpenClaw &amp; Hermes</span></div>
                <div class="card-body">
                  <div class="row"><input class="input" id="heartbeatName" value="Sovereign Health Check" style="flex:1;min-width:0;" aria-label="Heartbeat name" /><button class="btn" type="button" data-act="heartbeat-add">Register</button></div>
                  <button class="btn azure full" type="button" data-act="openclaw-tick">Run daemon tick now</button>
                  <div class="row"><input class="input" id="memoryQuery" placeholder="Recall Hermes memory…" style="flex:1;min-width:0;" aria-label="Memory query" /><button class="btn" type="button" data-act="memory-recall">Recall</button></div>
                  <div id="memoryResults" class="stack"></div>
                  <pre class="pre" id="openclawOut">Daemon output appears here.</pre>
                </div>
              </div>
            </div>
            <div class="card">
              <div class="card-head"><span class="card-title">Live MCP catalog</span><span class="badge green" id="mcpCountBadge">0 tools</span></div>
              <div class="card-body">
                <div class="row"><input class="input" id="mcpFilter" placeholder="Filter tools…" style="flex:1;min-width:0;" aria-label="Filter MCP tools" /></div>
                <div id="mcpList" class="stack" style="max-height:360px;overflow-y:auto;"></div>
                <div class="form-grid" style="margin-top:6px;">
                  <div class="field"><label for="mcpServer">Server</label><input class="input" id="mcpServer" placeholder="quant-mail" /></div>
                  <div class="field"><label for="mcpTool">Tool</label><input class="input" id="mcpTool" placeholder="mail_search" /></div>
                  <div class="field full"><label for="mcpArgs">Arguments (JSON)</label><textarea class="textarea" id="mcpArgs" rows="3" spellcheck="false">{"ownerId":"founder-1","q":""}</textarea></div>
                </div>
                <button class="btn primary full" type="button" data-act="mcp-exec">Invoke live MCP tool</button>
                <pre class="pre" id="mcpOut">Destructive tools pause with HTTP 202 and a consent card.</pre>
              </div>
            </div>
          </div>
        </div>
      </section>
    </main>
    <aside id="rightPane" aria-label="Quanti Hands">
      <div class="rp-head">
        <div class="rp-title">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="7" y="2" width="10" height="20" rx="2"/><path d="M11 18h2"/></svg>
          <span>Quanti Hands</span><span class="badge" id="handsModeBadge">idle</span>
        </div>
        <select class="select" id="activeDeviceSelect" aria-label="Active device"><option value="">No device paired</option></select>
      </div>
      <div class="rp-body">
        <div class="pair-row">
          <button class="btn sm" type="button" data-act="pair-demo-phone">Pair demo phone</button>
          <button class="btn sm" type="button" data-act="pair-toggle">Custom…</button>
        </div>
        <div class="pair-form" id="pairForm" hidden>
          <input class="input" id="pairAlias" placeholder="alias (phone)" />
          <input class="input" id="pairName" placeholder="Display name" />
          <select class="select" id="pairPlatform"><option value="android">Android</option><option value="desktop">Desktop</option><option value="ios">iOS</option><option value="browser">Browser</option></select>
          <input class="input" id="pairApps" placeholder="allowed apps, comma separated" />
          <button class="btn primary full" type="button" data-act="pair-custom">Pair device</button>
        </div>
        <div class="screen-shell">
          <div class="screen-frame" id="screenFrame">
            <div class="screen" id="screenCanvas"></div>
            <div class="ripple-layer" id="rippleLayer"></div>
          </div>
          <div class="screen-empty" id="screenEmpty">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="6" y="2" width="12" height="20" rx="3"/><path d="M10 18h4"/></svg>
            <strong style="color:var(--text-2);font-size:11.5px;">No live frame yet</strong>
            <span>Pair a device, then tap the screen to send a real tap command.</span>
          </div>
        </div>
        <div class="screen-meta"><span id="frameMeta">frame —</span><button class="btn sm" type="button" data-act="refresh-devices">Refresh frame</button></div>
        <div class="hw-bar">
          <button class="hw-btn" type="button" data-act="hw-back"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M15 5l-7 7 7 7"/></svg>Back</button>
          <button class="hw-btn" type="button" data-act="hw-home"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 11l8-7 8 7v9H4z"/></svg>Home</button>
          <button class="hw-btn" type="button" data-act="hw-screenshot"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="6" width="18" height="14" rx="2"/><circle cx="12" cy="13" r="3"/></svg>Screen</button>
          <button class="hw-btn" type="button" data-act="hw-tree"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 6h16M4 12h10M4 18h13"/></svg>Tree</button>
          <button class="hw-btn gate" type="button" data-act="hw-approval">Test gate</button>
          <button class="hw-btn gate" type="button" data-act="hw-handoff">Test handoff</button>
          <button class="hw-btn" type="button" data-act="hw-recents">Recents</button>
          <button class="hw-btn" type="button" data-act="hw-swipe-up">Swipe up</button>
        </div>
        <div class="type-row">
          <input class="input" id="typeText" placeholder="Type text into the focused field" aria-label="Text to type on device" />
          <button class="btn sm" type="button" data-act="hw-type">Type</button>
        </div>
        <div class="rp-section-title"><span>Command audit</span><span id="auditCount">0</span></div>
        <div class="audit-list" id="handsAudit"></div>
      </div>
    </aside>
  </div>
  <div class="toast" id="toast" role="status" aria-live="polite"></div>
  <script>
    (function () {
      "use strict";
      var ICON = {
        chat:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5h16v11H9l-5 4V5z"/><path d="M8 9h8M8 12h5"/></svg>',
        wave:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M12 3v18M8 7v10M4 10v4M16 7v10M20 10v4"/></svg>',
        phone:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="7" y="2" width="10" height="20" rx="2"/><path d="M11 18h2"/></svg>',
        spark:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1"/><circle cx="12" cy="12" r="3.4"/></svg>',
        brain:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M9 4a3 3 0 0 0-3 3v1a3 3 0 0 0-1 5.8V16a3 3 0 0 0 4 2.8V20h3V4H9z"/><path d="M15 4a3 3 0 0 1 3 3v1a3 3 0 0 1 1 5.8V16a3 3 0 0 1-4 2.8V20h-3"/></svg>',
        grid:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>',
        shield:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l8 3v6c0 5-3.6 7.8-8 9-4.4-1.2-8-4-8-9V6l8-3z"/><path d="M9 12l2 2 4-4"/></svg>',
        check:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12l4 4 10-10"/></svg>',
        clock:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
        alert:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 3l9 17H3L12 3z"/><path d="M12 9v5M12 17h.01"/></svg>',
        lock:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="5" y="10" width="14" height="10" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg>',
        mail:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 7l9 6 9-6"/></svg>',
        laptop:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/></svg>',
        globe:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a15 15 0 0 1 0 18M12 3a15 15 0 0 0 0 18"/></svg>',
        dots:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="6" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="18" cy="12" r="1"/></svg>'
      };
      var NAV = [
        { id:'chat', label:'Chat & Timeline', icon:'chat' },
        { id:'voice', label:'Live Voice', icon:'wave' },
        { id:'hands', label:'Device Hands', icon:'phone' },
        { id:'goals', label:'Goals & Feed', icon:'spark' },
        { id:'brain', label:'Markdown Brain', icon:'brain' },
        { id:'apps', label:'QuantOS & Channels', icon:'grid' },
        { id:'approvals', label:'Approvals & MCP', icon:'shield' }
      ];
      var APP_PILLS = [
        { id:'quant-mail', label:'QuantMail', icon:'mail' },
        { id:'quant-zing', label:'QuantZing', icon:'spark' },
        { id:'quant-git', label:'QuantGit', icon:'dots' },
        { id:'quant-y', label:'Quanty', icon:'globe' },
        { id:'quant-cooks', label:'QuantCooks', icon:'grid' }
      ];
      var state = {
        tenantId:'quant-foundation', ownerId:'founder-1', view:'chat', sessionToken:null,
        appApprovals:{},
        persona:null, devices:[], activeDeviceId:null, commands:[], approvals:[],
        handoffs:[], mcpApprovals:[], goals:[], feed:[], apps:[], channels:[],
        mcpTools:[], brainFiles:{}, brainTab:'SOUL.md', messages:[], captions:[],
        voiceSession:null, voiceState:'idle', micOn:false, recognition:null,
        analyser:null, audioCtx:null, audioStream:null, ampRaf:0,
        sse:null, sseOpen:false, sseRetry:0, handsPreview:false, lastDetected:null, errors:{}
      };
      function el(id) { return document.getElementById(id); }
      function esc(value) {
        return String(value == null ? '' : value)
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;')
          .replace(/'/g, '&#39;');
      }
      function arr(data, keys) {
        if (Array.isArray(data)) return data;
        if (!data || typeof data !== 'object') return [];
        for (var i = 0; i < keys.length; i += 1) {
          if (Array.isArray(data[keys[i]])) return data[keys[i]];
        }
        if (data.data && typeof data.data === 'object') return arr(data.data, keys);
        return [];
      }
      function one(data, keys) {
        if (!data || typeof data !== 'object') return null;
        for (var i = 0; i < keys.length; i += 1) {
          var candidate = data[keys[i]];
          if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) return candidate;
        }
        if (data.data && typeof data.data === 'object') return one(data.data, keys);
        return null;
      }
      function scopeQuery() {
        return '?tenantId=' + encodeURIComponent(state.tenantId) + '&ownerId=' + encodeURIComponent(state.ownerId);
      }
      function scopedBody(extra) {
        var body = { tenantId: state.tenantId, ownerId: state.ownerId };
        if (extra) {
          for (var key in extra) {
            if (Object.prototype.hasOwnProperty.call(extra, key)) body[key] = extra[key];
          }
        }
        return body;
      }
      async function ensureSession() {
        var data = await api('/v1/muse/session', {
          method: 'POST',
          noAuth: true,
          body: { tenantId: state.tenantId, ownerId: state.ownerId }
        });
        state.sessionToken = data && data.token ? String(data.token) : null;
        if (!state.sessionToken) throw new Error('Session token was not issued');
        return state.sessionToken;
      }
      async function api(path, options) {
        var opts = options || {};
        var init = { method: opts.method || 'GET', headers: { accept: 'application/json' }, credentials: 'same-origin' };
        if (state.sessionToken && !opts.noAuth && path.indexOf('/v1/muse/') === 0) {
          init.headers.authorization = 'Bearer ' + state.sessionToken;
        }
        if (opts.body !== undefined) {
          init.headers['content-type'] = 'application/json';
          init.body = typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body);
        }
        var res = await fetch(path, init);
        var text = await res.text();
        var data = null;
        if (text) {
          try { data = JSON.parse(text); } catch (err) { data = text; }
        }
        if (!res.ok) {
          var error = new Error('HTTP ' + res.status);
          error.status = res.status;
          error.data = data;
          throw error;
        }
        return data;
      }
      function toast(message, kind) {
        var node = el('toast');
        node.textContent = message;
        node.className = 'toast show' + (kind ? ' ' + kind : '');
        clearTimeout(node._timer);
        node._timer = setTimeout(function () { node.className = 'toast'; }, 3200);
      }
      function fmtTime(value) {
        if (!value) return '';
        var date = new Date(value);
        if (isNaN(date.getTime())) return '';
        return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      }
      function truncate(value, max) {
        var text = String(value == null ? '' : value);
        return text.length > max ? text.slice(0, max - 1) + '…' : text;
      }
      function platformIcon(platform) {
        if (platform === 'desktop') return ICON.laptop;
        if (platform === 'browser') return ICON.globe;
        return ICON.phone;
      }
      function activeDevice() {
        for (var i = 0; i < state.devices.length; i += 1) {
          if (state.devices[i].deviceId === state.activeDeviceId) return state.devices[i];
        }
        return state.devices.length ? state.devices[0] : null;
      }
      function currentFrame() {
        var device = activeDevice();
        return device && device.latestFrame ? device.latestFrame : null;
      }
      function targetApp(device) {
        if (!device) return '';
        if (Array.isArray(device.allowedApps) && device.allowedApps.length) return device.allowedApps[0];
        if (device.latestFrame && device.latestFrame.activeApp) return device.latestFrame.activeApp;
        return 'com.quant.muse';
      }
      function aliasOf(device) { return device && device.alias ? '@' + device.alias : ''; }
      function emptyNote(title, detail) {
        return '<div class="empty"><strong>' + esc(title) + '</strong>' + esc(detail) + '</div>';
      }
      function renderNav() {
        el('sideNav').innerHTML = '<div class="side-label">Studio</div>' + NAV.map(function (item) {
          var badgeKey = item.id === 'approvals' ? 'approvals' : item.id === 'goals' ? 'feed' : item.id === 'hands' ? 'devices' : '';
          return '<button class="nav-item' + (state.view === item.id ? ' active' : '') + '" type="button" data-act="view" data-view="' + item.id + '">' +
            ICON[item.icon] + '<span class="nav-text">' + esc(item.label) + '</span>' +
            '<span class="nav-badge" data-count="' + badgeKey + '"></span></button>';
        }).join('');
        updateCounts();
      }
      function renderAppSwitcher() {
        el('appSwitcher').innerHTML = APP_PILLS.map(function (app) {
          return '<button class="app-pill" type="button" data-act="open-app" data-app="' + esc(app.id) + '">' + ICON[app.icon] + esc(app.label) + '</button>';
        }).join('');
      }
      function updateCounts() {
        var pending = state.approvals.filter(function (a) { return a.status === 'pending'; }).length;
        var unread = state.feed.filter(function (f) { return !f.read; }).length;
        var counts = { approvals: pending, feed: unread, devices: state.devices.length };
        Array.prototype.forEach.call(document.querySelectorAll('[data-count]'), function (node) {
          var value = counts[node.getAttribute('data-count')];
          node.textContent = value ? String(value) : '';
          node.className = 'nav-badge' + (value ? ' hot' : '');
        });
        el('deviceCountLabel').textContent = String(state.devices.length);
        el('approvalCountBadge').textContent = pending + ' pending';
        el('feedUnreadBadge').textContent = unread + ' unread';
        el('appsCountBadge').textContent = state.apps.length + ' apps';
        el('channelCountBadge').textContent = String(state.channels.length);
        el('goalCountBadge').textContent = String(state.goals.length);
        el('museApprovalBadge').textContent = String(state.approvals.length);
        el('mcpApprovalBadge').textContent = String(state.mcpApprovals.length);
        el('mcpCountBadge').textContent = state.mcpTools.length + ' tools';
      }
      function renderChrome() {
        var persona = state.persona || { name:'Quanti', tagline:'Personal agent studio', avatarPreset:'iridescent-orb' };
        el('personaName').textContent = persona.name || 'Quanti';
        el('personaTagline').textContent = persona.tagline || '';
        el('topOrb').className = 'avatar-orb preset-' + (persona.avatarPreset || 'iridescent-orb');
        var device = activeDevice();
        var badge = el('chatDeviceBadge');
        badge.textContent = device ? aliasOf(device) + ' · ' + device.platform : 'no device';
        badge.className = 'badge ' + (device ? 'green' : 'azure');
        el('handsDeviceBadge').textContent = device ? aliasOf(device) + ' · ' + device.platform : 'no device';
      }
      function renderDevices() {
        var list = el('deviceList');
        if (!state.devices.length) {
          list.innerHTML = '<div class="mono" style="padding:2px 10px 6px;">0 paired devices.</div>';
        } else {
          list.innerHTML = state.devices.map(function (device) {
            var active = device.deviceId === state.activeDeviceId;
            return '<button class="device-row' + (active ? ' active' : '') + '" type="button" data-act="select-device" data-id="' + esc(device.deviceId) + '">' +
              platformIcon(device.platform) +
              '<span class="dev-meta"><span class="dev-name">' + esc(device.name || device.alias) + '</span>' +
              '<span class="dev-sub">' + esc('@' + device.alias) + ' · ' + esc(device.status) + '</span></span>' +
              '<span class="dot ' + esc(device.status) + '"></span></button>';
          }).join('');
        }
        var select = el('activeDeviceSelect');
        select.innerHTML = state.devices.length ? state.devices.map(function (device) {
          return '<option value="' + esc(device.deviceId) + '"' + (device.deviceId === state.activeDeviceId ? ' selected' : '') + '>' + esc('@' + device.alias + ' · ' + device.name) + '</option>';
        }).join('') : '<option value="">No device paired</option>';
        renderChrome();
        renderHands();
        renderHandsOverview();
      }
      function svgMirror(frame) {
        var width = Number(frame.width) > 0 ? Number(frame.width) : 1080;
        var height = Number(frame.height) > 0 ? Number(frame.height) : 2340;
        var nodes = Array.isArray(frame.tree) ? frame.tree : [];
        var body = [
          '<rect x="0" y="0" width="' + width + '" height="' + height + '" fill="#0B0D12"/>',
          '<rect x="0" y="0" width="' + width + '" height="' + Math.round(height * 0.055) + '" fill="#10131A"/>',
          '<text x="' + Math.round(width * 0.5) + '" y="' + Math.round(height * 0.038) + '" fill="#8B93A5" font-size="' + Math.round(width * 0.026) + '" font-family="monospace" text-anchor="middle">' + esc(truncate(frame.activeApp || 'device', 40)) + '</text>'
        ];
        nodes.slice(0, 120).forEach(function (node) {
          var bounds = node && node.bounds ? node.bounds : {};
          var x = Math.max(0, Number(bounds.x) || 0);
          var y = Math.max(0, Number(bounds.y) || 0);
          var w = Math.max(1, Number(bounds.width) || 0);
          var h = Math.max(1, Number(bounds.height) || 0);
          var label = node.text || node.contentDesc || '';
          var fill = 'rgba(255,255,255,0.035)';
          var stroke = '#232A38';
          if (node.editable === true) { fill = 'rgba(56,189,248,0.10)'; stroke = 'rgba(56,189,248,0.45)'; }
          else if (node.isPassword === true || node.sensitive === true) { fill = 'rgba(239,68,68,0.12)'; stroke = 'rgba(239,68,68,0.5)'; }
          else if (node.clickable === true) { fill = 'rgba(255,122,0,0.08)'; stroke = 'rgba(255,122,0,0.4)'; }
          body.push('<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" rx="' + Math.round(Math.min(w, h) * 0.12) + '" fill="' + fill + '" stroke="' + stroke + '" stroke-width="' + Math.max(1, Math.round(width * 0.0016)) + '"/>');
          if (label) {
            var size = Math.max(9, Math.min(Math.round(height * 0.018), Math.round(h * 0.52)));
            body.push('<text x="' + (x + Math.round(size * 0.5)) + '" y="' + (y + Math.round(h * 0.62)) + '" fill="#E7EAF0" font-size="' + size + '" font-family="system-ui, sans-serif">' + esc(truncate(label, 26)) + '</text>');
          }
        });
        return '<svg class="screen-svg" viewBox="0 0 ' + width + ' ' + height + '" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Live device screen mirror">' + body.join('') + '</svg>';
      }
      function renderHands() {
        var device = activeDevice();
        var frame = currentFrame();
        var frameNode = el('screenFrame');
        var canvas = el('screenCanvas');
        var empty = el('screenEmpty');
        var meta = el('frameMeta');
        var mode = el('handsModeBadge');
        if (!frame) {
          canvas.innerHTML = '';
          empty.hidden = false;
          frameNode.style.display = 'none';
          meta.textContent = device ? 'frame — waiting for companion' : 'frame — no device';
          mode.textContent = device ? 'paired' : 'idle';
          mode.className = 'badge ' + (device ? 'azure' : '');
          return;
        }
        frameNode.style.display = '';
        empty.hidden = true;
        frameNode.className = 'screen-frame' + (device.platform === 'desktop' || device.platform === 'browser' ? ' desktop' : '');
        frameNode.style.aspectRatio = (frame.width || 9) + ' / ' + (frame.height || 19);
        if (frame.imageDataUrl) {
          canvas.innerHTML = '<img alt="Live device frame for ' + esc(device.alias) + '" src="' + esc(frame.imageDataUrl) + '" />';
        } else {
          canvas.innerHTML = svgMirror(frame);
        }
        meta.textContent = 'frame ' + (frame.width || '?') + '×' + (frame.height || '?') + ' · ' + (frame.tree ? frame.tree.length : 0) + ' nodes · ' + fmtTime(frame.capturedAt);
        mode.textContent = device.status === 'online' ? 'live' : String(device.status);
        mode.className = 'badge ' + (device.status === 'online' ? 'green' : device.status === 'handoff_waiting_user' ? 'amber' : '');
        renderVoicePreview();
      }
      function renderHandsOverview() {
        var host = el('handsOverview');
        if (!host) return;
        if (!state.devices.length) {
          host.innerHTML = '<div class="card pad"><div class="card-title">' + ICON.phone + ' No device paired</div><div class="muted" style="margin-top:6px;">Pair a demo phone from the Quanti Hands rail. Android pairing always requires an explicit app allowlist.</div></div>' +
            '<div class="card pad"><div class="card-title">' + ICON.lock + ' Safety model</div><div class="muted" style="margin-top:6px;">Sensitive fields pause for a private handoff. Destructive actions need scoped approval: once, this chat, or always.</div></div>';
          return;
        }
        host.innerHTML = state.devices.map(function (device) {
          return '<div class="card pad"><div class="spread"><div class="card-title">' + platformIcon(device.platform) + esc(device.name) + '</div><span class="dot ' + esc(device.status) + '"></span></div>' +
            '<div class="mono" style="margin-top:6px;">' + esc('@' + device.alias) + ' · ' + esc(device.platform) + ' · ' + esc(device.status) + '</div>' +
            '<div class="mono">' + esc((device.allowedApps || []).join(', ') || 'no app allowlist') + '</div>' +
            '<button class="btn sm full" type="button" data-act="select-device" data-id="' + esc(device.deviceId) + '" style="margin-top:8px;">Open in Hands</button></div>';
        }).join('');
      }
      function statusClass(status) {
        if (status === 'completed' || status === 'approved' || status === 'online' || status === 'executed') return 'green';
        if (status === 'pending' || status === 'pending_approval' || status === 'running') return 'amber';
        if (status === 'denied' || status === 'failed' || status === 'expired' || status === 'cancelled') return 'red';
        return 'azure';
      }
      function statusBadge(status) {
        return '<span class="badge ' + statusClass(status) + '">' + esc(status) + '</span>';
      }
      function renderAudit() {
        var list = el('handsAudit');
        var full = el('handsAuditFull');
        el('auditCount').textContent = String(state.commands.length);
        if (!state.commands.length) {
          var note = emptyNote('No commands yet', 'Tap the phone screen or use the hardware bar. Every command is audited.');
          list.innerHTML = note;
          if (full) full.innerHTML = note;
          return;
        }
        var rows = state.commands.slice().reverse().slice(0, 40).map(function (command) {
          return '<div class="audit-row"><div class="audit-top"><span class="audit-kind">' + esc(command.kind) + '</span>' + statusBadge(command.status) + '</div>' +
            '<div class="audit-detail">' + esc(command.detail || '') + '</div>' +
            '<div class="audit-detail">' + esc(fmtTime(command.createdAt)) + ' · ' + esc(truncate(command.commandId, 22)) + '</div></div>';
        }).join('');
        list.innerHTML = rows;
        if (full) full.innerHTML = rows;
      }
      function approvalCard(approval, compact) {
        var pending = approval.status === 'pending';
        var actions = pending
          ? '<div class="approval-actions">' +
            '<button class="btn green sm" type="button" data-act="decide" data-id="' + esc(approval.approvalId) + '" data-decision="approve" data-scope="once">Approve Once</button>' +
            '<button class="btn azure sm" type="button" data-act="decide" data-id="' + esc(approval.approvalId) + '" data-decision="approve" data-scope="this_chat">This Chat</button>' +
            '<button class="btn sm" type="button" data-act="decide" data-id="' + esc(approval.approvalId) + '" data-decision="approve" data-scope="always">Always</button>' +
            '<button class="btn deny sm" type="button" data-act="decide" data-id="' + esc(approval.approvalId) + '" data-decision="deny">Deny</button>' +
            '</div>' : '<div class="approval-actions">' + statusBadge(approval.status) + (approval.scope ? '<span class="badge">' + esc(approval.scope) + '</span>' : '') + '</div>';
        return '<div class="approval-card"><div class="approval-top"><span class="approval-kind">' + ICON.lock + esc(approval.kind || 'action') + '</span>' + statusBadge(approval.status) + '</div>' +
          '<div class="approval-title">' + esc(approval.targetApp || 'device') + ' · ' + esc(approval.detail || '') + '</div>' +
          '<div class="approval-detail">' + esc(approval.reason || '') + '</div>' +
          (compact ? '' : '<div class="mono" style="margin-top:6px;">device ' + esc(truncate(approval.deviceId, 26)) + ' · expires ' + esc(fmtTime(approval.expiresAt)) + '</div>') +
          actions + '<div class="approval-note">Approval signature is verified server-side before the command can run.</div></div>';
      }
      function handoffCard(handoff) {
        return '<div class="handoff-banner"><div class="handoff-head">' + ICON.alert + ' Sensitive field handoff</div>' +
          '<div class="handoff-copy">Quanti paused so you can type privately — credentials never enter AI.</div>' +
          '<span class="handoff-label">' + esc(handoff.detectedLabel || handoff.reason || 'password / OTP / CAPTCHA') + '</span>' +
          '<div class="approval-actions">' +
          '<button class="btn green sm" type="button" data-act="handoff" data-id="' + esc(handoff.handoffId) + '" data-action="resume">Done — Resume Agent</button>' +
          '<button class="btn deny sm" type="button" data-act="handoff" data-id="' + esc(handoff.handoffId) + '" data-action="cancel">Cancel</button>' +
          '</div><div class="approval-note">' + esc(handoff.reason || '') + '</div></div>';
      }
      function renderInbox() {
        var pending = state.approvals.filter(function (a) { return a.status === 'pending'; });
        var waiting = state.handoffs.filter(function (h) { return h.status === 'waiting_user'; });
        var host = el('inboxCards');
        if (!pending.length && !waiting.length) {
          host.innerHTML = '<div class="muted" style="font-size:11px;">Nothing needs consent right now. Quanti pauses here before anything irreversible.</div>';
        } else {
          host.innerHTML = waiting.map(handoffCard).join('') + pending.map(function (a) { return approvalCard(a, true); }).join('');
        }
      }
      function renderChat() {
        var persona = state.persona || { name:'Quanti' };
        el('chatMessages').innerHTML = state.messages.map(function (message) {
          var isUser = message.role === 'user';
          return '<div class="msg ' + (isUser ? 'user' : 'agent') + '"><div class="msg-avatar">' + (isUser ? 'Y' : 'Q') + '</div>' +
            '<div class="msg-body"><div class="msg-meta"><span class="msg-name">' + esc(isUser ? 'You' : (persona.name || 'Quanti')) + '</span><span>' + esc(fmtTime(message.at)) + '</span></div>' +
            '<div class="msg-text">' + esc(message.text) + '</div></div></div>';
        }).join('');
        var steps = [];
        state.approvals.forEach(function (a) {
          steps.push({ at: a.createdAt, cls: a.status === 'pending' ? 'pending' : a.status === 'approved' ? 'done' : 'fail', icon: ICON.lock, title: 'Approval · ' + a.kind + ' on ' + a.targetApp, detail: a.detail, meta: [a.status] });
        });
        state.handoffs.forEach(function (h) {
          steps.push({ at: h.createdAt, cls: h.status === 'waiting_user' ? 'pending' : h.status === 'resumed' ? 'done' : 'fail', icon: ICON.alert, title: 'Handoff · ' + (h.detectedLabel || 'sensitive field'), detail: h.reason, meta: [h.status] });
        });
        state.commands.forEach(function (c) {
          steps.push({ at: c.createdAt, cls: c.status === 'completed' ? 'done' : c.status === 'failed' || c.status === 'denied' ? 'fail' : 'pending', icon: c.status === 'completed' ? ICON.check : ICON.clock, title: c.kind + ' · ' + (c.detail || ''), detail: c.error || '', meta: [c.status, fmtTime(c.createdAt)] });
        });
        steps.sort(function (a, b) { return new Date(a.at || 0).getTime() - new Date(b.at || 0).getTime(); });
        var visible = steps.slice(-30);
        el('timeline').innerHTML = '<div class="timeline-head">' + ICON.clock + ' Activity timeline</div>' + (visible.length ? visible.map(function (step) {
          return '<div class="step ' + step.cls + '"><div class="step-rail"><div class="step-dot">' + step.icon + '</div></div>' +
            '<div class="step-content"><div class="step-title">' + esc(step.title) + '</div>' +
            '<div class="step-meta">' + step.meta.map(function (m) { return esc(m); }).join(' · ') + (step.detail ? ' · ' + esc(truncate(step.detail, 90)) : '') + '</div></div></div>';
        }).join('') : '<div class="muted">No actions yet. Commands, approvals and handoffs appear here in order.</div>');
        updateCounts();
      }
      function renderApprovalsView() {
        var host = el('approvalsList');
        if (!state.approvals.length) {
          host.innerHTML = emptyNote('No device approvals', 'Use Test gate in Quanti Hands to create a real pending approval.');
        } else {
          host.innerHTML = state.approvals.slice().reverse().map(function (a) { return approvalCard(a, false); }).join('');
        }
        var mcpHost = el('mcpApprovalsList');
        if (!state.mcpApprovals.length) {
          mcpHost.innerHTML = emptyNote('No MCP consent cards', 'Invoke a destructive MCP tool to generate a 202 consent card.');
        } else {
          mcpHost.innerHTML = state.mcpApprovals.slice().reverse().map(function (c) {
            var pending = c.status === 'PENDING_APPROVAL';
            return '<div class="approval-card"><div class="approval-top"><span class="approval-kind">' + ICON.shield + esc(c.toolName) + '</span>' + statusBadge(String(c.status || '').toLowerCase()) + '</div>' +
              '<div class="approval-detail">' + esc(c.serverId || '') + ' · ' + esc(truncate(c.approvalId, 34)) + '</div>' +
              (pending ? '<div class="approval-actions"><button class="btn green sm" type="button" data-act="mcp-approve" data-id="' + esc(c.approvalId) + '">Approve &amp; Execute</button><button class="btn deny sm" type="button" data-act="mcp-reject" data-id="' + esc(c.approvalId) + '">Reject</button></div>' : '') + '</div>';
          }).join('');
        }
      }
      function scrollChat() {
        var node = el('chatScroll');
        if (node) node.scrollTop = node.scrollHeight;
      }
      async function loadPersona() {
        try {
          var data = await api('/v1/muse/persona' + scopeQuery());
          var persona = one(data, ['persona']) || data;
          if (persona && persona.name) state.persona = persona;
          delete state.errors.persona;
        } catch (err) { state.errors.persona = err.status || 0; }
        renderChrome();
        renderPersonaForm();
      }
      async function loadDevices() {
        try {
          var data = await api('/v1/muse/devices' + scopeQuery());
          state.devices = arr(data, ['devices']);
          delete state.errors.devices;
          var found = false;
          for (var i = 0; i < state.devices.length; i += 1) {
            if (state.devices[i].deviceId === state.activeDeviceId) found = true;
          }
          if (!found) state.activeDeviceId = state.devices.length ? state.devices[0].deviceId : null;
        } catch (err) { state.errors.devices = err.status || 0; state.devices = []; }
        renderDevices();
        renderHandsOverview();
        renderVoicePreview();
        updateCounts();
      }
      async function loadCommands() {
        var device = activeDevice();
        if (!device) { state.commands = []; renderAudit(); return; }
        try {
          var data = await api('/v1/muse/devices/' + encodeURIComponent(device.deviceId) + '/commands' + scopeQuery());
          state.commands = arr(data, ['commands']);
          delete state.errors.commands;
        } catch (err) { state.errors.commands = err.status || 0; }
        renderAudit();
        renderChat();
      }
      async function loadApprovals() {
        try {
          var data = await api('/v1/muse/approvals' + scopeQuery());
          state.approvals = arr(data, ['approvals']);
          delete state.errors.approvals;
        } catch (err) { state.errors.approvals = err.status || 0; }
        try {
          var mcp = await api('/v1/approvals?ownerId=' + encodeURIComponent(state.ownerId));
          state.mcpApprovals = arr(mcp, ['approvals']);
        } catch (err2) { state.mcpApprovals = []; }
        renderInbox();
        renderApprovalsView();
        renderChat();
        updateCounts();
      }
      async function loadHandoffs() {
        try {
          var data = await api('/v1/muse/handoffs' + scopeQuery());
          state.handoffs = arr(data, ['handoffs']);
          delete state.errors.handoffs;
        } catch (err) { state.errors.handoffs = err.status || 0; }
        renderInbox();
        renderChat();
      }
      async function loadGoals() {
        try {
          var data = await api('/v1/muse/goals' + scopeQuery());
          state.goals = arr(data, ['goals']);
          delete state.errors.goals;
        } catch (err) { state.errors.goals = err.status || 0; }
        renderGoals();
        updateCounts();
      }
      async function loadFeed() {
        try {
          var data = await api('/v1/muse/feed' + scopeQuery());
          state.feed = arr(data, ['items', 'feed']);
          delete state.errors.feed;
        } catch (err) { state.errors.feed = err.status || 0; }
        renderFeed();
        updateCounts();
      }
      async function loadApps() {
        try {
          var data = await api('/v1/muse/apps' + scopeQuery());
          state.apps = arr(data, ['apps']);
          delete state.errors.apps;
        } catch (err) { state.errors.apps = err.status || 0; }
        renderApps();
        updateCounts();
      }
      async function loadChannels() {
        try {
          var data = await api('/v1/muse/channels' + scopeQuery());
          state.channels = arr(data, ['channels', 'bridges']);
          delete state.errors.channels;
        } catch (err) { state.errors.channels = err.status || 0; }
        renderChannels();
        updateCounts();
      }
      async function loadBrain() {
        try {
          var data = await api('/v1/muse/brain' + scopeQuery());
          var files = arr(data, ['files']);
          state.brainFiles = {};
          files.forEach(function (file) { if (file && file.name) state.brainFiles[file.name] = file; });
          delete state.errors.brain;
        } catch (err) { state.errors.brain = err.status || 0; }
        renderBrain();
      }
      async function loadMcpTools() {
        try {
          var data = await api('/v1/mcp/tools');
          state.mcpTools = arr(data, ['tools']);
        } catch (err) { state.mcpTools = []; }
        renderMcpTools();
        updateCounts();
      }
      function renderPersonaForm() {
        var persona = state.persona;
        if (!persona) return;
        el('personaNameInput').value = persona.name || 'Quanti';
        el('personaTaglineInput').value = persona.tagline || '';
        el('personaAvatarInput').value = persona.avatarPreset || 'iridescent-orb';
        el('personaVoiceInput').value = persona.voiceId || 'preset:nova';
        el('personaProactivityInput').value = persona.proactivity || 'balanced';
        el('personaMeta').textContent = 'updated ' + (persona.updatedAt || '—') + ' · ' + (persona.language || 'en-IN');
        if (persona.voiceId) el('voicePreset').value = persona.voiceId;
        if (persona.language) {
          var options = el('voiceLanguage').options;
          for (var i = 0; i < options.length; i += 1) {
            if (options[i].value === persona.language) el('voiceLanguage').value = persona.language;
          }
        }
      }
      function renderBrain() {
        var names = ['SOUL.md', 'USER.md', 'MEMORY.md', 'GOALS.md'];
        Array.prototype.forEach.call(document.querySelectorAll('.brain-tab'), function (tab) {
          tab.className = 'brain-tab' + (tab.getAttribute('data-name') === state.brainTab ? ' active' : '');
        });
        var file = state.brainFiles[state.brainTab] || null;
        var editor = el('brainEditor');
        if (document.activeElement !== editor) editor.value = file ? String(file.content || '') : '';
        if (!file) {
          editor.placeholder = state.errors.brain ? 'Muse brain endpoint unavailable (HTTP ' + state.errors.brain + ').' : 'Brain file not loaded.';
        } else {
          editor.placeholder = '';
        }
        el('brainVersionBadge').textContent = file ? 'v' + String(file.version || 1) : 'v—';
        el('brainMetaBadge').textContent = file ? 'v' + String(file.version || 1) : 'v—';
        el('brainSha').textContent = 'sha256 ' + (file && file.sha256 ? truncate(file.sha256, 18) : '—');
        var tabs = el('brainTabs');
        if (tabs) {
          Array.prototype.forEach.call(tabs.children, function (tab) {
            var name = tab.getAttribute('data-name');
            tab.textContent = name + (state.brainFiles[name] ? ' ·' : '');
          });
        }
      }
      function renderFeed() {
        var host = el('feedList');
        if (!state.feed.length) {
          host.innerHTML = emptyNote('No briefing items', state.errors.feed ? 'Feed endpoint unavailable (HTTP ' + state.errors.feed + ').' : 'Run a goal or publish a digest to fill the morning feed.');
          return;
        }
        host.innerHTML = state.feed.slice().reverse().map(function (item) {
          return '<div class="feed-item' + (item.read ? '' : ' unread') + '"><div class="feed-top"><span class="feed-title">' + esc(item.title) + '</span>' + statusBadge(item.category || 'update') + '</div>' +
            '<div class="feed-summary">' + esc(item.summary) + '</div>' +
            '<div class="feed-meta"><span>' + esc(item.sourceApp || '') + '</span><span>' + esc(fmtTime(item.createdAt)) + '</span>' +
            (item.read ? '<span>read</span>' : '<button class="btn sm" type="button" data-act="feed-read" data-id="' + esc(item.feedId) + '">Mark Read</button>') + '</div></div>';
        }).join('');
      }
      function renderGoals() {
        var host = el('goalList');
        if (!state.goals.length) {
          host.innerHTML = '<div class="muted">No autonomous goals yet. Create one below; it registers a real OpenClaw heartbeat.</div>';
          return;
        }
        host.innerHTML = state.goals.map(function (goal) {
          return '<div class="goal-item"><div class="spread"><span class="goal-title">' + esc(goal.title) + '</span>' + statusBadge(goal.status) + '</div>' +
            '<div class="feed-summary">' + esc(goal.instruction) + '</div>' +
            '<div class="goal-meta"><span>' + esc(goal.scheduleLabel || goal.intervalMs + ' ms') + '</span><span>runs ' + esc(goal.runCount || 0) + '</span>' +
            (goal.targetDeviceAlias ? '<span>' + esc('@' + goal.targetDeviceAlias) + '</span>' : '') + '<span>' + esc(fmtTime(goal.lastRunAt)) + '</span></div>' +
            '<div class="approval-actions"><button class="btn sm" type="button" data-act="goal-run" data-id="' + esc(goal.goalId) + '">Run Now</button></div>' +
            (goal.lastSummary ? '<div class="mono" style="margin-top:5px;">' + esc(truncate(goal.lastSummary, 140)) + '</div>' : '') + '</div>';
        }).join('');
      }
      function renderApps() {
        var host = el('appsGrid');
        if (!state.apps.length) {
          host.innerHTML = emptyNote('QuantOS apps unavailable', state.errors.apps ? 'Apps endpoint unavailable (HTTP ' + state.errors.apps + ').' : 'No apps returned by the live registry.');
          return;
        }
        host.innerHTML = state.apps.map(function (app) {
          var actions = Array.isArray(app.actions) ? app.actions : [];
          return '<div class="app-card"><div class="app-head"><div class="app-logo">' + ICON.grid + '</div><div style="min-width:0;"><div class="app-name">' + esc(app.name) + '</div><div class="mono">' + esc(app.authMode || 'QuantID OIDC PKCE') + '</div></div></div>' +
            '<div class="app-cap">' + esc((app.capabilities || []).join(' · ')) + '</div>' +
            actions.map(function (action) {
              var destructive = action.risk === 'destructive';
              var ticket = state.appApprovals[app.appId + ':' + action.action];
              var buttons = '<button class="btn sm" type="button" data-act="app-invoke" data-app="' + esc(app.appId) + '" data-action="' + esc(action.action) + '">Test Gate</button>';
              if (destructive && ticket && ticket.approvalTicketId) {
                buttons += '<button class="btn sm green" type="button" data-act="app-confirm" data-ticket="' + esc(ticket.approvalTicketId) + '">Confirm Destructive Action</button>';
              }
              return '<div class="action-row"><div class="action-name"><code>' + esc(action.action) + '</code><div class="action-desc">' + esc(action.description) + '</div></div><div class="action-btns">' + buttons + '</div></div>';
            }).join('') + '</div>';
        }).join('');
        updateCounts();
      }
      function renderChannels() {
        var host = el('channelsList');
        if (!state.channels.length) {
          host.innerHTML = '<div class="muted">No chat bridges registered. Telegram, QuantChat and QuantMail webhooks are signed with a per-bridge secret.</div>';
          return;
        }
        host.innerHTML = state.channels.map(function (bridge) {
          return '<div class="channel-row"><div style="min-width:0;"><div class="channel-name">' + esc(bridge.channel) + '</div>' +
            '<div class="channel-sub">' + esc(bridge.externalChatId) + ' · ' + esc(truncate(bridge.webhookSecretHash || '', 18)) + '</div></div>' +
            '<span class="badge ' + (bridge.enabled ? 'green' : '') + '">' + esc(bridge.enabled ? 'enabled' : 'disabled') + '</span></div>';
        }).join('');
      }
      function renderMcpTools() {
        var filter = (el('mcpFilter') ? el('mcpFilter').value : '').toLowerCase();
        var tools = state.mcpTools.filter(function (tool) {
          return !filter || (tool.name || '').toLowerCase().indexOf(filter) !== -1 || (tool.description || '').toLowerCase().indexOf(filter) !== -1;
        });
        var host = el('mcpList');
        if (!tools.length) {
          host.innerHTML = '<div class="muted">No MCP tools match.</div>';
          return;
        }
        host.innerHTML = tools.map(function (tool) {
          return '<div class="mcp-tool" data-act="pick-tool" data-server="' + esc(tool.serverId || '') + '" data-tool="' + esc(tool.name) + '"><div style="min-width:0;">' +
            '<div class="mcp-name">' + esc(tool.name) + '</div><div class="mcp-desc">' + esc(truncate(tool.description || '', 120)) + '</div></div>' +
            statusBadge(tool.approvalRequired ? 'approval gated' : (tool.category || 'read')) + '</div>';
        }).join('');
      }
      function renderVoicePreview() {
        var host = el('voicePreview');
        if (!host || !state.handsPreview) return;
        var device = activeDevice();
        var frame = currentFrame();
        if (!device) { host.innerHTML = '<div class="mono">No device paired.</div>'; return; }
        if (frame && frame.imageDataUrl) {
          host.innerHTML = '<img alt="Hands preview" src="' + esc(frame.imageDataUrl) + '" /><div class="mono">' + esc('@' + device.alias + ' · ' + device.status) + '</div>';
        } else {
          host.innerHTML = '<div class="mono">' + esc('@' + device.alias + ' · ' + device.status + ' · ' + (frame ? frame.tree.length + ' nodes' : 'no frame')) + '</div>';
        }
      }
      function scheduleRefresh(type) {
        clearTimeout(state._refreshTimer);
        state._refreshTimer = setTimeout(function () {
          if (!type || type.indexOf('device') === 0) loadDevices();
          if (!type || type.indexOf('command') === 0 || type.indexOf('approval') === 0) { loadCommands(); loadApprovals(); }
          if (!type || type.indexOf('handoff') === 0) loadHandoffs();
          if (!type || type.indexOf('goal') === 0) loadGoals();
          if (!type || type.indexOf('feed') === 0) loadFeed();
        }, 320);
      }
      function handleSse(raw, named) {
        var data = null;
        try { data = JSON.parse(raw); } catch (err) { return; }
        var type = named || data.type || data.event || 'message';
        scheduleRefresh(type);
      }
      function connectSse() {
        if (typeof window.EventSource !== 'function') {
          el('sseText').textContent = 'events unsupported in this browser';
          return;
        }
        if (state.sse) { try { state.sse.close(); } catch (e1) {} }
        if (!state.sessionToken) {
          el('sseText').textContent = 'events waiting for session…';
          return;
        }
        try {
          state.sse = new EventSource('/v1/muse/events?token=' + encodeURIComponent(state.sessionToken));
        } catch (err) {
          el('sseText').textContent = 'events unavailable';
          return;
        }
        el('sseText').textContent = 'events connecting…';
        state.sse.onopen = function () {
          state.sseOpen = true;
          state.sseRetry = 0;
          el('sseRow').className = 'sse-row on';
          el('sseText').textContent = 'live events connected';
        };
        state.sse.onerror = function () {
          state.sseOpen = false;
          el('sseRow').className = 'sse-row';
          el('sseText').textContent = 'events reconnecting…';
        };
        state.sse.onmessage = function (event) { handleSse(event.data, ''); };
        ['device.frame','device.paired','device.heartbeat','command.pending_approval','command.queued','command.completed','command.failed','approval.decided','approval.expired','handoff.required','handoff.resumed','handoff.cancelled','goal.updated','feed.published'].forEach(function (name) {
          state.sse.addEventListener(name, function (event) { handleSse(event.data, name); });
        });
      }
      function upsert(list, item, key) {
        if (!item || !item[key]) return;
        for (var i = 0; i < list.length; i += 1) {
          if (list[i][key] === item[key]) { list[i] = item; return; }
        }
        list.push(item);
      }
      async function pairDevice(payload) {
        try {
          var device = await api('/v1/muse/devices/pair', { method: 'POST', body: scopedBody(payload) });
          var created = one(device, ['device']) || device;
          if (created && created.deviceId) state.activeDeviceId = created.deviceId;
          await loadDevices();
          toast('Device paired: ' + (created && created.alias ? '@' + created.alias : payload.alias));
        } catch (err) {
          toast('Pairing failed: ' + (err.status || 'network') + (err.data && err.data.message ? ' · ' + err.data.message : ''), 'error');
        }
      }
      function pairDemoPhone() {
        pairDevice({
          name: 'Demo Android Phone',
          alias: 'phone',
          platform: 'android',
          allowedApps: ['com.android.settings', 'com.quant.mail', 'com.quant.zing', 'com.android.chrome'],
          capabilities: ['tap', 'swipe', 'type', 'screenshot', 'read_tree'],
          batteryPct: 82,
          osVersion: 'Android 15'
        });
      }
      async function dispatchCommand(kind, detail, extra) {
        var device = activeDevice();
        if (!device) {
          toast('Pair a device first.', 'warn');
          return null;
        }
        var payload = scopedBody({
          deviceId: device.deviceId,
          kind: kind,
          targetApp: targetApp(device),
          detail: detail,
          sourceSurface: 'quanti-muse-ui',
          chatId: 'muse-chat'
        });
        var options = extra || {};
        if (options.params) payload.params = options.params;
        if (options.sensitiveHint) payload.sensitiveHint = true;
        try {
          var data = await api('/v1/muse/devices/' + encodeURIComponent(device.deviceId) + '/commands', { method: 'POST', body: payload });
          var command = one(data, ['command']);
          var approval = one(data, ['approval']);
          var handoff = one(data, ['handoff']);
          if (approval) upsert(state.approvals, approval, 'approvalId');
          if (handoff) upsert(state.handoffs, handoff, 'handoffId');
          if (handoff) toast('Sensitive screen: private handoff opened.', 'warn');
          else if (approval) toast('Approval required: consent card created.', 'warn');
          else toast('Command ' + (command ? command.status : 'queued') + '.');
          renderInbox();
          renderChat();
          await Promise.all([loadCommands(), loadApprovals(), loadHandoffs(), loadDevices()]);
          return data;
        } catch (err) {
          var reason = err.data && err.data.message ? err.data.message : ('HTTP ' + (err.status || 'network'));
          toast('Command failed: ' + reason, 'error');
          return null;
        }
      }
      function showRipple(clientX, clientY) {
        var frame = el('screenFrame');
        var layer = el('rippleLayer');
        if (!frame || !layer) return;
        var rect = frame.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        var ripple = document.createElement('span');
        ripple.className = 'tap-ripple';
        ripple.style.left = String(((clientX - rect.left) / rect.width) * 100) + '%';
        ripple.style.top = String(((clientY - rect.top) / rect.height) * 100) + '%';
        layer.appendChild(ripple);
        setTimeout(function () {
          if (ripple.parentNode) ripple.parentNode.removeChild(ripple);
        }, 680);
      }
      function handleScreenTap(event) {
        var frame = currentFrame();
        if (!frame) return;
        var frameNode = el('screenFrame');
        var rect = frameNode.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        var px = (event.clientX - rect.left) / rect.width;
        var py = (event.clientY - rect.top) / rect.height;
        if (px < 0 || px > 1 || py < 0 || py > 1) return;
        showRipple(event.clientX, event.clientY);
        var x = Math.round(px * (frame.width || 1080));
        var y = Math.round(py * (frame.height || 2340));
        dispatchCommand('tap', 'Tap at ' + x + ', ' + y, { params: { x: x, y: y } });
      }
      function pickReply(data) {
        if (data == null) return '';
        if (typeof data === 'string') return data;
        var value = data.content || data.message || data.reply || data.text || data.answer;
        if (typeof value === 'string' && value.trim()) return value;
        if (value && typeof value === 'object') { try { return JSON.stringify(value, null, 2); } catch (e) { return String(value); } }
        try { return JSON.stringify(data, null, 2); } catch (e2) { return String(data); }
      }
      function deviceForMention(alias) {
        var normalized = String(alias || '').toLowerCase();
        for (var i = 0; i < state.devices.length; i += 1) {
          if (String(state.devices[i].alias || '').toLowerCase() === normalized) return state.devices[i];
        }
        var platform = normalized === 'phone' ? 'android' : normalized === 'pc' ? 'desktop' : normalized;
        for (var j = 0; j < state.devices.length; j += 1) {
          if (state.devices[j].platform === platform) return state.devices[j];
        }
        return null;
      }
      async function sendChat() {
        var input = el('chatInput');
        var text = input.value.trim();
        if (!text) return;
        input.value = '';
        state.messages.push({ role: 'user', text: text, at: Date.now() });
        if (state.messages.length > 60) state.messages.shift();
        renderChat();
        scrollChat();
        var mention = text.match(/@([A-Za-z0-9_.-]+)/);
        if (mention) {
          var target = deviceForMention(mention[1]);
          if (target) {
            state.activeDeviceId = target.deviceId;
            dispatchCommand('read_tree', 'Read screen context for ' + aliasOf(target) + ' before the request');
          }
        }
        var history = state.messages.slice(-12).map(function (message) {
          return { role: message.role === 'user' ? 'user' : 'assistant', content: message.text };
        });
        try {
          var data = await api('/v1/agent/reason', {
            method: 'POST',
            body: {
              ownerId: state.ownerId,
              tenantId: state.tenantId,
              messages: [{ role: 'system', content: 'You are Quanti, a concise personal agent. Mention actions you take and ask for consent before irreversible steps.' }].concat(history),
              includeMemoryContext: true,
              includeSkillContext: true
            }
          });
          var reply = pickReply(data);
          state.messages.push({ role: 'agent', text: reply || 'No reply content returned by the router.', at: Date.now() });
        } catch (err) {
          var detail = err.data && err.data.message ? err.data.message : ('HTTP ' + (err.status || 'network'));
          state.messages.push({ role: 'agent', text: 'Router unavailable (' + detail + '). Your message was captured locally; no model reply was generated.', at: Date.now() });
        }
        renderChat();
        scrollChat();
      }
      async function decideApproval(approvalId, decision, scope) {
        try {
          var body = scopedBody({ approvalId: approvalId, decision: decision });
          if (scope) body.scope = scope;
          await api('/v1/muse/approvals/' + encodeURIComponent(approvalId) + '/decide', { method: 'POST', body: body });
          toast(decision === 'deny' ? 'Approval denied.' : 'Approved (' + (scope || 'once') + ').');
          await Promise.all([loadApprovals(), loadCommands(), loadDevices()]);
        } catch (err) {
          toast('Approval failed: ' + (err.status || 'network'), 'error');
        }
      }
      async function resumeHandoff(handoffId, action) {
        try {
          await api('/v1/muse/handoffs/' + encodeURIComponent(handoffId) + '/resume', {
            method: 'POST',
            body: scopedBody({ handoffId: handoffId, action: action })
          });
          toast(action === 'resume' ? 'Agent resumed.' : 'Handoff cancelled.', action === 'resume' ? '' : 'warn');
          await Promise.all([loadHandoffs(), loadCommands(), loadDevices()]);
        } catch (err) {
          toast('Handoff failed: ' + (err.status || 'network'), 'error');
        }
      }
      async function runGoal(goalId) {
        try {
          await api('/v1/muse/goals/' + encodeURIComponent(goalId) + '/run', { method: 'POST', body: scopedBody({}) });
          toast('Goal run completed.');
          await Promise.all([loadGoals(), loadFeed()]);
        } catch (err) {
          toast('Goal run failed: ' + (err.status || 'network'), 'error');
        }
      }
      async function createGoal() {
        var title = el('goalTitle').value.trim();
        var instruction = el('goalInstruction').value.trim();
        var seconds = Number(el('goalInterval').value || 0);
        if (!title || !instruction) { toast('Title and instruction are required.', 'warn'); return; }
        if (!(seconds > 0)) { toast('Interval must be at least 1 second.', 'warn'); return; }
        var payload = {
          title: title,
          instruction: instruction,
          intervalMs: Math.round(seconds * 1000),
          scheduleLabel: 'every ' + seconds + 's'
        };
        var alias = el('goalAlias').value.trim();
        if (alias) payload.targetDeviceAlias = alias;
        try {
          await api('/v1/muse/goals', { method: 'POST', body: scopedBody(payload) });
          el('goalTitle').value = '';
          el('goalInstruction').value = '';
          toast('Goal created and heartbeat registered.');
          await loadGoals();
        } catch (err) {
          toast('Goal creation failed: ' + (err.status || 'network'), 'error');
        }
      }
      async function markFeedRead(feedId) {
        try {
          await api('/v1/muse/feed/' + encodeURIComponent(feedId) + '/read', { method: 'POST', body: scopedBody({}) });
          await loadFeed();
        } catch (err) {
          toast('Mark read failed: ' + (err.status || 'network'), 'error');
        }
      }
      async function invokeApp(appId, action) {
        try {
          var data = await api('/v1/muse/apps/' + encodeURIComponent(appId) + '/invoke', {
            method: 'POST',
            body: scopedBody({ appId: appId, action: action, payload: {} })
          });
          var result = one(data, ['result']) || data;
          if (result && result.status === 'approval_required') {
            state.appApprovals[appId + ':' + action] = result;
            renderApps();
            toast(result.approvalReason || 'Confirm Destructive Action to continue.', 'warn');
          } else {
            toast('Executed: ' + (result && (result.summary || result.status) ? (result.summary || result.status) : 'ok'));
          }
        } catch (err) {
          toast('App action failed: ' + (err.status || 'network'), 'error');
        }
      }
      async function confirmApp(ticketId) {
        if (!ticketId) return;
        try {
          var data = await api('/v1/muse/apps/approvals/' + encodeURIComponent(ticketId) + '/confirm', {
            method: 'POST',
            body: scopedBody({ approvalTicketId: ticketId })
          });
          var result = one(data, ['result']) || data;
          for (var key in state.appApprovals) {
            if (state.appApprovals[key] && state.appApprovals[key].approvalTicketId === ticketId) delete state.appApprovals[key];
          }
          renderApps();
          toast('Executed: ' + (result && (result.summary || result.status) ? (result.summary || result.status) : 'ok'));
        } catch (err) {
          var reason = err.data && err.data.message ? err.data.message : ('HTTP ' + (err.status || 'network'));
          toast('Confirmation failed: ' + reason, 'error');
        }
      }
      async function registerChannel() {
        var channel = el('channelSelect').value;
        var chatId = el('channelChatId').value.trim();
        var secret = el('channelSecret').value;
        if (!chatId || !secret) { toast('Chat id and webhook secret are required.', 'warn'); return; }
        try {
          await api('/v1/muse/channels', { method: 'POST', body: scopedBody({ channel: channel, webhookSecret: secret, externalChatId: chatId }) });
          el('channelChatId').value = '';
          el('channelSecret').value = '';
          toast('Chat bridge registered.');
          await loadChannels();
        } catch (err) {
          toast('Bridge registration failed: ' + (err.status || 'network'), 'error');
        }
      }
      async function savePersona() {
        var payload = {
          name: el('personaNameInput').value.trim(),
          tagline: el('personaTaglineInput').value.trim(),
          avatarPreset: el('personaAvatarInput').value,
          voiceId: el('personaVoiceInput').value,
          proactivity: el('personaProactivityInput').value
        };
        try {
          var data = await api('/v1/muse/persona', { method: 'PUT', body: scopedBody(payload) });
          var persona = one(data, ['persona']) || data;
          if (persona && persona.name) state.persona = persona;
          renderChrome();
          renderPersonaForm();
          toast('Persona saved.');
        } catch (err) {
          toast('Persona save failed: ' + (err.status || 'network'), 'error');
        }
      }
      async function saveBrain() {
        var content = el('brainEditor').value;
        try {
          var data = await api('/v1/muse/brain/' + encodeURIComponent(state.brainTab), { method: 'PUT', body: scopedBody({ content: content }) });
          var file = one(data, ['file']) || data;
          if (file && file.name) state.brainFiles[file.name] = file;
          renderBrain();
          toast(state.brainTab + ' saved and synced to Hermes.');
        } catch (err) {
          toast('Brain save failed: ' + (err.status || 'network'), 'error');
        }
      }
      async function executeMcp() {
        var out = el('mcpOut');
        var toolName = el('mcpTool').value.trim();
        if (!toolName) { toast('Pick or enter an MCP tool.', 'warn'); return; }
        var args = {};
        try { args = JSON.parse(el('mcpArgs').value || '{}'); } catch (err) { toast('Arguments must be valid JSON.', 'error'); return; }
        out.textContent = 'Invoking ' + toolName + '…';
        try {
          var data = await api('/v1/agent/execute-tool', {
            method: 'POST',
            body: { ownerId: state.ownerId, serverId: el('mcpServer').value.trim() || undefined, toolName: toolName, arguments: args }
          });
          out.textContent = JSON.stringify(data, null, 2);
          if (data && data.status === 'PENDING_APPROVAL') { toast('Paused for approval (202).', 'warn'); await loadApprovals(); }
        } catch (err) {
          out.textContent = 'HTTP ' + (err.status || 'network') + '\\n' + JSON.stringify(err.data || {}, null, 2);
        }
      }
      async function mcpDecision(approvalId, approve) {
        try {
          await api('/v1/approvals/' + encodeURIComponent(approvalId) + '/' + (approve ? 'approve' : 'reject'), {
            method: 'POST',
            body: { ownerId: state.ownerId, reason: approve ? 'Approved in Quanti Muse UI' : 'Rejected in Quanti Muse UI' }
          });
          toast(approve ? 'Consent card approved.' : 'Consent card rejected.');
          await loadApprovals();
        } catch (err) {
          toast('MCP approval failed: ' + (err.status || 'network'), 'error');
        }
      }
      async function registerHeartbeat() {
        var name = el('heartbeatName').value.trim();
        if (!name) { toast('Heartbeat name is required.', 'warn'); return; }
        try {
          await api('/v1/heartbeats', { method: 'POST', body: { ownerId: state.ownerId, name: name, intervalMs: 60000, notificationTier: 'ROUTINE' } });
          toast('Heartbeat registered.');
        } catch (err) { toast('Heartbeat failed: ' + (err.status || 'network'), 'error'); }
      }
      async function daemonTick() {
        try {
          var data = await api('/v1/heartbeats/tick', { method: 'POST', body: { ownerId: state.ownerId, force: true } });
          el('openclawOut').textContent = JSON.stringify(data, null, 2);
          toast('Daemon tick executed.');
        } catch (err) { toast('Daemon tick failed: ' + (err.status || 'network'), 'error'); }
      }
      async function recallMemory() {
        var q = el('memoryQuery').value.trim();
        try {
          var data = await api('/v1/memory/recall?ownerId=' + encodeURIComponent(state.ownerId) + '&q=' + encodeURIComponent(q));
          var results = arr(data, ['results']);
          el('memoryResults').innerHTML = results.length ? results.map(function (row) {
            var memory = row.memory || row;
            return '<div class="audit-row"><div class="audit-kind">' + esc(memory.topicKey || memory.category || 'memory') + '</div><div class="audit-detail">' + esc(truncate(memory.content, 180)) + '</div></div>';
          }).join('') : '<div class="muted">No memories matched.</div>';
        } catch (err) { toast('Recall failed: ' + (err.status || 'network'), 'error'); }
      }
      function voiceLanguageCode() { return el('voiceLanguage').value || 'en-IN'; }
      function voicePresetId() { return el('voicePreset').value || 'preset:nova'; }
      function renderCaptions() {
        var host = el('voiceCaptions');
        if (!state.captions.length) {
          host.innerHTML = '<div class="caption-line dim">Tap the mic or type below. Quanti replies out loud and can act on @Phone or @PC.</div>';
          return;
        }
        host.innerHTML = state.captions.slice(-6).map(function (line, index, list) {
          var cls = line.role === 'user' ? 'caption-line user' : (index === list.length - 1 ? 'caption-line' : 'caption-line dim');
          return '<div class="' + cls + '">' + esc(line.text) + '</div>';
        }).join('');
      }
      function renderVoice() {
        var stage = el('voiceStage');
        stage.className = 'voice-stage state-' + state.voiceState;
        var labels = { idle:'Idle · tap mic to begin', listening:'Listening', thinking:'Thinking', speaking:'Speaking', interrupted:'Interrupted' };
        el('voiceStateText').textContent = labels[state.voiceState] || state.voiceState;
        el('voiceMicBtn').className = 'vc-btn' + (state.micOn ? ' active' : '');
        renderCaptions();
        el('voiceDeviceBadge').innerHTML = state.lastDetected
          ? '<span class="badge azure">' + esc('@' + state.lastDetected.alias + ' · ' + truncate(state.lastDetected.instruction, 42)) + '</span>'
          : '';
      }
      async function ensureVoiceSession() {
        if (state.voiceSession) return state.voiceSession;
        var data = await api('/v1/muse/voice/sessions', {
          method: 'POST',
          body: scopedBody({
            asrEngine: 'browser-native',
            ttsEngine: 'browser-native',
            voiceId: voicePresetId(),
            language: voiceLanguageCode(),
            retainMicAudio: false
          })
        });
        state.voiceSession = one(data, ['session']) || data;
        return state.voiceSession;
      }
      function speakReply(text) {
        if (!text || typeof window.speechSynthesis === 'undefined') return;
        try {
          window.speechSynthesis.cancel();
          var utterance = new SpeechSynthesisUtterance(text);
          utterance.lang = voiceLanguageCode();
          utterance.rate = 1;
          var voices = window.speechSynthesis.getVoices ? window.speechSynthesis.getVoices() : [];
          for (var i = 0; i < voices.length; i += 1) {
            if (voices[i].lang && voices[i].lang.toLowerCase().indexOf(voiceLanguageCode().slice(0, 2)) === 0) { utterance.voice = voices[i]; break; }
          }
          utterance.onstart = function () { state.voiceState = 'speaking'; renderVoice(); };
          utterance.onend = function () { state.voiceState = state.micOn ? 'listening' : 'idle'; renderVoice(); };
          window.speechSynthesis.speak(utterance);
        } catch (err) { state.voiceState = 'listening'; renderVoice(); }
      }
      async function submitVoiceTurn(transcript) {
        if (!transcript || !transcript.trim()) return;
        state.voiceState = 'thinking';
        renderVoice();
        state.captions.push({ role: 'user', text: transcript, at: Date.now() });
        renderCaptions();
        try {
          var session = await ensureVoiceSession();
          var data = await api('/v1/muse/voice/sessions/' + encodeURIComponent(session.sessionId) + '/turn', {
            method: 'POST',
            body: scopedBody({ sessionId: session.sessionId, transcript: transcript, language: voiceLanguageCode() })
          });
          var updated = one(data, ['session']);
          if (updated && updated.sessionId) state.voiceSession = updated;
          var assistant = one(data, ['assistantTurn']);
          var reply = assistant && assistant.transcript ? assistant.transcript : pickReply(data);
          if (reply) state.captions.push({ role: 'assistant', text: reply, at: Date.now() });
          if (state.captions.length > 14) state.captions = state.captions.slice(-14);
          var detected = data ? data.detectedDeviceCommand || (one(data, ['result']) || {}).detectedDeviceCommand : null;
          if (detected && detected.alias) {
            state.lastDetected = detected;
            state.messages.push({ role: 'agent', text: 'Voice command for @' + detected.alias + ': ' + detected.instruction, at: Date.now() });
            renderChat();
          }
          renderVoice();
          if (reply) speakReply(reply);
          else { state.voiceState = 'listening'; renderVoice(); }
        } catch (err) {
          state.voiceState = 'listening';
          state.captions.push({ role: 'assistant', text: 'Voice turn failed (' + (err.status || 'network') + ').', at: Date.now() });
          renderVoice();
        }
      }
      function buildRecognizer() {
        if (state.recognition) return state.recognition;
        var Ctor = window.SpeechRecognition || window.webkitSpeechRecognition;
        if (!Ctor) return null;
        var rec = new Ctor();
        rec.continuous = true;
        rec.interimResults = true;
        rec.lang = voiceLanguageCode();
        rec.onresult = function (event) {
          for (var i = event.resultIndex; i < event.results.length; i += 1) {
            var result = event.results[i];
            if (result.isFinal && result[0] && result[0].transcript) submitVoiceTurn(result[0].transcript.trim());
          }
        };
        rec.onerror = function (event) {
          if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
            state.micOn = false;
            state.voiceState = 'idle';
            renderVoice();
            toast('Microphone permission denied. Type a turn instead.', 'warn');
          }
        };
        rec.onend = function () {
          if (state.micOn) {
            setTimeout(function () { try { rec.start(); } catch (err) {} }, 280);
          }
        };
        state.recognition = rec;
        return rec;
      }
      function startAnalyser() {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return;
        navigator.mediaDevices.getUserMedia({ audio: true }).then(function (stream) {
          state.audioStream = stream;
          var Ctx = window.AudioContext || window.webkitAudioContext;
          if (!Ctx) return;
          state.audioCtx = new Ctx();
          var source = state.audioCtx.createMediaStreamSource(stream);
          state.analyser = state.audioCtx.createAnalyser();
          state.analyser.fftSize = 256;
          source.connect(state.analyser);
          var buffer = new Uint8Array(state.analyser.frequencyBinCount);
          var orb = el('voiceOrb');
          function loop() {
            if (!state.analyser) return;
            state.analyser.getByteTimeDomainData(buffer);
            var sum = 0;
            for (var i = 0; i < buffer.length; i += 1) {
              var delta = (buffer[i] - 128) / 128;
              sum += delta * delta;
            }
            var rms = Math.sqrt(sum / buffer.length);
            if (orb) orb.style.setProperty('--amp', String(Math.min(1, rms * 4)));
            state.ampRaf = requestAnimationFrame(loop);
          }
          loop();
        }).catch(function () {});
      }
      function stopAnalyser() {
        cancelAnimationFrame(state.ampRaf);
        state.ampRaf = 0;
        if (state.audioStream) state.audioStream.getTracks().forEach(function (track) { track.stop(); });
        if (state.audioCtx) { try { state.audioCtx.close(); } catch (e) {} }
        state.audioStream = null;
        state.audioCtx = null;
        state.analyser = null;
        var orb = el('voiceOrb');
        if (orb) orb.style.setProperty('--amp', '0');
      }
      async function toggleMic() {
        var rec = buildRecognizer();
        if (!rec) {
          toast('Speech recognition is unavailable here. Type a turn below.', 'warn');
          el('voiceText').focus();
          return;
        }
        try { await ensureVoiceSession(); } catch (err) { toast('Voice session failed: ' + (err.status || 'network'), 'error'); return; }
        if (state.micOn) {
          state.micOn = false;
          try { rec.stop(); } catch (e) {}
          state.voiceState = 'idle';
          renderVoice();
          return;
        }
        state.micOn = true;
        state.voiceState = 'listening';
        renderVoice();
        startAnalyser();
        try { rec.start(); } catch (err) { try { rec.stop(); rec.start(); } catch (e2) {} }
      }
      async function interruptVoice() {
        if (!state.voiceSession) { toast('No active voice session.', 'warn'); return; }
        try {
          await api('/v1/muse/voice/sessions/' + encodeURIComponent(state.voiceSession.sessionId) + '/interrupt', {
            method: 'POST',
            body: scopedBody({ reason: 'barge_in_from_ui' })
          });
        } catch (err) {}
        if (window.speechSynthesis) window.speechSynthesis.cancel();
        state.voiceState = 'interrupted';
        state.captions.push({ role: 'assistant', text: 'Interrupted — listening for you.', at: Date.now() });
        renderVoice();
        setTimeout(function () { if (state.voiceState === 'interrupted') { state.voiceState = state.micOn ? 'listening' : 'idle'; renderVoice(); } }, 900);
      }
      async function endVoice() {
        if (state.voiceSession) {
          try {
            await api('/v1/muse/voice/sessions/' + encodeURIComponent(state.voiceSession.sessionId) + '/interrupt', {
              method: 'POST',
              body: scopedBody({ reason: 'ended_by_user' })
            });
          } catch (err) {}
        }
        state.voiceSession = null;
        state.micOn = false;
        if (state.recognition) { try { state.recognition.stop(); } catch (e) {} }
        if (window.speechSynthesis) window.speechSynthesis.cancel();
        stopAnalyser();
        state.voiceState = 'idle';
        state.captions = [];
        state.lastDetected = null;
        renderVoice();
        toast('Voice session ended.');
      }
      function closeDrawer() {
        document.body.classList.remove('drawer-open');
        var btn = el('menuBtn');
        if (btn) btn.setAttribute('aria-expanded', 'false');
      }
      function setView(view) {
        state.view = view;
        Array.prototype.forEach.call(document.querySelectorAll('.view'), function (node) {
          node.className = 'view' + (node.id === 'view-' + view ? ' active' : '');
        });
        document.body.classList.toggle('hands-focus', view === 'hands');
        renderNav();
        closeDrawer();
        if (view === 'voice') { renderVoice(); }
        if (view === 'hands') { renderHandsOverview(); renderHands(); }
        if (view === 'brain') { renderBrain(); }
        if (view === 'goals') { renderFeed(); renderGoals(); }
      }
      async function refreshAll() {
        await Promise.all([loadPersona(), loadApprovals(), loadHandoffs(), loadGoals(), loadFeed(), loadApps(), loadChannels(), loadBrain(), loadMcpTools()]);
        await loadDevices();
        await loadCommands();
        toast('Live state refreshed.');
      }
      function openApp(appId) {
        for (var i = 0; i < state.apps.length; i += 1) {
          if (state.apps[i].appId === appId && state.apps[i].baseUrl) {
            window.open(state.apps[i].baseUrl, '_blank', 'noopener');
            return;
          }
        }
        setView('apps');
        toast('Open QuantOS & Channels to connect this app.', 'warn');
      }
      function insertMention(alias) {
        var input = el('chatInput');
        var token = '@' + alias + ' ';
        if (input.value.indexOf(token) === -1) input.value = token + input.value;
        input.focus();
      }
      async function handleAction(node) {
        var act = node.getAttribute('data-act');
        if (act === 'view') { setView(node.getAttribute('data-view')); return; }
        if (act === 'open-app') { openApp(node.getAttribute('data-app')); return; }
        if (act === 'refresh-all') { refreshAll(); return; }
        if (act === 'pair-jump') { setView('hands'); el('pairForm').hidden = false; el('pairAlias').focus(); return; }
        if (act === 'pair-toggle') { var form = el('pairForm'); form.hidden = !form.hidden; return; }
        if (act === 'pair-demo-phone') { pairDemoPhone(); return; }
        if (act === 'pair-custom') {
          var platform = el('pairPlatform').value;
          var apps = el('pairApps').value.split(',').map(function (value) { return value.trim(); }).filter(Boolean);
          if (platform === 'android' && !apps.length) apps = ['com.quant.mail', 'com.quant.zing', 'com.android.settings', 'com.android.chrome'];
          pairDevice({
            name: el('pairName').value.trim() || 'My ' + platform,
            alias: el('pairAlias').value.trim() || (platform === 'desktop' ? 'pc' : platform),
            platform: platform,
            allowedApps: apps,
            capabilities: ['tap', 'swipe', 'type', 'screenshot', 'read_tree']
          });
          return;
        }
        if (act === 'select-device') {
          state.activeDeviceId = node.getAttribute('data-id');
          renderDevices();
          await loadCommands();
          return;
        }
        if (act === 'refresh-devices') { loadDevices(); return; }
        if (act === 'refresh-commands') { loadCommands(); return; }
        if (act === 'mention') { insertMention(node.getAttribute('data-alias')); return; }
        if (act === 'chat-send') { sendChat(); return; }
        if (act === 'decide') { decideApproval(node.getAttribute('data-id'), node.getAttribute('data-decision'), node.getAttribute('data-scope')); return; }
        if (act === 'handoff') { resumeHandoff(node.getAttribute('data-id'), node.getAttribute('data-action')); return; }
        if (act === 'refresh-approvals') { loadApprovals(); return; }
        if (act === 'refresh-feed') { loadFeed(); return; }
        if (act === 'feed-read') { markFeedRead(node.getAttribute('data-id')); return; }
        if (act === 'goal-run') { runGoal(node.getAttribute('data-id')); return; }
        if (act === 'goal-create') { createGoal(); return; }
        if (act === 'brain-tab') { state.brainTab = node.getAttribute('data-name'); renderBrain(); return; }
        if (act === 'brain-save') { saveBrain(); return; }
        if (act === 'persona-save') { savePersona(); return; }
        if (act === 'app-invoke') { invokeApp(node.getAttribute('data-app'), node.getAttribute('data-action')); return; }
        if (act === 'app-confirm') { confirmApp(node.getAttribute('data-ticket')); return; }
        if (act === 'channel-create') { registerChannel(); return; }
        if (act === 'mcp-exec') { executeMcp(); return; }
        if (act === 'mcp-approve') { mcpDecision(node.getAttribute('data-id'), true); return; }
        if (act === 'mcp-reject') { mcpDecision(node.getAttribute('data-id'), false); return; }
        if (act === 'pick-tool') {
          el('mcpServer').value = node.getAttribute('data-server') || '';
          el('mcpTool').value = node.getAttribute('data-tool') || '';
          el('mcpTool').focus();
          return;
        }
        if (act === 'heartbeat-add') { registerHeartbeat(); return; }
        if (act === 'openclaw-tick') { daemonTick(); return; }
        if (act === 'memory-recall') { recallMemory(); return; }
        if (act === 'voice-mic') { toggleMic(); return; }
        if (act === 'voice-send-text') {
          var voiceText = el('voiceText').value.trim();
          if (!voiceText) return;
          el('voiceText').value = '';
          submitVoiceTurn(voiceText);
          return;
        }
        if (act === 'voice-interrupt') { interruptVoice(); return; }
        if (act === 'voice-end') { endVoice(); return; }
        if (act === 'voice-preview') {
          state.handsPreview = !state.handsPreview;
          el('voicePreview').hidden = !state.handsPreview;
          renderVoicePreview();
          return;
        }
        if (act === 'hw-back') { dispatchCommand('back', 'Hardware back'); return; }
        if (act === 'hw-home') { dispatchCommand('home', 'Hardware home'); return; }
        if (act === 'hw-recents') { dispatchCommand('recents', 'Open recents'); return; }
        if (act === 'hw-screenshot') { dispatchCommand('screenshot', 'Capture live screenshot'); return; }
        if (act === 'hw-tree') { dispatchCommand('read_tree', 'Read the accessibility tree'); return; }
        if (act === 'hw-approval') { dispatchCommand('send', 'TEST: send the drafted message'); return; }
        if (act === 'hw-handoff') { dispatchCommand('tap', 'TEST: tap the password field', { sensitiveHint: true }); return; }
        if (act === 'hw-swipe-up') { dispatchCommand('swipe', 'Swipe up', { params: { direction: 'up' } }); return; }
        if (act === 'hw-type') {
          var text = el('typeText').value;
          if (!text) { toast('Enter text to type on the device.', 'warn'); return; }
          dispatchCommand('type', 'Type: ' + truncate(text, 40), { params: { text: text } });
          el('typeText').value = '';
        }
      }
      function boot() {
        try {
          var storedTenant = localStorage.getItem('quanti.tenant');
          var storedOwner = localStorage.getItem('quanti.owner');
          if (storedTenant) state.tenantId = storedTenant;
          if (storedOwner) state.ownerId = storedOwner;
        } catch (err) {}
        el('tenantInput').value = state.tenantId;
        el('ownerInput').value = state.ownerId;
        state.messages = [{
          role: 'agent',
          text: 'Hi, I am Quanti. I can work across your phone and desktop, plus QuantMail, QuantZing, QuantGit, Quanty and QuantCooks. Ask me anything, or use @Phone / @PC to target a device.',
          at: Date.now()
        }];
        renderNav();
        renderAppSwitcher();
        renderChrome();
        renderInbox();
        renderChat();
        renderVoice();
        ensureSession()
          .then(function () { connectSse(); })
          .catch(function () { el('sseText').textContent = 'session unavailable'; })
          .then(function () {
            return Promise.all([loadPersona(), loadApprovals(), loadHandoffs(), loadGoals(), loadFeed(), loadApps(), loadChannels(), loadBrain(), loadMcpTools()]);
          })
          .then(function () { return loadDevices(); })
          .then(function () { return loadCommands(); })
          .catch(function () {});
      }
      document.addEventListener('click', function (event) {
        var target = event.target;
        if (!target || typeof target.closest !== 'function') return;
        var node = target.closest('[data-act]');
        if (!node) return;
        handleAction(node);
      });
      el('menuBtn').addEventListener('click', function () {
        var open = document.body.classList.toggle('drawer-open');
        el('menuBtn').setAttribute('aria-expanded', open ? 'true' : 'false');
      });
      el('scrim').addEventListener('click', closeDrawer);
      el('chatInput').addEventListener('keydown', function (event) {
        if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); sendChat(); }
      });
      el('voiceText').addEventListener('keydown', function (event) {
        if (event.key === 'Enter') {
          event.preventDefault();
          var value = el('voiceText').value.trim();
          if (!value) return;
          el('voiceText').value = '';
          submitVoiceTurn(value);
        }
      });
      el('voicePreset').addEventListener('change', async function () {
        if (state.voiceSession) {
          try {
            await api('/v1/muse/voice/sessions/' + encodeURIComponent(state.voiceSession.sessionId) + '/interrupt', { method: 'POST', body: scopedBody({ reason: 'voice_preset_changed' }) });
          } catch (err) {}
          state.voiceSession = null;
        }
        if (state.persona) state.persona.voiceId = voicePresetId();
        toast('Voice preset set to ' + el('voicePreset').options[el('voicePreset').selectedIndex].text + '.');
      });
      el('voiceLanguage').addEventListener('change', function () {
        if (state.voiceSession) { state.voiceSession = null; }
        if (state.recognition) state.recognition.lang = voiceLanguageCode();
        toast('Language set to ' + el('voiceLanguage').options[el('voiceLanguage').selectedIndex].text + '.');
      });
      el('activeDeviceSelect').addEventListener('change', function () {
        state.activeDeviceId = el('activeDeviceSelect').value || null;
        renderDevices();
        loadCommands();
      });
      el('tenantInput').addEventListener('change', function () {
        state.tenantId = el('tenantInput').value.trim() || 'quant-foundation';
        try { localStorage.setItem('quanti.tenant', state.tenantId); } catch (err) {}
        state.activeDeviceId = null;
        state.appApprovals = {};
        ensureSession()
          .then(function () { connectSse(); return refreshAll(); })
          .catch(function () { el('sseText').textContent = 'session unavailable'; });
      });
      el('ownerInput').addEventListener('change', function () {
        state.ownerId = el('ownerInput').value.trim() || 'founder-1';
        try { localStorage.setItem('quanti.owner', state.ownerId); } catch (err) {}
        state.activeDeviceId = null;
        state.appApprovals = {};
        ensureSession()
          .then(function () { connectSse(); return refreshAll(); })
          .catch(function () { el('sseText').textContent = 'session unavailable'; });
      });
      el('mcpFilter').addEventListener('input', renderMcpTools);
      el('screenFrame').addEventListener('click', handleScreenTap);
      document.addEventListener('keydown', function (event) {
        if (event.key === 'Escape') closeDrawer();
      });
      window.addEventListener('beforeunload', function () {
        if (state.sse) { try { state.sse.close(); } catch (err) {} }
        stopAnalyser();
      });
      boot();
    })();
  </script>
</body>
</html>`;
}
