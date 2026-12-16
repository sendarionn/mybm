import { readShowBookmarklets, writeShowBookmarklets } from "./storage.mjs";

const toggle = document.querySelector("#show-bookmarklets");
const status = document.querySelector("#status");

toggle.addEventListener("change", async () => {
  const show = toggle.checked;
  status.textContent = "";
  try {
    await writeShowBookmarklets(chrome.storage.local, show);
  } catch {
    toggle.checked = !show;
    status.textContent = "設定を保存できませんでした";
  }
});

readShowBookmarklets(chrome.storage.local)
  .then((show) => {
    toggle.checked = show;
    toggle.disabled = false;
  })
  .catch(() => {
    status.textContent = "設定を読み込めませんでした";
  });
