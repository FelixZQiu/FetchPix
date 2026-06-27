// background.js - FetchPix

// ===== 暂存数据 =====
var pendingResponses = {};   // requestId -> { status, url, mimeType, headers }
var responseDataChunks = {};  // requestId -> { chunks: [], totalSize }
var attachedTabs = new Set();

console.log("[FetchPix] Background script 已加载");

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
