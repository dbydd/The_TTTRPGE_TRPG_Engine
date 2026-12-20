import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CampaignSnapshot } from '../types';
import { resolveSharedAgentsVaultDir } from './sharedAgentVault';

export interface WidgetTemplateMeta {
  id: string;
  defaultWidgetId: string;
  title: string;
  category: 'trpg_core' | 'map' | 'custom';
  icon: 'scroll' | 'check-square' | 'clock' | 'map' | 'edit' | 'code';
  author: string;
  description: string;
  isCustomTemplate?: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface WidgetTemplateDefinition extends WidgetTemplateMeta {
  renderHtml: (widgetId: string) => string;
}

const SHARED_WIDGET_THEME_CSS = `
:root {
  --bg-canvas: #0c1210;
  --bg-panel: #121a17;
  --bg-surface: #192420;
  --bg-elevated: #202e29;
  --bg-input: #0d1512;
  --border-subtle: rgba(218, 232, 224, 0.12);
  --border-strong: rgba(218, 232, 224, 0.24);
  --text-primary: #edf3ef;
  --text-secondary: #c0cfc8;
  --text-muted: #91a69d;
  --accent: #dfa12b;
  --accent-soft: rgba(223, 161, 43, 0.14);
  --bridge: #44b5ad;
  --bridge-soft: rgba(68, 181, 173, 0.14);
  --hazard: #e25c5c;
  --hazard-soft: rgba(226, 92, 92, 0.14);
  --safe: #57bc85;
  --safe-soft: rgba(87, 188, 133, 0.14);
}
* { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  min-height: 100%;
  background: var(--bg-canvas);
  color: var(--text-primary);
  font-family: 'IBM Plex Sans', 'Noto Sans SC', 'PingFang SC', -apple-system, sans-serif;
  font-size: 13.5px;
  line-height: 1.5;
  -webkit-font-smoothing: antialiased;
}
body { padding: 14px; }
button, input, textarea, select { font: inherit; color: inherit; }
button { cursor: pointer; }
.head {
  padding-bottom: 10px;
  margin-bottom: 12px;
  border-bottom: 1px solid var(--border-strong);
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}
.head-title { margin: 0 0 3px; font-size: 15px; font-weight: 700; color: var(--text-primary); }
.head-sub { margin: 0; font-size: 12px; color: var(--text-muted); }
.btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  color: var(--text-secondary);
  padding: 5px 10px;
  border-radius: 5px;
  font-size: 12px;
  transition: all 140ms ease;
}
.btn:hover { border-color: var(--border-strong); color: var(--text-primary); background: var(--bg-elevated); }
.btn.primary {
  background: var(--accent);
  color: #0c1210;
  border-color: var(--accent);
  font-weight: 600;
}
.btn.primary:hover { filter: brightness(1.08); }
.btn.bridge {
  color: var(--bridge);
  border-color: rgba(68, 181, 173, 0.32);
  background: var(--bridge-soft);
}
.btn.danger {
  color: var(--hazard);
  border-color: rgba(226, 92, 92, 0.34);
  background: var(--hazard-soft);
}
.btn:disabled { opacity: 0.45; cursor: not-allowed; }
.card {
  background: var(--bg-panel);
  border: 1px solid var(--border-subtle);
  border-radius: 6px;
  padding: 12px;
  margin-bottom: 10px;
}
.empty {
  padding: 20px 14px;
  border: 1px dashed var(--border-strong);
  border-radius: 6px;
  color: var(--text-muted);
  font-size: 12.5px;
  text-align: center;
}
.badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  background: var(--accent-soft);
  color: var(--accent);
}
.badge.safe { background: var(--safe-soft); color: var(--safe); }
.badge.hazard { background: var(--hazard-soft); color: var(--hazard); }
.badge.bridge { background: var(--bridge-soft); color: var(--bridge); }
.input, .textarea, .select {
  background: var(--bg-input);
  border: 1px solid var(--border-subtle);
  border-radius: 5px;
  padding: 6px 9px;
  color: var(--text-primary);
  font-size: 12.5px;
}
.input:focus, .textarea:focus, .select:focus {
  outline: none;
  border-color: var(--accent);
}
.toast {
  position: fixed;
  right: 12px;
  bottom: 12px;
  background: var(--bg-elevated);
  border: 1px solid var(--accent);
  color: var(--text-primary);
  padding: 6px 11px;
  border-radius: 5px;
  font-size: 12px;
  opacity: 0;
  pointer-events: none;
  transition: opacity 180ms ease;
  z-index: 99;
}
.toast.show { opacity: 1; }
`;

function sharedBridgeScript(widgetId: string): string {
  const safeId = JSON.stringify(widgetId);
  return `
const WIDGET_ID = ${safeId};
let HOST_STATE = null;
let HOST_ORIGIN = '';
const EVENT_LISTENERS = [];

function resolveAssetUrl(url) {
  if (!url) return '';
  if (/^(https?:|data:|blob:)/i.test(url)) return url;
  if (url.startsWith('/') && HOST_ORIGIN) return HOST_ORIGIN + url;
  return url;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showToast(msg) {
  let el = document.getElementById('__tt_toast');
  if (!el) {
    el = document.createElement('div');
    el.id = '__tt_toast';
    el.className = 'toast';
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(window.__ttToastTimer);
  window.__ttToastTimer = setTimeout(() => el.classList.remove('show'), 2200);
}

function sendBridge(action, payload = {}, target = 'host') {
  const requestId = 'req-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
  window.parent.postMessage({
    source: 'tttrpge-widget',
    widgetId: WIDGET_ID,
    action,
    target,
    payload,
    requestId,
  }, '*');
  return requestId;
}

function onHostMessage(fn) {
  EVENT_LISTENERS.push(fn);
}

window.addEventListener('message', (event) => {
  const msg = event.data;
  if (!msg || msg.source !== 'tttrpge-host') return;
  if (msg.origin) HOST_ORIGIN = msg.origin;
  if (msg.type === 'state_sync') {
    HOST_STATE = msg;
  }
  for (const fn of EVENT_LISTENERS) {
    try { fn(msg); } catch (err) { console.error(err); }
  }
});

// Announce readiness to receive full campaign state immediately
window.parent.postMessage({ source: 'tttrpge-widget', widgetId: WIDGET_ID, action: 'widget_ready', target: 'host', payload: {} }, '*');
`;
}

function renderRulesLedgerHtml(widgetId: string): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="description" content="预制模板：规则与线索手账，支持标记矛盾条款并经由双向桥接发往聊天区质询 KP 或推送至人偶舞台。" />
  <title>规则手账</title>
  <style>
    ${SHARED_WIDGET_THEME_CSS}
    .rule-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
    .rule-item {
      background: var(--bg-panel);
      border: 1px solid var(--border-subtle);
      border-radius: 6px;
      padding: 10px 12px;
      cursor: pointer;
      transition: border-color 140ms ease, background 140ms ease;
    }
    .rule-item:hover { border-color: var(--border-strong); }
    .rule-item.selected { border-color: var(--accent); background: rgba(223, 161, 43, 0.06); }
    .rule-item.anomaly { border-left: 3px solid var(--hazard); }
    .rule-text { margin: 0; font-size: 13.5px; color: var(--text-primary); }
    .rule-note {
      margin-top: 6px;
      font-size: 12px;
      color: var(--hazard);
      background: var(--hazard-soft);
      padding: 4px 8px;
      border-radius: 4px;
    }
    .rule-actions { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 9px; }
    .add-box { display: flex; flex-direction: column; gap: 6px; margin-top: 12px; }
    .row { display: flex; gap: 6px; }
  </style>
</head>
<body>
  <div class="head">
    <div>
      <h3 class="head-title" id="sheet-title">规则与线索手账</h3>
      <p class="head-sub">点击条款标红矛盾，支持双向桥接发往桌边质询 KP 或同步人偶舞台</p>
    </div>
    <button class="btn" id="btn-toggle-add" type="button">+ 新增条款</button>
  </div>

