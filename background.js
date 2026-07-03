// background.js - FetchPix

// ===== 暂存数据 =====
var pendingResponses = {};   // requestId -> { status, url, mimeType, headers }
var responseDataChunks = {};  // requestId -> { chunks: [], totalSize }
var attachedTabs = new Set();
var filterConfig = {
  filterStatic: false,
  filterTracking: false,
  filterOptions: false,
  filterHMR: false
};

console.log("[FetchPix] Background script 已加载");

// ===== 加载过滤配置 =====
chrome.storage.local.get(["filterConfig"], function(result) {
  if (result.filterConfig) {
    filterConfig = result.filterConfig;
    console.log("[FetchPix] 过滤配置已加载:", filterConfig);
  }
});

// ===== 监听配置变化 =====

chrome.storage.onChanged.addListener(function(changes, areaName) {
  if (areaName === "local" && changes.filterConfig) {
    filterConfig = changes.filterConfig.newValue;
    console.log("[FetchPix] 过滤配置已更新:", filterConfig);
  }
});

// ===== 消息处理 =====

chrome.runtime.onMessage.addListener(function(request, sender, sendResponse) {
  console.log("[FetchPix] 收到消息:", request.action);

  if (request.action === "captureTab") {
    chrome.tabs.captureVisibleTab(null, { format: "png" }, function(dataUrl) {
      if (chrome.runtime.lastError) {
        sendResponse({ success: false, error: chrome.runtime.lastError.message });
        return;
      }
      chrome.storage.local.get(["screenshots"], function(result) {
        var screenshots = result.screenshots || [];
        screenshots.push({
          url: dataUrl,
          timestamp: new Date().toISOString()
        });
        chrome.storage.local.set({ screenshots }, function() {
          sendResponse({ success: true });
        });
      });
    });
    return true;

  } else if (request.action === "startLogCapture") {
    var tabId = request.tabId;
    if (!attachedTabs.has(tabId)) {
      // 先立即响应成功（避免 message channel closed 错误），
      // 然后再异步执行 debugger attach
      sendResponse({ success: true });

      chrome.debugger.attach({ tabId: tabId }, "1.3", function() {
        if (chrome.runtime.lastError) {
          console.error("[FetchPix] Debugger attach 失败:", chrome.runtime.lastError.message);
          // attach 失败时通知 popup
          try { chrome.runtime.sendMessage({ action: "debuggerError", error: chrome.runtime.lastError.message }); } catch(e) {}
          return;
        }
        attachedTabs.add(tabId);
        console.log("[FetchPix] Debugger 已附加到 tab:", tabId);

        chrome.debugger.sendCommand({ tabId: tabId }, "Network.enable", null, function(result) {
          if (chrome.runtime.lastError) {
            console.error("[FetchPix] Network.enable 失败:", chrome.runtime.lastError.message);
          } else {
            console.log("[FetchPix] Network 已启用, 开始监听请求");
          }
        });
      });
    } else {
      console.log("[FetchPix] Tab 已附加:", tabId);
      sendResponse({ success: true });
    }

  } else if (request.action === "stopLogCapture") {
    var tabId = request.tabId;
    if (attachedTabs.has(tabId)) {
      chrome.debugger.detach({ tabId: tabId }, function() {
        if (chrome.runtime.lastError) {
          console.error("[FetchPix] Debugger detach 失败:", chrome.runtime.lastError.message);
        } else {
          console.log("[FetchPix] Debugger 已分离 tab:", tabId);
        }
        attachedTabs.delete(tabId);
      });
    }
  } else if (request.action === "openPopup") {
    // 打开 popup 弹窗
    chrome.action.openPopup().then(function() {
      sendResponse({ success: true });
    }).catch(function(err) {
      console.error("[FetchPix] openPopup 失败:", err);
      // fallback: 创建新标签页打开 popup
      chrome.tabs.create({ url: chrome.runtime.getURL("popup.html") }, function(tab) {
        sendResponse({ success: true, fallback: true });
      });
    });
    return true;
  }
});

// ===== Debugger 事件处理 =====

