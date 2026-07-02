// editor.js - FetchPix 报告编辑�?(function() {
  "use strict";

  // ===== State =====
  var state = {
    freeText: "",
    steps: [],
    logs: [],
    shots: [],
    deletedStepIds: [],
    hiddenLogIds: [],
    deletedShotIds: [],
    editedSteps: {},
    editedLogs: {}
  };

  var _skipSave = false;
  var _pendingScrollTarget = null;

  // ===== 工具函数 =====
  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }
  function truncate(s, n) {
    if (!s) return "";
    s = String(s);
    return s.length > n ? s.substring(0, n) + "�? : s;
  }
  function typeLabelOf(t) {
    return ({ click: "点击", input: "输入", select: "选择", toggle: "切换" })[t] || t;
  }
  function methodClass(m) {
    return "method-" + String(m || "?").toUpperCase();
  }
  function statusClass(s) {
    if (s >= 200 && s < 300) return "success";
    if (s >= 300 && s < 400) return "redirect";
    if (s >= 400 && s < 500) return "client-error";
    if (s >= 500) return "server-error";
    return "unknown";
  }
  function statusColor(s) {
    if (s >= 200 && s < 400) return "#28a745";
    return "#dc3545";
  }
  function formatTimeFull(d) {
    var pad = function(n) { return n < 10 ? "0" + n : "" + n; };
    return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) +
      " " + pad(d.getHours()) + ":" + pad(d.getMinutes()) + ":" + pad(d.getSeconds());
  }
  function formatRelative(iso) {
    if (!iso) return "";
    var diff = Math.floor((Date.now() - new Date(iso).getTime()) / 1000);
    if (diff < 0) diff = 0;
    if (diff < 5) return "刚刚";
    if (diff < 60) return diff + " 秒前";
    if (diff < 3600) return Math.floor(diff / 60) + " 分钟�?;
    if (diff < 86400) return Math.floor(diff / 3600) + " 小时�?;
    return Math.floor(diff / 86400) + " 天前";
  }
  function stepId(s, idx) {
    return s._localId || ("s" + (idx + 1));
  }
  function logId(l) {
    return l.id;
  }
  function shotId(s, idx) {
    return s._localId || ("p" + (idx + 1));
  }

  // ===== 数据加载 =====
  function loadData(cb) {
    chrome.storage.local.get(['steps', 'logs', 'screenshots', 'reportDraft'], function(data) {
      var draft = data.reportDraft || {};
      state.freeText = (draft.freeText != null) ? draft.freeText : '';
      state.deletedStepIds = draft.deletedStepIds || [];
      state.hiddenLogIds = draft.hiddenLogIds || [];
      state.deletedShotIds = draft.deletedShotIds || [];
      state.editedSteps = draft.editedSteps || {};
      state.editedLogs = draft.editedLogs || {};
      var rawSteps = (data.steps || []).map(function(s, i) {
        var localId = s._localId || ('s' + i);
        var edited = state.editedSteps[localId];
        if (edited) {
          var step = Object.assign({}, s, { _localId: localId });
          if (edited.type != null) step.type = edited.type;
          if (edited.tagNameCn != null) step.tagNameCn = edited.tagNameCn;
          if (edited.text != null) step.text = edited.text;
          if (edited.value != null) step.value = edited.value;
          return step;
        }
        return Object.assign({}, s, { _localId: localId });
      });
      state.steps = rawSteps.filter(function(s) { return state.deletedStepIds.indexOf(s._localId) === -1; });
      state.logs = buildLogEntries(data.logs || []).filter(function(l) { return state.hiddenLogIds.indexOf(l.id) === -1; });
      var rawShots = (data.screenshots || []).map(function(s, i) {
        return Object.assign({}, s, { _localId: s._localId || ('p' + i) });
      });
      state.shots = rawShots.filter(function(s) { return state.deletedShotIds.indexOf(s._localId) === -1; });
      cb();
    });
  }
