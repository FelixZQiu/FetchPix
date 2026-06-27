// content.js - FetchPix
// ============================================================
// 核心原则：录制状态必须绝对可靠，宁可多查不能漏记
// 所有 chrome.* API 调用都有容错，防止 Extension context invalidated 崩溃
// ============================================================

console.log("[FetchPix] ========== Content Script 已加载 ==========");
console.log("[FetchPix] 页面:", window.location.href);
console.log("[FetchPix] 时间:", new Date().toISOString());

// ===== 全局标记：扩展是否已失效 =====
var _contextInvalid = false;

function checkContextError() {
  if (chrome.runtime.lastError) {
    var msg = chrome.runtime.lastError.message || "";
    if (msg.indexOf("invalidated") !== -1 || msg.indexOf("context") !== -1) {
      _contextInvalid = true;
      console.warn("[FetchPix] ⚠️ 扩展上下文已失效，停止录制");
      _isRecording = false;
      hideRecordingIndicator();
      if (_pollInterval) { clearInterval(_pollInterval); _pollInterval = null; }
      return true;
    }
  }
  return false;
}

// ===== 标签名 -> 中文映射 =====
var TAG_NAMES = {
  A:"链接", BUTTON:"按钮", INPUT:"输入框", TEXTAREA:"文本框",
  SELECT:"下拉框", OPTION:"选项", IMG:"图片", SPAN:"文本",
  DIV:"容器", P:"段落", H1:"标题1", H2:"标题2", H3:"标题3",
  H4:"标题4", H5:"标题5", H6:"标题6", TABLE:"表格", TR:"行",
  TD:"单元格", TH:"表头", FORM:"表单", LABEL:"标签",
  UL:"列表", OL:"有序列表", LI:"列表项", NAV:"导航栏",
  HEADER:"头部", FOOTER:"底部", SECTION:"区块",
  CANVAS:"画布", VIDEO:"视频", AUDIO:"音频",
  IFRAME:"内嵌页面", SVG:"图标"
};

function getTagNameCn(tagName) {
  return TAG_NAMES[tagName] || tagName;
}

function getInputLabel(element) {
  if (element.tagName !== "INPUT") return getTagNameCn(element.tagName);
  var type = (element.type || "text").toLowerCase();
  var typeMap = {
    text:"文本输入框", password:"密码框", number:"数字框",
    email:"邮箱框", tel:"电话框", url:"网址框",
    search:"搜索框", checkbox:"复选框", radio:"单选框",
    file:"文件选择", date:"日期选择", time:"时间选择",
    color:"颜色选择", range:"滑块", hidden:"隐藏域",
    submit:"提交按钮", reset:"重置按钮", button:"按钮",
    image:"图片按钮"
  };
  return typeMap[type] || "输入框";
}

// ===== 录制状态管理 =====
var _isRecording = false;

// 安全调用 storage.get
function safeStorageGet(keys, callback) {
  if (_contextInvalid) return;
  try {
    chrome.storage.local.get(keys, function(result) {
      if (checkContextError()) return;
      callback(result);
    });
  } catch(e) {
    if (e.message && e.message.indexOf("invalidated") !== -1) {
      _contextInvalid = true;
      return;
    }
    // 其他错误也尝试回调空结果
    try { callback({}); } catch(e2) {}
  }
}

// 安全调用 storage.set
function safeStorageSet(data, callback) {
  if (_contextInvalid) return;
  try {
    chrome.storage.local.set(data, function() {
      checkContextError();
      if (callback && typeof callback === "function") callback();
    });
  } catch(e) {
    if (e.message && e.message.indexOf("invalidated") !== -1) {
      _contextInvalid = true;
    }
  }
}

// ===== 保障1: 从 storage 初始化 =====
safeStorageGet(["isRecording"], function(result) {
  _isRecording = !!result.isRecording;
  console.log("[FetchPix] ✅ 保障1-初始化: isRecording =", _isRecording);
  if (_isRecording) showRecordingIndicator();
});