  <div id="add-panel" class="card" style="display:none;">
    <div class="add-box" style="margin-top:0;">
      <input class="input" id="new-clause-no" placeholder="条款编号（如：守则第 4 条 / 线索 A）" />
      <textarea class="textarea" id="new-clause-text" rows="2" placeholder="输入规则正文或线索记录..."></textarea>
      <div class="row">
        <button class="btn primary" id="btn-save-rule" type="button">保存写入</button>
        <button class="btn" id="btn-cancel-rule" type="button">取消</button>
      </div>
    </div>
  </div>

  <ol class="rule-list" id="rule-list"></ol>

  <script>
    ${sharedBridgeScript(widgetId)}
    let selectedId = '';

    function render() {
      const camp = HOST_STATE && HOST_STATE.campaign;
      if (!camp) return;
      document.getElementById('sheet-title').textContent = (camp.title || '战役') + ' · 规则与线索手账';
      const rules = Array.isArray(camp.rules) ? camp.rules : [];
      const listEl = document.getElementById('rule-list');

      if (rules.length === 0) {
        listEl.innerHTML = '<div class="empty">当前暂无规则条款，点右上角「+ 新增条款」或编辑 handouts/rules.json 即可同步。</div>';
        return;
      }

      if (!selectedId || !rules.some((r) => r.id === selectedId)) {
        const flagged = rules.find((r) => r.flagged);
        selectedId = (flagged && flagged.id) || rules[0].id;
      }

      listEl.innerHTML = rules.map((r) => {
        const isSel = r.id === selectedId;
        return '<li class="rule-item' + (r.flagged ? ' anomaly' : '') + (isSel ? ' selected' : '') + '" data-id="' + escapeHtml(r.id) + '">' +
          '<p class="rule-text"><strong>' + escapeHtml(r.clauseNo) + '：</strong>' + escapeHtml(r.text) + '</p>' +
          (r.anomalyNote ? '<div class="rule-note">' + escapeHtml(r.anomalyNote) + '</div>' : '') +
          (isSel
            ? '<div class="rule-actions">' +
                '<button class="btn' + (r.flagged ? ' danger' : '') + '" data-act="flag" data-id="' + escapeHtml(r.id) + '">' + (r.flagged ? '取消异常标红' : '标记为矛盾条款') + '</button>' +
                '<button class="btn bridge" data-act="question" data-id="' + escapeHtml(r.id) + '">发至聊天区质询 KP</button>' +
                '<button class="btn" data-act="stage" data-id="' + escapeHtml(r.id) + '">同步给人偶舞台</button>' +
              '</div>'
            : '') +
        '</li>';
      }).join('');
    }

    document.getElementById('rule-list').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-act]');
      const camp = HOST_STATE && HOST_STATE.campaign;
      const rules = (camp && camp.rules) || [];
      if (btn) {
        e.stopPropagation();
        const act = btn.getAttribute('data-act');
        const id = btn.getAttribute('data-id');
        const rule = rules.find((r) => r.id === id);
        if (!rule) return;
        if (act === 'flag') {
          sendBridge('toggle_rule_flag', { ruleId: rule.id }, 'host');
          showToast(rule.flagged ? '已取消标红' : '已标红该条款');
        } else if (act === 'question') {
          sendBridge('table_send_message', {
            channel: 'main',
            triggerAi: true,
            text: '【来自规则手账】KP，我把「' + rule.clauseNo + '」标红了：“' + rule.text + '”，这和眼前状况存在冲突，请裁决。',
          }, 'table');
          showToast('已发往聊天区质询 KP');
        } else if (act === 'stage') {
          sendBridge('stage_emit_event', {
            summary: '角色重新核对规则条款「' + rule.clauseNo + '」：' + rule.text,
            clauseNo: rule.clauseNo,
            text: rule.text,
          }, 'stage');
          showToast('已将该条款同步至人偶舞台上下文');
        }
        return;
      }
      const item = e.target.closest('.rule-item');
      if (item) {
        selectedId = item.getAttribute('data-id') || '';
        render();
      }
    });

    const addPanel = document.getElementById('add-panel');
    document.getElementById('btn-toggle-add').onclick = () => {
      addPanel.style.display = addPanel.style.display === 'none' ? 'block' : 'none';
    };
    document.getElementById('btn-cancel-rule').onclick = () => {
      addPanel.style.display = 'none';
    };
    document.getElementById('btn-save-rule').onclick = () => {
      const no = document.getElementById('new-clause-no').value.trim();
      const text = document.getElementById('new-clause-text').value.trim();
      if (!text) return;
      sendBridge('add_rule_clause', { clauseNo: no || '补充条款', text }, 'host');
      document.getElementById('new-clause-no').value = '';
      document.getElementById('new-clause-text').value = '';
      addPanel.style.display = 'none';
      showToast('已写入新条款');
    };

    onHostMessage((msg) => {
      if (msg.type === 'state_sync') render();
    });
  </script>
</body>
</html>`;
}

function renderQuestBoardHtml(widgetId: string): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="description" content="预制模板：任务卡面板，支持勾选阶段目标并将任务线索发往聊天区或同步至舞台。" />
  <title>任务卡</title>
  <style>
    ${SHARED_WIDGET_THEME_CSS}
    .quest-cover { width: 100%; max-height: 140px; object-fit: cover; border-radius: 5px; margin-bottom: 8px; }
    .quest-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 6px; }
    .quest-title { margin: 0; font-size: 14.5px; font-weight: 700; }
    .quest-summary { margin: 0 0 10px; font-size: 12.5px; color: var(--text-secondary); }
    .obj-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
    .obj-btn {
      width: 100%;
      text-align: left;
      display: flex;
      align-items: flex-start;
      gap: 8px;
      padding: 6px 8px;
      border-radius: 5px;
      border: 1px solid var(--border-subtle);
      background: var(--bg-surface);
      color: var(--text-primary);
      font-size: 12.5px;
    }
    .obj-btn.done { color: var(--text-muted); text-decoration: line-through; background: rgba(87, 188, 133, 0.07); border-color: rgba(87, 188, 133, 0.25); }
    .quest-foot { margin-top: 9px; display: flex; gap: 6px; flex-wrap: wrap; }
  </style>
</head>
<body>
  <div class="head">
    <div>
      <h3 class="head-title">任务与目标卡</h3>
      <p class="head-sub">实时同步 quests/*.json，支持勾选进度与桌边/舞台双向联动</p>
    </div>
  </div>
  <div id="quest-list"></div>

  <script>
    ${sharedBridgeScript(widgetId)}

    function render() {
      const camp = HOST_STATE && HOST_STATE.campaign;
      if (!camp) return;
      const quests = Array.isArray(camp.quests) ? camp.quests : [];
      const root = document.getElementById('quest-list');
      if (quests.length === 0) {
        root.innerHTML = '<div class="empty">当前暂无公开任务卡，KP 可直接写入 quests/*.json 热同步任务目标。</div>';
        return;
      }

      root.innerHTML = quests.map((q) => {
        const badgeClass = q.status === 'completed' ? 'safe' : q.kind === 'secret' ? 'hazard' : '';
        const badgeText = q.status === 'completed'
          ? '已完成'
          : q.kind === 'main' ? '主线任务' : q.kind === 'secret' ? '私密任务' : '支线调查';
        const objs = Array.isArray(q.objectives) ? q.objectives : [];
        return '<article class="card">' +
          (q.artUrl ? '<img class="quest-cover" src="' + escapeHtml(resolveAssetUrl(q.artUrl)) + '" alt="' + escapeHtml(q.title) + '" />' : '') +
          '<div class="quest-head"><h4 class="quest-title">' + escapeHtml(q.title) + '</h4><span class="badge ' + badgeClass + '">' + badgeText + '</span></div>' +
          '<p class="quest-summary">' + escapeHtml(q.summary) + '</p>' +
          '<ul class="obj-list">' +
            objs.map((o) =>
              '<li><button type="button" class="obj-btn' + (o.done ? ' done' : '') + '" data-act="toggle" data-qid="' + escapeHtml(q.id) + '" data-oid="' + escapeHtml(o.id) + '">' +
              '<span>' + (o.done ? '☑' : '☐') + '</span><span>' + escapeHtml(o.text) + '</span></button></li>'
            ).join('') +
          '</ul>' +
          '<div class="quest-foot">' +
            '<button type="button" class="btn bridge" data-act="discuss" data-qid="' + escapeHtml(q.id) + '">发到聊天区讨论</button>' +
            '<button type="button" class="btn" data-act="stage" data-qid="' + escapeHtml(q.id) + '">同步焦点至人偶舞台</button>' +
          '</div>' +
        '</article>';
      }).join('');
    }

    document.getElementById('quest-list').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-act]');
      if (!btn) return;
      const act = btn.getAttribute('data-act');
      const qid = btn.getAttribute('data-qid');
      const oid = btn.getAttribute('data-oid');
      const quests = (HOST_STATE && HOST_STATE.campaign && HOST_STATE.campaign.quests) || [];
      const q = quests.find((item) => item.id === qid);
      if (!q) return;

      if (act === 'toggle' && oid) {
        sendBridge('toggle_quest_objective', { questId: qid, objectiveId: oid }, 'host');
      } else if (act === 'discuss') {
        const pending = (q.objectives || []).filter((o) => !o.done).map((o) => o.text).join('；') || '全部目标已完成';
        sendBridge('table_send_message', {
          channel: 'main',
          triggerAi: true,
          text: '【任务卡同步】关于任务《' + q.title + '》（当前待办：' + pending + '），大家下一步怎么分工？',
        }, 'table');
        showToast('已发往聊天区讨论');
      } else if (act === 'stage') {
        sendBridge('stage_emit_event', {
          summary: '当前舞台目标聚焦于《' + q.title + '》：' + q.summary,
          questId: q.id,
        }, 'stage');
        showToast('已同步至人偶舞台');
      }
    });

    onHostMessage((msg) => {
      if (msg.type === 'state_sync') render();
    });
  </script>
</body>
</html>`;
}