function buildLogEntries(flatLogs) {
    var requestMap = {};
    var responseMap = {};
    var order = [];
    for (var i = 0; i < flatLogs.length; i++) {
      var l = flatLogs[i];
      if (l.type === "network") {
        if (!requestMap[l.requestId]) {
          requestMap[l.requestId] = l;
          order.push(l.requestId);
        }
      } else if (l.type === "response") {
        responseMap[l.requestId] = l;
        if (!requestMap[l.requestId] && order.indexOf(l.requestId) === -1) {
          order.push(l.requestId);
        }
      }
    }
    return order.map(function(rid) {
      return {
        id: rid,
        request: requestMap[rid] || null,
        response: responseMap[rid] || null,
        hidden: false,
        collapsed: true
      };
    }).filter(function(e) { return e.request || e.response; });
  }

  // ===== 渲染 =====
  function render() {
    syncFreeTextFromDOM();
    var doc = document.getElementById("editorDoc");
    var html = "";

    // 自由富文本区
    html += '<div class="free-text-section">';
    html +=   '<h2>Bug 概述 / 复现条件 / 根因分析</h2>';
    html +=   '<p class="free-text-hint">在这里自由编写概述、根因、复现说明等;关闭后会自动保存到报告�?/p>';
    html +=   '<div class="free-text-content" id="freeTextContent" contenteditable="true" data-placeholder="点击这里开始输�?.. (支持粗体、斜体、列表、链接等)">' + (state.freeText || "") + '</div>';
    html += '</div>';

    // 步骤
    html += '<h2 class="section-title">📋 操作步骤 <span class="section-count">' + state.steps.length + ' �?/span></h2>';
    if (state.steps.length === 0) {
      html += '<p style="color:#94a3b8;font-style:italic;padding:8px 0;">暂无操作步骤</p>';
    } else {
      for (var si = 0; si < state.steps.length; si++) {
        html += renderStepCard(state.steps[si], si);
      }
    }

    // 接口
    var visibleCount = state.logs.filter(function(l) { return !l.hidden; }).length;
    html += '<h2 class="section-title">🌐 接口日志 <span class="section-count">' + visibleCount + ' / ' + state.logs.length + ' �?/span></h2>';
    if (state.logs.length === 0) {
      html += '<p style="color:#94a3b8;font-style:italic;padding:8px 0;">暂无接口日志</p>';
    } else {
      for (var li = 0; li < state.logs.length; li++) {
        html += renderLogCard(state.logs[li], li + 1);
      }
    }

    // 截图
    html += '<h2 class="section-title">📷 截图 <span class="section-count">' + state.shots.length + ' �?/span></h2>';
    if (state.shots.length === 0) {
      html += '<p style="color:#94a3b8;font-style:italic;padding:8px 0;">暂无截图</p>';
    } else {
      html += '<div class="shot-gallery">';
      for (var pi = 0; pi < state.shots.length; pi++) {
        html += renderShotCard(state.shots[pi], pi + 1);
      }
      html += '</div>';
    }

    doc.innerHTML = html;
    bindFreeTextEvents();
    updateMeta();
    renderOutline();
    updateSubtitle();

    // 处理滚动跳转
    if (_pendingScrollTarget) {
      var t = _pendingScrollTarget;
      _pendingScrollTarget = null;
      var el = document.querySelector('[data-' + t.type + '-id="' + t.id + '"]');
      if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }

  function renderStepCard(step, idx) {
    var typeLabel = typeLabelOf(step.type);
    var label = step.tagNameCn || step.tagName || "元素";
    var mainLine = "";

    if (step.type === "click") {
      mainLine = typeLabel + ' <span class="step-text">' + esc(label) + '</span>';
      if (step.text) {
        mainLine += ' <span class="step-value">"' + esc(step.text) + '"</span>';
      }
    } else if (step.type === "input") {
      mainLine = '�?<span class="step-text">' + esc(label) + '</span> 输入: <span class="step-value">' + esc(step.value || "") + '</span>';
    } else if (step.type === "select") {
      mainLine = '选择 <span class="step-text">' + esc(label) + '</span>: <span class="step-value">' + esc(step.value || "") + '</span>';
    } else if (step.type === "toggle") {
      mainLine = '<span class="step-text">' + esc(step.value || "") + '</span> ' + esc(label);
    }

    var metaHtml = "";
    if (step.id) metaHtml += '<span class="meta-tag">#' + esc(step.id) + '</span>';
    if (step.name) metaHtml += '<span class="meta-tag">name=' + esc(step.name) + '</span>';
    if (step.xpath && step.xpath !== "N/A") {
      metaHtml += '<span class="meta-tag" title="' + esc(step.xpath) + '">XPath</span>';
    }
    if (step.timestamp) {
      metaHtml += '<span class="meta-tag step-time" title="' + esc(formatTimeFull(new Date(step.timestamp))) + '">🕐 ' + esc(formatRelative(step.timestamp)) + '</span>';
    }

    var sid = step._localId;
    return '' +
      '<div class="step-card ' + esc(step.type || "") + '" data-step-id="' + sid + '">' +
        '<div class="step-num">' + (idx + 1) + '</div>' +
        '<div>' +
          '<span class="step-type">' + typeLabel + '</span>' + mainLine +
          '<div class="step-meta">' + metaHtml + '</div>' +
        '</div>' +
        '<div class="step-card-actions">' +
          '<button class="card-action-btn" data-action="edit-step" data-id="' + sid + '" title="编辑">✏️</button>' +
          '<button class="card-action-btn danger" data-action="delete-step" data-id="' + sid + '" title="删除">🗑�?/button>' +
        '</div>' +
      '</div>';
  }

  function renderLogCard(log, idx) {
    var req = log.request || {};
    var resp = log.response || {};
    var method = req.method || "?";
    var url = req.url || (resp.url || "(unknown)");
    var status = resp.status || 0;
    var body = resp.body || "";
    var curl = req.curl || "";

    var cls = ["log-card"];
    if (log.collapsed) cls.push("collapsed");
    if (log.hidden) cls.push("hidden-log");

    return '' +
      '<div class="' + cls.join(" ") + '" data-log-id="' + esc(log.id) + '">' +
        '<div class="log-card-header" data-action="toggle-log" data-id="' + esc(log.id) + '">' +
          '<div class="log-card-index">' + idx + '</div>' +
          '<span class="method-chip ' + methodClass(method) + '">' + esc(method) + '</span>' +
          '<span class="log-card-url">' + esc(url) + '</span>' +
          (status ? '<span class="status-badge ' + statusClass(status) + '">' + status + ' ' + esc(resp.statusText || "") + '</span>' : '') +
          (req.timestamp ? '<span class="log-card-time" title="' + esc(formatTimeFull(new Date(req.timestamp))) + '">🕐 ' + esc(formatRelative(req.timestamp)) + '</span>' : '') +
          '<div class="log-card-actions">' +
            '<button class="card-action-btn" data-action="edit-log" data-id="' + esc(log.id) + '" title="编辑">✏️</button>' +
            '<button class="card-action-btn" data-action="hide-log" data-id="' + esc(log.id) + '" title="' + (log.hidden ? "显示" : "隐藏") + '">' + (log.hidden ? "👁�? : "🚫") + '</button>' +
            '<button class="card-action-btn danger" data-action="delete-log" data-id="' + esc(log.id) + '" title="删除">🗑�?/button>' +
          '</div>' +
          '<span class="log-card-toggle">�?/span>' +
        '</div>' +
        '<div class="log-card-body">' +
          (curl ? '<div class="log-block-label">cURL</div><pre>' + esc(curl) + '</pre>' : '') +
          (body ? '<div class="log-block-label">响应�?/div><pre>' + esc(body) + '</pre>' : '<p style="color:#94a3b8;font-size:12px;margin:4px 0;">(响应体为�?</p>') +
        '</div>' +
      '</div>';
  }

  function renderShotCard(shot, idx) {
    return '' +
      '<div class="shot-card" data-shot-id="' + shot._localId + '">' +
        '<img src="' + shot.url + '" alt="截图 ' + idx + '">' +
        '<div class="shot-meta">' +
          '<span>#' + idx + '</span>' +
          '<span class="step-time" title="' + esc(formatTimeFull(new Date(shot.timestamp))) + '">🕐 ' + esc(formatRelative(shot.timestamp)) + '</span>' +
        '</div>' +
        '<button class="shot-delete" data-action="delete-shot" data-id="' + shot._localId + '" title="删除">�?/button>' +
      '</div>';
  }

  function renderOutline() {
    var olSteps = document.getElementById("outlineSteps");
    if (state.steps.length === 0) {
      olSteps.innerHTML = '<li class="empty">暂无步骤</li>';
    } else {
      olSteps.innerHTML = state.steps.map(function(s, i) {
        var label = s.tagNameCn || s.tagName || "元素";
        var text = (i + 1) + ". " + typeLabelOf(s.type) + " " + label;
        if (s.text) text += ' "' + truncate(s.text, 16) + '"';
        if (s.value && s.type !== "click") text += ": " + truncate(s.value, 12);
        return '<li data-jump-type="step" data-jump-id="' + s._localId + '">' + esc(text) + '</li>';
      }).join("");
    }

    var olLogs = document.getElementById("outlineLogs");
    if (state.logs.length === 0) {
      olLogs.innerHTML = '<li class="empty">暂无接口</li>';
    } else {
      olLogs.innerHTML = state.logs.map(function(l) {
        var m = (l.request && l.request.method) || "?";
        var u = l.request ? l.request.url : (l.response ? l.response.url : "");
        return '<li data-jump-type="log" data-jump-id="' + esc(l.id) + '">' + esc(m + " " + truncate(u, 22)) + '</li>';
      }).join("");
    }

    var olShots = document.getElementById("outlineShots");
    if (state.shots.length === 0) {
      olShots.innerHTML = '<li class="empty">暂无截图</li>';
    } else {
      olShots.innerHTML = state.shots.map(function(s, i) {
        return '<li data-jump-type="shot" data-jump-id="' + s._localId + '">截图 ' + (i + 1) + '</li>';
      }).join("");
    }
  }

  function updateMeta() {
    document.getElementById("metaStepCount").textContent = "步骤 " + state.steps.length;
    document.getElementById("metaLogCount").textContent = "接口 " + state.logs.length;
    document.getElementById("metaShotCount").textContent = "截图 " + state.shots.length;
  }

  function updateSubtitle() {
    var draft = null;
    // 不能在这里异步读�?先用占位
    var el = document.getElementById("editorSubtitle");
    el.textContent = "当前�?" + state.steps.length + " �?· " + state.logs.length + " 接口 · " + state.shots.length + " 截图";
  }

  // ===== 同步:自由文本�?DOM 写回 state =====
  function syncFreeTextFromDOM() {
    var el = document.getElementById("freeTextContent");
    if (el) state.freeText = el.innerHTML;
  }

  // ===== 卡片事件 =====
  function bindCardEvents() {
    var doc = document.getElementById("editorDoc");
    doc.querySelectorAll("[data-action]").forEach(function(el) {
      el.addEventListener("click", function(e) {
        e.stopPropagation();
        var action = el.getAttribute("data-action");
        var id = el.getAttribute("data-id");
        handleCardAction(action, id, e);
      });
    });
  }

  function bindFreeTextEvents() {
    var ft = document.getElementById("freeTextContent");
    if (ft && !ft._bound) {
      ft._bound = true;
      ft.addEventListener("input", function() {
        state.freeText = ft.innerHTML;
        updateStatus("编辑�?..");
      });
    }
  }

  function handleCardAction(action, id, e) {
    if (action === "delete-step") {
      state.deletedStepIds.push(id);
      state.steps = state.steps.filter(function(s) { return s._localId !== id; });
      render();
      toast("已删除步�?);
    } else if (action === "edit-step") {
      openStepEditor(id);
    } else if (action === "delete-log") {
      state.hiddenLogIds.push(id);
      state.logs = state.logs.filter(function(l) { return l.id !== id; });
      render();
      toast("已删除接�?);
    } else if (action === "hide-log") {
      var hideEl = document.querySelector('[data-log-id="' + id + '"]');
      if (hideEl) hideEl.classList.toggle("hidden-log");
      var hideIdx = state.logs.findIndex(function(l) { return l.id === id; });
      if (hideIdx >= 0) state.logs[hideIdx].hidden = !state.logs[hideIdx].hidden;
    } else if (action === "toggle-log") {
      var tEl = document.querySelector('[data-log-id="' + id + '"]');
      if (tEl) tEl.classList.toggle("collapsed");
      var tIdx = state.logs.findIndex(function(l) { return l.id === id; });
      if (tIdx >= 0) state.logs[tIdx].collapsed = !state.logs[tIdx].collapsed;
    } else if (action === "edit-log") {
      openLogEditor(id);
    } else if (action === "delete-shot") {
      state.deletedShotIds.push(id);
      state.shots = state.shots.filter(function(s) { return s._localId !== id; });
      render();
      toast("已删除截�?);
    }
  }

  // ===== 步骤编辑弹窗 =====
  function openStepEditor(localId) {
    var step = state.steps.find(function(s) { return s._localId === localId; });
    if (!step) return;
    var idx = state.steps.indexOf(step) + 1;
    var value = step.type === "click" ? (step.text || "") : (step.value || "");

    showFormModal("编辑步骤 #" + idx, "" +
      '<div class="form-row"><label>类型</label>' +
        '<select id="frmType">' +
          '<option value="click"' + (step.type === "click" ? " selected" : "") + '>点击</option>' +
          '<option value="input"' + (step.type === "input" ? " selected" : "") + '>输入</option>' +
          '<option value="select"' + (step.type === "select" ? " selected" : "") + '>选择</option>' +
          '<option value="toggle"' + (step.type === "toggle" ? " selected" : "") + '>切换</option>' +
        '</select></div>' +
      '<div class="form-row"><label>元素标签</label>' +
        '<input type="text" id="frmLabel" value="' + esc(step.tagNameCn || step.tagName || "") + '"></div>' +
      '<div class="form-row"><label>�?/ 文本</label>' +
        '<input type="text" id="frmValue" value="' + esc(value) + '"></div>'
    , function() {
      var newType = document.getElementById("frmType").value;
      var newLabel = document.getElementById("frmLabel").value.trim();
      var newVal = document.getElementById("frmValue").value;
      // \u66f4\u65b0 editedSteps
      state.editedSteps[localId] = {
        type: newType,
        tagNameCn: newLabel,
        text: (newType === "click") ? newVal : null,
        value: (newType !== "click") ? newVal : null
      };
      render();
      toast("已保�?);
    });
  }

  // ===== 接口编辑弹窗 =====
  function openLogEditor(id) {
    var log = state.logs.find(function(l) { return l.id === id; });
    if (!log) return;
    var req = log.request || {};
    var resp = log.response || {};
    showFormModal("编辑接口", "" +
      '<div class="form-row"><label>URL</label>' +
        '<input type="text" id="frmUrl" value="' + esc(req.url || resp.url || "") + '"></div>' +
      '<div class="form-row"><label>状态码</label>' +
        '<input type="number" id="frmStatus" value="' + esc(resp.status || "") + '"></div>' +
      '<div class="form-row"><label>cURL</label>' +
        '<textarea id="frmCurl" rows="6">' + esc(req.curl || "") + '</textarea></div>' +
      '<div class="form-row"><label>响应�?/label>' +
        '<textarea id="frmBody" rows="8">' + esc(resp.body || "") + '</textarea></div>'
    , function() {
      var newUrl = document.getElementById("frmUrl").value.trim();
      var newStatus = parseInt(document.getElementById("frmStatus").value, 10) || 0;
      var newCurl = document.getElementById("frmCurl").value;
      var newBody = document.getElementById("frmBody").value;
      state.editedLogs[id] = {
        url: newUrl,
        curl: newCurl,
        status: newStatus,
        body: newBody
      };
      render();
      toast("已保�?);
    });
  }

  // ===== 通用表单弹窗 =====
  function showFormModal(title, bodyHtml, onConfirm) {
    var mask = document.getElementById("modalMask");
    document.getElementById("modalTitle").textContent = title;
    document.getElementById("modalMessage").innerHTML = bodyHtml;
    document.getElementById("modalConfirm").textContent = "保存";
    document.getElementById("modalConfirm").className = "btn btn-primary";
    var confirmed = false;
    document.getElementById("modalConfirm").onclick = function() {
      confirmed = true;
      hideModal();
      if (onConfirm) onConfirm();
    };
    document.getElementById("modalCancel").onclick = function() { hideModal(); };
    mask.hidden = false;
    // 第一个输入框聚焦
    setTimeout(function() {
      var first = mask.querySelector("input,select,textarea");
      if (first) first.focus();
    }, 50);
  }

  // ===== 确认弹窗 =====
  function showConfirm(title, message, onConfirm) {
    var mask = document.getElementById("modalMask");
    document.getElementById("modalTitle").textContent = title;
    document.getElementById("modalMessage").textContent = message;
    document.getElementById("modalConfirm").textContent = "确认";
    document.getElementById("modalConfirm").className = "btn btn-danger";
    document.getElementById("modalConfirm").onclick = function() {
      hideModal();
      if (onConfirm) onConfirm();
    };
    document.getElementById("modalCancel").onclick = hideModal;
    mask.hidden = false;
  }
  function hideModal() {
    document.getElementById("modalMask").hidden = true;
  }

  // ===== Toast =====
  function toast(msg) {
    var t = document.createElement("div");
    t.className = "toast";
    t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(function() { if (t.parentNode) t.parentNode.removeChild(t); }, 2000);
  }

  // ===== 状态栏 =====
  function updateStatus(msg) {
    document.getElementById("statusLeft").textContent = msg;
  }

  // ===== 工具�?=====
  function onToolbarClick(e) {
    var btn = e.currentTarget;
    var cmd = btn.getAttribute("data-cmd");
    var arg = btn.getAttribute("data-arg");
    try {
      if (cmd === "createLink") {
        var url = window.prompt("请输入链�?URL:", "https://");
        if (url) document.execCommand(cmd, false, url);
      } else if (cmd === "formatBlock") {
        document.execCommand(cmd, false, arg);
      } else {
        document.execCommand(cmd, false, null);
      }
    } catch (err) {
      console.warn("[FetchPix Editor] toolbar cmd failed:", err);
    }
    refreshToolbarState();
  }

  function refreshToolbarState() {
    var cmds = ["bold", "italic", "underline", "strikeThrough"];
    cmds.forEach(function(cmd) {
      var active = false;
      try { active = document.queryCommandState(cmd); } catch (e) {}
      var btn = document.querySelector('.tb-btn[data-cmd="' + cmd + '"]');
      if (btn) btn.classList.toggle("active", active);
    });
  }

  // ===== 键盘快捷�?=====
  function onKeyDown(e) {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
      var k = e.key.toLowerCase();
      if (k === "b") { e.preventDefault(); document.execCommand("bold"); }
      else if (k === "i") { e.preventDefault(); document.execCommand("italic"); }
      else if (k === "u") { e.preventDefault(); document.execCommand("underline"); }
      else if (k === "s") { e.preventDefault(); saveAndClose(); }
    }
  }

  // ===== 大纲点击跳转 =====
  function onOutlineClick(e) {
    var li = e.target.closest("li[data-jump-type]");
    if (!li) return;
    var type = li.getAttribute("data-jump-type");
    var id = li.getAttribute("data-jump-id");
    var sel = '[data-' + type + '-id="' + id + '"]';
    var target = document.querySelector(sel);
    if (target) {
      target.scrollIntoView({ behavior: "smooth", block: "center" });
      target.style.transition = "background 0.3s";
      var orig = target.style.background;
      target.style.background = "rgba(6, 182, 212, 0.1)";
      setTimeout(function() { target.style.background = orig; }, 1000);
    }
  }

  // ===== 保存 =====
  function buildReportHTML() {
    syncFreeTextFromDOM();
    var h = "";

    // 1. 自由�?    if (state.freeText && state.freeText.trim()) {
      h += '<div class="report-free-text" style="background:linear-gradient(135deg,#fef3c7 0%,#fde68a 100%);border:1px solid #fbbf24;border-radius:8px;padding:14px 18px;margin-bottom:18px;line-height:1.7;">' + state.freeText + '</div>';
    }

    // 2. 操作步骤
    h += '<p><strong>一. 操作步骤</strong></p>';
    if (state.steps.length === 0) {
      h += '<p style="color:#999;">无记录步�?/p>';
    } else {
      for (var i = 0; i < state.steps.length; i++) {
        var step = state.steps[i];
        var label = step.tagNameCn || step.tagName || "元素";
        var num = '<span class="step-num-badge">' + (i + 1) + '</span> ';
        var line = "";
        if (step.type === "click") {
          line = "点击" + (step.text ? ' "' + esc(step.text) + '"' : "");
        } else if (step.type === "input") {
          line = "�? + esc(label) + "输入: " + esc(step.value || "");
        } else if (step.type === "select") {
          line = "选择" + esc(label) + ": " + esc(step.value || "");
        } else if (step.type === "toggle") {
          line = esc(step.value || "") + esc(label);
        }
        var rel = step.timestamp ? formatRelative(step.timestamp) : "";
        var timeHtml = rel ? ' <span class="step-time-relative" style="color:#94a3b8;font-size:12px;margin-left:6px;" title="' + esc(formatTimeFull(new Date(step.timestamp))) + '">(' + esc(rel) + ')</span>' : "";
        h += '<p>' + num + line + timeHtml + '</p>';
      }
    }

    // 3. 接口日志
    h += '<p><strong>�? 接口日志</strong></p>';
    var visibleLogs = state.logs.filter(function(l) { return !l.hidden; });
    if (visibleLogs.length === 0) {
      h += '<p style="color:#999;">无接口日�?/p>';
    } else {
      for (var j = 0; j < visibleLogs.length; j++) {
        var log = visibleLogs[j];
        var req = log.request || {};
        var resp = log.response || {};
        var method = req.method || "";
        var url = req.url || (resp.url || "");
        var sc = (resp.status || 0) < 400 ? "#28a745" : "#dc3545";
        h += '<div style="border:1px solid #ddd;border-radius:4px;margin-bottom:10px;padding:8px;background:#fafafa;">';
        h += '<p style="margin:0 0 5px;font-weight:bold;word-break:break-all;">' +
             '<span class="method-chip ' + methodClass(method) + '" style="display:inline-block;font-size:10px;font-weight:700;padding:2px 7px;border-radius:4px;margin-right:6px;">' + esc(method) + '</span>' +
             esc(url) +
             (resp.status ? ' <span style="color:' + sc + ';font-weight:bold;margin-left:6px;">' + resp.status + (resp.statusText ? " " + esc(resp.statusText) : "") + '</span>' : "") +
             '</p>';
        if (req.curl) {
          h += '<p style="margin:5px 0 2px;color:#666;font-weight:bold;">cURL:</p>';
          h += '<pre class="curl-block">' + esc(req.curl) + '</pre>';
        }
        if (resp.body && String(resp.body).trim()) {
          h += '<p style="margin:5px 0 2px;color:#666;font-weight:bold;">响应结果 (<span style="color:' + sc + ';font-weight:bold;">' + resp.status + (resp.statusText ? " " + esc(resp.statusText) : "") + '</span>):</p>';
          h += '<pre class="resp-block" style="border-left-color:' + sc + ';">' + esc(resp.body) + '</pre>';
        } else {
          h += '<p style="color:#e74c3c;">(响应体为�?- 可能是该请求无返回内容或数据已被浏览器释�?</p>';
        }
        h += '</div>';
      }
    }

    // 4. 截图
    h += '<p><strong>�? 截图</strong></p>';
    if (state.shots.length === 0) {
      h += '<p style="color:#999;">无截�?/p>';
    } else {
      for (var k = 0; k < state.shots.length; k++) {
        h += '<img src="' + state.shots[k].url + '" alt="截图' + (k + 1) + '" style="max-width:100%;margin:5px 0;border:1px solid #eee;border-radius:4px;" />';
      }
    }

    return h;
  }

  function saveAndClose() {
    saveReport();
    toast("已保�?正在关闭...");
    setTimeout(function() { window.close(); }, 400);
  }

  function saveReport() {
    var draft = {
      freeText: state.freeText,
      deletedStepIds: state.deletedStepIds,
      hiddenLogIds: state.hiddenLogIds,
      deletedShotIds: state.deletedShotIds,
      editedSteps: JSON.parse(JSON.stringify(state.editedSteps)),
      editedLogs: JSON.parse(JSON.stringify(state.editedLogs)),
      editedAt: new Date().toISOString(),
      hasEdits: true
    };
    chrome.storage.local.set({ reportDraft: draft }, function() {
      if (chrome.runtime.lastError) {
        console.error("[FetchPix Editor] save failed:", chrome.runtime.lastError.message);
      } else {
        console.log("[FetchPix Editor] saved, html length =", html.length);
      }
    });
  }

  // ===== 丢弃修改 =====
  function discardChanges() {
    showConfirm("放弃所有修�?",
      "这将清空你之前在编辑器中做的所有改�?自由区内容、改名、删除等),报告将恢复到 FetchPix 自动生成的原始状态�?,
      function() {
        _skipSave = true;
        state.deletedStepIds = []; state.hiddenLogIds = []; state.deletedShotIds = []; state.editedSteps = {}; state.editedLogs = {}; state.freeText = "";
    chrome.storage.local.remove("reportDraft", function() {
          toast("已恢复到原始报告");
          setTimeout(function() { window.close(); }, 700);
        });
      }
    );
  }

  // ===== 事件绑定 =====
  function bindEvents() {
    // 工具�?    document.querySelectorAll(".tb-btn").forEach(function(btn) {
      btn.addEventListener("mousedown", function(e) { e.preventDefault(); });
      btn.addEventListener("click", onToolbarClick);
    });

    // 顶部按钮
    document.getElementById("btnSaveClose").addEventListener("click", saveAndClose);
    document.getElementById("btnClose").addEventListener("click", saveAndClose);
    document.getElementById("btnDiscard").addEventListener("click", discardChanges);

    // 选区变化时刷新工具栏
    document.addEventListener("selectionchange", refreshToolbarState);
    document.addEventListener("keyup", refreshToolbarState);
    document.addEventListener("mouseup", refreshToolbarState);

    // 键盘快捷�?    document.addEventListener("keydown", onKeyDown);

    // 大纲点击
    document.getElementById("editorOutline").addEventListener("click", onOutlineClick);

    // 关闭时保�?    window.addEventListener("beforeunload", function() {
      if (_skipSave) return;
      try { saveReport(); } catch (e) { console.warn("[FetchPix Editor] beforeunload save failed:", e); }
    });
  }

  // ===== 启动 =====
  function init() {
    loadData(function() {
      render();
      bindEvents();
      refreshToolbarState();
      updateStatus("就绪 · 关闭时自动保�?);
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();