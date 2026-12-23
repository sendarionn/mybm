import {
  bookmarkComparator,
  flattenNodes,
  buildInitialNodeList,
  buildLinksForTarget,
  buildLinkSuggestions,
  bookmarkletSource,
  faviconUrl,
  filterBookmarklets,
  isBookmarkletUrl,
  parseDescriptionLines,
  mergeRenamedLinksIntoEditedDescription,
  isPendingFolderTargetFresh,
  pendingFolderTargetKey,
  resolveLinkedLabel,
  searchFolderNodes,
  searchNodes,
  sortFolderChildren
} from "./core.mjs";
import { createDescriptionEditor } from "./editor.mjs";
import { readLastOpenedAt, readMetadata, readViewSettings } from "./storage.mjs";

const RESULT_RENDER_BATCH_SIZE = 100;

const elements = {
  home: document.querySelector("#app-title"),
  showBookmarklets: document.querySelector("#show-bookmarklets"),
  sortOrder: document.querySelector("#sort-order"),
  listView: document.querySelector("#list-view"),
  detailView: document.querySelector("#detail-view"),
  search: document.querySelector("#search"),
  heading: document.querySelector("#result-heading"),
  results: document.querySelector("#results"),
  status: document.querySelector("#status"),
  back: document.querySelector("#back"),
  title: document.querySelector("#detail-title"),
  titleEditor: document.querySelector("#title-editor"),
  url: document.querySelector("#detail-url"),
  descriptionArea: document.querySelector("#description-area"),
  editorSurface: document.querySelector("#editor-surface"),
  descriptionPreview: document.querySelector("#description-preview"),
  descriptionEditor: document.querySelector("#description-editor"),
  description: document.querySelector("#description"),
  folderContents: document.querySelector("#folder-contents"),
  folderSearch: document.querySelector("#folder-search"),
  folderStatus: document.querySelector("#folder-status"),
  folderResults: document.querySelector("#folder-results"),
  linksSearch: document.querySelector("#links-search"),
  links: document.querySelector("#links"),
  saveStatus: document.querySelector("#save-status")
};

let nodes = [];
let metadata = {};
let viewSettings = { showBookmarklets: true, sortOrder: "added" };
let lastOpenedAt = {};
let selectedNode = null;
let selectedTarget = null;
let navigationStack = [];
let saveSequence = 0;
const pendingSaveRequests = new Set();
const lastSubmittedDescriptions = new Map();
const conflictedNodeIds = new Set();
let descriptionEditor = null;
let resultRenderGeneration = 0;

async function loadData() {
  const [tree, storedMetadata, storedViewSettings, storedLastOpenedAt] = await Promise.all([
    chrome.bookmarks.getTree(),
    readMetadata(chrome.storage.local),
    readViewSettings(chrome.storage.local),
    readLastOpenedAt(chrome.storage.local)
  ]);
  nodes = flattenNodes(tree);
  metadata = storedMetadata;
  lastOpenedAt = storedLastOpenedAt;
  applyViewSettings(storedViewSettings);
}

function applyViewSettings(settings) {
  viewSettings = settings;
  elements.showBookmarklets.checked = settings.showBookmarklets;
  for (const option of elements.sortOrder.querySelectorAll('input[name="sort-order"]')) {
    option.checked = option.value === settings.sortOrder;
  }
}

function renderVisibleNodes() {
  if (!elements.listView.hidden) renderResults();
  if (selectedNode?.type === "folder") renderFolderContents();
}

async function changeViewSettings(changes) {
  const previous = viewSettings;
  applyViewSettings({ ...viewSettings, ...changes });
  renderVisibleNodes();
  if ("sortOrder" in changes) {
    refreshAccessData().catch((error) => console.error("mybm access data refresh failed", error));
  }
  try {
    await chrome.storage.local.set(changes);
  } catch (error) {
    console.error("mybm view settings save failed", error);
    applyViewSettings(previous);
    renderVisibleNodes();
    const status = elements.listView.hidden ? elements.saveStatus : elements.status;
    status.textContent = "表示設定を保存できませんでした";
  }
}