function renderStoryClockHtml(widgetId: string): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="description" content="预制模板：剧情进度时钟与调查员状态卡，支持调整时钟、打开角色换装档案及直接唤醒舞台人偶。" />
  <title>剧情时钟与状态</title>
  <style>
    ${SHARED_WIDGET_THEME_CSS}
    .clock-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 8px; }
    .clock-segs { display: grid; grid-template-columns: repeat(6, 1fr); gap: 5px; margin-bottom: 8px; }
    .seg { height: 12px; border-radius: 3px; background: var(--bg-surface); border: 1px solid var(--border-subtle); }
    .seg.filled { background: var(--accent); border-color: var(--accent); }
    .seg.danger { background: var(--hazard); border-color: var(--hazard); }
    .pc-head { display: flex; align-items: center; gap: 10px; margin-bottom: 10px; }
    .avatar { width: 40px; height: 40px; border-radius: 50%; object-fit: cover; border: 1px solid var(--border-strong); flex-shrink: 0; }
    .pc-name { font-weight: 700; font-size: 14px; }
    .pc-sub { font-size: 12px; color: var(--text-muted); }
    .meters { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-bottom: 8px; }
    .meter-lbl { display: flex; justify-content: space-between; font-size: 11.5px; color: var(--text-secondary); margin-bottom: 3px; }
    .track { height: 7px; border-radius: 99px; background: var(--bg-input); overflow: hidden; border: 1px solid var(--border-subtle); }
    .fill { height: 100%; background: var(--safe); transition: width 200ms ease; }
    .fill.cog { background: var(--bridge); }
    .fill.low { background: var(--hazard); }
    .meta-line { font-size: 12px; color: var(--text-secondary); margin-top: 4px; }
    .actions { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 8px; }
  </style>
</head>
<body>
  <div class="card">
    <div class="clock-head">
      <div>
        <strong style="font-size:14px;">剧情进度时钟</strong>
        <span id="clock-meta" style="margin-left:8px;font-size:12px;color:var(--text-muted);"></span>
      </div>
      <div style="display:flex;gap:4px;">
        <button class="btn" id="btn-clock-dec" type="button">-1</button>
        <button class="btn primary" id="btn-clock-inc" type="button">+1</button>
      </div>
    </div>
    <div class="clock-segs" id="clock-segs"></div>
    <div class="meta-line" id="loc-line"></div>
  </div>

  <div id="pc-list"></div>

  <script>
    ${sharedBridgeScript(widgetId)}

    function render() {
      const camp = HOST_STATE && HOST_STATE.campaign;
      if (!camp) return;
      const progress = Number(camp.clockProgress || 0);
      document.getElementById('clock-meta').textContent = '当前 ' + (camp.currentTime || '--:--') + ' · 进度 ' + progress + '/6';
      document.getElementById('loc-line').textContent = '当前场景：' + (camp.currentLocation || '未知');

      const segsEl = document.getElementById('clock-segs');
      let segHtml = '';
      for (let i = 0; i < 6; i++) {
        const cls = i < progress ? (progress >= 5 ? 'seg danger' : 'seg filled') : 'seg';
        segHtml += '<div class="' + cls + '"></div>';
      }
      segsEl.innerHTML = segHtml;

      const pcs = (camp.puppets || []).filter((p) => p.roleType === 'pc');
      const listEl = document.getElementById('pc-list');
      if (pcs.length === 0) {
        listEl.innerHTML = '<div class="empty">当前暂无 PC 角色卡。</div>';
        return;
      }

      listEl.innerHTML = pcs.map((pc) => {
        const sp = pc.stateProjection || { hp: 10, hpMax: 10, cognition: 80, cognitionMax: 100, condition: '', inventory: [] };
        const hpPct = sp.hpMax > 0 ? Math.max(0, Math.min(100, Math.round((sp.hp / sp.hpMax) * 100))) : 0;
        const cogPct = sp.cognitionMax > 0 ? Math.max(0, Math.min(100, Math.round((sp.cognition / sp.cognitionMax) * 100))) : 0;
        const outfit = (pc.outfits || []).find((o) => o.id === pc.activeOutfitId);
        const skillsEntries = Object.entries(sp.skills || {});
        return '<div class="card">' +
          '<div class="pc-head">' +
            '<img class="avatar" src="' + escapeHtml(resolveAssetUrl(pc.avatarUrl)) + '" alt="' + escapeHtml(pc.name) + '" />' +
            '<div style="flex:1;min-width:0;">' +
              '<div class="pc-name">' + escapeHtml(pc.name) + '</div>' +
              '<div class="pc-sub">当前造型：' + escapeHtml((outfit && outfit.name) || '默认') + ' · ' + escapeHtml(pc.ownerDisplayName || '') + '</div>' +
            '</div>' +
          '</div>' +
          '<div class="meters">' +
            '<div><div class="meter-lbl"><span>体力</span><span>' + sp.hp + '/' + sp.hpMax + '</span></div><div class="track"><div class="fill' + (hpPct < 45 ? ' low' : '') + '" style="width:' + hpPct + '%"></div></div></div>' +
            '<div><div class="meter-lbl"><span>认知稳定</span><span>' + sp.cognition + '/' + sp.cognitionMax + '</span></div><div class="track"><div class="fill cog' + (cogPct < 55 ? ' low' : '') + '" style="width:' + cogPct + '%"></div></div></div>' +
          '</div>' +
          '<div class="meta-line">状态：' + escapeHtml(sp.condition || '正常') + '</div>' +
          '<div class="meta-line">持物：' + escapeHtml((sp.inventory || []).join(' · ') || '无') + '</div>' +
          (skillsEntries.length > 0 ? '<div class="meta-line">技能：' + escapeHtml(skillsEntries.map(([k, v]) => k + ' ' + v).join(' · ')) + '</div>' : '') +
          '<div class="actions">' +
            '<button class="btn bridge" data-act="inspect" data-pid="' + escapeHtml(pc.id) + '">三视图与换装</button>' +
            '<button class="btn" data-act="wake-stage" data-pid="' + escapeHtml(pc.id) + '">在人偶区唤醒接戏</button>' +
          '</div>' +
        '</div>';
      }).join('');
    }

    document.getElementById('btn-clock-dec').onclick = () => {
      sendBridge('advance_clock', { delta: -1 }, 'host');
      showToast('剧情时钟 -1');
    };
    document.getElementById('btn-clock-inc').onclick = () => {
      sendBridge('advance_clock', { delta: 1 }, 'host');
      showToast('剧情时钟 +1');
    };

    document.getElementById('pc-list').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-act]');
      if (!btn) return;
      const act = btn.getAttribute('data-act');
      const pid = btn.getAttribute('data-pid');
      if (act === 'inspect') {
        sendBridge('inspect_puppet', { puppetId: pid }, 'host');
      } else if (act === 'wake-stage') {
        sendBridge('stage_direct_puppet', { puppetId: pid, direction: '' }, 'stage');
        showToast('已向人偶舞台区发送唤醒事件');
      }
    });

    onHostMessage((msg) => {
      if (msg.type === 'state_sync') render();
    });
  </script>