// ===== 保障2: 监听 storage 变化 =====
try {
  chrome.storage.onChanged.addListener(function(changes, area) {
    if (_contextInvalid) return;
    if (checkContextError()) return;
    if (area === "local" && changes.isRecording !== undefined) {
      var oldVal = _isRecording;
      _isRecording = !!changes.isRecording.newValue;
      console.log("[FetchPix] ✅ 保障2-onChanged:", oldVal, "->", _isRecording);
      if (_isRecording) showRecordingIndicator(); else hideRecordingIndicator();
    }
  });
} catch(e) {
  console.warn("[FetchPix] ⚠️ onChanged 注册失败:", e.message);
}

// ===== 保障3: 定期轮询（300ms 兜底）=====
var _pollInterval = null;
function startPolling() {
  if (_pollInterval) return;
  _pollInterval = setInterval(function() {
    if (_contextInvalid) return; // 扩展已失效则跳过
    safeStorageGet(["isRecording"], function(result) {
      if (_contextInvalid) return;
      var storageVal = !!result.isRecording;
      if (storageVal !== _isRecording) {
        var prev = _isRecording;
        _isRecording = storageVal;
        console.log("[FetchPix] ✅ 保障3-轮询修正:", prev, "!=", _isRecording);
        if (_isRecording) showRecordingIndicator(); else hideRecordingIndicator();
      }
    });
  }, 300);
}
startPolling();

// ===== 消息通道 =====
try {
  chrome.runtime.onMessage.addListener(function(message, sender, sendResponse) {
    if (_contextInvalid) { sendResponse({ error: "context_invalidated" }); return; }
    if (message.action === "startRecording") {
      _isRecording = true; showRecordingIndicator();
    } else if (message.action === "stopRecording") {
      _isRecording = false; hideRecordingIndicator();
    } else if (message.action === "getStatus") {
      sendResponse({ isRecording: _isRecording }); return;
    }
    sendResponse({ ok: true });
  });
} catch(e) {}

// ===== 录制状态指示器 =====
var _indicator = null;
function showRecordingIndicator() {
  if (_indicator) return;
  _indicator = document.createElement("div");
  _indicator.id = "fetchpix-indicator";
  _indicator.innerHTML = "🔴 录制中";
  _indicator.style.cssText =
    "position:fixed;top:0;left:0;z-index:2147483647;background:#dc3545;color:#fff;" +
    "padding:3px 10px;font-size:12px;font-family:sans-serif;font-weight:bold;" +
    "border-radius:0 0 6px 0;cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,0.3);";
  _indicator.title = "FetchPix 正在录制 - 点击关闭";
  _indicator.onclick = function(e) {
    e.preventDefault(); e.stopPropagation();
    try { chrome.runtime.sendMessage({ action: "stopRecordingFromPage" }); } catch(err) {}
  };
  document.body.appendChild(_indicator);
}
function hideRecordingIndicator() {
  if (_indicator && _indicator.parentNode) {
    _indicator.parentNode.removeChild(_indicator);
    _indicator = null;
  }
}

// ===== 步骤保存 =====
function saveStep(step) {
  if (_contextInvalid) return;
  try {
    safeStorageGet(["steps"], function(result) {
      if (_contextInvalid) return;
      var steps = result.steps || [];
      steps.push(step);
      safeStorageSet({ steps: steps }, function() {
        if (chrome.runtime.lastError) {
          console.error("[FetchPix] ❌ 保存失败:", chrome.runtime.lastError.message);
        } else {
          console.log("[FetchPix] ✅ 步骤已保存, 当前共", steps.length, "条");
        }
      });
    });
  } catch(e) {
    console.error("[FetchPix] ❌ saveStep 异常:", e.message);
  }
}

// ===== XPath =====
function getXPath(element) {
  try {
    if (!element || !element.parentNode) return "N/A";
    if (element.id) return '//*[@id="' + element.id + '"]';
    if (element === document.body) return "/html/body";
    var siblings = Array.from(element.parentNode.children);
    var sameTagSiblings = siblings.filter(function(s) { return s.tagName === element.tagName; });
    var index = sameTagSiblings.indexOf(element) + 1;
    return getXPath(element.parentNode) + "/" + element.tagName.toLowerCase() + "[" + index + "]";
  } catch (e) { return "N/A"; }
}