function applyOpenedAt(nodeId, openedAt) {
  if (!Number.isFinite(openedAt) || openedAt <= 0) return;
  const current = lastOpenedAt[nodeId];
  if (Number.isFinite(current) && current >= openedAt) return;
  lastOpenedAt = { ...lastOpenedAt, [nodeId]: openedAt };
}

async function reloadLastOpenedAt() {
  lastOpenedAt = await readLastOpenedAt(chrome.storage.local);
}

// 並べ替えの切り替え時は、mybmの記録とChromeの最終使用日時を読み直す
async function refreshAccessData() {
  await reloadLastOpenedAt();
  await refreshBookmarks();
}

async function recordOpened(node) {
  try {
    const response = await chrome.runtime.sendMessage({ type: "bookmarkOpened", nodeId: node.id });
    if (!response?.ok) throw new Error(response?.error || "record failed");
    await reloadLastOpenedAt();
  } catch (error) {
    console.error("mybm open record failed", error);
  }
}

async function consumePendingFolderTarget() {
  const currentWindow = await chrome.windows.getCurrent();
  const key = pendingFolderTargetKey(currentWindow.id);
  const stored = await chrome.storage.session.get(key);
  await chrome.storage.session.remove(key);
  const pending = stored[key];
  if (!isPendingFolderTargetFresh(pending)) return false;
  const folder = nodes.find(({ id, type }) => id === pending.folderId && type === "folder");
  if (!folder) {
    elements.status.textContent = "指定されたフォルダが削除されたか、存在しません";
    return false;
  }
  navigationStack = [];
  openNode(folder, false, true);
  if (pending.openError) {
    elements.saveStatus.textContent = "Omniboxから自動で開けませんでした　ツールバーから開いています";
  }
  return true;
}

function displayUrl(url) {
  try {
    const parsed = new URL(url);
    return `${parsed.hostname}${parsed.pathname === "/" ? "" : parsed.pathname}`;
  } catch {
    return url;
  }
}

const icons = {
  bookmark: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M17 3H7a2 2 0 0 0-2 2v16l7-3 7 3V5a2 2 0 0 0-2-2Zm0 15-5-2.18L7 18V5h10v13Z"/></svg>',
  edit: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 17.25V20h2.75L17.81 8.94l-2.75-2.75L4 17.25Zm15.71-10.42a1 1 0 0 0 0-1.42l-1.12-1.12a1 1 0 0 0-1.42 0l-1.23 1.23 2.75 2.75 1.02-1.44Z"/></svg>',
  folder: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 4H2v16h20V6H12l-2-2Zm10 14H4V8h16v10Z"/></svg>'
};

function createIconButton(icon, label, onClick) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "result-action";
  button.setAttribute("aria-label", label);
  button.title = label;
  button.innerHTML = icons[icon];
  button.addEventListener("click", onClick);
  return button;
}

function createNodeIcon(icon) {
  const element = document.createElement("span");
  element.className = "result-node-icon";
  element.innerHTML = icons[icon];
  return element;
}

// フォルダはフォルダアイコン、ブックマークはファビコンを表示し、取得できない場合は汎用アイコンにする
function prependNodeIcon(identity, node) {
  identity.classList.add("with-favicon");
  if (node.type === "folder") {
    identity.prepend(createNodeIcon("folder"));
    return;
  }
  const favicon = document.createElement("img");
  favicon.className = "result-favicon";
  favicon.alt = "";
  favicon.loading = "lazy";
  favicon.addEventListener("error", () => favicon.replaceWith(createNodeIcon("bookmark")), { once: true });
  favicon.src = faviconUrl(chrome.runtime.getURL("/"), node.url);
  identity.prepend(favicon);
}