</body>
</html>`;
}

function renderExplorationMapHtml(widgetId: string): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="description" content="预制模板：交互探索地图画板，支持底图挂载/上传、区域导航、图钉/标签/路线绘制及与聊天区和舞台区的双向联动。" />
  <title>探索地图</title>
  <style>
    ${SHARED_WIDGET_THEME_CSS}
    body { padding: 10px; display: flex; flex-direction: column; gap: 8px; height: 100vh; overflow: hidden; }
    .toolbar { display: flex; flex-wrap: wrap; gap: 5px; align-items: center; }
    .tool-btn {
      border: 1px solid var(--border-subtle);
      background: var(--bg-panel);
      color: var(--text-secondary);
      padding: 4px 8px;
      border-radius: 5px;
      font-size: 12px;
    }
    .tool-btn.active { border-color: var(--accent); background: var(--accent-soft); color: var(--accent); font-weight: 600; }
    .viewport {
      flex: 1;
      min-height: 240px;
      overflow: auto;
      background: #080d0b;
      border: 1px solid var(--border-strong);
      border-radius: 6px;
      position: relative;
    }
    .board-stage { position: relative; transform-origin: 0 0; }
    .board-svg { display: block; width: 100%; height: 100%; user-select: none; }
    .inspector {
      background: var(--bg-panel);
      border: 1px solid var(--border-subtle);
      border-radius: 6px;
      padding: 9px 11px;
      max-height: 170px;
      overflow-y: auto;
      font-size: 12.5px;
    }
    .color-dot {
      width: 16px; height: 16px; border-radius: 50%; border: 2px solid transparent; padding: 0;
    }
    .color-dot.active { border-color: #fff; }
  </style>
</head>
<body>
  <div class="toolbar">
    <button class="tool-btn active" data-tool="select" type="button">选择</button>
    <button class="tool-btn" data-tool="pin" type="button">📌 图钉</button>
    <button class="tool-btn" data-tool="label" type="button">🏷 标签</button>
    <button class="tool-btn" data-tool="draw" type="button">✏ 路线</button>
    <button class="tool-btn" data-tool="zone" type="button">⬚ 区域</button>
    <span style="flex:1;"></span>
    <button class="tool-btn" id="btn-zoom-out" type="button">−</button>
    <span id="zoom-label" style="font-size:11.5px;color:var(--text-muted);min-width:36px;text-align:center;">75%</span>
    <button class="tool-btn" id="btn-zoom-in" type="button">+</button>
    <button class="tool-btn" id="btn-undo-stroke" type="button" title="撤销最近一笔">撤销笔迹</button>
    <label class="tool-btn" style="cursor:pointer;">
      上传底图
      <input id="bg-file" type="file" accept="image/*" style="display:none;" />
    </label>
  </div>

  <div class="toolbar">
    <select id="asset-bg-select" class="select" style="padding:3px 7px;font-size:12px;max-width:170px;">
      <option value="">选择素材库底图...</option>
    </select>
    <div id="color-picker" style="display:flex;gap:4px;align-items:center;"></div>
    <label style="font-size:11.5px;color:var(--text-muted);display:flex;align-items:center;gap:4px;">
      <input id="chk-grid" type="checkbox" checked />网格
    </label>
    <label style="font-size:11.5px;color:var(--text-muted);display:flex;align-items:center;gap:4px;">
      <input id="chk-zones" type="checkbox" checked />区域
    </label>
  </div>

  <div class="viewport" id="viewport">
    <div class="board-stage" id="board-stage">
      <svg class="board-svg" id="board-svg"></svg>
    </div>
  </div>

  <div class="inspector" id="inspector">
    <span style="color:var(--text-muted);">点击地图区域、图钉或标签查看详情；切换到「图钉 / 标签 / 路线 / 区域」即可在地图上直接标注。</span>
  </div>

  <script>
    ${sharedBridgeScript(widgetId)}
    const COLORS = ['#dfa12b', '#e25c5c', '#44b5ad', '#57bc85', '#7eb7ff', '#c58af9'];
    let activeTool = 'select';
    let activeColor = COLORS[0];
    let zoom = 0.72;
    let selected = null; // { kind: 'zone'|'pin'|'label', id: string }
    let drawingPoints = null;

    const svgEl = document.getElementById('board-svg');
    const stageEl = document.getElementById('board-stage');
    const inspectorEl = document.getElementById('inspector');

    // Render color swatches
    const cpEl = document.getElementById('color-picker');
    cpEl.innerHTML = COLORS.map((c) =>
      '<button type="button" class="color-dot' + (c === activeColor ? ' active' : '') + '" data-color="' + c + '" style="background:' + c + ';"></button>'
    ).join('');
    cpEl.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-color]');
      if (!btn) return;
      activeColor = btn.getAttribute('data-color');
      cpEl.querySelectorAll('.color-dot').forEach((d) => d.classList.toggle('active', d.getAttribute('data-color') === activeColor));
    });

    document.querySelectorAll('.tool-btn[data-tool]').forEach((btn) => {
      btn.onclick = () => {
        activeTool = btn.getAttribute('data-tool');
        document.querySelectorAll('.tool-btn[data-tool]').forEach((b) => b.classList.toggle('active', b === btn));
      };
    });

    document.getElementById('btn-zoom-in').onclick = () => { zoom = Math.min(2, +(zoom + 0.15).toFixed(2)); render(); };
    document.getElementById('btn-zoom-out').onclick = () => { zoom = Math.max(0.35, +(zoom - 0.15).toFixed(2)); render(); };
    document.getElementById('btn-undo-stroke').onclick = () => { sendBridge('map_delete_stroke', { strokeId: 'last' }, 'host'); };

    document.getElementById('chk-grid').onchange = (e) => sendBridge('map_update_board', { showGrid: e.target.checked }, 'host');
    document.getElementById('chk-zones').onchange = (e) => sendBridge('map_update_board', { showZones: e.target.checked }, 'host');

    document.getElementById('asset-bg-select').onchange = (e) => {
      if (!e.target.value) return;
      sendBridge('map_update_board', { backgroundUrl: e.target.value }, 'host');
      showToast('已切换地图底图');
    };

    document.getElementById('bg-file').onchange = (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        sendBridge('map_upload_background', {
          dataUrl: String(reader.result || ''),
          fileName: file.name,
          mimeType: file.type || 'image/png',
        }, 'host');
        showToast('正在上传地图底图...');
      };
      reader.readAsDataURL(file);
      e.target.value = '';
    };

    function getBoardData() {
      const camp = (HOST_STATE && HOST_STATE.campaign) || {};
      const zones = Array.isArray(camp.zones) ? camp.zones : [];
      const b = camp.mapBoard || {};
      return {
        camp,
        zones,
        board: {
          title: b.title || '探索地图',
          backgroundUrl: b.backgroundUrl || '',
          backgroundOpacity: typeof b.backgroundOpacity === 'number' ? b.backgroundOpacity : 0.92,
          width: b.width || 1200,
          height: b.height || 780,
          showGrid: b.showGrid !== false,
          showZones: b.showZones !== false,
          pins: Array.isArray(b.pins) ? b.pins : [],
          strokes: Array.isArray(b.strokes) ? b.strokes : [],
          labels: Array.isArray(b.labels) ? b.labels : [],
        },
      };
    }

    function clientToBoardCoords(ev) {
      const rect = svgEl.getBoundingClientRect();
      const { board } = getBoardData();
      const x = Math.round(((ev.clientX - rect.left) / rect.width) * board.width);
      const y = Math.round(((ev.clientY - rect.top) / rect.height) * board.height);
      return { x: Math.max(0, Math.min(board.width, x)), y: Math.max(0, Math.min(board.height, y)) };
    }

    function renderInspector() {
      const { zones, board } = getBoardData();
      if (!selected) {
        const cur = zones.find((z) => z.status === 'current') || zones[0];
        if (!cur) {
          inspectorEl.innerHTML = '<span style="color:var(--text-muted);">暂无地图区域，切换到「区域」或「图钉」点击画布即可添加。</span>';
          return;
        }
        selected = { kind: 'zone', id: cur.id };
      }

      if (selected.kind === 'zone') {
        const z = zones.find((x) => x.id === selected.id);
        if (!z) { selected = null; return; }
        inspectorEl.innerHTML =
          '<div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:5px;">' +
            '<strong>区域：' + escapeHtml(z.name) + '</strong>' +
            '<span class="badge ' + (z.status === 'current' ? 'safe' : z.status === 'hazard' ? 'hazard' : '') + '">' + escapeHtml(z.status) + '</span>' +
          '</div>' +
          '<div style="color:var(--text-secondary);margin-bottom:6px;">' + escapeHtml(z.summary || '暂无描述') + '</div>' +
          (z.rulesHint ? '<div style="color:var(--text-muted);font-size:11.5px;margin-bottom:6px;">' + escapeHtml(z.rulesHint) + '</div>' : '') +
          '<div style="display:flex;gap:6px;flex-wrap:wrap;">' +
            '<button class="btn primary" data-iact="move-zone" data-id="' + escapeHtml(z.id) + '">移步此处并通知聊天区</button>' +
            '<button class="btn bridge" data-iact="stage-zone" data-id="' + escapeHtml(z.id) + '">同步场景至人偶舞台</button>' +
            '<button class="btn danger" data-iact="del-zone" data-id="' + escapeHtml(z.id) + '">删除</button>' +
          '</div>';
      } else if (selected.kind === 'pin') {
        const p = board.pins.find((x) => x.id === selected.id);
        if (!p) { selected = null; return; }
        inspectorEl.innerHTML =
          '<div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:5px;">' +
            '<strong>📌 ' + escapeHtml(p.label) + ' (' + p.x + ', ' + p.y + ')</strong>' +
            '<span style="color:var(--text-muted);font-size:11.5px;">' + escapeHtml(p.authorName || '') + '</span>' +
          '</div>' +
          (p.note ? '<div style="color:var(--text-secondary);margin-bottom:6px;">' + escapeHtml(p.note) + '</div>' : '') +
          '<div style="display:flex;gap:6px;flex-wrap:wrap;">' +
            '<button class="btn bridge" data-iact="discuss-pin" data-id="' + escapeHtml(p.id) + '">发到聊天区讨论</button>' +
            '<button class="btn" data-iact="stage-pin" data-id="' + escapeHtml(p.id) + '">作为线索推给舞台</button>' +
            '<button class="btn danger" data-iact="del-pin" data-id="' + escapeHtml(p.id) + '">删除图钉</button>' +
          '</div>';
      } else if (selected.kind === 'label') {
        const l = board.labels.find((x) => x.id === selected.id);
        if (!l) { selected = null; return; }
        inspectorEl.innerHTML =
          '<div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">' +
            '<strong>🏷 ' + escapeHtml(l.text) + '</strong>' +
            '<button class="btn danger" data-iact="del-label" data-id="' + escapeHtml(l.id) + '">删除标签</button>' +
          '</div>';
      }
    }

    function render() {
      const { camp, zones, board } = getBoardData();
      document.getElementById('zoom-label').textContent = Math.round(zoom * 100) + '%';
      document.getElementById('chk-grid').checked = board.showGrid;
      document.getElementById('chk-zones').checked = board.showZones;

      const sel = document.getElementById('asset-bg-select');
      const assets = Array.isArray(camp.assets) ? camp.assets : [];
      sel.innerHTML = '<option value="">选择素材库底图...</option>' +
        assets.map((a) => '<option value="' + escapeHtml(a.url) + '"' + (a.url === board.backgroundUrl ? ' selected' : '') + '>' + escapeHtml(a.name) + '</option>').join('');

      stageEl.style.width = Math.round(board.width * zoom) + 'px';
      stageEl.style.height = Math.round(board.height * zoom) + 'px';
      svgEl.setAttribute('viewBox', '0 0 ' + board.width + ' ' + board.height);

      let parts = [];
      parts.push('<defs><pattern id="g40" width="40" height="40" patternUnits="userSpaceOnUse"><path d="M 40 0 L 0 0 0 40" fill="none" stroke="rgba(218,232,224,0.08)" stroke-width="1"/></pattern></defs>');
      if (board.backgroundUrl) {
        parts.push('<image href="' + escapeHtml(resolveAssetUrl(board.backgroundUrl)) + '" x="0" y="0" width="' + board.width + '" height="' + board.height + '" preserveAspectRatio="xMidYMid slice" opacity="' + board.backgroundOpacity + '"/>');
      }
      if (board.showGrid) {
        parts.push('<rect width="' + board.width + '" height="' + board.height + '" fill="url(#g40)"/>');
      }

      if (board.showZones) {
        for (const z of zones) {
          const isCur = z.status === 'current';
          const isHaz = z.status === 'hazard';
          const isSel = selected && selected.kind === 'zone' && selected.id === z.id;
          const stroke = isSel ? '#dfa12b' : isCur ? '#57bc85' : isHaz ? '#e25c5c' : 'rgba(218,232,224,0.35)';
          const fill = isCur ? 'rgba(87,188,133,0.16)' : isHaz ? 'rgba(226,92,92,0.14)' : 'rgba(25,36,32,0.55)';
          parts.push(
            '<g data-kind="zone" data-id="' + escapeHtml(z.id) + '" style="cursor:pointer;">' +
              '<rect x="' + z.x + '" y="' + z.y + '" width="' + z.w + '" height="' + z.h + '" rx="6" fill="' + fill + '" stroke="' + stroke + '" stroke-width="' + (isSel ? 3 : 1.5) + '"/>' +
              '<text x="' + (z.x + 10) + '" y="' + (z.y + 24) + '" fill="#edf3ef" font-size="14" font-weight="700">' + escapeHtml(z.name) + '</text>' +
              (isCur ? '<text x="' + (z.x + 10) + '" y="' + (z.y + 42) + '" fill="#57bc85" font-size="11">● 当前位置</text>' : '') +
            '</g>'
          );
        }
      }

      const allStrokes = drawingPoints && drawingPoints.length >= 2
        ? [...board.strokes, { id: '__draft', points: drawingPoints, color: activeColor, width: 3, dashed: false }]
        : board.strokes;
      for (const s of allStrokes) {
        const d = (s.points || []).map((pt, i) => (i === 0 ? 'M' : 'L') + pt.x + ' ' + pt.y).join(' ');
        parts.push('<path d="' + d + '" fill="none" stroke="' + escapeHtml(s.color || '#dfa12b') + '" stroke-width="' + (s.width || 3) + '" stroke-linecap="round" stroke-linejoin="round"' + (s.dashed ? ' stroke-dasharray="8 6"' : '') + '/>');
      }

      for (const l of board.labels) {
        const isSel = selected && selected.kind === 'label' && selected.id === l.id;
        parts.push(
          '<g data-kind="label" data-id="' + escapeHtml(l.id) + '" style="cursor:pointer;">' +
            '<rect x="' + (l.x - 6) + '" y="' + (l.y - 18) + '" width="' + Math.max(48, (l.text || '').length * 13 + 16) + '" height="24" rx="4" fill="rgba(12,18,16,0.82)" stroke="' + (isSel ? '#fff' : escapeHtml(l.color || '#dfa12b')) + '" stroke-width="1.2"/>' +
            '<text x="' + (l.x + 2) + '" y="' + (l.y - 2) + '" fill="' + escapeHtml(l.color || '#dfa12b') + '" font-size="' + (l.fontSize || 14) + '" font-weight="600">' + escapeHtml(l.text) + '</text>' +
          '</g>'
        );
      }

      for (const p of board.pins) {
        const isSel = selected && selected.kind === 'pin' && selected.id === p.id;
        parts.push(
          '<g data-kind="pin" data-id="' + escapeHtml(p.id) + '" style="cursor:pointer;">' +
            '<circle cx="' + p.x + '" cy="' + p.y + '" r="' + (isSel ? 12 : 9) + '" fill="' + escapeHtml(p.color || '#dfa12b') + '" stroke="#0c1210" stroke-width="2.2"/>' +
            '<text x="' + (p.x + 13) + '" y="' + (p.y + 4) + '" fill="#edf3ef" font-size="13" font-weight="600" style="paint-order:stroke;stroke:#0c1210;stroke-width:3px;">' + escapeHtml(p.label) + '</text>' +
          '</g>'
        );
      }

      svgEl.innerHTML = parts.join('');
      renderInspector();
    }

    svgEl.addEventListener('pointerdown', (ev) => {
      if (activeTool === 'draw') {
        drawingPoints = [clientToBoardCoords(ev)];
        svgEl.setPointerCapture(ev.pointerId);
        return;
      }
      const hit = ev.target.closest('[data-kind][data-id]');
      if (activeTool === 'select') {
        if (hit) {
          selected = { kind: hit.getAttribute('data-kind'), id: hit.getAttribute('data-id') };
          render();
        }
        return;
      }
      const pt = clientToBoardCoords(ev);
      if (activeTool === 'pin') {
        const label = window.prompt('图钉名称：', '新标记点');
        if (label && label.trim()) {
          const note = window.prompt('补充说明（可选）：', '') || '';
          sendBridge('map_create_pin', { x: pt.x, y: pt.y, label: label.trim(), note: note.trim(), color: activeColor, icon: 'pin' }, 'host');
          showToast('已添加图钉');
        }
      } else if (activeTool === 'label') {
        const text = window.prompt('标签文字：', '关键注记');
        if (text && text.trim()) {
          sendBridge('map_create_label', { x: pt.x, y: pt.y, text: text.trim(), color: activeColor }, 'host');
          showToast('已添加文字标签');
        }
      } else if (activeTool === 'zone') {
        const name = window.prompt('新区域名称：', '新探索区域');
        if (name && name.trim()) {
          sendBridge('map_create_zone', { name: name.trim(), x: Math.max(0, pt.x - 80), y: Math.max(0, pt.y - 45), w: 160, h: 90, status: 'explored' }, 'host');
          showToast('已新建探索区域');
        }
      }
    });

    svgEl.addEventListener('pointermove', (ev) => {
      if (activeTool !== 'draw' || !drawingPoints) return;
      const pt = clientToBoardCoords(ev);
      const last = drawingPoints[drawingPoints.length - 1];
      if (!last || Math.hypot(pt.x - last.x, pt.y - last.y) >= 6) {
        drawingPoints.push(pt);
        render();
      }
    });

    svgEl.addEventListener('pointerup', () => {
      if (activeTool !== 'draw' || !drawingPoints) return;
      const pts = drawingPoints;
      drawingPoints = null;
      if (pts.length >= 2) {
        sendBridge('map_create_stroke', { points: pts, color: activeColor, width: 3 }, 'host');
      }
      render();
    });

    inspectorEl.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-iact]');
      if (!btn) return;
      const act = btn.getAttribute('data-iact');
      const id = btn.getAttribute('data-id');
      const { zones, board } = getBoardData();
      if (act === 'move-zone') {
        const z = zones.find((x) => x.id === id);
        if (!z) return;
        sendBridge('zone_move', { zoneId: z.id }, 'host');
        sendBridge('table_send_message', {
          channel: 'main',
          triggerAi: true,
          text: '【来自探索地图】我提议小队移步侦查「' + z.name.replace('（当前位置）', '') + '」。',
        }, 'table');
        showToast('已移动位置并通知聊天区');
      } else if (act === 'stage-zone') {
        const z = zones.find((x) => x.id === id);
        if (!z) return;
        sendBridge('zone_move', { zoneId: z.id }, 'host');
        sendBridge('stage_emit_event', {
          summary: '小队转移至地图区域「' + z.name + '」：' + (z.summary || ''),
          location: z.name,
        }, 'stage');
        showToast('已将区域切换同步给人偶舞台');
      } else if (act === 'del-zone') {
        sendBridge('map_delete_zone', { zoneId: id }, 'host');
        selected = null;
      } else if (act === 'discuss-pin') {
        const p = board.pins.find((x) => x.id === id);
        if (!p) return;
        sendBridge('table_send_message', {
          channel: 'main',
          triggerAi: true,
          text: '【地图图钉标注】「' + p.label + '」(' + p.x + ', ' + p.y + ')' + (p.note ? '：' + p.note : '') + ' —— 大家怎么看这个点？',
        }, 'table');
        showToast('已发往聊天区讨论');
      } else if (act === 'stage-pin') {
        const p = board.pins.find((x) => x.id === id);
        if (!p) return;
        sendBridge('stage_emit_event', {
          summary: '地图标记点「' + p.label + '」引起注意' + (p.note ? '：' + p.note : ''),
        }, 'stage');
        showToast('已同步至人偶舞台');
      } else if (act === 'del-pin') {
        sendBridge('map_delete_pin', { pinId: id }, 'host');
        selected = null;
      } else if (act === 'del-label') {
        sendBridge('map_delete_label', { labelId: id }, 'host');
        selected = null;
      }
    });

    onHostMessage((msg) => {
      if (msg.type === 'state_sync') render();
    });
  </script>
</body>
</html>`;
}