chrome.debugger.onEvent.addListener(function(source, method, params) {
  if (!source || !params || !method) return;

  // --- 1. 请求发出：记录 cURL ---
  if (method === "Network.requestWillBeSent") {
    var req = params.request;
    if (!req || !req.url) return;
    if (req.url.indexOf("chrome-extension://") === 0 || req.url.indexOf("data:") === 0) return;

    // 检查是否需要过滤这个请求
    if (shouldFilterRequest(req)) {
      // 标记这个 requestId 为已过滤
      responseDataChunks[params.requestId] = { filtered: true };
      return;
    }

    var curl = generateCurl(req);
    var log = {
      type: "network",
      requestId: params.requestId,
      method: req.method,
      url: req.url,
      curl: curl,
      timestamp: new Date().toISOString()
    };

    console.log("[FetchPix] [REQUEST]", req.method, req.url.substring(0, 80));
    saveLog(log);

    // 初始化此请求的数据收集
    responseDataChunks[params.requestId] = { chunks: [], encoded: false };
  }

  // --- 2. 收到响应头：暂存到内存 ---
  else if (method === "Network.responseReceived") {
    var resp = params.response;
    if (!resp || !resp.url) return;
    if (resp.url.indexOf("chrome-extension://") === 0 || resp.url.indexOf("data:") === 0) return;

    // 检查是否是已过滤的请求
    var chunkData = responseDataChunks[params.requestId];
    if (chunkData && chunkData.filtered) {
      return;
    }

    pendingResponses[params.requestId] = {
      status: resp.status,
      statusText: resp.statusText || "",
      url: resp.url,
      mimeType: resp.mimeType || "",
      headers: resp.headers || {}
    };
    console.log("[FetchPix] [RESP HEAD]", resp.status, resp.url.substring(0, 80));

    // 尝试立即获取 body（某些情况下此时就能拿到）
    // 这不作为主要手段，只是提前尝试
  }

  // --- 3. 收集响应数据片段（兜底方案）---
  else if (method === "Network.dataReceived") {
    var reqId = params.requestId;
    
    // 检查是否是已过滤的请求
    var chunkData = responseDataChunks[reqId];
    if (chunkData && chunkData.filtered) {
      return;
    }
    
    if (!responseDataChunks[reqId]) {
      responseDataChunks[reqId] = { chunks: [], encoded: false };
    }

    // 记录是否是 base64 编码
    if (params.base64Encoded) {
      responseDataChunks[reqId].encoded = true;
    }

    // 存储数据片段
    if (params.data && params.data.length > 0) {
      responseDataChunks[reqId].chunks.push(params.data);
    }
  }

  // --- 4. 响应体传输完毕：获取完整 body ---
  else if (method === "Network.loadingFinished") {
    var requestId = params.requestId;
    var tabId = source.tabId;

    // 检查是否是已过滤的请求
    var cd = responseDataChunks[requestId];
    if (cd && cd.filtered) {
      cleanupRequestData(requestId);
      return;
    }

    if (!attachedTabs.has(tabId)) {
      cleanupRequestData(requestId);
      return;
    }

    // 先尝试用 getResponseBody 获取完整 body
    chrome.debugger.sendCommand(
      { tabId: tabId },
      "Network.getResponseBody",
      { requestId: requestId },
      function(response) {
        var body = "";
        var headerInfo = pendingResponses[requestId] || {};

        if (chrome.runtime.lastError) {
          console.warn("[FetchPix] getResponseBody 失败:", chrome.runtime.lastError.message);
          // fallback: 使用 dataReceived 收集到的数据
          body = assembleChunks(requestId);
          console.log("[FetchPix] fallback 用 dataReceived 拼接, 长度:", body.length);
        } else if (response && response.body !== undefined && response.body !== "") {
          body = response.body;
          if (response.base64Encoded) {
            body = "[Base64 数据, 长度:" + body.length + "]";
          } else {
            try {
              var json = JSON.parse(body);
              body = JSON.stringify(json, null, 2);
            } catch (e) {
              // 非 JSON 文本
            }
          }
          console.log("[FetchPix] getResponseBody 成功, 长度:", body.length);
        } else {
          // getResponseBody 返回了空，用 dataReceived 兜底
          body = assembleChunks(requestId);
          console.log("[FetchPix] getResponseBody 为空, fallback dataReceived, 长度:", body.length);
        }

        var log = {
          type: "response",
          requestId: requestId,
          status: headerInfo.status || 0,
          statusText: headerInfo.statusText || "",
          url: headerInfo.url || "",
          mimeType: headerInfo.mimeType || "",
          body: body,
          timestamp: new Date().toISOString()
        };

        cleanupRequestData(requestId);
        console.log("[FetchPix] [RESP BODY]", log.status, "body长度=" + body.length, log.url.substring(0, 60));
        saveLog(log);
      }
    );
  }

  // ----- 5. 请求失败 -----
  else if (method === "Network.loadingFailed") {
    var requestId = params.requestId;
    
    // 检查是否是已过滤的请求
    var cd = responseDataChunks[requestId];
    if (cd && cd.filtered) {
      cleanupRequestData(requestId);
      return;
    }
    
    var headerInfo = pendingResponses[requestId];

    if (headerInfo) {
      var log = {
        type: "response",
        requestId: requestId,
        status: headerInfo.status || 0,
        statusText: headerInfo.statusText || "",
        url: headerInfo.url || "",
        mimeType: headerInfo.mimeType || "",
        body: "(请求失败: " + (params.errorText || "unknown") + ")",
        timestamp: new Date().toISOString()
      };

      cleanupRequestData(requestId);
      saveLog(log);
      console.log("[FetchPix] [FAILED]", log.status, params.errorText, log.url);
    } else {
      cleanupRequestData(requestId);
    }
  }
});

// ===== 辅助函数：清理请求数据 =====

function cleanupRequestData(requestId) {
  delete pendingResponses[requestId];
  delete responseDataChunks[requestId];
}