async function openBookmarkUrl(bookmark) {
  if (!isBookmarkletUrl(bookmark.url)) {
    // 新しいタブが前面に出るとポップアップが閉じるため、タブの作成と記録はService Workerで行う
    const currentWindow = await chrome.windows.getCurrent().catch(() => null);
    const response = await chrome.runtime.sendMessage({
      type: "openBookmark",
      nodeId: bookmark.id,
      windowId: currentWindow?.id
    });
    if (!response?.ok) throw new Error(response?.error || "タブを作成できませんでした");
    applyOpenedAt(bookmark.id, response.openedAt);
    return;
  }

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) throw new Error("実行対象のタブがありません");
  if (!chrome.userScripts?.execute) {
    throw new Error("拡張機能の詳細で「ユーザー スクリプトを許可する」を有効にしてください");
  }
  await chrome.userScripts.execute({
    target: { tabId: tab.id },
    world: "MAIN",
    injectImmediately: true,
    js: [{ code: bookmarkletSource(bookmark.url) }]
  });
  await recordOpened(bookmark);
}

async function openFromPanel(bookmark, statusElement) {
  try {
    await openBookmarkUrl(bookmark);
  } catch (error) {
    statusElement.textContent = `${isBookmarkletUrl(bookmark.url) ? "実行できませんでした" : "開けませんでした"}: ${error.message}`;
  }
}

function renderResults() {
  const generation = ++resultRenderGeneration;
  const query = elements.search.value;
  const visibleNodes = filterBookmarklets(nodes, viewSettings.showBookmarklets);
  const matches = query.trim()
    ? searchNodes(visibleNodes, metadata, query)
    : buildInitialNodeList(visibleNodes, bookmarkComparator(viewSettings.sortOrder, lastOpenedAt));
  elements.heading.textContent = query.trim() ? "検索結果" : `すべての項目（${viewSettings.sortOrder === "accessed" ? "アクセス順" : "追加順"}）`;
  elements.results.replaceChildren();
  elements.status.textContent = matches.length ? "" : "該当する項目がありません";
  let offset = 0;
  const appendBatch = () => {
    if (generation !== resultRenderGeneration) return;
    const fragment = document.createDocumentFragment();
    const end = Math.min(offset + RESULT_RENDER_BATCH_SIZE, matches.length);
    for (; offset < end; offset += 1) {
      const bookmark = matches[offset];
      const item = document.createElement("li");
      const row = document.createElement("div");
      const identity = document.createElement("button");
      const actions = document.createElement("div");
      const title = document.createElement("span");
      const url = document.createElement("span");
      row.className = "result-row";
      identity.type = "button";
      identity.className = "result-identity-button";
      actions.className = "result-actions";
      title.className = "result-title";
      url.className = "result-url";
      title.textContent = bookmark.title;
      url.textContent = bookmark.type === "folder" ? `フォルダ｜${bookmark.folder}` : displayUrl(bookmark.url);
      identity.append(title, url);
      prependNodeIcon(identity, bookmark);
      identity.addEventListener("click", () => {
        if (bookmark.type === "bookmark") {
          openFromPanel(bookmark, elements.status);
          return;
        }
        navigationStack = [];
        openNode(bookmark, false, true);
      });
      if (bookmark.type === "bookmark") {
        actions.append(createIconButton("edit", `${bookmark.title}のメモを編集`, () => {
          navigationStack = [];
          openNode(bookmark, true);
        }));
      }
      row.append(identity);
      if (bookmark.type === "bookmark") row.append(actions);
      item.append(row);
      fragment.append(item);
    }
    elements.results.append(fragment);
    if (offset < matches.length) requestIdleCallback(appendBatch, { timeout: 100 });
  };
  appendBatch();
}