function renderFreeWhiteboardHtml(widgetId: string): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="description" content="预制模板：自由互动白板与双向事件控制台，支持自定义区与聊天区/人偶舞台区的实时双向事件收发。" />
  <title>互动白板</title>
  <style>
    ${SHARED_WIDGET_THEME_CSS}
    .row { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; margin-top: 8px; }
    .feed { display: flex; flex-direction: column; gap: 6px; margin-top: 10px; max-height: 260px; overflow-y: auto; }
    .feed-item {
      background: var(--bg-surface);
      border: 1px solid var(--border-subtle);
      border-left: 3px solid var(--bridge);
      border-radius: 5px;
      padding: 7px 9px;
      font-size: 12px;
    }
    .feed-item.stage { border-left-color: var(--accent); }
    .feed-meta { font-size: 11px; color: var(--text-muted); margin-bottom: 2px; }
  </style>
</head>
<body>
  <div class="head">
    <div>
      <h3 class="head-title">自由互动白板 · 双向事件通信</h3>
      <p class="head-sub">向右下方发送草稿/事件至左侧聊天区或人偶舞台，同时实时接收左侧推送来的消息与演出事件</p>
    </div>
  </div>

  <div class="card">
    <textarea id="draft" class="textarea" rows="4" style="width:100%;" placeholder="输入任意草稿、线索、环境事件或舞台指令..."></textarea>
    <div class="row">
      <select id="target" class="select">
        <option value="table_silent">发往聊天区（静默事件）</option>
        <option value="table_wake">发往聊天区并唤醒 AI/KP</option>
        <option value="stage_event">推送给人偶舞台上下文</option>
        <option value="stage_narrate">发布为舞台场景旁白</option>
        <option value="both">双向同时发送（聊天区 + 人偶区）</option>
      </select>
      <button id="btn-send" class="btn primary" type="button">发送事件</button>
    </div>
  </div>

  <div class="card">
    <div style="display:flex;justify-content:space-between;align-items:center;">
      <strong style="font-size:13px;">来自左侧聊天区 / 人偶区的实时事件流</strong>
      <span class="badge bridge" id="evt-count">0 条</span>
    </div>
    <div class="feed" id="feed">
      <div class="empty" style="padding:12px;">等待来自聊天区、人偶舞台或 KP 的实时事件推送...</div>
    </div>
  </div>

  <script>
    ${sharedBridgeScript(widgetId)}
    const incoming = [];

    function pushIncoming(kind, title, body) {
      incoming.unshift({ kind, title, body, time: new Date().toTimeString().slice(0, 8) });
      if (incoming.length > 25) incoming.pop();
      document.getElementById('evt-count').textContent = incoming.length + ' 条';
      document.getElementById('feed').innerHTML = incoming.map((item) =>
        '<div class="feed-item ' + escapeHtml(item.kind) + '">' +
          '<div class="feed-meta">[' + escapeHtml(item.time) + '] ' + escapeHtml(item.title) + '</div>' +
          '<div>' + escapeHtml(item.body) + '</div>' +
        '</div>'
      ).join('');
    }

    document.getElementById('btn-send').onclick = () => {
      const text = document.getElementById('draft').value.trim();
      if (!text) return;
      const mode = document.getElementById('target').value;
      if (mode === 'table_silent') {
        sendBridge('table_send_message', { channel: 'main', text, triggerAi: false, asSystem: true }, 'table');
        showToast('已静默发往聊天区');
      } else if (mode === 'table_wake') {
        sendBridge('table_send_message', { channel: 'main', text, triggerAi: true }, 'table');
        showToast('已发往聊天区并触发 AI 响应');
      } else if (mode === 'stage_event') {
        sendBridge('stage_emit_event', { summary: text, text }, 'stage');
        showToast('已注入人偶舞台上下文');
      } else if (mode === 'stage_narrate') {
        sendBridge('stage_narrate', { text, wakePuppets: false }, 'stage');
        showToast('已发布至人偶舞台区');
      } else if (mode === 'both') {
        sendBridge('whiteboard_broadcast', { text, summary: text }, 'both');
        showToast('已同步至聊天区与人偶区');
      }
      document.getElementById('draft').value = '';
    };

    onHostMessage((msg) => {
      if (msg.type === 'table_message' && msg.message) {
        pushIncoming('table', '聊天区 · ' + (msg.message.authorName || '成员'), msg.message.body || '[附件/表情]');
      } else if (msg.type === 'stage_entry' && msg.entry) {
        const t = (msg.entry.swipes && msg.entry.swipes[msg.entry.activeSwipe || 0]) || '';
        pushIncoming('stage', '人偶舞台 · ' + (msg.entry.speakerName || '角色'), t.slice(0, 160));
      } else if (msg.type === 'widget_event' && msg.event) {
        const ev = msg.event;
        pushIncoming(ev.sourcePane === 'stage' ? 'stage' : 'table',
          (ev.sourceLabel || ev.sourcePane || '宿主') + ' → ' + (ev.eventType || 'event'),
          typeof ev.payload === 'string' ? ev.payload : JSON.stringify(ev.payload || {}));
      }
    });
  </script>