// ===== 辅助函数：拼接 dataReceived 收集的数据片段 =====

function assembleChunks(requestId) {
  var chunkData = responseDataChunks[requestId];
  if (!chunkData || !chunkData.chunks || chunkData.chunks.length === 0) {
    return "(响应体为空)";
  }

  if (chunkData.encoded) {
    return "[二进制数据, 共收集 " + chunkData.chunks.length + " 个片段]";
  }

  try {
    // 尝试将各段解码为文本并合并
    var combined = "";
    for (var i = 0; i < chunkData.chunks.length; i++) {
      combined += chunkData.chunks[i];
    }

    // 如果看起来像 JSON，格式化它
    try {
      var json = JSON.parse(combined);
      combined = JSON.stringify(json, null, 2);
    } catch (e) {}

    return combined;
  } catch (e) {
    return "[数据拼接失败, 共 " + chunkData.chunks.length + " 个片段]";
  }
}

// ===== 生成 cURL 命令 =====

function generateCurl(request) {
  var parts = [];
  parts.push("curl");
  parts.push("'" + request.url + "'");
  parts.push("-X " + request.method);

  // 跳过浏览器自动管理的无意义头
  if (request.headers) {
    var skipHeaders = ["host", "connection", "content-length", "accept-encoding",
                       ":authority", ":scheme", ":method", ":path"];
    var keys = Object.keys(request.headers);
    for (var k = 0; k < keys.length; k++) {
      var key = keys[k];
      if (skipHeaders.indexOf(key.toLowerCase()) !== -1) continue;
      var value = request.headers[key];
      parts.push("-H '" + key + ": " + value.replace(/'/g, "'\\''") + "'");
    }
  }

  if (request.postData) {
    parts.push("--data-raw '" + request.postData.replace(/'/g, "'\\''") + "'");
  }

  return parts.join(" \\\n  ");
}

// ===== 请求过滤函数 =====

function shouldFilterRequest(requestData) {
  var url = requestData.url || "";
  var method = requestData.method || "";
  
  // 过滤 OPTIONS 预检请求
  if (filterConfig.filterOptions && method.toUpperCase() === "OPTIONS") {
    console.log("[FetchPix] 过滤 OPTIONS 请求:", url);
    return true;
  }
  
  // 过滤静态文件与媒体
  if (filterConfig.filterStatic) {
    // 静态文件扩展名
    var staticExtensions = [
      ".css", ".js", ".jpg", ".jpeg", ".png", ".gif", ".svg", ".webp", ".ico", ".woff", ".woff2", ".ttf", ".eot",
      ".mp3", ".mp4", ".webm", ".ogg", ".wav", ".avi", ".mov", ".pdf", ".doc", ".docx", ".xls", ".xlsx",
      ".zip", ".rar", ".tar", ".gz", ".7z"
    ];
    
    // 提取URL路径部分（去除查询参数和hash）
    var urlPath = url.split('?')[0].split('#')[0].toLowerCase();
    
    // 检查路径是否以静态文件扩展名结尾
    for (var i = 0; i < staticExtensions.length; i++) {
      if (urlPath.endsWith(staticExtensions[i])) {
        console.log("[FetchPix] 过滤静态文件:", url);
        return true;
      }
    }
  }
  
  // 过滤监控与追踪服务
  if (filterConfig.filterTracking) {
    var trackingPatterns = [
      "google-analytics.com", "googletagmanager.com", "analytics.", "tracking.", 
      "sentry.io", "sentry.", "stats.", "metrics.", "datadoghq.", "newrelic.",
      "segment.com", "amplitude.com", "mixpanel.com", "hotjar.com", "fullstory.com",
      "loggly.com", "logrocket.com", "track", "beacon", "collect"
    ];
    
    for (var j = 0; j < trackingPatterns.length; j++) {
      if (url.toLowerCase().indexOf(trackingPatterns[j]) !== -1) {
        console.log("[FetchPix] 过滤追踪服务:", url);
        return true;
      }
    }
  }
  
  // 过滤热更新与诊断流量
  if (filterConfig.filterHMR) {
    var hmrPatterns = [
      "ws://", "wss://", "hot-update", "webpack", "vite", "hmr",
      "sockjs-node", "socket", "livereload"
    ];
    
    for (var k = 0; k < hmrPatterns.length; k++) {
      if (url.toLowerCase().indexOf(hmrPatterns[k]) !== -1) {
        console.log("[FetchPix] 过滤热更新流量:", url);
        return true;
      }
    }
  }
  
  return false;
}

// ===== 保存日志 =====

function saveLog(log) {
  chrome.storage.local.get(["logs"], function(result) {
    var logs = result.logs || [];
    if (logs.length > 200) logs.shift();
    logs.push(log);
    chrome.storage.local.set({ logs }, function() {
      if (chrome.runtime.lastError) {
        console.error("[FetchPix] 日志保存失败:", chrome.runtime.lastError.message);
      }
    });
  });
}