function renderLinks() {
  if (!selectedTarget) return;
  const previewMetadata = { ...metadata };
  if (selectedNode) {
    previewMetadata[selectedNode.id] = {
      ...metadata[selectedNode.id],
      bookmarkId: selectedNode.id,
      description: elements.description.value,
      updatedAt: Date.now()
    };
  }
  const links = buildLinksForTarget(nodes, previewMetadata, selectedTarget);
  const containingFolder = selectedNode?.type === "bookmark"
    ? nodes.find(({ id, type }) => id === selectedNode.parentId && type === "folder")
    : null;
  const query = elements.linksSearch.value.trim().toLocaleLowerCase();
  const matchesQuery = (value) => !query || value.toLocaleLowerCase().includes(query);
  const visibleLinks = links.filter(matchesQuery);
  const visibleContainingFolder = containingFolder && matchesQuery(containingFolder.title)
    ? containingFolder
    : null;
  const virtualMatches = selectedTarget.type === "virtual"
    ? selectedTarget.matches.filter((node) => matchesQuery(
      node.type === "folder" ? `${node.title}（フォルダ）` : displayUrl(node.url)
    ))
    : [];
  elements.links.replaceChildren();
  if (!visibleLinks.length && !visibleContainingFolder && !virtualMatches.length) {
    const empty = document.createElement("span");
    empty.className = "link-empty";
    empty.textContent = query ? "該当するリンクがありません" : "リンクなし";
    elements.links.append(empty);
  }
  for (const link of visibleLinks) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "link-chip";
    chip.textContent = link;
    chip.addEventListener("click", () => followLink(link));
    elements.links.append(chip);
  }
  if (visibleContainingFolder) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "link-chip";
    chip.textContent = visibleContainingFolder.title;
    chip.addEventListener("click", () => navigateTo({ type: "folder", node: visibleContainingFolder }));
    elements.links.append(chip);
  }

  if (virtualMatches.length) {
    const label = document.createElement("p");
    label.className = "match-label";
    label.textContent = "同名のノード";
    elements.links.append(label);
    for (const node of virtualMatches) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "link-chip";
      chip.textContent = node.type === "folder" ? `${node.title}（フォルダ）` : displayUrl(node.url);
      chip.addEventListener("click", () => navigateTo({ type: node.type, node }));
      elements.links.append(chip);
    }
  }
}

function appendRenderedText(container, text) {
  const pattern = /\[([^\[\]\n]+)\]/g;
  let offset = 0;
  for (const match of text.matchAll(pattern)) {
    container.append(document.createTextNode(text.slice(offset, match.index)));
    const link = document.createElement("button");
    link.type = "button";
    link.className = "description-link";
    link.textContent = match[1];
    link.addEventListener("click", () => followLink(match[1].trim()));
    container.append(link);
    offset = match.index + match[0].length;
  }
  container.append(document.createTextNode(text.slice(offset)));
}

function renderDescription() {
  elements.descriptionPreview.replaceChildren();
  if (!elements.description.value) {
    const empty = document.createElement("span");
    empty.className = "description-empty";
    empty.textContent = "説明なし";
    elements.descriptionPreview.append(empty);
    return;
  }

  for (const [index, value] of parseDescriptionLines(elements.description.value).entries()) {
    const line = document.createElement("div");
    line.className = `description-line${value.depth && value.text ? " indented" : ""}`;
    line.dataset.index = index;
    line.style.setProperty("--depth", value.depth);
    if (value.depth && value.text) {
      const bullet = document.createElement("span");
      bullet.className = "description-bullet";
      bullet.setAttribute("aria-hidden", "true");
      bullet.textContent = "•";
      line.append(bullet);
    }
    if (value.text) appendRenderedText(line, value.text);
    else line.append(document.createElement("br"));
    elements.descriptionPreview.append(line);
  }
}

function ensureDescriptionEditor() {
  if (descriptionEditor) return descriptionEditor;
  descriptionEditor = createDescriptionEditor(elements.descriptionEditor, {
    getLinkSuggestions() {
      const currentMetadata = { ...metadata };
      if (selectedNode) {
        currentMetadata[selectedNode.id] = {
          ...metadata[selectedNode.id],
          bookmarkId: selectedNode.id,
          description: elements.description.value,
          updatedAt: Date.now()
        };
      }
      return buildLinkSuggestions(nodes, currentMetadata);
    },
    onChange(value) {
      elements.description.value = value;
      renderLinks();
      scheduleSave();
    },
    onLink: followLink
  });
  return descriptionEditor;
}