</body>
</html>`;
}

function renderBlankCanvasHtml(widgetId: string): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="description" content="空白可编程自定义画布骨架，预置与左侧聊天区及人偶舞台区的双向事件桥接 API。" />
  <title>自定义画布</title>
  <style>
    ${SHARED_WIDGET_THEME_CSS}
    pre {
      background: var(--bg-input);
      border: 1px solid var(--border-subtle);
      border-radius: 5px;
      padding: 10px;
      font-size: 11.5px;
      overflow-x: auto;
      color: var(--text-secondary);
      margin: 8px 0 0;
    }
  </style>
</head>
<body>
  <div class="head">
    <div>
      <h3 class="head-title">空白可编程自定义画布</h3>
      <p class="head-sub">点击上方「编辑源码」或直接修改 widgets/${widgetId}.html 即可实时热重载</p>
    </div>
  </div>

  <div class="card">
    <div id="status-line" style="font-size:12.5px;color:var(--text-secondary);">正在连接宿主双向事件桥接...</div>
    <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:10px;">
      <button class="btn bridge" id="btn-ping-table" type="button">向聊天区发测试消息</button>
      <button class="btn primary" id="btn-ping-stage" type="button">向人偶区发舞台事件</button>
    </div>
    <pre id="last-event">等待来自左侧聊天区 / 人偶区的实时推送...</pre>
  </div>

  <script>
    ${sharedBridgeScript(widgetId)}

    document.getElementById('btn-ping-table').onclick = () => {
      sendBridge('table_send_message', { channel: 'main', text: '【自定义画布】来自 ' + WIDGET_ID + ' 的测试消息', triggerAi: false, asSystem: true }, 'table');
      showToast('已发往聊天区');
    };
    document.getElementById('btn-ping-stage').onclick = () => {
      sendBridge('stage_emit_event', { summary: '自定义画布 ' + WIDGET_ID + ' 触发了一次舞台环境信号' }, 'stage');
      showToast('已发往人偶舞台区');
    };

    onHostMessage((msg) => {
      if (msg.type === 'state_sync') {
        const c = msg.campaign || {};
        document.getElementById('status-line').textContent =
          '已连接战役《' + (c.title || '') + '》 · 场景：' + (c.currentLocation || '') + ' · 角色数：' + ((c.puppets || []).length);
      } else if (msg.type === 'table_message' || msg.type === 'stage_entry' || msg.type === 'widget_event') {
        document.getElementById('last-event').textContent = JSON.stringify(msg, null, 2);
      }
    });
  </script>
</body>
</html>`;
}

