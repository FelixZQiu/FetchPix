// editor.js - FetchPix
(function() {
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

  // ===== Tools =====
  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }
  function escAttr(s) {
    if (!s) return "";
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/\n/g, "&#10;")
      .replace(/\r/g, "&#13;");
  }
  function truncate(s, n) {
    if (!s) return "";
    s = String(s);
    return s.length > n ? s.substring(0, n) + "..." : s;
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
  function formatTimeFull(d) {
    var pad = function(n) { return n < 10 ? "0" + n : "" + n; };
    return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + " " + pad(d.getHours()) + ":" + pad(d.getMinutes()) + ":" + pad(d.getSeconds());
  }
  function formatRelative(iso) {
    if (!iso) return "";
    var diff = Math.floor((Date.now() - new Date(iso).getTime()) / 1000);
    if (diff < 0) diff = 0;
    if (diff < 5) return "刚刚";
    if (diff < 60) return diff + " 秒前";
    if (diff < 3600) return Math.floor(diff / 60) + " 分钟前";
    if (diff < 86400) return Math.floor(diff / 3600) + " 小时前";
    return Math.floor(diff / 86400) + " 天前";
  }

  // ===== Load data =====
  function loadData(cb) {
    chrome.storage.local.get(["steps", "logs", "screenshots", "reportDraft"], function(data) {
      if (chrome.runtime.lastError) {
        console.error("[FetchPix Editor] storage 加载失败:", chrome.runtime.lastError.message);
        // 即使失败也继续，显示空内容
      }
      var draft = data.reportDraft || {};
      state.freeText = (draft.freeText != null) ? draft.freeText : "";
      state.deletedStepIds = draft.deletedStepIds || [];
      state.hiddenLogIds = draft.hiddenLogIds || [];
      state.deletedShotIds = draft.deletedShotIds || [];
      state.editedSteps = draft.editedSteps || {};
      state.editedLogs = draft.editedLogs || {};
      var rawSteps = (data.steps || []).map(function(s, i) {
        var localId = s._localId || ("s" + i);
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
        return Object.assign({}, s, { _localId: s._localId || ("p" + i) });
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
        if (!requestMap[l.requestId]) { requestMap[l.requestId] = l; order.push(l.requestId); }
      } else if (l.type === "response") {
        responseMap[l.requestId] = l;
        if (!requestMap[l.requestId] && order.indexOf(l.requestId) === -1) order.push(l.requestId);
      }
    }
    return order.map(function(rid) {
      return { id: rid, request: requestMap[rid] || null, response: responseMap[rid] || null, hidden: false, collapsed: true };
    }).filter(function(e) { return e.request || e.response; });
  }

  // ===== Render =====
  function render() {
    syncFreeTextFromDOM();
    var doc = document.getElementById("editorDoc");
    var html = "";

    // 自由文本
    html += '<div class="free-text-section">';
    html += '  <h2>FetchPix 报告编辑器</h2>';
    html += '  <p class="free-text-hint">在这里自由编写概述、根因、复现说明等;关闭后会自动保存到报告。</p>';
    html += '  <div class="free-text-content" id="freeTextContent" contenteditable="true" data-placeholder="点击这里开始输入...">' + (state.freeText || "") + "</div>";
    html += "</div>";

    // 步骤
    html += '<h2 class="section-title">📋 操作步骤 <span class="section-count">' + state.steps.length + " 步骤</span></h2>";
    if (state.steps.length === 0) {
      html += '<p style="color:#94a3b8;font-style:italic;padding:8px 0;">暂无操作步骤</p>';
    } else {
      for (var i = 0; i < state.steps.length; i++) html += renderStepCard(state.steps[i], i);
    }

    // 接口
    var visibleCount = state.logs.filter(function(l) { return !l.hidden; }).length;
    html += '<h2 class="section-title">🌐 接口日志 <span class="section-count">' + visibleCount + " / " + state.logs.length + " 接口</span></h2>";
    if (state.logs.length === 0) {
      html += '<p style="color:#94a3b8;font-style:italic;padding:8px 0;">暂无接口日志</p>';
    } else {
      for (var j = 0; j < state.logs.length; j++) html += renderLogCard(state.logs[j], j + 1);
    }

    // 截图
    html += '<h2 class="section-title">📷 截图 <span class="section-count">' + state.shots.length + ' 截图</span></h2>';
    if (state.shots.length === 0) {
      html += '<p style="color:#94a3b8;font-style:italic;padding:8px 0;">暂无截图</p>';
    } else {
      html += '<div class="shot-gallery">';
      for (var k = 0; k < state.shots.length; k++) html += renderShotCard(state.shots[k], k + 1);
      html += "</div>";
    }

    doc.innerHTML = html;
    bindFreeTextEvents();
    bindInlineEditEvents();
    updateMeta();
    renderOutline();
    updateSubtitle();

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
      mainLine = typeLabel + ' <span class="step-text editable-label" data-step-id="' + esc(step._localId) + '" data-field="tagNameCn" contenteditable="true">' + esc(label) + "</span>";
      if (step.text) mainLine += ' <span class="step-value">"' + esc(step.text) + '"</span>';
    } else if (step.type === "input") {
      mainLine = '<span class="step-text editable-label" data-step-id="' + esc(step._localId) + '" data-field="tagNameCn" contenteditable="true">' + esc(label) + "</span> \u8F93\u5165: <span class=\"step-value\">" + esc(step.value || "") + "</span>";
    } else if (step.type === "select") {
      mainLine = '\u9009\u62E9 <span class="step-text editable-label" data-step-id="' + esc(step._localId) + '" data-field="tagNameCn" contenteditable="true">' + esc(label) + "</span>: <span class=\"step-value\">" + esc(step.value || "") + "</span>";
    } else if (step.type === "toggle") {
      mainLine = '<span class="step-text editable-label" data-step-id="' + esc(step._localId) + '" data-field="tagNameCn" contenteditable="true">' + esc(label) + "</span> " + esc(step.value || "");
    }

    var metaHtml = "";
    if (step.id) metaHtml += '<span class="meta-tag">#' + esc(step.id) + "</span>";
    if (step.name) metaHtml += '<span class="meta-tag">name=' + esc(step.name) + "</span>";
    if (step.xpath && step.xpath !== "N/A") metaHtml += '<span class="meta-tag" title="' + esc(step.xpath) + '">XPath</span>';
    if (step.timestamp) {
      metaHtml += '<span class="meta-tag step-time">' + esc(formatTimeFull(new Date(step.timestamp))) + "</span>";
    }

    return '<div class="step-card ' + esc(step.type || "") + '" data-step-id="' + esc(step._localId) + '">' +
      '<div class="step-num">' + (idx + 1) + "</div>" +
      "<div>" +
        '<span class="step-type">' + typeLabel + "</span>" + mainLine +
        '<div class="step-meta">' + metaHtml + "</div>" +
      "</div>" +
      '<div class="step-card-actions">' +
        '<button class="card-action-btn danger" data-action="delete-step" data-id="' + esc(step._localId) + '" title="\u5220\u9664">\uD83D\uDDD1</button>' +
      "</div>" +
    "</div>";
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

    return '<div class="' + cls.join(" ") + '" data-log-id="' + esc(log.id) + '">' +
      '<div class="log-card-header" data-action="toggle-log" data-id="' + esc(log.id) + '">' +
        '<div class="log-card-index">' + idx + "</div>" +
        '<span class="method-chip ' + methodClass(method) + '">' + esc(method) + "</span>" +
        '<span class="log-card-url">' + esc(url) + "</span>" +
        (status ? '<span class="status-badge ' + statusClass(status) + '">' + status + " " + esc(resp.statusText || "") + "</span>" : "") +
        (req.timestamp ? '<span class="log-card-time">' + esc(formatTimeFull(new Date(req.timestamp))) + "</span>" : "") +
        '<div class="log-card-actions">' +
          '<button class="card-action-btn danger" data-action="delete-log" data-id="' + esc(log.id) + '" title="删除">🗑</button>' +
        "</div>" +
        '<span class="log-card-toggle">▼</span>' +
      "</div>" +
      '<div class="log-card-body">' +
        (curl ? '<div class="log-block-row"><span class="log-block-label">cURL</span><button class="log-copy-btn" data-curl="' + escAttr(curl) + '" data-response="' + escAttr(body) + '">复制</button></div><pre>' + esc(curl) + "</pre>" : "") +
        (body ? '<div class="log-block-label">R</div><pre>' + esc(body) + "</pre>" : "") +
      "</div>" +
    "</div>";
  }

  function renderShotCard(shot, idx) {
    return '<div class="shot-card" data-shot-id="' + esc(shot._localId) + '">' +
      '<img src="' + esc(shot.url) + '" alt="截图 ' + idx + '">' +
      '<div class="shot-meta">' +
        "<span>#" + idx + "</span>" +
        '<span class="step-time" title="' + esc(formatTimeFull(new Date(shot.timestamp))) + '">🕐 ' + esc(formatRelative(shot.timestamp)) + "</span>" +
      "</div>" +
      '<button class="shot-delete" data-action="delete-shot" data-id="' + esc(shot._localId) + '" title="删除">✕</button>' +
    "</div>";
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
        return '<li data-jump-type="step" data-jump-id="' + esc(s._localId) + '">' + esc(text) + "</li>";
      }).join("");
    }

    var olLogs = document.getElementById("outlineLogs");
    if (state.logs.length === 0) {
      olLogs.innerHTML = '<li class="empty">暂无接口</li>';
    } else {
      olLogs.innerHTML = state.logs.map(function(l) {
        var m = (l.request && l.request.method) || "?";
        var u = l.request ? l.request.url : (l.response ? l.response.url : "");
        var displayText = truncate(u, 45);
        return '<li data-jump-type="log" data-jump-id="' + esc(l.id) + '" title="' + esc(u) + '"><span class="outline-method">' + esc(m) + '</span> ' + esc(displayText) + "</li>";
      }).join("");
    }

    var olShots = document.getElementById("outlineShots");
    if (state.shots.length === 0) {
      olShots.innerHTML = '<li class="empty">暂无截图</li>';
    } else {
      olShots.innerHTML = state.shots.map(function(s, i) {
        return '<li data-jump-type="shot" data-jump-id="' + esc(s._localId) + '">截图 ' + (i + 1) + "</li>";
      }).join("");
    }
  }

  function updateMeta() {
    document.getElementById("metaStepCount").textContent = "步骤 " + state.steps.length;
    document.getElementById("metaLogCount").textContent = "接口 " + state.logs.length;
    document.getElementById("metaShotCount").textContent = "截图 " + state.shots.length;
  }

  function updateSubtitle() {
    document.getElementById("editorSubtitle").textContent =
      state.steps.length + " 步骤 · " + state.logs.length + " 接口 · " + state.shots.length + " 截图";
  }

  function syncFreeTextFromDOM() {
    var el = document.getElementById("freeTextContent");
    if (el) state.freeText = el.innerHTML;
  }

  // ===== One-time event delegation =====
  function setupEventDelegation() {
    var doc = document.getElementById("editorDoc");
    doc.addEventListener("click", function(e) {
      var target = e.target.closest("[data-action]");
      if (!target) return;
      e.stopPropagation();
      var action = target.getAttribute("data-action");
      var id = target.getAttribute("data-id");
      handleCardAction(action, id);
    });

    // 复制按钮
    doc.addEventListener("click", handleCopyClick);

    document.getElementById("editorOutline").addEventListener("click", function(e) {
      var li = e.target.closest("li[data-jump-type]");
      if (!li) return;
      var type = li.getAttribute("data-jump-type");
      var id = li.getAttribute("data-jump-id");
      var target = document.querySelector('[data-' + type + '-id="' + id + '"]');
      if (target) {
        target.scrollIntoView({ behavior: "smooth", block: "center" });
        var orig = target.style.background;
        target.style.transition = "background 0.3s";
        target.style.background = "rgba(6, 182, 212, 0.1)";
        setTimeout(function() { target.style.background = orig; }, 1000);
      }
    });
  }

  // 绑定内联编辑事件（在 render 后调用）
  function bindInlineEditEvents() {
    var els = document.querySelectorAll(".editable-label");
    els.forEach(function(el) {
      if (el._bound) return;
      el._bound = true;

      // 使用 MutationObserver 监听 DOM 变化
      var observer = new MutationObserver(function() {
        var stepId = el.getAttribute("data-step-id");
        var field = el.getAttribute("data-field");
        var newValue = el.textContent.trim();
        if (stepId && field) {
          if (!state.editedSteps[stepId]) state.editedSteps[stepId] = {};
          state.editedSteps[stepId][field] = newValue;
          var step = state.steps.find(function(s) { return s._localId === stepId; });
          if (step) step[field] = newValue;
        }
      });

      observer.observe(el, { characterData: true, childList: true, subtree: true });

      el.addEventListener("keydown", function(e) {
        if (e.key === "Enter") {
          e.preventDefault();
          el.blur();
        }
      });
    });
  }

  function bindFreeTextEvents() {
    var ft = document.getElementById("freeTextContent");
    if (ft && !ft._bound) {
      ft._bound = true;
      ft.addEventListener("input", function() {
        state.freeText = ft.innerHTML;
        updateStatus("编辑中...");
      });
    }
  }

  function handleCardAction(action, id) {
    if (action === "delete-step") {
      state.deletedStepIds.push(id);
      state.steps = state.steps.filter(function(s) { return s._localId !== id; });
      render();
      toast("已删除步骤");
    } else if (action === "edit-step") {
      openStepEditor(id);
    } else if (action === "delete-log") {
      state.hiddenLogIds.push(id);
      state.logs = state.logs.filter(function(l) { return l.id !== id; });
      render();
      toast("已删除接口");
    } else if (action === "toggle-log") {
      var tEl = document.querySelector('[data-log-id="' + id + '"]');
      if (tEl) tEl.classList.toggle("collapsed");
      var tIdx = state.logs.findIndex(function(l) { return l.id === id; });
      if (tIdx >= 0) state.logs[tIdx].collapsed = !state.logs[tIdx].collapsed;
    } else if (action === "delete-shot") {
      state.deletedShotIds.push(id);
      state.shots = state.shots.filter(function(s) { return s._localId !== id; });
      render();
      toast("已删除截图");
    }
  }

  // 复制按钮点击处理
  function handleCopyClick(e) {
    var btn = e.target.closest(".log-copy-btn");
    if (!btn) return;
    e.stopPropagation();
    var curl = btn.getAttribute("data-curl") || "";
    var response = btn.getAttribute("data-response") || "";
    var text = "# cURL\n" + curl + "\n\n# Response\n" + response;
    navigator.clipboard.writeText(text).then(function() {
      btn.textContent = "已复制";
      setTimeout(function() { btn.textContent = "复制"; }, 1500);
    }).catch(function() {
      btn.textContent = "失败";
      setTimeout(function() { btn.textContent = "复制"; }, 1500);
    });
  }

  function openStepEditor(localId) {
    var step = state.steps.find(function(s) { return s._localId === localId; });
    if (!step) return;
    var idx = state.steps.indexOf(step) + 1;
    var value = step.type === "click" ? (step.text || "") : (step.value || "");

    showFormModal("编辑步骤 #" + idx,
      '<div class="form-row"><label>类型</label>' +
      '<select id="frmType">' +
        '<option value="click"' + (step.type === "click" ? " selected" : "") + '>点击</option>' +
        '<option value="input"' + (step.type === "input" ? " selected" : "") + '>输入</option>' +
        '<option value="select"' + (step.type === "select" ? " selected" : "") + '>选择</option>' +
        '<option value="toggle"' + (step.type === "toggle" ? " selected" : "") + '>切换</option>' +
      '</select></div>' +
      '<div class="form-row"><label>元素标签</label>' +
      '<input type="text" id="frmLabel" value="' + esc(step.tagNameCn || step.tagName || "") + '"></div>' +
      '<div class="form-row"><label>值 / 文本</label>' +
      '<input type="text" id="frmValue" value="' + esc(value) + '"></div>',
      function() {
        var newType = document.getElementById("frmType").value;
        var newLabel = document.getElementById("frmLabel").value.trim();
        var newVal = document.getElementById("frmValue").value;
        state.editedSteps[localId] = {
          type: newType,
          tagNameCn: newLabel,
          text: (newType === "click") ? newVal : null,
          value: (newType !== "click") ? newVal : null
        };
        render();
        toast("已保存");
      }
    );
  }

  function openLogEditor(id) {
    var log = state.logs.find(function(l) { return l.id === id; });
    if (!log) return;
    var req = log.request || {};
    var resp = log.response || {};
    showFormModal("编辑接口",
      '<div class="form-row"><label>URL</label>' +
      '<input type="text" id="frmUrl" value="' + esc(req.url || resp.url || "") + '"></div>' +
      '<div class="form-row"><label>状态码</label>' +
      '<input type="number" id="frmStatus" value="' + esc(resp.status || "") + '"></div>' +
      '<div class="form-row"><label>cURL</label>' +
      '<textarea id="frmCurl" rows="6">' + esc(req.curl || "") + '</textarea></div>' +
      '<div class="form-row"><label>响应体</label>' +
      '<textarea id="frmBody" rows="8">' + esc(resp.body || "") + '</textarea></div>',
      function() {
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
        toast("已保存");
      }
    );
  }

  function showFormModal(title, bodyHtml, onConfirm) {
    var mask = document.getElementById("modalMask");
    document.getElementById("modalTitle").textContent = title;
    document.getElementById("modalMessage").innerHTML = bodyHtml;
    document.getElementById("modalConfirm").textContent = "保存";
    document.getElementById("modalConfirm").className = "btn btn-primary";
    document.getElementById("modalConfirm").onclick = function() {
      hideModal();
      if (onConfirm) onConfirm();
    };
    document.getElementById("modalCancel").onclick = hideModal;
    mask.hidden = false;
    setTimeout(function() {
      var first = mask.querySelector("input,select,textarea");
      if (first) first.focus();
    }, 50);
  }

  function showConfirm(title, message, onConfirm) {
    var mask = document.getElementById("modalMask");
    document.getElementById("modalTitle").textContent = title;
    document.getElementById("modalMessage").textContent = message;
    document.getElementById("modalConfirm").textContent = "确认操作";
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

  function toast(msg) {
    var t = document.createElement("div");
    t.className = "toast";
    t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(function() { if (t.parentNode) t.parentNode.removeChild(t); }, 2000);
  }

  function updateStatus(msg) {
    document.getElementById("statusLeft").textContent = msg;
  }

  // ===== Toolbar =====
  function onToolbarClick(e) {
    var btn = e.currentTarget;
    var cmd = btn.getAttribute("data-cmd");
    var arg = btn.getAttribute("data-arg");
    try {
      if (cmd === "createLink") {
        var url = window.prompt("请输入链接 URL:", "https://");
        if (url) document.execCommand(cmd, false, url);
      } else if (cmd === "formatBlock") {
        document.execCommand(cmd, false, arg);
      } else {
        document.execCommand(cmd, false, null);
      }
    } catch (err) {
      console.warn("[FetchPix Editor] toolbar cmd failed: " + err.message);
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

  function onKeyDown(e) {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
      var k = e.key.toLowerCase();
      if (k === "b") { e.preventDefault(); document.execCommand("bold"); }
      else if (k === "i") { e.preventDefault(); document.execCommand("italic"); }
      else if (k === "u") { e.preventDefault(); document.execCommand("underline"); }
      else if (k === "s") { e.preventDefault(); saveAndClose(); }
    }
  }

  // ===== Save / Discard =====
  function saveAndClose() {
    // 触发所有内联编辑的 blur，确保数据保存
    document.querySelectorAll(".editable-label").forEach(function(el) {
      el.blur();
    });

    saveReport();
    toast("已保存,正在关闭...");
    setTimeout(function() {
      chrome.runtime.sendMessage({ action: "openPopup" }).catch(function() {});
      window.close();
    }, 400);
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
        console.error("[FetchPix Editor] save failed: " + chrome.runtime.lastError.message);
      }
    });
  }

  function discardChanges() {
    showConfirm("放弃所有修改?", "这将清空你之前在编辑器中做的所有改动,报告将恢复到自动生成的原始状态.", function() {
      _skipSave = true;
      state.deletedStepIds = []; state.hiddenLogIds = []; state.deletedShotIds = [];
      state.editedSteps = {}; state.editedLogs = {}; state.freeText = "";
      chrome.storage.local.remove("reportDraft", function() {
        toast("已恢复到原始报告");
        setTimeout(function() {
          chrome.runtime.sendMessage({ action: "openPopup" }).catch(function() {});
          window.close();
        }, 700);
      });
    });
  }

  // ===== Events =====
  function bindEvents() {
    document.querySelectorAll(".tb-btn").forEach(function(btn) {
      btn.addEventListener("mousedown", function(e) { e.preventDefault(); });
      btn.addEventListener("click", onToolbarClick);
    });

    document.getElementById("btnSaveClose").addEventListener("click", saveAndClose);
    document.getElementById("btnClose").addEventListener("click", saveAndClose);
    document.getElementById("btnDiscard").addEventListener("click", discardChanges);

    document.addEventListener("selectionchange", refreshToolbarState);
    document.addEventListener("keyup", refreshToolbarState);
    document.addEventListener("mouseup", refreshToolbarState);
    document.addEventListener("keydown", onKeyDown);

    window.addEventListener("beforeunload", function() {
      if (_skipSave) return;
      try { saveReport(); } catch (e) { console.warn("[FetchPix Editor] beforeunload save failed: " + e); }
    });

    // 大纲控制（统一按钮）
    var outline = document.getElementById("editorOutline");
    var toggleBtn = document.getElementById("outlineToggleBtn");
    var resizeHandle = document.getElementById("outlineResizeHandle");
    var isOutlineVisible = true;

    function updateOutlineButton() {
      if (isOutlineVisible) {
        toggleBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="15 18 9 12 15 6"/></svg>';
        toggleBtn.title = "隐藏大纲";
      } else {
        toggleBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="9 18 15 12 9 6"/></svg>';
        toggleBtn.title = "显示大纲";
      }
    }

    toggleBtn.addEventListener("click", function() {
      isOutlineVisible = !isOutlineVisible;
      outline.classList.toggle("hidden", !isOutlineVisible);
      updateOutlineButton();
    });

    // 拖拽调整宽度
    var isDragging = false;
    var startX = 0;
    var startWidth = 0;

    resizeHandle.addEventListener("mousedown", function(e) {
      isDragging = true;
      startX = e.clientX;
      startWidth = outline.offsetWidth;
      resizeHandle.classList.add("dragging");
      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";
    });

    document.addEventListener("mousemove", function(e) {
      if (!isDragging) return;
      var delta = e.clientX - startX;
      var newWidth = Math.min(Math.max(startWidth + delta, 150), 350);
      outline.style.width = newWidth + "px";
    });

    document.addEventListener("mouseup", function() {
      if (isDragging) {
        isDragging = false;
        resizeHandle.classList.remove("dragging");
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
      }
    });
  }

  // ===== Init =====
  function init() {
    setupEventDelegation();
    loadData(function() {
      render();
      bindEvents();
      refreshToolbarState();
      updateStatus("就绪 · 关闭时自动保存");
      // 隐藏加载状态
      var loadingState = document.getElementById("loadingState");
      if (loadingState) loadingState.style.display = "none";
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