function startEditing(lineIndex = null) {
  if (!selectedNode) return;
  elements.editorSurface.classList.add("editing");
  elements.descriptionPreview.hidden = true;
  elements.description.hidden = true;
  elements.descriptionEditor.hidden = false;
  const editor = ensureDescriptionEditor();
  editor.setValue(elements.description.value);
  let offset = null;
  if (lineIndex !== null) {
    const rows = elements.description.value.split("\n");
    offset = rows.slice(0, lineIndex).reduce((sum, row) => sum + row.length + 1, 0)
      + (rows[lineIndex]?.length || 0);
  }
  requestAnimationFrame(() => editor.focus(offset));
}

async function finishEditing() {
  if (!elements.editorSurface.classList.contains("editing")) return;
  await flushSave();
  elements.editorSurface.classList.remove("editing");
  renderDescription();
  elements.description.hidden = true;
  elements.descriptionEditor.hidden = true;
  elements.descriptionPreview.hidden = false;
}

function renderFolderContents() {
  elements.folderResults.replaceChildren();
  if (selectedNode?.type !== "folder") return;
  const query = elements.folderSearch.value;
  const found = searchFolderNodes(
    filterBookmarklets(nodes, viewSettings.showBookmarklets),
    metadata,
    selectedNode.id,
    query
  );
  const matches = query.trim()
    ? found
    : sortFolderChildren(found, bookmarkComparator(viewSettings.sortOrder, lastOpenedAt));
  elements.folderStatus.textContent = matches.length ? "" : "該当する項目がありません";
  for (const node of matches) {
    const item = document.createElement("li");
    const row = document.createElement("div");
    const identity = document.createElement("button");
    const actions = document.createElement("div");
    const title = document.createElement("span");
    const path = document.createElement("span");
    row.className = "result-row";
    identity.type = "button";
    identity.className = "result-identity-button";
    actions.className = "result-actions";
    title.className = "result-title";
    path.className = "folder-result-path";
    title.textContent = node.title;
    path.textContent = `${node.type === "folder" ? "フォルダ" : "ブックマーク"}｜${node.folder}`;
    identity.append(title, path);
    prependNodeIcon(identity, node);
    identity.addEventListener("click", () => {
      if (node.type === "bookmark") openFromPanel(node, elements.folderStatus);
      else navigateTo({ type: node.type, node });
    });
    if (node.type === "bookmark") {
      actions.append(createIconButton("edit", `${node.title}のメモを編集`, () => {
        navigateTo({ type: node.type, node }, true);
      }));
    }
    row.append(identity);
    if (node.type === "bookmark") row.append(actions);
    item.append(row);
    elements.folderResults.append(item);
  }
}

// recordはユーザーが選択したフォルダを表示するときだけ指定し、再描画や表示の復元では記録しない
function openNode(node, edit = false, record = false) {
  resultRenderGeneration += 1;
  selectedTarget = { type: node.type, node };
  selectedNode = node;
  elements.title.textContent = node.title;
  elements.title.hidden = false;
  elements.titleEditor.hidden = true;
  elements.titleEditor.value = node.title;
  elements.url.value = node.type === "bookmark" ? displayUrl(node.url) : "";
  elements.url.readOnly = true;
  elements.url.classList.remove("editing");
  elements.url.hidden = node.type !== "bookmark";
  elements.descriptionArea.hidden = false;
  elements.description.value = metadata[node.id]?.description || "";
  lastSubmittedDescriptions.set(node.id, elements.description.value);
  elements.folderContents.hidden = node.type !== "folder";
  elements.folderSearch.value = "";
  elements.linksSearch.value = "";
  if (node.type === "folder") {
    elements.folderSearch.placeholder = `「${node.title}」内のLinksを検索`;
    renderFolderContents();
  }
  elements.saveStatus.textContent = "";
  elements.editorSurface.classList.toggle("editing", edit);
  renderDescription();
  renderLinks();
  elements.listView.hidden = true;
  elements.detailView.hidden = false;
  elements.description.hidden = true;
  elements.descriptionEditor.hidden = !edit;
  elements.descriptionPreview.hidden = edit;
  if (edit) {
    const editor = ensureDescriptionEditor();
    editor.setValue(elements.description.value);
    requestAnimationFrame(() => editor.focus());
  } else if (node.type === "folder") {
    const folderId = node.id;
    requestAnimationFrame(() => {
      if (selectedNode?.id === folderId && !elements.folderContents.hidden) {
        elements.folderSearch.focus({ preventScroll: true });
      }
    });
  }
  if (record && node.type === "folder") recordOpened(node);
}