export const PRESET_WIDGET_TEMPLATES: readonly WidgetTemplateDefinition[] = [
  {
    id: 'rules-ledger',
    defaultWidgetId: 'rules-ledger',
    title: '规则手账',
    category: 'trpg_core',
    icon: 'scroll',
    author: '预制模板',
    description: '规则与线索手账：排查矛盾条款、异常标红，并一键质询 KP 或同步至人偶舞台。',
    renderHtml: renderRulesLedgerHtml,
  },
  {
    id: 'quest-board',
    defaultWidgetId: 'quest-board',
    title: '任务卡',
    category: 'trpg_core',
    icon: 'check-square',
    author: '预制模板',
    description: '主线/支线任务目标清单，支持勾选完成状态并与聊天区、人偶区联动。',
    renderHtml: renderQuestBoardHtml,
  },
  {
    id: 'story-clock',
    defaultWidgetId: 'story-clock',
    title: '剧情时钟与状态',
    category: 'trpg_core',
    icon: 'clock',
    author: '预制模板',
    description: '可定制的剧情进度时钟、当前场景时间，以及调查员体力/认知/技能与换装快捷入口。',
    renderHtml: renderStoryClockHtml,
  },
  {
    id: 'exploration-map',
    defaultWidgetId: 'exploration-map',
    title: '探索地图',
    category: 'map',
    icon: 'map',
    author: '预制模板',
    description: '可上传底图、钉图钉、贴标签、手绘路线与区域跳转的交互式探索地图画板。',
    renderHtml: renderExplorationMapHtml,
  },
  {
    id: 'free-whiteboard',
    defaultWidgetId: 'free-whiteboard',
    title: '互动白板',
    category: 'custom',
    icon: 'edit',
    author: '预制模板',
    description: '自由桌边草稿与双向事件通信控制台：实时向聊天区/人偶区发送并监听左侧事件流。',
    renderHtml: renderFreeWhiteboardHtml,
  },
  {
    id: 'blank-canvas',
    defaultWidgetId: 'custom-widget',
    title: '空白可编程画布',
    category: 'custom',
    icon: 'code',
    author: '自定义画布',
    description: '从零开始的极简 HTML/JS 画布骨架，预置双向 Widget Bridge 桥接模板。',
    renderHtml: renderBlankCanvasHtml,
  },
];

function expandHomeDir(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed === '~') return os.homedir();
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.join(os.homedir(), trimmed.slice(2));
  }
  return trimmed;
}

