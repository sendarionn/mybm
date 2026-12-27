const OFFSCREEN_PATH = "offscreen.html";
const ICON_SIZES = [16, 32];
const ICON_VIEWBOX = 24;
const BOOKMARK_PATH = "M6.5 2H17.5Q19 2 19 3.5V20.4Q19 21.5 18 20.8L12.6 17.1Q12 16.7 11.4 17.1L6 20.8Q5 21.5 5 20.4V3.5Q5 2 6.5 2Z";
const LIGHT_THEME_COLOR = "#171717";
const DARK_THEME_COLOR = "#ffffff";

let syncQueue = Promise.resolve();

function drawIcon(size, color) {
  const context = new OffscreenCanvas(size, size).getContext("2d");
  context.scale(size / ICON_VIEWBOX, size / ICON_VIEWBOX);
  context.fillStyle = color;
  context.fill(new Path2D(BOOKMARK_PATH));
  return context.getImageData(0, 0, size, size);
}

async function hasThemeMonitor() {
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ["OFFSCREEN_DOCUMENT"],
    documentUrls: [chrome.runtime.getURL(OFFSCREEN_PATH)]
  });
  return contexts.length > 0;
}

async function ensureThemeMonitor() {
  if (await hasThemeMonitor()) return;
  try {
    await chrome.offscreen.createDocument({
      url: OFFSCREEN_PATH,
      reasons: ["MATCH_MEDIA"],
      justification: "ツールバーアイコンを端末のライト・ダークモードに合わせるため"
    });
  } catch (error) {
    // 停止前のService Workerが開始した作成と重なった場合は、既にある監視を使う
    if (!await hasThemeMonitor()) throw error;
  }
}

async function applyCurrentTheme() {
  await ensureThemeMonitor();
  const response = await chrome.runtime.sendMessage({ type: "toolbarThemeQuery" });
  if (typeof response?.dark !== "boolean") throw new Error("現在のテーマを取得できませんでした");
  const color = response.dark ? DARK_THEME_COLOR : LIGHT_THEME_COLOR;
  await chrome.action.setIcon({
    imageData: Object.fromEntries(ICON_SIZES.map((size) => [size, drawIcon(size, color)]))
  });
}

// 通知の値は使わず、直列に実行するたびに現在のテーマを取得して、最後の変更に必ず一致させる
function syncToolbarIcon() {
  syncQueue = syncQueue.then(applyCurrentTheme).catch((error) => {
    console.error("mybm toolbar icon update failed", error);
  });
}

export function startToolbarIcon() {
  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type === "toolbarThemeChanged") syncToolbarIcon();
  });
  // Chrome起動時にService Workerを開始させるために登録する
  chrome.runtime.onStartup?.addListener(syncToolbarIcon);
  syncToolbarIcon();
}