function openVirtual(target) {
  resultRenderGeneration += 1;
  selectedTarget = target;
  selectedNode = null;
  elements.title.textContent = target.title;
  elements.title.hidden = false;
  elements.titleEditor.hidden = true;
  elements.url.hidden = true;
  elements.linksSearch.value = "";
  elements.descriptionArea.hidden = true;
  elements.folderContents.hidden = true;
  elements.saveStatus.textContent = "";
  elements.listView.hidden = true;
  elements.detailView.hidden = false;
  renderLinks();
}

function showTarget(target, edit = false, record = false) {
  if (target.type === "bookmark" || target.type === "folder") openNode(target.node, edit, record);
  else openVirtual(target);
}

async function navigateTo(target, edit = false) {
  await flushSave();
  if (selectedTarget) {
    navigationStack.push({
      target: selectedTarget,
      folderQuery: selectedNode?.type === "folder" ? elements.folderSearch.value : "",
      linksQuery: elements.linksSearch.value
    });
  }
  showTarget(target, edit, true);
}

async function followLink(title) {
  const entry = selectedNode ? metadata[selectedNode.id] : null;
  await navigateTo(resolveLinkedLabel(title, entry, nodes));
}

async function closeDetail() {
  await flushSave();
  if (navigationStack.length) {
    const previous = navigationStack.pop();
    showTarget(previous.target);
    elements.linksSearch.value = previous.linksQuery || "";
    renderLinks();
    if (selectedNode?.type === "folder") {
      elements.folderSearch.value = previous.folderQuery;
      renderFolderContents();
    }
    return;
  }
  await showList();
}

async function goHome() {
  await flushSave();
  navigationStack = [];
  await showList();
}

// 一覧へ戻るときは保存済みのアクセス記録を読み直してから並べる
async function showList() {
  selectedNode = null;
  selectedTarget = null;
  elements.detailView.hidden = true;
  elements.listView.hidden = false;
  await reloadLastOpenedAt().catch((error) => console.error("mybm access data reload failed", error));
  if (elements.listView.hidden) return;
  renderResults();
  elements.search.focus();
}

function startTitleEditing() {
  if (!selectedNode) return;
  elements.titleEditor.value = selectedNode.title;
  elements.title.hidden = true;
  elements.titleEditor.hidden = false;
  elements.titleEditor.focus();
  elements.titleEditor.select();
}

function cancelTitleEditing() {
  elements.titleEditor.hidden = true;
  elements.title.hidden = false;
}

async function finishTitleEditing() {
  if (elements.titleEditor.hidden || !selectedNode) return;
  const title = elements.titleEditor.value.trim();
  if (!title || title === selectedNode.title) {
    cancelTitleEditing();
    return;
  }

  const bookmarkId = selectedNode.id;
  elements.titleEditor.hidden = true;
  elements.title.hidden = false;
  try {
    const updated = await chrome.bookmarks.update(bookmarkId, { title });
    selectedNode.title = updated.title;
    elements.title.textContent = updated.title;
    if (selectedNode.type === "folder") {
      elements.folderSearch.placeholder = `「${updated.title}」内のLinksを検索`;
    }
    elements.saveStatus.textContent = "タイトルを保存しました";
  } catch {
    elements.saveStatus.textContent = "タイトルを保存できませんでした";
  } finally {
    renderLinks();
  }
}

function startUrlEditing() {
  if (selectedNode?.type !== "bookmark" || !elements.url.readOnly) return;
  elements.url.value = selectedNode.url;
  elements.url.readOnly = false;
  elements.url.classList.add("editing");
  elements.url.focus();
  elements.url.select();
}

function cancelUrlEditing() {
  elements.url.readOnly = true;
  elements.url.classList.remove("editing");
  if (selectedNode?.type === "bookmark") elements.url.value = displayUrl(selectedNode.url);
}

