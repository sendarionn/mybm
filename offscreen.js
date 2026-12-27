const darkTheme = matchMedia("(prefers-color-scheme: dark)");

function notifyThemeChanged() {
  chrome.runtime.sendMessage({ type: "toolbarThemeChanged" }).catch((error) => {
    console.error("mybm theme notification failed", error);
  });
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === "toolbarThemeQuery") sendResponse({ dark: darkTheme.matches });
});

darkTheme.addEventListener("change", notifyThemeChanged);

// 読み込み完了前に届いた問い合わせを取りこぼしても、準備後に同期させる
notifyThemeChanged();