// ===== 获取输入字段的关联标签文字 =====
function getFieldLabel(element) {
  if (!element) return "";
  // 1. aria-label
  var al = element.getAttribute("aria-label");
  if (al && al.trim()) return al.trim();
  // 2. aria-labelledby
  var alb = element.getAttribute("aria-labelledby");
  if (alb) {
    var ids = alb.split(/\s+/);
    for (var ai = 0; ai < ids.length; ai++) {
      var ref = document.getElementById(ids[ai]);
      if (ref && ref.textContent) return ref.textContent.trim();
    }
  }
  // 3. label[for="id"]
  if (element.id) {
    var labelEl = document.querySelector("label[for='" + element.id.replace(/'/g, "\\'") + "']");
    if (labelEl && labelEl.textContent) return labelEl.textContent.trim();
  }
  // 4. 外层 label 包裹
  var parent = element.parentElement;
  while (parent) {
    if (parent.tagName === "LABEL") {
      var txt = parent.textContent.replace(element.textContent || "", "").trim();
      if (txt) return txt;
      break;
    }
    parent = parent.parentElement;
  }
  // 5. placeholder
  if (element.placeholder && element.placeholder.trim()) return element.placeholder.trim();
  // 6. title
  if (element.title && element.title.trim()) return element.title.trim();
  // 7. name / id 作为兜底
  if (element.name) return "[" + element.name + "]";
  if (element.id) return "[" + element.id + "]";
  return "";
}

// ===== 基于点击坐标智能提取文字 =====
function getClickText(clientX, clientY, el) {
  // 方法1: caretRangeFromPoint 精确定位到字符
  try {
    var range = document.caretRangeFromPoint(clientX, clientY);
    if (range && range.startContainer) {
      var node = range.startContainer;
      if (node.nodeType === 3) {
        var txt = node.textContent.trim();
        if (txt && txt.length <= 60) return txt;
        // 文字太长则取点击位置附近的片段
        var off = range.startOffset;
        var left = Math.max(0, off - 15), right = Math.min(txt.length, off + 15);
        return txt.substring(left, right).trim();
      }
      // 某些情况下 startContainer 是元素节点，取其文本
      var elTxt = (node.textContent || "").trim();
      if (elTxt && elTxt.length <= 60) return elTxt;
    }
  } catch(e) {}

  // 方法2: 基于元素类型提取
  if (!el) return "";
  try {
    var tag = el.tagName;
    var CT = {DIV:1,SPAN:1,SECTION:1,HEADER:1,FOOTER:1,NAV:1,MAIN:1,ASIDE:1,ARTICLE:1,P:1,OL:1,UL:1,LI:1,DL:1,DT:1,DD:1,TABLE:1,FORM:1,FIELDSET:1};
    if (CT[tag]) {
      var dt = el.getAttribute && el.getAttribute("aria-label");
      if (!dt) dt = el.title;
      if (!dt) {
        var c = el.childNodes;
        for (var i = 0; i < c.length; i++) {
          if (c[i].nodeType === 3 && c[i].textContent.trim()) { dt = c[i].textContent.trim(); break; }
        }
      }
      return dt || "";
    }
    return (el.innerText || el.value || el.title || "").trim().substring(0, 40);
  } catch(e) { return ""; }
}

// ===== 非交互标签（上溯时跳过） =====
var NON_INTERACTIVE_TAGS = {
  SPAN:1, I:1, EM:1, STRONG:1, B:1, SMALL:1, U:1, CODE:1,
  SVG:1, PATH:1, USE:1, G:1, RECT:1, CIRCLE:1, POLYGON:1,
  TEXT:1, TSPAN:1, MARK:1, INS:1, DEL:1, SUB:1, SUP:1,
  ABBR:1, BDI:1, BDO:1, BR:1, CITE:1, DATA:1, DFN:1,
  KBD:1, MAP:1, METER:1, NOSCRIPT:1, OBJECT:1, OUTPUT:1,
  PICTURE:1, Q:1, RP:1, RT:1, RUBY:1, S:1, SAMP:1,
  SLOT:1, SOURCE:1, STRIKE:1, TEMPLATE:1, TIME:1, TT:1, VAR:1, WBR:1
};

// ===== 快速点击防抖 (300ms) =====
var _lastClickTarget = null;
var _lastClickTime = 0;

// ===== 点击事件记录 =====
document.addEventListener("click", function(e) {
  if (!_isRecording || _contextInvalid) return;
  var target = e.target;
  if (!target) return;

  // 快速连续点击同一元素防抖
  var now = Date.now();
  if (target === _lastClickTarget && now - _lastClickTime < 300) {
    _lastClickTime = now;
    return;
  }
  _lastClickTarget = target;
  _lastClickTime = now;

  // 向上查找有意义元素
  var meaningfulTarget = target;
  while (meaningfulTarget && meaningfulTarget.parentElement &&
         meaningfulTarget.parentElement !== document.body &&
         meaningfulTarget.parentElement !== document.documentElement) {
    var tag = meaningfulTarget.tagName;
    // 跳过纯装饰 / 非交互标签
    if (NON_INTERACTIVE_TAGS[tag]) {
      meaningfulTarget = meaningfulTarget.parentElement;
      continue;
    }
    // <a> 无 href 视为占位
    if (tag === "A" && !meaningfulTarget.href) {
      meaningfulTarget = meaningfulTarget.parentElement;
      continue;
    }
    // role="presentation" 或 "none" 跳过
    var role = meaningfulTarget.getAttribute && meaningfulTarget.getAttribute("role");
    if (role === "presentation" || role === "none") {
      meaningfulTarget = meaningfulTarget.parentElement;
      continue;
    }
    break;
  }

  var label = getTagNameCn(meaningfulTarget.tagName);
  if (meaningfulTarget.tagName === "INPUT" || meaningfulTarget.tagName === "TEXTAREA" || meaningfulTarget.tagName === "SELECT") {
    label = getInputLabel(meaningfulTarget);
  }

  var text = getClickText(e.clientX, e.clientY, meaningfulTarget);
  if (!text && (meaningfulTarget.tagName === "INPUT" || meaningfulTarget.tagName === "TEXTAREA" || meaningfulTarget.tagName === "SELECT")) {
    text = getFieldLabel(meaningfulTarget);
  }

  saveStep({
    type: "click",
    tagName: meaningfulTarget.tagName,
    tagNameCn: label,
    id: meaningfulTarget.id || "",
    className: typeof meaningfulTarget.className === "string" ? meaningfulTarget.className : "",
    text: text,
    xpath: getXPath(target),
    timestamp: new Date().toISOString()
  });
}, true);

// ===== 输入事件记录（统一 input + 防抖 400ms）=====
var _inputTimer = null;
var _inputTarget = null;

document.addEventListener("input", function(e) {
  if (!_isRecording || _contextInvalid) return;
  var target = e.target;
  if (!target) return;
  if (target.tagName !== "INPUT" && target.tagName !== "TEXTAREA") return;

  _inputTarget = target;
  clearTimeout(_inputTimer);
  _inputTimer = setTimeout(function() {
    if (!_isRecording || !_inputTarget || _contextInvalid) return;
    saveStep({
      type: "input",
      tagName: _inputTarget.tagName,
      tagNameCn: getInputLabel(_inputTarget),
      id: _inputTarget.id || "",
      name: _inputTarget.name || "",
      inputType: e ? (e.inputType || "") : "",
      value: _inputTarget.type === "password" ? "********" : (_inputTarget.value || ""),
      timestamp: new Date().toISOString()
    });
    _inputTarget = null;
  }, 400);
}, true);

// ===== Change 事件记录（select / checkbox / radio）=====
document.addEventListener("change", function(e) {
  if (!_isRecording || _contextInvalid) return;
  var target = e.target;
  if (!target) return;

  if (target.tagName === "SELECT") {
    var selectedTexts = Array.from(target.selectedOptions).map(function(o) { return o.text; });
    saveStep({
      type: "select",
      tagName: "SELECT",
      tagNameCn: getInputLabel(target),
      id: target.id || "",
      name: target.name || "",
      value: selectedTexts.join(", "),
      timestamp: new Date().toISOString()
    });
  } else if (target.tagName === "INPUT" && (target.type === "checkbox" || target.type === "radio")) {
    saveStep({
      type: "toggle",
      tagName: "INPUT",
      tagNameCn: getInputLabel(target),
      id: target.id || "",
      name: target.name || "",
      value: target.checked ? "选中" : "取消选中",
      timestamp: new Date().toISOString()
    });
  }
}, true);

console.log("[FetchPix] ========== Content Script 初始化完成 ==========");
