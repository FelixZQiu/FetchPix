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
  chrome.storage.local.get(["isRecording", "steps", "logs", "screenshots", "filterConfig"], function(result) {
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

  function refreshPreview() {
    chrome.storage.local.get(["steps", "logs", "screenshots"], function(data) {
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

    var h = "";

    // ----- 一. 操作步骤 -----
    h += "<p><strong>一. 操作步骤</strong></p>";
    if (steps.length === 0) {
      h += '<p style="color:#999;">无记录步骤</p>';
    } else {
      for (var i = 0; i < steps.length; i++) {
        var step = steps[i];
        if (step.type === "click") {
          var skipLabel = ["DIV","SPAN","SECTION","HEADER","FOOTER","NAV","MAIN","ASIDE","ARTICLE","P","FIGURE","FIGCAPTION","DL","DT","DD","OL","UL","LI"];
          var label = step.tagNameCn || step.tagName;
          var desc = step.text ? esc(step.text) : "";
          var prefix = skipLabel.indexOf(step.tagName) !== -1 ? "点击" : "点击" + label;
          h += "<p>" + (i + 1) + ". " + prefix + (desc ? "\"" + desc + "\"" : "") + "</p>";
        } else if (step.type === "input") {
          var inputLabel = step.tagNameCn || step.tagName;
          h += "<p>" + (i + 1) + ". 在" + inputLabel + "输入: " + esc(String(step.value)) + "</p>";
        } else if (step.type === "select") {
          var selectLabel = step.tagNameCn || "下拉框";
          h += "<p>" + (i + 1) + ". 选择" + selectLabel + ": " + esc(String(step.value)) + "</p>";
        } else if (step.type === "toggle") {
          var toggleLabel = step.tagNameCn || "复选框";
          h += "<p>" + (i + 1) + ". " + esc(String(step.value)) + toggleLabel + "</p>";
        }
      }
    }

    // ----- 二. 接口日志（cURL + 响应体 配对）-----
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
      for (var oi = 0; oi < order.length; oi++) {
        var reqId = order[oi];
        var req = requestMap[reqId];
        var resp = responseMap[reqId];

        h += '<div style="border:1px solid #ddd; border-radius:4px; margin-bottom:10px; padding:8px; background:#fafafa;">';

        var method = req ? req.method : "";
        var url = req ? req.url : (resp ? resp.url : "");
        h += "<p style='margin:0 0 5px; font-weight:bold; word-break:break-all;'>" +
            (oi + 1) + ". " + method + " " + esc(url) + "</p>";

        // cURL 块
        if (req && req.curl) {
          h += "<p style='margin:5px 0 2px; color:#666; font-weight:bold;'>cURL:</p>";
          h += "<pre class='curl-block'>" + esc(req.curl) + "</pre>";
        }

        // 响应块
        if (resp) {
          var sc = resp.status < 400 ? "#28a745" : "#dc3545";
          var st = resp.statusText ? " " + resp.statusText : "";
          h += "<p style='margin:5px 0 2px; color:#666; font-weight:bold;'>响应结果 (" +
              "<span style='color:" + sc + "; font-weight:bold;'>" + resp.status + st + "</span>):</p>";

          if (resp.body && String(resp.body).trim()) {
            h += "<pre class='resp-block' style='border-left-color:" + sc + ";'>" + esc(resp.body) + "</pre>";
          } else {
            h += "<p style='color:#e74c3c;'>(响应体为空 — 可能该请求无返回内容或数据已被浏览器释放)</p>";
          }
        } else {
          h += "<p style='color:#999;'>(暂无响应数据)</p>";
        }

        h += "</div>";
      }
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
});