export function sanitizeCustomTemplateId(raw: string | undefined, fallback = 'custom-tpl'): string {
  const base = (raw || '').trim().toLowerCase();
  const ascii = base
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  if (ascii) return ascii;
  if (base) {
    let h = 2166136261;
    for (let i = 0; i < base.length; i++) {
      h ^= base.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return `tpl-${(h >>> 0).toString(36)}`;
  }
  return `${fallback}-${Date.now().toString(36)}`;
}

/**
 * Resolves the device-level cross-campaign Custom Widget Templates directory.
 * Precedence:
 * 1. `process.env.TTTRPGE_WIDGET_TEMPLATES_DIR`
 * 2. Sibling `widget-templates` folder next to the Shared Agents Vault (defaults to `~/.tttrpge/widget-templates`)
 */
export function resolveCustomWidgetTemplatesDir(
  camp?: Pick<CampaignSnapshot, 'modelConfig'> | null,
  projectDir?: string
): string {
  const envDir = expandHomeDir(process.env.TTTRPGE_WIDGET_TEMPLATES_DIR || '');
  if (envDir) {
    return path.isAbsolute(envDir)
      ? path.resolve(envDir)
      : path.resolve(projectDir || process.cwd(), envDir);
  }
  const sharedAgentsDir = resolveSharedAgentsVaultDir(camp, undefined, projectDir);
  return path.resolve(sharedAgentsDir, '..', 'widget-templates');
}

function isBuiltinTemplateId(id: string): boolean {
  return PRESET_WIDGET_TEMPLATES.some((t) => t.id === id);
}

export function listCustomWidgetTemplates(
  camp?: Pick<CampaignSnapshot, 'modelConfig'> | null,
  projectDir?: string
): WidgetTemplateDefinition[] {
  const dir = resolveCustomWidgetTemplatesDir(camp, projectDir);
  if (!fs.existsSync(dir)) return [];
  let entries: string[];
  try {
    entries = fs.readdirSync(dir);
  } catch {
    return [];
  }

  const out: WidgetTemplateDefinition[] = [];
  const metaFiles = entries.filter((f) => f.endsWith('.meta.json')).sort();
  for (const mf of metaFiles) {
    const id = mf.slice(0, -'.meta.json'.length);
    if (!id || isBuiltinTemplateId(id)) continue;
    const htmlPath = path.join(dir, `${id}.html`);
    if (!fs.existsSync(htmlPath)) continue;
    try {
      const meta = JSON.parse(fs.readFileSync(path.join(dir, mf), 'utf8')) as Partial<WidgetTemplateMeta>;
      const html = fs.readFileSync(htmlPath, 'utf8');
      out.push({
        id,
        defaultWidgetId: meta.defaultWidgetId?.trim() || id,
        title: meta.title?.trim() || id,
        category:
          meta.category === 'trpg_core' || meta.category === 'map' || meta.category === 'custom'
            ? meta.category
            : 'custom',
        icon:
          meta.icon === 'scroll' ||
          meta.icon === 'check-square' ||
          meta.icon === 'clock' ||
          meta.icon === 'map' ||
          meta.icon === 'edit' ||
          meta.icon === 'code'
            ? meta.icon
            : 'code',
        author: meta.author?.trim() || '自定义收藏模板',
        description: meta.description?.trim() || '用户跨战役保存的可编程画布模板。',
        isCustomTemplate: true,
        createdAt: meta.createdAt,
        updatedAt: meta.updatedAt,
        renderHtml: () => html,
      });
    } catch {
      // skip malformed custom template
    }
  }
  return out;
}

export function saveCustomWidgetTemplate(
  params: {
    id?: string;
    title: string;
    description?: string;
    author?: string;
    category?: WidgetTemplateMeta['category'];
    icon?: WidgetTemplateMeta['icon'];
    html: string;
  },
  camp?: Pick<CampaignSnapshot, 'modelConfig'> | null,
  projectDir?: string
): { ok: true; template: WidgetTemplateMeta; templatesDir: string } | { ok: false; error: string; status: number } {
  const title = params.title.trim();
  const html = params.html;
  if (!title) return { ok: false, error: '模板标题不能为空', status: 400 };
  if (!html || !html.trim()) return { ok: false, error: '模板 HTML 内容不能为空', status: 400 };

  let id = sanitizeCustomTemplateId(params.id || title, 'custom-tpl');
  if (isBuiltinTemplateId(id)) {
    if (params.id?.trim()) {
      return { ok: false, error: `模板 ID「${id}」与内置预制模板冲突，请更换 ID`, status: 400 };
    }
    id = `custom-${id}`;
  }

  const dir = resolveCustomWidgetTemplatesDir(camp, projectDir);
  fs.mkdirSync(dir, { recursive: true });
  const metaPath = path.join(dir, `${id}.meta.json`);
  const htmlPath = path.join(dir, `${id}.html`);

  const nowIso = new Date().toISOString();
  let createdAt = nowIso;
  if (fs.existsSync(metaPath)) {
    try {
      const existing = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as Partial<WidgetTemplateMeta>;
      if (typeof existing.createdAt === 'string' && existing.createdAt) {
        createdAt = existing.createdAt;
      }
    } catch {
      // ignore
    }
  }

  const meta: WidgetTemplateMeta = {
    id,
    defaultWidgetId: id,
    title,
    category:
      params.category === 'trpg_core' || params.category === 'map' || params.category === 'custom'
        ? params.category
        : 'custom',
    icon:
      params.icon === 'scroll' ||
      params.icon === 'check-square' ||
      params.icon === 'clock' ||
      params.icon === 'map' ||
      params.icon === 'edit' ||
      params.icon === 'code'
        ? params.icon
        : 'code',
    author: params.author?.trim() || '自定义收藏模板',
    description: params.description?.trim() || '用户跨战役保存的可编程画布模板。',
    isCustomTemplate: true,
    createdAt,
    updatedAt: nowIso,
  };

  fs.writeFileSync(metaPath, `${JSON.stringify(meta, null, 2)}\n`, 'utf8');
  fs.writeFileSync(htmlPath, html, 'utf8');
  return { ok: true, template: meta, templatesDir: dir };
}

export function deleteCustomWidgetTemplate(
  templateId: string,
  camp?: Pick<CampaignSnapshot, 'modelConfig'> | null,
  projectDir?: string
): { ok: true; deletedId: string } | { ok: false; error: string; status: number } {
  const cleanId = templateId.trim();
  if (!cleanId || cleanId.includes('/') || cleanId.includes('\\') || cleanId.includes('..')) {
    return { ok: false, error: '非法的模板 ID', status: 400 };
  }
  if (isBuiltinTemplateId(cleanId)) {
    return { ok: false, error: `内置预制模板「${cleanId}」不可删除`, status: 400 };
  }
  const dir = resolveCustomWidgetTemplatesDir(camp, projectDir);
  const metaPath = path.join(dir, `${cleanId}.meta.json`);
  const htmlPath = path.join(dir, `${cleanId}.html`);
  if (!fs.existsSync(metaPath) && !fs.existsSync(htmlPath)) {
    return { ok: false, error: `未找到自定义组件模板：${cleanId}`, status: 404 };
  }
  if (fs.existsSync(metaPath)) fs.unlinkSync(metaPath);
  if (fs.existsSync(htmlPath)) fs.unlinkSync(htmlPath);
  return { ok: true, deletedId: cleanId };
}

export function listWidgetTemplateMetas(
  camp?: Pick<CampaignSnapshot, 'modelConfig'> | null,
  projectDir?: string
): WidgetTemplateMeta[] {
  const builtins = PRESET_WIDGET_TEMPLATES.map(({ renderHtml: _omit, ...meta }) => meta);
  const customs = listCustomWidgetTemplates(camp, projectDir).map(
    ({ renderHtml: _omit, ...meta }) => meta
  );
  return [...builtins, ...customs];
}

export function findWidgetTemplate(
  templateId: string,
  camp?: Pick<CampaignSnapshot, 'modelConfig'> | null,
  projectDir?: string
): WidgetTemplateDefinition | undefined {
  const builtin = PRESET_WIDGET_TEMPLATES.find((t) => t.id === templateId);
  if (builtin) return builtin;
  return listCustomWidgetTemplates(camp, projectDir).find((t) => t.id === templateId);
}
