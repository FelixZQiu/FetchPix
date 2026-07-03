// popup.js - FetchPix

document.addEventListener("DOMContentLoaded", function() {
  var toggleBtn = document.getElementById("toggleRecord");
  var captureBtn = document.getElementById("captureScreenshot");
  var generateBtn = document.getElementById("generateReport");
  var copyBtn = document.getElementById("copyReport");
  var clearBtn = document.getElementById("clearData");
  var statusDiv = document.getElementById("status");
  var statusSection = document.getElementById("statusSection");
  var previewDiv = document.getElementById("reportPreview");

  var tabBtns = document.querySelectorAll(".tab-btn");
  var tabContents = document.querySelectorAll(".tab-content");
  var configBadge = document.getElementById("configBadge");
  var checkboxes = document.querySelectorAll(".checkbox-input");

  var isRecording = false;

  // ===== 初始化 =====
  // 事件委托：处理接口卡片的展开/收起和复制按钮
  previewDiv.addEventListener("click", function(e) {
    // 处理复制按钮
    var copyBtn = e.target.closest(".api-copy-btn");
    if (copyBtn) {
      e.stopPropagation();
      var curl = copyBtn.getAttribute("data-curl") || "";
      var response = copyBtn.getAttribute("data-response") || "";
      var textToCopy = "# cURL\n" + curl + "\n\n# Response\n" + response;

      navigator.clipboard.writeText(textToCopy).then(function() {
        copyBtn.textContent = "已复制";
        copyBtn.classList.add("copied");
        setTimeout(function() {
          copyBtn.textContent = "复制";
          copyBtn.classList.remove("copied");
        }, 1500);
      }).catch(function() {
        copyBtn.textContent = "失败";
        setTimeout(function() {
          copyBtn.textContent = "复制";
        }, 1500);
      });
      return;
    }

    // 处理展开/收起
    var header = e.target.closest(".api-card-header");
    if (!header) return;
    var card = header.closest(".api-card");
    if (!card) return;
    var body = card.querySelector(".api-card-body");
    if (!body) return;

    var isHidden = body.style.display === "none" || !body.style.display;
    body.style.display = isHidden ? "block" : "none";

    var toggle = header.querySelector(".api-toggle");
    if (toggle) toggle.textContent = isHidden ? "▲" : "▼";
  });

  chrome.storage.local.get(["isRecording", "steps", "logs", "screenshots", "filterConfig", "reportDraft"], function(result) {
    isRecording = !!result.isRecording;

    console.log("[FetchPix Popup] 初始化, isRecording =", isRecording,
      ", steps =", (result.steps || []).length,
      ", logs =", (result.logs || []).length,
      ", screenshots =", (result.screenshots || []).length);

    // 加载过滤配置
    var defaultConfig = {
      filterStatic: false,
      filterTracking: false,
      filterOptions: false,
      filterHMR: false
    };
    var savedConfig = result.filterConfig || defaultConfig;
    
    // 恢复复选框状态
    checkboxes.forEach(function(checkbox) {
      var filterKey = checkbox.getAttribute("data-filter");
      switch (filterKey) {
        case "static": checkbox.checked = savedConfig.filterStatic; break;
        case "tracking": checkbox.checked = savedConfig.filterTracking; break;
        case "options": checkbox.checked = savedConfig.filterOptions; break;
        case "hmr": checkbox.checked = savedConfig.filterHMR; break;
      }
    });
    updateConfigBadge();

    if ((result.steps && result.steps.length > 0) ||
        (result.logs && result.logs.length > 0) ||
        (result.screenshots && result.screenshots.length > 0)) {
      previewDiv.innerHTML = formatReport(result);
    }

    updateUI();
  });

  // ===== 监听 reportDraft 变化（来自编辑器的保存） =====
  var _selfRefreshing = false;
  chrome.storage.onChanged.addListener(function(changes, areaName) {
    if (areaName === "local" && changes.reportDraft && !_selfRefreshing) {
      _selfRefreshing = true;
      chrome.storage.local.get(["steps", "logs", "screenshots", "reportDraft"], function(data) {
        previewDiv.innerHTML = formatReport(data);
        _selfRefreshing = false;
      });
    }
  });

  // ===== 监听消息 =====
  chrome.runtime.onMessage.addListener(function(message, sender, sendResponse) {
    if (message.action === "stopRecordingFromPage") {
      isRecording = false;
      chrome.storage.local.set({ isRecording: false });
      var tabId = sender.tab ? sender.tab.id : null;
      if (tabId) {
        chrome.tabs.sendMessage(tabId, { action: "stopRecording" }).catch(function() {});
        chrome.runtime.sendMessage({ action: "stopLogCapture", tabId: tabId }).catch(function() {});
      }
      updateUI();
    } else if (message.action === "debuggerError") {
      // 显示 debugger attach 失败的错误
      console.error("[FetchPix] Debugger 错误:", message.error);
      statusDiv.innerText = "Debugger错误";
      statusSection.classList.add("recording");
      setTimeout(updateUI, 3000);
    } else if (message.action === "reportDraftUpdated") {
      // 编辑器保存后刷新预览
      refreshPreview();
    }
    sendResponse({ ok: true });
  });

  // ===== 开始/停止录制 =====
  toggleBtn.addEventListener("click", function() {
    // 先切换本地变量和 storage
    isRecording = !isRecording;
    chrome.storage.local.set({ isRecording: isRecording });

    console.log("[FetchPix Popup] 切换录制 ->", isRecording ? "录制中" : "已停止");

    // 异步通知其他组件（不 await，不阻塞）
    chrome.tabs.query({ active: true, currentWindow: true }).then(function(tabs) {
      var tab = tabs[0];
      if (!tab) return;

      // 通知 content script（不等待结果，避免报错阻断）
      chrome.tabs.sendMessage(tab.id, { action: isRecording ? "startRecording" : "stopRecording" })
        .catch(function(err) { console.warn("[FetchPix] 通知 content script 失败(忽略):", err && err.message); });

      // 通知 background debugger（不等待结果）
      chrome.runtime.sendMessage({
        action: isRecording ? "startLogCapture" : "stopLogCapture",
        tabId: tab.id
      }).catch(function(err) { console.warn("[FetchPix] 通知 debugger 失败(忽略):", err && err.message); });
    }).catch(function(err) { console.warn("[FetchPix] query tabs 失败:", err); });

    updateUI();
  });

  // ===== 截图 =====
  captureBtn.addEventListener("click", function() {
    statusDiv.innerText = "正在截图...";
    chrome.runtime.sendMessage({ action: "captureTab" }, function(response) {
      if (response && response.success) {
        statusDiv.innerText = "截图已保存";
        refreshPreview();
      } else {
        statusDiv.innerText = "截图失败: " + (response && response.error ? response.error : "未知错误");
      }
      setTimeout(updateUI, 2000);
    });
  });

  // ===== 更新预览 =====
  generateBtn.addEventListener("click", function() {
    refreshPreview();
    statusDiv.innerText = "预览已更新";
    setTimeout(updateUI, 2000);
  });

  // ===== 编辑报告 =====
  var editBtn = document.getElementById("editReport");
  if (editBtn) {
    editBtn.addEventListener("click", function() {
      // 在新标签页打开编辑器
      chrome.tabs.create({ url: chrome.runtime.getURL("editor.html") });
    });
  }

  function refreshPreview() {
    chrome.storage.local.get(["steps", "logs", "screenshots", "reportDraft"], function(data) {
      previewDiv.innerHTML = formatReport(data);
    });
  }

  // ===== 复制报告 =====
  copyBtn.addEventListener("click", function() {
    var htmlContent = previewDiv.innerHTML;
    var textContent = previewDiv.innerText;

    if (!htmlContent || textContent === "等待生成...") {
      statusDiv.innerText = "请先生成预览";
      setTimeout(updateUI, 2000);
      return;
    }

    var blob = new Blob([htmlContent], { type: "text/html" });
    var textBlob = new Blob([textContent], { type: "text/plain" });

    navigator.clipboard.write([new ClipboardItem({ "text/html": blob, "text/plain": textBlob })])
      .then(function() { statusDiv.innerText = "报告已复制！"; setTimeout(updateUI, 2000); })
      .catch(function(err) { statusDiv.innerText = "复制失败，请重试"; setTimeout(updateUI, 2000); });
  });

  // ===== 清除数据 =====
  clearBtn.addEventListener("click", function() {
    chrome.storage.local.set({ steps: [], logs: [], screenshots: [] }, function() {
      previewDiv.innerText = "等待生成...";
      statusDiv.innerText = "数据已清除";
      setTimeout(updateUI, 2000);
    });
  });

  // ===== Tab 切换逻辑 =====
  tabBtns.forEach(function(btn) {
    btn.addEventListener("click", function() {
      var tabId = btn.getAttribute("data-tab");
      
      tabBtns.forEach(function(b) { b.classList.remove("active"); });
      btn.classList.add("active");
      
      tabContents.forEach(function(content) { content.classList.remove("active"); });
      document.getElementById("tab-" + tabId).classList.add("active");
    });
  });

  // ===== 保存配置 =====
  function saveFilterConfig() {
    var config = {
      filterStatic: false,
      filterTracking: false,
      filterOptions: false,
      filterHMR: false
    };
    
    checkboxes.forEach(function(checkbox) {
      var filterKey = checkbox.getAttribute("data-filter");
      switch (filterKey) {
        case "static": config.filterStatic = checkbox.checked; break;
        case "tracking": config.filterTracking = checkbox.checked; break;
        case "options": config.filterOptions = checkbox.checked; break;
        case "hmr": config.filterHMR = checkbox.checked; break;
      }
    });
    
    chrome.storage.local.set({ filterConfig: config }, function() {
      console.log("[FetchPix] 过滤配置已保存:", config);
    });
  }

  // ===== 更新配置计数 =====
  function updateConfigBadge() {
    var checkedCount = document.querySelectorAll(".checkbox-input:checked").length;
    configBadge.textContent = checkedCount;
  }

  checkboxes.forEach(function(checkbox) {
    checkbox.addEventListener("change", function() {
      updateConfigBadge();
      saveFilterConfig();
    });
  });

  // ===== UI 状态 =====
  function updateUI() {
    if (isRecording) {
      toggleBtn.innerHTML = `
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <rect x="6" y="6" width="12" height="12" rx="1" ry="1"/>
        </svg>
        停止记录
      `;
      toggleBtn.className = "btn btn-danger";
      statusSection.classList.add("recording");
      statusDiv.innerText = "录制中";
    } else {
      toggleBtn.innerHTML = `
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <circle cx="12" cy="12" r="10"/>
          <circle cx="12" cy="12" r="4" fill="currentColor"/>
        </svg>
        开始记录
      `;
      toggleBtn.className = "btn btn-primary";
      statusSection.classList.remove("recording");
      statusDiv.innerText = "就绪";
    }
  }

  // ===== 格式化报告 =====
  function formatReport(data) {
    var steps = data.steps || [];
    var logs = data.logs || [];
    var screenshots = data.screenshots || [];
    var draft = data.reportDraft || {};
    var editedSteps = draft.editedSteps || {};
    var editedLogs = draft.editedLogs || {};

    // 为步骤生成 localId 并应用编辑
    var processedSteps = steps.map(function(s, i) {
      var localId = s._localId || ("s" + i);
      var edited = editedSteps[localId];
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

    // 为截图生成 localId
    var processedShots = screenshots.map(function(s, i) {
      return Object.assign({}, s, { _localId: s._localId || ("p" + i) });
    });

    // 应用编辑器草稿的过滤
    var deletedStepIds = draft.deletedStepIds || [];
    var deletedShotIds = draft.deletedShotIds || [];
    var hiddenLogIds = draft.hiddenLogIds || [];

    steps = processedSteps.filter(function(s) { return deletedStepIds.indexOf(s._localId) === -1; });
    screenshots = processedShots.filter(function(s) { return deletedShotIds.indexOf(s._localId) === -1; });
    logs = logs.filter(function(l) { return hiddenLogIds.indexOf(l.requestId) === -1; });

    var h = "";

    // ----- 一. 操作步骤 -----
    h += '<p class="section-header"><strong>一. 操作步骤</strong></p>';
    if (steps.length === 0) {
      h += '<p style="color:#999;">无记录步骤</p>';
    } else {
      h += '<div class="preview-steps">';
      for (var i = 0; i < steps.length; i++) {
        var step = steps[i];
        var typeLabel = ({ click: "点击", input: "输入", select: "选择", toggle: "切换" })[step.type] || step.type;
        var label = step.tagNameCn || step.tagName || "元素";
        var mainLine = "";
        if (step.type === "click") {
          mainLine = typeLabel + ' <span class="step-text">' + esc(label) + "</span>";
          if (step.text) mainLine += ' <span class="step-value\">"' + esc(step.text) + '"</span>';
        } else if (step.type === "input") {
          mainLine = '<span class="step-text">' + esc(label) + "</span> 输入: <span class=\"step-value\">" + esc(String(step.value || "")) + "</span>";
        } else if (step.type === "select") {
          mainLine = '选择 <span class="step-text">' + esc(label) + "</span>: <span class=\"step-value\">" + esc(String(step.value || "")) + "</span>";
        } else if (step.type === "toggle") {
          mainLine = '<span class="step-text">' + esc(label) + "</span> " + esc(String(step.value || ""));
        }
        h += '<div class="step-card ' + esc(step.type || "") + '">' +
          '<div class="step-num">' + (i + 1) + '</div>' +
          '<div><span class="step-type">' + typeLabel + '</span>' + mainLine + '</div>' +
        '</div>';
      }
      h += '</div>';
    }

    // ----- 二. 接口日志（可展开卡片）-----
    h += "<p><strong>二. 接口日志</strong></p>";

    var filteredLogs = logs.filter(function(l) {
      return l.url && l.url.indexOf("chrome-extension") === -1 &&
             (l.type === "network" || l.type === "response");
    });

    var requestMap = {};
    var responseMap = {};
    var order = [];

    for (var fi = 0; fi < filteredLogs.length; fi++) {
      var fl = filteredLogs[fi];
      if (fl.type === "network") {
        if (!requestMap[fl.requestId]) {
          requestMap[fl.requestId] = fl;
          order.push(fl.requestId);
        }
      } else if (fl.type === "response") {
        responseMap[fl.requestId] = fl;
        if (!requestMap[fl.requestId] && order.indexOf(fl.requestId) === -1) {
          order.push(fl.requestId);
        }
      }
    }

    if (order.length === 0) {
      h += '<p style="color:#999;">无接口日志</p>';
    } else {
      h += '<div class="api-list">';
      for (var oi = 0; oi < order.length; oi++) {
        var reqId = order[oi];
        var req = requestMap[reqId];
        var resp = responseMap[reqId];

        var method = req ? req.method : "GET";
        var url = req ? req.url : (resp ? resp.url : "");
        var status = resp ? resp.status : 0;
        var statusText = resp ? (resp.statusText || "") : "";
        var timestamp = resp ? resp.timestamp : (req ? req.timestamp : "");

        // 方法颜色
        var methodColor = {
          "GET": "#10b981", "POST": "#3b82f6", "PUT": "#f59e0b",
          "DELETE": "#ef4444", "PATCH": "#8b5cf6"
        }[method] || "#64748b";

        // 状态颜色
        var statusColor = status >= 200 && status < 300 ? "#10b981" :
                         status >= 300 && status < 400 ? "#f59e0b" : "#ef4444";

        // 格式化时间
        var timeStr = "";
        if (timestamp) {
          try {
            var d = new Date(timestamp);
            timeStr = d.getFullYear() + "-" +
              String(d.getMonth() + 1).padStart(2, "0") + "-" +
              String(d.getDate()).padStart(2, "0") + " " +
              String(d.getHours()).padStart(2, "0") + ":" +
              String(d.getMinutes()).padStart(2, "0") + ":" +
              String(d.getSeconds()).padStart(2, "0");
          } catch(e) { timeStr = timestamp; }
        }

        var cardId = "api-card-" + oi;
        var curlData = req && req.curl ? req.curl : "";
        var responseData = (resp && resp.body && String(resp.body).trim()) ? resp.body : "";

        h += '<div class="api-card">';
        // 标题行：序号 + 方法标签 + URL + 展开图标
        h += '<div class="api-card-header">';
        h += '<span class="api-index">' + (oi + 1) + '</span>';
        h += '<span class="api-method" style="background:' + methodColor + ';">' + method + '</span>';
        h += '<span class="api-url">' + esc(url) + '</span>';
        h += '<span class="api-toggle">▼</span>';
        h += '</div>';
        // 副标题行：左侧状态 + 右侧时间
        h += '<div class="api-card-meta">';
        h += '<div class="api-meta-left">';
        h += '<span class="api-status" style="color:' + statusColor + ';">' + status + ' ' + esc(statusText) + '</span>';
        h += '</div>';
        h += '<div class="api-meta-right">';
        if (timeStr) h += '<span class="api-time">' + timeStr + '</span>';
        h += '</div>';
        h += '</div>';
        // 详情区域（默认隐藏）
        h += '<div class="api-card-body" id="' + cardId + '">';
        // cURL
        if (curlData) {
          h += '<div class="api-section">';
          h += '<div class="api-section-title">';
          h += '<span>cURL 命令</span>';
          h += '<button class="api-copy-btn" data-copy-type="curl" data-curl="' + escAttr(curlData) + '" data-response="' + escAttr(responseData) + '">复制</button>';
          h += '</div>';
          h += '<pre class="api-curl">' + esc(curlData) + '</pre>';
          h += '</div>';
        }
        // 响应
        h += '<div class="api-section">';
        h += '<div class="api-section-title">';
        h += '<span>响应内容</span>';
        h += '</div>';
        if (responseData) {
          h += '<pre class="api-response" style="border-left-color:' + statusColor + ';">' + esc(responseData) + '</pre>';
        } else {
          h += '<p class="api-empty">(响应体为空)</p>';
        }
        h += '</div>';
        h += '</div>'; // end api-card-body
        h += '</div>'; // end api-card
      }
      h += '</div>'; // end api-list
    }

    // ----- 三. 截图 -----
    h += "<p><strong>三. 截图</strong></p>";
    if (screenshots.length === 0) {
      h += '<p style="color:#999;">无截图</p>';
    } else {
      for (var si = 0; si < screenshots.length; si++) {
        h += "<img src='" + screenshots[si].url + "' alt='截图" + (si + 1) +
            "' style='max-width:100%; margin:5px 0; border:1px solid #eee; border-radius:4px;' />";
      }
    }

    return h;
  }

  // HTML 转义
  function esc(text) {
    if (!text) return "";
    return String(text)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  // HTML 属性转义
  function escAttr(text) {
    if (!text) return "";
    return String(text)
      .replace(/&/g, "&amp;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/\n/g, "&#10;")
      .replace(/\r/g, "&#13;");
  }
});