async function finishUrlEditing() {
  if (elements.url.readOnly || selectedNode?.type !== "bookmark") return;
  const url = elements.url.value.trim();
  if (!url || url === selectedNode.url) {
    cancelUrlEditing();
    return;
  }

  const bookmarkId = selectedNode.id;
  elements.url.readOnly = true;
  elements.url.classList.remove("editing");
  try {
    const updated = await chrome.bookmarks.update(bookmarkId, { url });
    selectedNode.url = updated.url;
    elements.url.value = displayUrl(updated.url);
    elements.saveStatus.textContent = "URLを保存しました";
  } catch {
    elements.url.value = displayUrl(selectedNode.url);
    elements.saveStatus.textContent = "URLを保存できませんでした";
  }
}

function saveDescription(description = elements.description.value) {
  if (!selectedNode) return Promise.resolve();
  const nodeId = selectedNode.id;
  if (conflictedNodeIds.has(nodeId)) {
    elements.saveStatus.textContent = "名称変更との競合を確認してください";
    return Promise.resolve();
  }
  const sequence = ++saveSequence;
  const previousDescription = lastSubmittedDescriptions.has(nodeId)
    ? lastSubmittedDescriptions.get(nodeId)
    : metadata[nodeId]?.description || "";
  lastSubmittedDescriptions.set(nodeId, description);
  elements.saveStatus.textContent = "未保存";

  const request = chrome.runtime.sendMessage({
    type: "saveMetadataEntry",
    nodeId,
    description,
    previousDescription,
    baseRevision: metadata[nodeId]?.revision || 0
  })
    .then((response) => {
      if (response?.conflict) {
        if (response.entry) metadata[nodeId] = response.entry;
        if (selectedNode?.id === nodeId && sequence === saveSequence) {
          conflictedNodeIds.add(nodeId);
          elements.saveStatus.textContent = "名称変更との競合を確認してください";
        }
        return;
      }
      if (!response?.ok) throw new Error(response?.error || "save failed");
      if (response.entry) metadata[nodeId] = response.entry;
      else delete metadata[nodeId];
      conflictedNodeIds.delete(nodeId);
      if (selectedNode?.id === nodeId && sequence === saveSequence) {
        elements.saveStatus.textContent = "保存済み";
      }
    })
    .catch((error) => {
      console.error("mybm save failed", error);
      if (selectedNode?.id === nodeId && sequence === saveSequence) {
        elements.saveStatus.textContent = "未保存";
      }
    })
    .finally(() => pendingSaveRequests.delete(request));
  pendingSaveRequests.add(request);
  return request;
}

function applyLinkedNodeRename(message) {
  for (const change of message.changes || []) {
    metadata[change.sourceId] = {
      ...metadata[change.sourceId],
      description: change.afterDescription,
      linkReferences: change.linkReferences,
      updatedAt: change.updatedAt,
      revision: change.revision
    };
    if (selectedNode?.id !== change.sourceId) continue;
    const current = elements.description.value;
    const merged = mergeRenamedLinksIntoEditedDescription(
      change.beforeDescription,
      current,
      change.beforeLinkReferences,
      message.targetId,
      message.title
    );
    if (merged.changed) {
      conflictedNodeIds.delete(change.sourceId);
      const hadUnsavedInput = current !== change.beforeDescription;
      elements.description.value = merged.description;
      metadata[change.sourceId] = {
        ...metadata[change.sourceId],
        description: merged.description,
        linkReferences: merged.linkReferences
      };
      if (descriptionEditor) descriptionEditor.setValue(merged.description);
      renderDescription();
      renderLinks();
      if (hadUnsavedInput) {
        lastSubmittedDescriptions.set(change.sourceId, current);
        scheduleSave();
      } else {
        lastSubmittedDescriptions.set(change.sourceId, merged.description);
        elements.saveStatus.textContent = "リンク名を更新しました";
      }
    } else if (merged.conflict) {
      conflictedNodeIds.add(change.sourceId);
      elements.saveStatus.textContent = "名称変更との競合を確認してください";
    }
  }
  if (!selectedNode) renderLinks();
  if (!elements.listView.hidden) renderResults();
  if (selectedNode?.type === "folder") renderFolderContents();
}

function scheduleSave() {
  if (!selectedNode) return;
  saveDescription(elements.description.value);
}

async function flushSave() {
  while (pendingSaveRequests.size) {
    await Promise.allSettled([...pendingSaveRequests]);
  }
}

async function refreshBookmarks() {
  const tree = await chrome.bookmarks.getTree();
  nodes = flattenNodes(tree);
  if (selectedNode) {
    const latest = nodes.find(({ id }) => id === selectedNode.id);
    if (latest) {
      selectedNode = latest;
      selectedTarget = { type: latest.type, node: latest };
      if (elements.titleEditor.hidden) elements.title.textContent = latest.title;
      if (latest.type === "bookmark" && elements.url.readOnly) elements.url.value = displayUrl(latest.url);
      if (latest.type === "folder") {
        elements.folderSearch.placeholder = `「${latest.title}」内のLinksを検索`;
        renderFolderContents();
      }
      renderLinks();
    } else {
      navigationStack = [];
      selectedNode = null;
      selectedTarget = null;
      elements.detailView.hidden = true;
      elements.listView.hidden = false;
      renderResults();
      elements.status.textContent = "表示中の項目が削除されました";
      return;
    }
  }
  if (!elements.listView.hidden) renderResults();
}

elements.showBookmarklets.addEventListener("change", () => {
  changeViewSettings({ showBookmarklets: elements.showBookmarklets.checked });
});
elements.sortOrder.addEventListener("change", (event) => {
  if (event.target.name === "sort-order") changeViewSettings({ sortOrder: event.target.value });
});
elements.search.addEventListener("input", renderResults);
elements.folderSearch.addEventListener("input", renderFolderContents);
elements.linksSearch.addEventListener("input", renderLinks);
elements.home.addEventListener("click", goHome);
elements.back.addEventListener("click", () => closeDetail());
elements.title.addEventListener("click", startTitleEditing);
elements.title.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    startTitleEditing();
  }
});
elements.titleEditor.addEventListener("blur", finishTitleEditing);
elements.titleEditor.addEventListener("keydown", (event) => {
  if (event.isComposing || event.keyCode === 229) return;
  if (event.key === "Enter") {
    event.preventDefault();
    finishTitleEditing();
  } else if (event.key === "Escape") {
    event.preventDefault();
    cancelTitleEditing();
  }
});
elements.url.addEventListener("click", startUrlEditing);
elements.url.addEventListener("blur", finishUrlEditing);
elements.url.addEventListener("keydown", (event) => {
  if (event.isComposing || event.keyCode === 229) return;
  if (event.key === "Enter") {
    event.preventDefault();
    if (elements.url.readOnly) startUrlEditing();
    else finishUrlEditing();
  } else if (event.key === "Escape") {
    event.preventDefault();
    cancelUrlEditing();
  }
});
elements.descriptionPreview.addEventListener("click", (event) => {
  if (!event.target.closest(".description-link")) {
    const line = event.target.closest(".description-line");
    startEditing(line ? Number(line.dataset.index) : null);
  }
});
elements.descriptionPreview.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.target.closest(".description-link")) startEditing();
});
for (const event of [
  chrome.bookmarks.onCreated,
  chrome.bookmarks.onChanged,
  chrome.bookmarks.onMoved,
  chrome.bookmarks.onRemoved
]) {
  event.addListener(refreshBookmarks);
}

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local" || !changes.lastOpenedAt) return;
  lastOpenedAt = changes.lastOpenedAt.newValue || {};
  if (viewSettings.sortOrder === "accessed") renderVisibleNodes();
});

chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === "linkedNodeRenamed") applyLinkedNodeRename(message);
});

loadData()
  .then(async () => {
    const openedFolder = await consumePendingFolderTarget();
    if (!openedFolder) {
      renderResults();
      elements.search.focus();
    }
  })
  .catch(() => {
    elements.status.textContent = "ブックマークを読み込めませんでした";
  });
