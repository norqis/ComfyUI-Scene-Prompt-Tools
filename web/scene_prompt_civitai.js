import { requestJSON, identity, value, applyCandidate, captureTarget } from "./scene_prompt_llm.js";
import { SCENE_MODEL_MODES } from "./scene_prompt_state.js";

let settingsModalID = 0;
const SORTS = ["Relevancy", "Highest Rated", "Most Downloaded", "Most Liked", "Most Collected", "Newest"];
const IMAGE_METADATA_KEYS = ["width", "height", "createdAt", "seed", "sampler", "steps", "cfgScale"];
function imageMetadata(...sources) {
    return Object.fromEntries(IMAGE_METADATA_KEYS.flatMap(key => { const value = sources.find(source => source?.[key] != null)?.[key]; return value != null && typeof value !== "object" ? [[key, value]] : []; }));
}
const modals = [];
const searchViews = new WeakMap();
let searchViewGeneration = 0;
export function waitForModalPaint() {
    return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
}
export async function lookupCivitaiByHash(api, sha256) {
    const data = await requestJSON(api, `/scene_prompt/civitai/by-hash?sha256=${encodeURIComponent(sha256)}`);
    if (data?.found === false && data.version === null) return null;
    if (data?.found !== true || typeof data.version?.model?.name !== "string" || !data.version.model.name.trim()) {
        throw new Error("Civitai情報を取得できませんでした。");
    }
    return data.version;
}
function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
}
export function renderCivitaiDescription(html) {
    const template = document.createElement("template");
    template.innerHTML = html || "";
    const allowed = new Set(["P", "DIV", "SPAN", "BR", "PRE", "CODE", "UL", "OL", "LI", "STRONG", "B", "EM", "I", "U", "S",
        "H1", "H2", "H3", "H4", "H5", "H6", "BLOCKQUOTE", "HR", "A"]);
    const blocked = new Set(["SCRIPT", "STYLE", "IFRAME", "OBJECT", "EMBED", "SVG", "MATH", "TEMPLATE", "IMG", "VIDEO", "AUDIO"]);
    const content = element("div", undefined, "pc-civitai-description");
    function append(source, parent) {
        if (source.nodeType === Node.TEXT_NODE) { parent.append(document.createTextNode(source.textContent)); return; }
        if (source.nodeType !== Node.ELEMENT_NODE) return;
        const tag = source.tagName.toUpperCase();
        if (blocked.has(tag)) return;
        let target = parent;
        if (allowed.has(tag)) {
            target = document.createElement(tag.toLowerCase());
            if (tag === "A") {
                let url;
                try { url = new URL(source.getAttribute("href")); } catch (_) { /* Plain text for non-absolute links. */ }
                if (url && ["http:", "https:"].includes(url.protocol)) {
                    target.href = url.href; target.target = "_blank"; target.rel = "noopener noreferrer";
                } else target = document.createElement("span");
            }
            parent.append(target);
        }
        for (const child of source.childNodes) append(child, target);
    }
    for (const child of template.content.childNodes) append(child, content);
    return content;
}
export function openModal(title, onDismiss, focus = document.activeElement, parent = modals.at(-1)) {
    const overlay = element("div", undefined, "pc-lora-overlay");
    const dialog = element("div", undefined, "pc-lora-dialog pc-civitai-dialog");
    dialog.setAttribute("role", "dialog"); dialog.setAttribute("aria-modal", "true");
    const head = element("div", undefined, "pc-lora-head"), heading = element("strong"), close = element("button", "閉じる", "pc-button");
    head.append(heading, close); dialog.append(head); overlay.append(dialog); document.body.append(overlay);
    const modal = { overlay, dialog, head, close, dismiss, parent, busy: false,
        setBusy(value) { this.busy = !!value; dialog.inert = this.busy; close.disabled = this.busy; dialog.setAttribute("aria-busy", String(this.busy)); },
        setTitle(text) { heading.textContent = text; dialog.setAttribute("aria-label", text); } };
    modal.setTitle(title);
    modals.push(modal);
    function updateInert() { for (const entry of modals) entry.overlay.inert = entry !== modals.at(-1); }
    updateInert();
    let closed = false;
    function dismiss() {
        const index = modals.indexOf(modal);
        const descendant = entry => { for (let current = entry; current; current = current.parent) if (current === modal) return true; return false; };
        if (closed || modals.some(entry => descendant(entry) && entry.busy)) return;
        const wasTop = modals.at(-1) === modal;
        closed = true;
        const children = modals.filter(entry => entry !== modal && descendant(entry)).reverse();
        modals.splice(index, 1);
        onDismiss?.();
        for (const child of children) child.dismiss();
        document.removeEventListener("keydown", onKey); overlay.remove();
        updateInert();
        if (wasTop && focus?.isConnected) focus.focus?.();
    }
    function onKey(event) {
        if (modals.at(-1) !== modal) return;
        if (event.key === "Escape") { event.preventDefault(); event.stopImmediatePropagation(); dismiss(); return; }
        if (event.key === "Tab") {
            const controls = [...dialog.querySelectorAll("button,input,select,a[href],[tabindex=\"0\"]")].filter((node) => !node.disabled && node.getClientRects().length && !node.closest("[inert]"));
            const first = controls[0], last = controls.at(-1);
            if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
            else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
        }
    }
    close.onclick = dismiss; overlay.onclick = (event) => { if (event.target === overlay && modals.at(-1) === modal) dismiss(); };
    document.addEventListener("keydown", onKey); close.focus();
    return modal;
}
export function showAPIError(error, query, retry) {
    const modal = openModal("取得に失敗しました");
    modal.dialog.append(element("p", `検索・説明: ${query || "—"}`), element("p", error.message, "pc-civitai-error"));
    const button = element("button", "再試行", "pc-button");
    button.onclick = () => { modal.dismiss(); void retry(); }; modal.dialog.append(button);
    return modal;
}
export function openCivitaiAuth({ api, host = "civitai.red", onAuthenticated, onStatusChanged }) {
    const controller = new AbortController();
    let serial = 0, busy = false;
    const modal = openModal("Civitai 認証", () => { serial++; controller.abort(); key.value = ""; });
    const heading = element("p", "Civitai APIキー認証"), issue = element("a", "公式サイトでAPIキーを発行"), key = element("input"), status = element("p", "読み込み中…"),
        authenticate = element("button", "認証", "pc-button"), clear = element("button", "認証解除", "pc-button"), form = element("form");
    issue.href = "https://civitai.com/user/account"; issue.target = "_blank"; issue.rel = "noopener noreferrer";
    key.type = "password"; key.autocomplete = "off"; key.setAttribute("aria-label", "Civitai APIキー");
    key.placeholder = "APIキー（保存済みなら空欄で再確認）";
    const note = element("p", "APIキーはこのComfyUIユーザー領域に保存され、暗号化はされません。");
    clear.type = "button"; clear.hidden = true;
    form.append(heading, issue, key, note, authenticate, clear); modal.dialog.append(form, status);
    const current = value => !controller.signal.aborted && serial === value;
    function show(data) { status.textContent = data.configured ? `保存済み: ${data.username || "Civitai"}` : "未認証"; clear.hidden = !data.configured; }
    const readSerial = ++serial;
    requestJSON(api, "/scene_prompt/civitai/auth", undefined, { signal: controller.signal, cache: "no-store" })
        .then(data => { if (current(readSerial)) show(data); }).catch(error => { if (current(readSerial)) status.textContent = error.message; });
    async function submit(removing) {
        if (busy) return;
        const requestedSerial = ++serial;
        busy = true; authenticate.disabled = true; clear.disabled = true;
        try {
            const data = await requestJSON(api, removing ? "/scene_prompt/civitai/auth/clear" : "/scene_prompt/civitai/auth",
                removing ? {} : { api_key: key.value, host }, { signal: controller.signal, cache: "no-store" });
            if (!current(requestedSerial)) return;
            key.value = ""; show(data); onStatusChanged?.(data);
            if (!removing) { onAuthenticated?.(data); modal.dismiss(); }
        } catch (error) { if (current(requestedSerial)) status.textContent = error.message; }
        finally { busy = false; authenticate.disabled = false; clear.disabled = false; }
    }
    form.onsubmit = event => { event.preventDefault(); void submit(false); };
    clear.onclick = () => void submit(true);
    key.focus(); return modal;
}
function showCivitaiRequestError(error, { api, host, query, retry, isCurrent, onStatusChanged, retryLabel = "再取得", title = "取得に失敗しました" }) {
    const modal = openModal(title), status = element("p", error.message, "pc-civitai-error"), again = element("button", "再試行", "pc-button");
    modal.dialog.append(element("p", `検索・説明: ${query || "—"}`), status, again);
    again.onclick = () => { modal.dismiss(); if (isCurrent()) void retry(); };
    if (error.status === 401 && error.code !== "civitai_download_disabled") {
        again.hidden = true;
        const auth = element("button", "認証", "pc-button");
        auth.onclick = () => {
            if (!isCurrent()) return;
            openCivitaiAuth({ api, host, onStatusChanged: data => { if (isCurrent() && modal.overlay.isConnected) onStatusChanged?.(data); }, onAuthenticated: () => {
                if (!isCurrent() || !modal.overlay.isConnected) return;
                status.textContent = `認証しました。${retryLabel}してください。`; again.textContent = retryLabel; again.hidden = false;
            } });
        };
        modal.dialog.append(auth);
    }
    return modal;
}
function galleryScope(api) {
    const controller = new AbortController(), promises = new Map(), pending = [];
    let active = 0;
    function pump() {
        while (!controller.signal.aborted && active < 3 && pending.length) {
            const job = pending.shift(); active++;
            requestJSON(api, `/scene_prompt/civitai/gallery?${new URLSearchParams(job.query)}`, undefined, { signal: controller.signal })
                .then(job.resolve, job.reject).finally(() => { active--; pump(); });
        }
    }
    return {
        get(host, versionID, cursor) {
            const key = `${host}/${versionID}/${cursor || ""}`;
            if (!promises.has(key)) {
                const query = { host, version_id: versionID }; if (cursor) query.cursor = cursor;
                const promise = new Promise((resolve, reject) => { pending.push({ query, resolve, reject }); pump(); });
                promises.set(key, promise);
                promise.catch(() => { if (promises.get(key) === promise) promises.delete(key); });
            }
            return promises.get(key);
        },
        close() {
            controller.abort();
            for (const job of pending.splice(0)) job.reject(new DOMException("Closed", "AbortError"));
            promises.clear();
        },
    };
}
function appendGallery(gallery, incoming) {
    const ids = new Set(gallery.filter(image => image.id).map(image => image.id)), urls = new Set(gallery.map(image => image.url));
    for (const image of incoming || []) {
        if (!image?.url || ids.has(image.id) || urls.has(image.url)) continue;
        gallery.push(image); if (image.id) ids.add(image.id); urls.add(image.url);
    }
}
function imageInformation(preview, host) {
    const flatMeta = preview.meta || {}, nestedMeta = flatMeta.meta && typeof flatMeta.meta === "object" ? flatMeta.meta : {};
    let meta = flatMeta;
    if (meta.meta && typeof meta.meta === "object") meta = { ...meta, ...meta.meta };
    const resources = meta.resources || meta.civitaiResources || [];
    return { resources: Array.isArray(resources) ? resources.filter(resource => resource && typeof resource === "object").map(resource => {
        const model = resource.model || {}, modelID = model.id || resource.modelId, versionID = resource.modelVersionId ?? resource.id;
        return { name: model.name || resource.name, version_name: model.name ? resource.name : "", type: model.type || resource.type,
            strength: resource.strength ?? resource.weight,
            ...(Number.isSafeInteger(modelID) && modelID > 0 ? { url: `https://${host}/models/${modelID}${Number.isSafeInteger(versionID) && versionID > 0 ? `?modelVersionId=${versionID}` : ""}` } : {}) };
    }) : [], prompt: meta.prompt ?? meta.positive,
        negative_prompt: meta.negativePrompt ?? meta.negative_prompt ?? meta.negative, tags: meta.tags ?? meta.tag,
        other: imageMetadata(nestedMeta, flatMeta, preview) };
}
function displayValue(value) {
    if (value == null || value === "" || Array.isArray(value) && !value.length) return "公開情報なし";
    return typeof value === "object" ? JSON.stringify(value, null, 2) : String(value);
}
export function openCivitaiImage({ api, preview, index, host }) {
    const request = new AbortController(), modal = openModal(`Civitai Image #${index + 1}`, () => request.abort());
    modal.dialog.classList.add("pc-civitai-image-dialog");
    const layout = element("div", undefined, "pc-civitai-image-layout"), image = element("img"), information = element("section", undefined, "pc-civitai-generation-data");
    image.src = preview.url; image.alt = `Civitai Image #${index + 1}`;
    layout.append(image, information); modal.dialog.append(layout);
    function render(data) {
        information.replaceChildren(element("h2", "GENERATION DATA"));
        if (data.partial) information.append(element("p", "一部の生成情報を取得できませんでした。公開画像の情報を表示しています。"));
        for (const [heading, value] of [["RESOURCES USED", data.resources], ["PROMPT", data.prompt], ["TAG", data.tags], ["NEGATIVE PROMPT", data.negative_prompt]]) {
            const section = element("section"); section.append(element("h3", heading));
            if (heading === "RESOURCES USED" && Array.isArray(value) && value.length) {
                for (const resource of value) {
                    const row = element("div", undefined, "pc-civitai-resource"), name = element("span", resource.name || "公開情報なし");
                    if (resource.url) { const link = element("a", name.textContent); link.href = resource.url; link.target = "_blank"; link.rel = "noopener noreferrer"; row.append(link); }
                    else row.append(name);
                    row.append(element("span", [resource.version_name, resource.type, resource.strength == null ? "" : `Strength: ${resource.strength}`].filter(Boolean).join(" · ")));
                    section.append(row);
                }
            } else if (heading === "TAG") {
                const tags = typeof value === "string" ? [value] : Array.isArray(value) ? value.flatMap(tag => typeof tag === "string" ? [tag] : tag && typeof tag.name === "string" ? [tag.name] : []) : [];
                const chips = element("div", undefined, "pc-civitai-tags");
                for (const tag of tags) chips.append(element("span", tag, "pc-civitai-tag"));
                section.append(tags.length ? chips : element("p", "公開情報なし"));
            } else if (["PROMPT", "NEGATIVE PROMPT"].includes(heading)) { const pre = element("pre", undefined, "pc-civitai-prompt"), code = element("code", displayValue(value)); pre.append(code); section.append(pre); }
            else section.append(element("p", "公開情報なし"));
            information.append(section);
        }
        information.append(element("h3", "OTHER METADATA"));
        const entries = Object.entries(imageMetadata(data.other));
        if (!entries.length) information.append(element("p", "公開情報なし"));
        for (const [key, value] of entries) information.append(element("p", `${key}: ${displayValue(value)}`));
    }
    render(imageInformation(preview, host));
    const status = element("p");
    async function load() {
        status.replaceChildren(document.createTextNode("読み込み中…")); information.prepend(status);
        try {
            const data = await requestJSON(api, `/scene_prompt/civitai/image?${new URLSearchParams({ image_id: preview.id, host })}`, undefined, { signal: request.signal });
            if (!request.signal.aborted) render(data);
        } catch (error) {
            if (request.signal.aborted) return;
            status.textContent = `生成情報を取得できませんでした。 ${error.message}`;
            if (error.status === 401) showCivitaiRequestError(error, { api, host, query: "画像の生成情報", retryLabel: "再試行", retry: load, isCurrent: () => !request.signal.aborted });
            else { const retry = element("button", "再試行", "pc-button"); retry.onclick = () => { status.remove(); void load(); }; status.append(retry); }
        }
    }
    if (preview.id) void load();
    return modal;
}
function openCivitaiDownload({ api, item, isCurrent, acquire, onStale }) {
    const controller = new AbortController();
    const modal = openModal("LoRAを取得", () => controller.abort());
    const label = element("label", "保存先", "pc-civitai-directory-label"), combo = element("div", undefined, "pc-civitai-directory"), input = element("input"),
        toggle = element("button", "▼", "pc-button"), list = element("div", undefined, "pc-civitai-directory-list"), status = element("p", "保存先を読み込み中…"),
        actions = element("div", undefined, "pc-civitai-download-actions"), download = element("button", "取得", "pc-button"), select = element("button", "取得して選択", "pc-button");
    const path = String(item.lora_name || "").replaceAll("\\", "/");
    const filenameLabel = element("label", "ファイル名（.safetensors を含む）", "pc-civitai-filename-label"), filenameInput = element("input"),
        filenameError = element("p", "", "pc-civitai-filename-error"), required = element("span", " *", "pc-required-star");
    filenameInput.type = "text"; filenameInput.name = "filename"; filenameInput.required = true; filenameInput.spellcheck = false; filenameInput.setAttribute("aria-invalid", "false");
    filenameInput.setAttribute("autocorrect", "off"); filenameInput.setAttribute("autocapitalize", "none");
    filenameInput.id = `pc-civitai-filename-${++settingsModalID}`; filenameLabel.htmlFor = filenameInput.id;
    filenameInput.value = path && (item.acquired || item.owned) ? path.slice(path.lastIndexOf("/") + 1) : item.file_name;
    required.setAttribute("aria-hidden", "true"); filenameLabel.append(required);
    filenameError.id = `${filenameInput.id}-error`; filenameError.hidden = true;
    let filenameEdited = false;
    function filenameMessage(name) {
        const extension = ".safetensors";
        if (!name.toLowerCase().endsWith(extension) || /^[.]*$/u.test(name.slice(0, -extension.length))) return "名前と拡張子 .safetensors を入力してください。";
        if (/[<>:"/\\|?*\x00-\x1f]/u.test(name) || /[. ]$/u.test(name) || /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[1-9¹²³]|LPT[1-9¹²³]) *(?:\.|$)/iu.test(name)) return "保存できるファイル名を入力してください。パスや禁止文字・予約名は使えません。";
        if (/[\uD800-\uDFFF]/u.test(name)) return "ファイル名に無効な文字が含まれています。";
        return name.length > 255 ? "ファイル名は拡張子を含めて255文字以内にしてください（絵文字などは2文字分）。" : "";
    }
    function validateFilename(name) {
        const message = filenameMessage(name);
        filenameInput.setCustomValidity(message); filenameInput.setAttribute("aria-invalid", String(Boolean(message)));
        filenameError.textContent = message; filenameError.hidden = !message;
        if (message) filenameInput.setAttribute("aria-describedby", filenameError.id); else filenameInput.removeAttribute("aria-describedby");
        return !message;
    }
    filenameInput.addEventListener("input", () => {
        filenameEdited = true; filenameInput.setCustomValidity(""); filenameInput.setAttribute("aria-invalid", "false"); filenameInput.removeAttribute("aria-describedby"); filenameError.hidden = true;
    });
    filenameInput.addEventListener("blur", () => { if (filenameEdited) validateFilename(filenameInput.value); });
    input.value = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : item.acquired ? "" : "llm";
    input.setAttribute("role", "combobox"); input.setAttribute("aria-label", "保存先"); input.setAttribute("aria-expanded", "false"); input.setAttribute("aria-autocomplete", "list");
    list.id = `pc-civitai-directories-${++settingsModalID}`; list.setAttribute("role", "listbox"); list.hidden = true; input.setAttribute("aria-controls", list.id);
    toggle.setAttribute("aria-label", "保存先を選択");
    let directories = [], active = -1, busy = false;
    const current = () => modal.overlay.isConnected && isCurrent();
    function popup(show) { list.hidden = !show; input.setAttribute("aria-expanded", String(show)); }
    function highlight(index) {
        active = Math.max(0, Math.min(index, directories.length - 1));
        for (const [i, option] of [...list.children].entries()) option.setAttribute("aria-selected", String(i === active));
        const option = list.children[active]; if (option) { input.setAttribute("aria-activedescendant", option.id); option.scrollIntoView({ block: "nearest" }); }
    }
    function choose(index) { input.value = directories[index]; popup(false); input.focus(); }
    toggle.onclick = () => { popup(list.hidden); if (!list.hidden) highlight(Math.max(0, directories.indexOf(input.value))); input.focus(); };
    input.addEventListener("keydown", event => {
        if (event.key === "Escape" && !list.hidden) { event.preventDefault(); event.stopImmediatePropagation(); popup(false); }
        else if (["ArrowDown", "ArrowUp"].includes(event.key) && directories.length) { event.preventDefault(); popup(true); highlight(active + (event.key === "ArrowDown" ? 1 : -1)); }
        else if (event.key === "Enter" && !list.hidden && active >= 0) { event.preventDefault(); choose(active); }
    });
    input.addEventListener("input", () => { active = -1; input.removeAttribute("aria-activedescendant"); });
    async function load() {
        status.textContent = "保存先を読み込み中…";
        try {
            const data = await requestJSON(api, "/scene_prompt/civitai/directories", undefined, { signal: controller.signal });
            if (!current()) return;
            directories = data.directories; list.replaceChildren();
            const lastChild = new Map();
            for (const path of directories) if (path) lastChild.set(path.split("/").slice(0, -1).join("/"), path);
            for (const [index, path] of directories.entries()) {
                const option = element("div", undefined, "pc-civitai-directory-option"); option.setAttribute("role", "option"); option.setAttribute("aria-label", path || "ルート"); option.id = `${list.id}-${index}`;
                if (!path) option.textContent = "ルート";
                else {
                    const parts = path.split("/"), prefix = parts.slice(0, -1).map((_, depth) => {
                        const parent = parts.slice(0, depth).join("/"), branch = parts.slice(0, depth + 1).join("/");
                        return lastChild.get(parent) !== branch ? "│  " : "   ";
                    }).join("");
                    const parent = parts.slice(0, -1).join("/");
                    option.textContent = `${prefix}${lastChild.get(parent) === path ? "└─ " : "├─ "}${parts.at(-1)}`;
                }
                option.onclick = () => choose(index); list.append(option);
            }
            status.textContent = "空欄はLoRAフォルダ直下。新しい保存先も入力できます。";
        } catch (error) { if (current()) { status.replaceChildren(element("span", error.message)); const retry = element("button", "再試行", "pc-button"); retry.onclick = () => void load(); status.append(retry); } }
    }
    const progress = element("progress"), transferred = element("p", "", "pc-civitai-download-progress");
    progress.hidden = transferred.hidden = true;
    function updateProgress({ received, total }) {
        if (!Number.isSafeInteger(received) || received < 0) return;
        progress.hidden = transferred.hidden = false;
        const bytes = number => `${new Intl.NumberFormat("en-US").format(number)} bytes`;
        if (Number.isSafeInteger(total) && total >= 0) {
            progress.max = total || 1; progress.value = total ? Math.min(received, total) : 1;
            transferred.textContent = received >= total ? "100% · 確認・保存中…" : `${Math.floor(received / total * 100)}% · ${bytes(received)} / ${bytes(total)}`;
        } else { progress.removeAttribute("value"); transferred.textContent = `${bytes(received)} 取得済み`; }
    }
    async function run(apply, directory = input.value, filename = filenameInput.value, existingAction = "ask", existingName = "") {
        if (busy || !current()) return;
        if (!validateFilename(filename)) { filenameInput.reportValidity(); return; }
        popup(false); busy = true; modal.setBusy(true);
        download.disabled = select.disabled = input.disabled = filenameInput.disabled = toggle.disabled = true; status.textContent = "取得中…";
        let failure, acquired;
        updateProgress({ received: 0, total: null });
        try { acquired = await acquire({ apply, directory, filename, existingAction, existingName, isCurrent: current, onProgress: updateProgress }); }
        catch (error) { failure = error; }
        finally {
            busy = false; modal.setBusy(false);
            download.disabled = select.disabled = input.disabled = filenameInput.disabled = toggle.disabled = false;
        }
        if (!current() || acquired === false) { modal.dismiss(); onStale?.(); return; }
        if (failure?.code === "civitai_file_exists" && failure.existing_name) {
            status.textContent = "同名ファイルが存在します。操作を選択してください。"; progress.hidden = transferred.hidden = true;
            const confirmation = openModal("既に存在します。再取得しますか？", undefined, modal.close, modal);
            confirmation.dialog.append(element("p", failure.existing_name));
            const actions = element("div", undefined, "pc-civitai-download-actions");
            for (const [label, action, shouldApply] of [["キャンセル", null, false], ["選択のみ", "select", true], ["再取得", "replace", apply]]) {
                const button = element("button", label, "pc-button");
                button.onclick = () => { confirmation.dismiss(); if (action && current()) void run(shouldApply, directory, filename, action, failure.existing_name); };
                actions.append(button);
            }
            confirmation.dialog.append(actions);
        }
        else if (failure) showCivitaiRequestError(failure, { api, host: item.downloadHost, query: item.name, retry: () => run(apply, directory, filename, existingAction, existingName), isCurrent: current });
        else modal.dismiss();
    }
    download.onclick = () => void run(false); select.onclick = () => void run(true);
    combo.append(input, toggle, list); label.append(combo); actions.append(download, select); modal.dialog.append(label, filenameLabel, filenameInput, filenameError, status, progress, transferred, actions); input.focus(); void load(); return modal;
}
export function openCivitaiDelete({ api, item, owner, onDeleted, isCurrent = () => true }) {
    const modal = openModal("LoRAを削除"), status = element("p", "", "pc-civitai-status");
    const cancel = element("button", "キャンセル", "pc-button"), remove = element("button", "削除", "pc-button pc-civitai-delete");
    cancel.type = remove.type = "button"; cancel.onclick = modal.dismiss;
    status.setAttribute("role", "status");
    modal.dialog.append(element("p", `${item.path} をローカルから削除します。この操作は元に戻せません。`), status, cancel, remove);
    remove.onclick = async () => {
        if (!isCurrent()) { status.textContent = "対象が変わりました。詳細を開き直してください。"; return; }
        modal.setBusy(true); owner?.setBusy(true);
        try {
            const result = await requestJSON(api, "/scene_prompt/loras/delete", { name: item.path, file_revision: item.file_revision });
            await onDeleted(result, isCurrent);
            modal.setBusy(false); owner?.setBusy(false); modal.dismiss();
        } catch (error) { status.textContent = error.message; }
        finally { modal.setBusy(false); owner?.setBusy(false); }
    };
    cancel.focus(); return modal;
}
function renderCivitaiDetail({ container, item, host, scope, api, onAuthor, onSelect, onDelete, onChoose, isCurrent }) {
    container.replaceChildren(element("h2", item.name || "公開情報なし"), element("p", item.version_name || "公開情報なし"));
    const gallery = [...(Array.isArray(item.gallery) ? item.gallery : item.image_url ? [{ url: item.image_url }] : [])];
    const images = element("div", undefined, "pc-civitai-gallery"), pages = element("div", undefined, "pc-civitai-pages"),
        previous = element("button", "Previous", "pc-button"), next = element("button", "Next", "pc-button"), page = element("span"),
        more = element("button", "Load more", "pc-button"), galleryStatus = element("div", undefined, "pc-civitai-status");
    let offset = 0, cursor = item.next_cursor || null, busy = false;
    function renderImages() {
        images.replaceChildren();
        if (!gallery.length) images.append(element("p", "プレビュー画像はありません。"));
        for (const [slot, preview] of gallery.slice(offset, offset + 2).entries()) {
            const button = element("button", undefined, "pc-civitai-image-button"), image = element("img");
            button.type = "button"; button.setAttribute("aria-label", `Civitai Image #${offset + slot + 1}`);
            image.src = preview.url; image.alt = item.name || "Civitai preview";
            if (preview.width > 0 && preview.height > 0) image.style.aspectRatio = `${preview.width} / ${preview.height}`;
            button.append(image); button.onclick = () => openCivitaiImage({ api, preview, index: offset + slot, host }); images.append(button);
        }
        previous.disabled = offset === 0; next.disabled = offset + 2 >= gallery.length;
        page.textContent = gallery.length ? `${offset + 1}–${Math.min(offset + 2, gallery.length)} / ${gallery.length}` : "0 / 0";
        more.hidden = !cursor;
    }
    async function loadGallery(nextCursor) {
        if (busy) return; busy = true; more.disabled = true; galleryStatus.textContent = "画像を読み込み中…";
        try {
            const result = await scope.get(host, item.version_id, nextCursor);
            if (!isCurrent()) return;
            appendGallery(gallery, result.items); cursor = result.next_cursor || null;
            item.gallery = gallery.slice(); item.image_url = gallery[0]?.url || ""; item.next_cursor = cursor;
            galleryStatus.replaceChildren(); renderImages();
        } catch (error) {
            if (!isCurrent()) return;
            galleryStatus.replaceChildren(element("span", `画像を取得できませんでした。 ${error.message}`));
            const retry = element("button", "再試行", "pc-button"); retry.onclick = () => void loadGallery(nextCursor); galleryStatus.append(retry);
            if (error.status === 401) showCivitaiRequestError(error, { api, host, query: item.name, retryLabel: "再試行", retry: () => loadGallery(nextCursor), isCurrent });
        } finally { busy = false; more.disabled = false; }
    }
    previous.onclick = () => { offset -= 2; renderImages(); }; next.onclick = () => { offset += 2; renderImages(); };
    more.onclick = () => void loadGallery(cursor);
    pages.append(previous, page, next, more); container.append(images, pages, galleryStatus); renderImages();
    if (!gallery.length) void loadGallery();
    const metadata = element("dl", undefined, "pc-civitai-metadata");
    function field(label, content) {
        const body = element("dd");
        if (content instanceof Node) body.append(content);
        else body.textContent = displayValue(content);
        const row = element("div", undefined, "pc-civitai-metadata-row");
        row.append(element("dt", label), body);
        metadata.append(row);
    }
    function stats(data) { return Object.entries({ downloadCount: "Downloads", thumbsUpCount: "Likes", favoriteCount: "Favorites", collectedCount: "Collected", rating: "Rating", ratingCount: "Ratings", commentCount: "Comments", tippedAmountCount: "Tips" }).filter(([key]) => data?.[key] != null).map(([key, label]) => `${label}: ${data[key]}`).join(" · "); }
    if (item.creator_name && onAuthor) {
        const author = element("button", item.creator_name, "pc-button pc-civitai-author"); author.type = "button";
        author.onclick = () => { if (isCurrent()) onAuthor(item.creator_name); }; field("AUTHOR", author);
    } else field("AUTHOR", item.creator_name);
    field("UPDATED", item.updated_at);
    field("BASE MODEL", item.base_model); field("TRIGGER WORDS", (item.triggers || []).join(", "));
    for (const [label, html] of [["DESCRIPTION", item.description], ["VERSION DESCRIPTION", item.version_description]]) {
        const description = renderCivitaiDescription(html);
        field(label, description.textContent.trim() ? description : "");
    }
    field("PUBLISHED", item.published_at); field("MODEL STATS", stats(item.model_stats || item.stats)); field("VERSION STATS", stats(item.version_stats));
    if (item.file_name) field("FILE", `${item.file_name} · ${Number(item.size_kb || 0).toLocaleString()} KB`);
    container.append(metadata);
    const actions = element("div", undefined, "pc-civitai-detail-actions"), source = element("a", "公式サイトを開く");
    source.href = `https://${host}/models/${item.model_id}?modelVersionId=${item.version_id}`; source.target = "_blank"; source.rel = "noopener noreferrer";
    if (onChoose) {
        const choose = element("button", "取得", "pc-button");
        choose.onclick = () => onChoose(choose); actions.append(choose);
    }
    const select = element("button", "選択する", "pc-button pc-civitai-select"), selectionStatus = element("p", "", "pc-civitai-status");
    select.type = "button"; selectionStatus.setAttribute("role", "status");
    select.onclick = async () => {
        if (!isCurrent()) return;
        select.disabled = true; selectionStatus.textContent = "";
        try { await onSelect(); }
        catch (error) { if (isCurrent()) selectionStatus.textContent = error.message; }
        finally { select.disabled = false; }
    };
    const remove = element("button", "削除", "pc-button pc-civitai-delete"); remove.type = "button"; remove.onclick = onDelete;
    const updateSelection = () => {
        select.hidden = !onSelect || !item.lora_name || !item.file_revision || item.local_file?.file_revision !== item.file_revision;
        remove.hidden = !onDelete || !item.local_file?.file_revision;
        if (item.deleted) selectionStatus.textContent = "ローカルのLoRAを削除しました。選択中のファイル名は変更していません。";
        else if (item.local_error) selectionStatus.textContent = item.local_error;
        else selectionStatus.textContent = "";
    };
    updateSelection(); actions.append(select, remove, source); container.append(actions, selectionStatus);
    return updateSelection;
}
export function openCivitaiDetail({ api, modelID, versionID, host = "civitai.red", onAuthor, onSelect, onDeleted, localItem, parent, focus, isCurrent = () => true }) {
    const request = new AbortController(), scope = galleryScope(api);
    const current = () => !request.signal.aborted && isCurrent();
    const modal = openModal("Civitai Detail", () => { request.abort(); scope.close(); }, focus, parent);
    modal.dialog.classList.add("pc-civitai-detail-dialog");
    const back = element("button", "戻る", "pc-button"); back.type = "button"; back.onclick = modal.dismiss; modal.head.prepend(back); back.focus();
    const container = element("div", undefined, "pc-civitai-detail"); modal.dialog.append(container);
    async function load() {
        container.replaceChildren(element("p", "読み込み中…"));
        try {
            const item = await requestJSON(api, `/scene_prompt/civitai/details?${new URLSearchParams({ model_id: modelID, version_id: versionID, host })}`, undefined, { signal: request.signal });
            if (request.signal.aborted) return;
            const detailItem = { ...item, lora_name: localItem?.path, file_revision: localItem?.file_revision, local_file: localItem };
            const update = renderCivitaiDetail({ container, item: detailItem, host, scope, api, onSelect,
                onDelete: onDeleted && (() => openCivitaiDelete({ api, item: localItem, owner: modal, isCurrent: current,
                    onDeleted: async (result, ownsUI) => { await onDeleted(result, ownsUI); if (!ownsUI()) return; detailItem.lora_name = ""; detailItem.local_file = null; detailItem.deleted = true; update(); } })),
                onAuthor: onAuthor && (author => { modal.dismiss(); onAuthor(author, host); }), isCurrent: current });
        } catch (error) {
            if (request.signal.aborted) return;
            container.replaceChildren(element("p", error.message));
            const retry = element("button", "再試行", "pc-button");
            retry.onclick = () => void load(); container.append(retry);
            if (error.status === 401) showCivitaiRequestError(error, { api, host, query: "モデルの詳細", retryLabel: "再試行", retry: load, isCurrent: () => !request.signal.aborted });
        }
    }
    void load(); return modal;
}
export function openCivitaiSearch({ node, api, refresh, onAcquired, getCatalog, onDeleted, initialSearch, activeGraph = () => node.graph,
    beginChange = (graph) => graph.beforeChange?.(), endChange = (graph) => graph.afterChange?.() }) {
    const cached = searchViews.get(node), state = { ...(cached?.draft || node.properties?.scene_civitai || {}), ...initialSearch };
    const generation = ++searchViewGeneration;
    searchViews.set(node, { ...cached, generation });
    let authRevision = 0, authRequest, gate = "checking";
    let revision = 0, detailRevision = 0, currentResult = null, activeDetail = null, downloadBusy = false, searchBusy = false, searchRequest, optionsRequest, ownershipRequest;
    const hostOptions = new Map(Object.entries(cached?.hostOptions || {}));
    let gridPosition = cached?.gridPosition || { left: 0, top: 0, modal: 0 };
    function saveView() {
        if (searchViews.get(node)?.generation !== generation) return;
        const result = currentResult ? structuredClone({ snapshot: currentResult.snapshot, offset: currentResult.offset, nextOffset: currentResult.nextOffset,
            items: currentResult.items.map(item => ({ ...item, gallery: (item.gallery || []).map(({ id, url, width, height, createdAt }) => ({ id, url, width, height, createdAt })) })) }) : null;
        searchViews.set(node, { generation, draft: snapshot(), lastSuccessfulResult: result, gridPosition: { ...gridPosition }, hostOptions: structuredClone(Object.fromEntries(hostOptions)) });
    }
    const modal = openModal("Civitai Search", () => {
        revision++; detailRevision++;
        if (!list.hidden) gridPosition = { left: list.scrollLeft, top: list.scrollTop, modal: modal.dialog.scrollTop };
        saveView(); authRevision++; authRequest?.abort(); searchRequest?.abort(); optionsRequest?.abort(); ownershipRequest?.abort(); currentResult?.scope.close(); observer.disconnect(); currentResult = null;
        list.replaceChildren(); detail.replaceChildren();
        if (!modals.some(entry => entry.ownerNode === node)) node.sceneCivitaiSearchCleanup = null;
    }, document.activeElement, null);
    modal.ownerNode = node;
    node.sceneCivitaiSearchCleanup = () => { for (const entry of modals.filter(entry => entry.ownerNode === node).reverse()) entry.dismiss(); };
    modal.dialog.classList.add("pc-civitai-search-dialog");
    const authentication = element("button", "認証", "pc-button"); authentication.onclick = () => openCivitaiAuth({ api, host: host.value, onStatusChanged: authenticationChanged });
    const headActions = element("div", undefined, "pc-lora-head-actions"); headActions.append(authentication, modal.close); modal.head.append(headActions);
    const backButton = element("button", "戻る", "pc-button"); backButton.type = "button"; backButton.hidden = true; modal.head.prepend(backButton);
    function searchHeader() { backButton.hidden = true; authentication.hidden = false; activeDetail = null; }
    const controls = element("div", undefined, "pc-civitai-controls"), searchType = element("select"), query = element("input"), sort = element("select"), model = element("select"), host = element("select"), modelType = element("select"), category = element("select");
    query.type = "search"; query.value = state.query || ""; query.placeholder = "モデルを検索"; query.setAttribute("aria-label", "検索語");
    function options(select, label, names, selected) { select.replaceChildren(); select.setAttribute("aria-label", label); for (const name of names) { const option = element("option", name); option.value = name; select.append(option); } select.value = names.includes(selected) ? selected : names[0]; }
    options(searchType, "検索対象", ["Models", "Users"], state.search_type);
    options(sort, "並び順", SORTS, state.sort || "Most Downloaded"); options(model, "Base Model", SCENE_MODEL_MODES, value(node, "model_mode")); options(host, "接続先", ["civitai.red", "civitai.com"], state.host);
    const allModels = element("option", "All"); allModels.value = ""; model.prepend(allModels);
    if (state.model_mode !== undefined) model.value = state.model_mode;
    options(modelType, "Model Type", [state.model_type || "LORA"], state.model_type || "LORA");
    if (modelType.options[0].value === "LORA") modelType.options[0].textContent = "LoRA";
    function setCategories(names, selected = category.value, authoritative = false) {
        if (authoritative && !names.includes(selected)) selected = "";
        options(category, "Category", ["", ...new Set([...names, ...(selected ? [selected] : [])])], selected);
        category.options[0].textContent = "Category";
    }
    setCategories([], state.category || "");
    let optionsReady;
    function loadOptions(retry = false) {
        const selectedHost = host.value;
        if (selectedHost === "civitai.red" && gate !== "configured") return Promise.resolve(false);
        if (!retry && optionsReady?.host === selectedHost && !optionsReady.request.signal.aborted) return optionsReady.promise;
        optionsRequest?.abort(); const request = new AbortController(); optionsRequest = request;
        const operation = { host: selectedHost, request }; optionsReady = operation;
        operation.promise = (async () => {
            try {
                let data = hostOptions.get(selectedHost);
                if (!data) {
                    data = await requestJSON(api, `/scene_prompt/civitai/options?${new URLSearchParams({ host: selectedHost })}`, undefined, { signal: request.signal });
                    if (request.signal.aborted || optionsRequest !== request || !gateCurrent() || selectedHost !== host.value) return false;
                    hostOptions.set(selectedHost, data);
                }
                if (!gateCurrent() || selectedHost !== host.value) return false;
                options(modelType, "Model Type", data.model_types, modelType.value);
                for (const option of modelType.options) if (option.value === "LORA") option.textContent = "LoRA";
                const categories = data.categories || [];
                setCategories(categories, category.value, Boolean(categories.length || selectedHost !== "civitai.red" || gate === "configured"));
                if (currentResult) {
                    if (JSON.stringify(snapshot()) !== JSON.stringify(currentResult.snapshot)) status.textContent = "前回成功した条件の検索結果";
                    else if (status.textContent === "前回成功した条件の検索結果") status.textContent = "";
                }
                return true;
            } catch (error) {
                if (!request.signal.aborted && selectedHost === host.value && gateCurrent()) {
                    if (error.status === 401) showCivitaiRequestError(error, { api, host: selectedHost, query: "Civitai options", retryLabel: "再試行", retry: () => void loadOptions(true), onStatusChanged: authenticationChanged, isCurrent: () => gateCurrent() && selectedHost === host.value });
                    else showAPIError(error, "Civitai options", () => void loadOptions(true));
                }
                return false;
            }
        })();
        return operation.promise;
    }
    const search = element("button", "検索", "pc-button"), status = element("p", "", "pc-civitai-status"), ownershipStatus = element("p", "", "pc-civitai-status pc-civitai-ownership-status"), list = element("div", undefined, "pc-civitai-results"), detail = element("div", undefined, "pc-civitai-detail");
    const pager = element("nav", undefined, "pc-civitai-pagination"), previous = element("button", "前へ", "pc-button"), next = element("button", "次へ", "pc-button"), pageInfo = element("span");
    pager.setAttribute("aria-label", "検索結果のページ"); pageInfo.setAttribute("aria-live", "polite"); previous.type = next.type = "button"; pager.append(previous, pageInfo, next);
    function updatePager() {
        pager.hidden = !currentResult || !detail.hidden || host.value === "civitai.red" && gate !== "configured";
        previous.disabled = searchBusy || !currentResult || currentResult.offset === 0;
        next.disabled = searchBusy || !currentResult || currentResult.nextOffset == null;
        pageInfo.textContent = currentResult ? `${Math.floor(currentResult.offset / 30) + 1}ページ · ${currentResult.items.length}件表示` : "";
    }
    previous.onclick = () => { if (!previous.disabled) void load(currentResult.snapshot, Math.max(0, currentResult.offset - 30)); };
    next.onclick = () => { if (!next.disabled) void load(currentResult.snapshot, currentResult.nextOffset); };
    status.setAttribute("role", "status"); ownershipStatus.setAttribute("aria-live", "polite"); detail.hidden = true;
    controls.append(searchType, query, host, model, modelType, category, sort, search); modal.dialog.append(controls, status, ownershipStatus, pager, list, detail);
    const snapshot = () => Object.freeze({ search_type: searchType.value, query: query.value.trim(), sort: sort.value, host: host.value, model_mode: model.value, model_type: modelType.value, category: category.value.trim() });
    const authNotice = element("p", undefined, "pc-civitai-status"); controls.after(authNotice);
    const gateCurrent = () => modal.overlay.isConnected && searchViews.get(node)?.generation === generation;
    function setGate(next) {
        const wasBlocked = gate !== "configured";
        gate = next; const blocked = host.value === "civitai.red" && gate !== "configured";
        search.disabled = blocked;
        updatePager();
        authNotice.replaceChildren();
        if (!blocked) { if (detail.hidden) list.hidden = false; if (wasBlocked && currentResult) { currentResult.serial = revision; currentResult.scope = galleryScope(api); render(currentResult); } return; }
        revision++; detailRevision++; searchRequest?.abort(); ownershipRequest?.abort(); ownershipStatus.textContent = ""; currentResult?.scope.close(); observer.disconnect();
        controls.hidden = false; status.hidden = false; list.hidden = true; detail.hidden = true; detail.replaceChildren(); modal.setTitle("Civitai Search");
        updatePager();
        searchHeader();
        if (gate === "missing") authNotice.textContent = 'civitai.redで検索するには認証が必要です。右上の「認証」からAPIキーを登録してください。';
        else if (gate === "checking") authNotice.textContent = "認証状態を確認中…";
        else { authNotice.append(element("span", "認証状態を確認できませんでした。")); const retry = element("button", "再試行", "pc-button"); retry.onclick = () => void checkGate(); authNotice.append(retry); }
    }
    function authenticationChanged(data) {
        if (!gateCurrent()) return;
        authRevision++; authRequest?.abort(); revision++; detailRevision++; searchRequest?.abort(); optionsRequest?.abort(); ownershipRequest?.abort(); ownershipStatus.textContent = "";
        currentResult?.scope.close(); observer.disconnect(); currentResult = null; hostOptions.clear();
        list.replaceChildren(); detail.replaceChildren(); detail.hidden = true; controls.hidden = false; status.hidden = false; status.textContent = ""; modal.setTitle("Civitai Search");
        searchHeader();
        setGate(host.value === "civitai.red" && !data.configured ? "missing" : "configured");
        saveView(); if (gate === "configured") void loadOptions();
    }
    async function checkGate(afterCheck) {
        const serial = ++authRevision, selectedHost = host.value; authRequest?.abort(); authRequest = new AbortController();
        if (selectedHost !== "civitai.red") { setGate("configured"); if (await loadOptions() && serial === authRevision && selectedHost === host.value) afterCheck?.(); return; }
        setGate("checking");
        try {
            const data = await requestJSON(api, "/scene_prompt/civitai/auth", undefined, { signal: authRequest.signal, cache: "no-store" });
            if (!gateCurrent() || serial !== authRevision || host.value !== selectedHost) return;
            setGate(data.configured ? "configured" : "missing"); if (data.configured && await loadOptions() && serial === authRevision && selectedHost === host.value) afterCheck?.();
        } catch (error) { if (gateCurrent() && serial === authRevision && host.value === selectedHost) setGate("error"); }
    }
    const observer = new IntersectionObserver(entries => {
        for (const entry of entries) {
            if (!entry.isIntersecting) continue; observer.unobserve(entry.target);
            const view = currentResult, item = view?.items[Number(entry.target.dataset.index)];
            if (!item || item.image_url) continue;
            const card = entry.target;
            view.scope.get(view.snapshot.host, item.version_id).then(result => {
                if (currentResult !== view || view.serial !== revision || !card.isConnected) return;
                item.gallery = result.items || []; item.image_url = item.gallery[0]?.url || ""; item.next_cursor = result.next_cursor;
                const preview = card.querySelector(".pc-civitai-no-preview");
                if (item.image_url) { const image = element("img"); image.src = item.image_url; image.loading = "lazy"; image.alt = ""; preview?.replaceWith(image); }
                else if (preview) preview.textContent = "プレビュー画像はありません。";
            }).catch(error => { if (currentResult === view && view.serial === revision && card.isConnected) card.querySelector(".pc-civitai-no-preview").textContent = error.status === 401 ? "画像の取得には認証が必要です。右上の認証から登録してください。" : "画像を取得できませんでした。クリックして再試行"; });
        }
    }, { root: list });
    function back(view, card, position) {
        detailRevision++; detail.replaceChildren(); detail.hidden = true; controls.hidden = false; list.hidden = false; status.hidden = ownershipStatus.hidden = false; modal.setTitle("Civitai Search");
        searchHeader();
        updatePager();
        if (currentResult !== view) return;
        updateSelection(view);
        list.scrollLeft = position.left; list.scrollTop = position.top; modal.dialog.scrollTop = position.modal; card.focus({ preventScroll: true });
    }
    function showDetails(item, view, card) {
        if (currentResult !== view || view.serial !== revision) return;
        const position = { left: list.scrollLeft, top: list.scrollTop, modal: modal.dialog.scrollTop }, serial = ++detailRevision;
        gridPosition = position;
        controls.hidden = true; list.hidden = true; status.hidden = ownershipStatus.hidden = true; detail.hidden = false; modal.setTitle("Civitai Detail");
        updatePager();
        authentication.hidden = true; backButton.hidden = false; backButton.onclick = () => back(view, card, position);
        const ownsAction = () => searchViews.get(node)?.generation === generation && modal.overlay.isConnected && currentResult === view && revision === view.serial && detailRevision === serial;
        const update = renderCivitaiDetail({ container: detail, item, host: view.snapshot.host, scope: view.scope, api, isCurrent: ownsAction,
            onAuthor: author => { searchType.value = "Users"; query.value = author; void load(); },
            onSelect: item.installable === false ? null : async () => {
                const graph = node.graph, lora = value(node, "lora_name"), current = captureTarget({ node, graph, ownerGraph: graph }, activeGraph);
                if (!item.lora_name) throw new Error("選択できるローカルLoRAがありません。再検索してください。");
                const catalog = await onAcquired?.(node, { lora_name: item.lora_name }, () => ownsAction() && current() && value(node, "lora_name") === lora);
                if (!ownsAction() || !current() || value(node, "lora_name") !== lora) throw new Error("選択対象が変わりました。詳細を開き直してください。");
                const local = catalog?.find(entry => String(entry.path).replaceAll("\\", "/") === String(item.lora_name).replaceAll("\\", "/"));
                if (!item.file_revision || local?.file_revision !== item.file_revision) throw new Error("LoRAファイルが更新されました。再検索してください。");
                const widget = node.widgets.find(widget => widget.name === "lora_name");
                const path = name => String(name).replaceAll("\\", "/");
                const nativeName = (widget?.options?.values || []).find(name => path(name) === path(item.lora_name));
                if (!nativeName) throw new Error("LoRAファイルが見つかりません。再検索してください。");
                beginChange(graph); try {
                    applyCandidate(node, { ...item, lora_name: nativeName }, { ...view.snapshot, model_mode: item.apply_model_mode || view.snapshot.model_mode, injectTriggers: false });
                } finally { endChange(graph); }
                updateSelection(view); refresh?.(node); saveView();
            },
            onDelete: onDeleted && (() => {
                if (!ownsAction() || !item.local_file || item.local_file.file_revision !== item.file_revision) return;
                const local = item.local_file, graph = node.graph;
                const current = () => ownsAction() && activeGraph() === graph && node.graph === graph && graph.getNodeById(node.id) === node;
                openCivitaiDelete({ api, item: local, owner: modal, isCurrent: current, onDeleted: async (result, ownsUI) => {
                    await onDeleted(node, result, ownsUI);
                    if (!ownsUI()) return;
                    item.local_file = null; item.owned = item.acquired = false; item.lora_name = ""; item.file_revision = ""; item.deleted = true;
                    updateSelection(view); saveView(); if (ownsView(view)) void checkOwnership(view);
                } });
            }),
            onChoose: item.installable === false ? null : () => {
                openCivitaiDownload({ api, item: { ...item, downloadHost: view.snapshot.host }, isCurrent: ownsAction, onStale: () => modal.dismiss(),
                    acquire: async ({ apply, directory, filename, existingAction, existingName, isCurrent, onProgress }) => {
                        if (downloadBusy) return false;
                        const graph = node.graph, lora = value(node, "lora_name"), current = captureTarget({ node, graph, ownerGraph: graph }, activeGraph);
                        downloadBusy = true; ownershipRequest?.abort(); ownershipStatus.textContent = "";
                        try {
                            const applyMode = item.apply_model_mode || view.snapshot.model_mode;
                            const downloadID = crypto.randomUUID();
                            const listener = event => { if (event.detail?.download_id === downloadID && isCurrent()) onProgress(event.detail); };
                            api.addEventListener("scene_prompt_civitai_download_progress", listener);
                            let downloaded;
                            try {
                                downloaded = await requestJSON(api, "/scene_prompt/civitai/download", { model_id: item.model_id, version_id: item.version_id, file_id: item.file_id, model_mode: applyMode, host: view.snapshot.host, directory, filename, existing_action: existingAction, existing_name: existingName, client_id: api.clientId || "", download_id: downloadID });
                            } finally { api.removeEventListener("scene_prompt_civitai_download_progress", listener); }
                            if (!isCurrent() || !current() || value(node, "lora_name") !== lora) return false;
                            if (!downloaded.lora_name || !downloaded.candidate && existingAction !== "select") throw new Error("Civitai取得結果が無効です。");
                            if (downloaded.candidate) { item.owned = item.acquired = true; item.lora_name = downloaded.lora_name; item.file_revision = ""; updateSelection(view); saveView(); }
                            await onAcquired?.(node, downloaded, () => isCurrent() && current() && value(node, "lora_name") === lora);
                            if (!isCurrent() || !current() || value(node, "lora_name") !== lora) return false;
                            const loraWidget = node.widgets.find(widget => widget.name === "lora_name");
                            const pathIdentity = path => String(path).replaceAll("\\", "/");
                            const nativeName = (loraWidget?.options?.values || []).find(name => pathIdentity(name) === pathIdentity(downloaded.lora_name)) || downloaded.lora_name;
                            if (apply) {
                                beginChange(graph); try {
                                    if (downloaded.candidate) applyCandidate(node, { ...downloaded.candidate, lora_name: nativeName }, { ...view.snapshot, model_mode: applyMode, injectTriggers: false });
                                    else loraWidget.value = nativeName;
                                } finally { endChange(graph); }
                                updateSelection(view);
                                refresh?.(node);
                            }
                            return true;
                        } catch (error) {
                            if (!isCurrent() || !current() || value(node, "lora_name") !== lora) return false;
                            throw error;
                        } finally { downloadBusy = false; if (currentResult && ownsView(currentResult)) void checkOwnership(currentResult); }
                    } });
            } });
        let localRequestPath = "";
        const refreshLocal = () => {
            if (!getCatalog) return;
            if (!item.lora_name || !item.file_revision) { localRequestPath = ""; return; }
            if (localRequestPath === `${item.lora_name}:${item.file_revision}`) return;
            const requestedPath = `${item.lora_name}:${item.file_revision}`; localRequestPath = requestedPath;
            void getCatalog().then(catalog => {
                if (!ownsAction() || requestedPath !== localRequestPath) return;
                const local = catalog.find(entry => String(entry.path).replaceAll("\\", "/") === String(item.lora_name).replaceAll("\\", "/"));
                item.local_file = local?.file_revision === item.file_revision ? local : null;
                item.local_error = item.local_file ? "" : "LoRAファイルが更新されたか見つかりません。再検索してください。"; update();
            }).catch(error => {
                if (!ownsAction() || requestedPath !== localRequestPath) return;
                item.local_error = `ローカルLoRA一覧を取得できませんでした。詳細を開き直してください。 ${error.message}`; update();
            });
        };
        activeDetail = { item, update, refreshLocal, isCurrent: ownsAction }; refreshLocal(); backButton.focus();
    }
    function observeMissingPreviews() { for (const card of list.querySelectorAll(".pc-civitai-card")) if (!currentResult.items[Number(card.dataset.index)].image_url) observer.observe(card); }
    const ownsView = view => gateCurrent() && currentResult === view && view.serial === revision;
    async function checkOwnership(view) {
        ownershipRequest?.abort();
        if (!ownsView(view) || downloadBusy) return;
        const request = new AbortController(); ownershipRequest = request;
        const items = view.items.filter(item => item.installable !== false && /^[0-9a-f]{64}$/i.test(item.sha256 || ""));
        for (const item of items) { item.owned = item.acquired = false; item.lora_name = ""; item.file_revision = ""; item.local_file = null; }
        updateSelection(view); ownershipStatus.textContent = "";
        if (!items.length) return;
        // Keep checking passive; announce a failure without turning every badge into a live region.
        ownershipStatus.setAttribute("aria-live", "off"); ownershipStatus.textContent = "所持状況を確認中…";
        const current = () => !request.signal.aborted && ownershipRequest === request && ownsView(view);
        try {
            const result = await requestJSON(api, "/scene_prompt/civitai/owned", { items: items.map(({ sha256, size_kb }) => ({ sha256, size_kb })) }, { signal: request.signal });
            if (!current()) return;
            if (!Array.isArray(result.items)) throw new Error("無効な所持確認応答です。");
            const matches = new Map(result.items.map(item => [item.sha256, item]));
            for (const item of items) {
                const match = matches.get(item.sha256.toLowerCase());
                item.owned = match?.owned === true; item.lora_name = item.owned ? match.lora_name || "" : ""; item.acquired = Boolean(item.lora_name); item.file_revision = item.owned ? match.file_revision || "" : "";
                if (item.owned) item.deleted = false;
            }
            ownershipStatus.textContent = ""; updateSelection(view); saveView();
        } catch (error) {
            if (current()) { ownershipStatus.setAttribute("aria-live", "polite"); ownershipStatus.textContent = "所持状況を確認できませんでした。再検索すると再確認します。"; }
        }
    }
    function updateSelection(view) {
        const path = name => String(name || "").replaceAll("\\", "/");
        const selectedPath = path(value(node, "lora_name")), saved = node.properties?.scene_civitai;
        const selected = selectedPath && path(saved?.lora_name) === selectedPath ? saved : null;
        for (const card of list.querySelectorAll(".pc-civitai-card")) {
            const item = view.items[Number(card.dataset.index)];
            card.querySelector(".pc-civitai-card-owned").hidden = !item.owned;
            card.setAttribute("aria-label", `${item.name} ${item.version_name || ""}${item.owned ? " 取得済み" : ""} の詳細`);
            card.classList.toggle("pc-lora-selected", Boolean(selected && identity(item) === identity(selected) || selectedPath && item.acquired && path(item.lora_name) === selectedPath));
        }
        if (activeDetail?.isCurrent()) { activeDetail.update(); activeDetail.refreshLocal(); }
    }
    function render(view) {
        list.replaceChildren(); list.inert = false; observer.disconnect();
        updatePager();
        const saved = node.properties?.scene_civitai;
        const selected = saved?.lora_name && saved.lora_name.replaceAll("\\", "/") === String(value(node, "lora_name")).replaceAll("\\", "/") ? saved : null;
        if (!view.items.length) { list.append(element("p", "このページには表示できるモデルがありません。")); return; }
        const selectedLabel = selected?.name || selected?.lora_name;
        if (selectedLabel && [selected.model_id, selected.version_id, selected.file_id].every((id) => Number.isSafeInteger(Number(id)) && Number(id) > 0) && !view.items.some(item => identity(item) === identity(selected))) status.textContent = `現在の選択（検索結果外）: ${selectedLabel}${selected.version_name ? ` · ${selected.version_name}` : ""}`;
        for (const [index, item] of view.items.entries()) {
            const card = element("article", undefined, "pc-civitai-card");
            card.setAttribute("role", "button"); card.tabIndex = 0; card.dataset.identity = identity(item); card.dataset.index = index; card.setAttribute("aria-label", `${item.name} ${item.version_name || ""} の詳細`);
            const preview = element("div", undefined, "pc-civitai-card-preview");
            if (item.image_url) { const image = element("img"); image.src = item.image_url; image.loading = "lazy"; image.alt = ""; preview.append(image); }
            else preview.append(element("div", "読み込み待ち…", "pc-civitai-no-preview"));
            const title = element("strong", item.name || "—", "pc-civitai-card-title"); title.title = item.name || "—";
            const base = element("span", item.base_model || "—", "pc-civitai-card-base"); base.title = item.base_model || "—";
            const labels = element("div", undefined, "pc-civitai-card-labels"), owned = element("span", "✓ 取得済み", "pc-civitai-card-owned"); owned.hidden = !item.owned;
            labels.append(base, owned); preview.append(labels); card.append(preview, title, element("span", item.version_name || "—", "pc-civitai-card-version"));
            const footer = element("div", undefined, "pc-civitai-card-footer"), summary = element("div", undefined, "pc-civitai-card-summary"), metrics = element("span", undefined, "pc-civitai-card-stats"), author = element("span", item.creator_name || "—", "pc-civitai-card-author");
            author.title = item.creator_name || "—";
            const updatedDate = item.updated_at ? new Date(item.updated_at) : null;
            const updated = element("span", `Updated: ${updatedDate && Number.isFinite(updatedDate.getTime()) ? updatedDate.toLocaleDateString("ja-JP") : "—"}`, "pc-civitai-card-updated");
            if (item.updated_at) updated.title = item.updated_at;
            summary.append(updated, metrics);
            const compact = number => typeof number === "number" && Number.isFinite(number) && number >= 0 ? new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(number) : "—";
            for (const [key, label, icon] of [["downloadCount", "Downloads", "⇩"], ["collectedCount", "Bookmarks", "🔖"], ["thumbsUpCount", "Likes", "👍"]]) {
                const text = compact(item.model_stats?.[key]), group = element("span"), symbol = element("span", icon);
                group.title = `${label}: ${text}`; group.setAttribute("aria-label", `${label}: ${text}`); symbol.setAttribute("aria-hidden", "true"); group.append(symbol, document.createTextNode(` ${text}`)); metrics.append(group);
            }
            footer.append(author, summary); card.append(footer);
            card.onclick = () => showDetails(item, view, card); card.onkeydown = event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); showDetails(item, view, card); } }; list.append(card);
            if (!item.image_url) observer.observe(card);
        }
        updateSelection(view);
        void checkOwnership(view);
    }
    let searchIntent = 0;
    async function load(requested, offset = 0) {
        const intent = ++searchIntent, selectedHost = host.value, authSerial = authRevision, fromDetail = !detail.hidden;
        searchBusy = true; updatePager();
        searchRequest?.abort(); ownershipRequest?.abort(); ownershipStatus.textContent = ""; list.inert = false;
        if (currentResult) { currentResult.serial = revision; observeMissingPreviews(); }
        try {
            if (!await loadOptions() || intent !== searchIntent || !gateCurrent() || selectedHost !== host.value || authSerial !== authRevision) return;
            const categories = hostOptions.get(selectedHost)?.categories || [];
            setCategories(categories, category.value, Boolean(categories.length || selectedHost !== "civitai.red" || gate === "configured"));
            requested ??= snapshot();
            if (!gateCurrent() || (requested.host === "civitai.red" && gate !== "configured")) return;
            const serial = ++revision; detailRevision++; searchRequest = new AbortController();
            const ownsSearch = () => gateCurrent() && intent === searchIntent && selectedHost === host.value && authSerial === authRevision && serial === revision;
            detail.replaceChildren(); detail.hidden = true; controls.hidden = false; list.hidden = false; status.hidden = ownershipStatus.hidden = false; modal.setTitle("Civitai Search"); status.textContent = "検索中…"; list.inert = true;
            searchHeader();
            if (fromDetail) query.focus();
            try {
                const result = await requestJSON(api, `/scene_prompt/civitai/search?${new URLSearchParams({ ...requested, offset })}`, undefined, { signal: searchRequest.signal });
                if (!ownsSearch()) return;
                if (!Array.isArray(result.items)) throw new Error("API /scene_prompt/civitai/search · HTTP 200: 無効な検索応答です。");
                currentResult?.scope.close(); observer.disconnect();
                currentResult = { serial, snapshot: requested, offset, nextOffset: result.next_offset ?? null, items: result.items, scope: galleryScope(api) };
                status.textContent = JSON.stringify(snapshot()) === JSON.stringify(requested) ? "" : "前回成功した条件の検索結果"; render(currentResult);
                gridPosition = { left: 0, top: 0, modal: 0 }; list.scrollLeft = list.scrollTop = modal.dialog.scrollTop = 0; saveView();
            } catch (error) {
                if (ownsSearch()) {
                    status.textContent = currentResult ? "検索できませんでした。前の検索結果を表示しています。" : "検索できませんでした。";
                    if (currentResult) { currentResult.serial = serial; list.inert = false; observeMissingPreviews(); void checkOwnership(currentResult); }
                    if (error.status === 401) {
                        setGate(requested.host === "civitai.red" ? "missing" : "configured"); let failedRevision = revision;
                        showCivitaiRequestError(error, { api, host: requested.host, query: requested.query, title: "検索に失敗しました", onStatusChanged: data => { authenticationChanged(data); failedRevision = revision; }, retryLabel: "再検索", retry: () => { setGate("configured"); void load(requested, offset); }, isCurrent: () => gateCurrent() && intent === searchIntent && selectedHost === host.value && failedRevision === revision });
                    } else showAPIError(error, requested.query, () => { if (ownsSearch()) void load(requested, offset); });
                }
            }
        } finally { if (intent === searchIntent) { searchBusy = false; updatePager(); } }
    }
    search.onclick = () => void load(); for (const select of [searchType, sort, model, modelType, category]) select.onchange = () => void load();
    host.onchange = () => { searchRequest?.abort(); ownershipRequest?.abort(); ownershipStatus.textContent = ""; list.inert = false; if (currentResult) currentResult.serial = revision; optionsRequest?.abort(); void checkGate(() => void load()); };
    query.onkeydown = event => { if (event.key === "Enter") void load(); };
    query.focus();
    if (!initialSearch && cached?.lastSuccessfulResult) {
        const result = structuredClone(cached.lastSuccessfulResult);
        currentResult = { serial: revision, snapshot: Object.freeze({ search_type: "Models", ...result.snapshot }), offset: result.offset || 0, nextOffset: result.nextOffset ?? null, items: result.items, scope: galleryScope(api) };
        if (JSON.stringify(snapshot()) !== JSON.stringify(currentResult.snapshot)) status.textContent = "前回成功した条件の検索結果";
    }
    void checkGate(() => {
        if (currentResult) { void waitForModalPaint().then(() => { if (gateCurrent()) { list.scrollLeft = gridPosition.left; list.scrollTop = gridPosition.top; modal.dialog.scrollTop = gridPosition.modal; } }); }
        else if (initialSearch || !cached) void load();
    });
    return modal;
}
export async function openLLMSettings(api) {
    const modal = openModal("LLM接続設定"), form = element("form"), status = element("p", "読み込み中…");
    form.className = "pc-connection-settings"; status.setAttribute("role", "status");
    modal.dialog.append(form, status);
    const fields = {};
    function field(name, labelText, initial, help) {
        const label = element("label"), caption = element("span", labelText), input = element("input");
        input.type = name === "api_key" ? "password" : name === "base_url" ? "url" : "text";
        input.name = name; input.value = initial ?? "";
        if (name === "base_url") { caption.append(element("span", " *", "pc-required-star")); input.required = true; input.setAttribute("aria-required", "true"); }
        if (name === "port") input.inputMode = "numeric";
        label.append(caption, input); fields[name] = input; form.append(label);
        if (help) { const note = element("small", help, "pc-connection-help"); note.id = `pc-connection-help-${++settingsModalID}`; input.setAttribute("aria-describedby", note.id); form.append(note); }
    }
    try {
        await waitForModalPaint();
        if (!modal.overlay.isConnected) return modal;
        const settings = await requestJSON(api, "/scene_prompt/llm/settings");
        if (!modal.overlay.isConnected) return modal;
        status.textContent = "";
        field("base_url", "API URL", settings.base_url);
        field("port", "ポート（任意）", settings.port, "空欄ならHTTP/HTTPSの既定ポートを使います。");
        field("model", "モデル名（任意）", settings.model, "空欄ならLLMサーバーの既定モデルを使います。");
        field("api_key", "LLM API Key（任意）", "", "接続先LLMサーバーの認証キーです。Codexのキーではありません。空欄で保存済みのキーを保持します。");
        const key = fields.api_key;
        key.placeholder = settings.api_key_set ? "保存済み（空欄で保持）" : "未設定";
        let keyDraft = 0;
        key.addEventListener("input", () => keyDraft++);
        const actions = element("div", undefined, "pc-connection-actions"), save = element("button", "保存", "pc-button"), test = element("button", "接続テスト・モデル取得", "pc-button");
        test.type = "button"; actions.append(save, test); form.append(actions);
        let portEdited = false;
        fields.port.addEventListener("input", () => { portEdited = true; });
        fields.base_url.addEventListener("blur", splitURL);
        function splitURL() {
            try {
                const url = new URL(fields.base_url.value.trim());
                if (!["http:", "https:"].includes(url.protocol) || !url.hostname || url.username || url.password || url.search || url.hash) return;
                // A non-default scheme lets URL preserve explicit HTTP 80 / HTTPS 443.
                const pastedPort = new URL(fields.base_url.value.trim().replace(/^https?:/i, "scene-port:")).port;
                if (pastedPort) { if (!portEdited) fields.port.value = pastedPort; url.port = ""; fields.base_url.value = url.href.replace(/\/$/, ""); }
            } catch { /* Keep the draft for the validation message. */ }
        }
        function body() {
            splitURL();
            const url = new URL(fields.base_url.value.trim());
            if (!["http:", "https:"].includes(url.protocol) || !url.hostname || url.username || url.password || url.search || url.hash) throw new Error("API URLには認証情報・クエリ・フラグメントを含まないHTTP(S) URLを入力してください。");
            const port = fields.port.value;
            if (port !== "" && (!/^[0-9]+$/.test(port) || Number(port) < 1 || Number(port) > 65535)) throw new Error("ポートは1〜65535の整数、または空欄にしてください。");
            return Object.fromEntries(Object.entries(fields).map(([name, input]) => [name, input.value]));
        }
        const datalist = element("datalist");
        datalist.id = `pc-llm-models-${++settingsModalID}`; fields.model.setAttribute("list", datalist.id); form.append(datalist);
        let busy = false;
        async function run(saving) {
            if (busy || !form.reportValidity()) return;
            let submitted;
            try { submitted = body(); } catch (error) { status.textContent = error.message; return; }
            const submittedKeyDraft = keyDraft;
            busy = true; save.disabled = true; test.disabled = true;
            try {
                const result = await requestJSON(api, `/scene_prompt/llm/${saving ? "settings" : "test"}`, submitted);
                if (!modal.overlay.isConnected) return;
                if (saving) {
                    if (keyDraft === submittedKeyDraft && key.value === submitted.api_key) key.value = "";
                    key.placeholder = result.api_key_set ? "保存済み（空欄で保持）" : "未設定";
                    status.textContent = "保存しました";
                } else {
                    status.textContent = `接続成功: ${(result.models || []).map((model) => model.id).join(", ")}`;
                    datalist.replaceChildren();
                    for (const model of result.models || []) { const option = element("option"); option.value = model.id; datalist.append(option); }
                }
            } catch (error) { if (modal.overlay.isConnected) status.textContent = error.message; }
            finally { busy = false; save.disabled = false; test.disabled = false; }
        }
        form.onsubmit = (event) => { event.preventDefault(); void run(true); };
        test.onclick = () => void run(false);
    } catch (error) { if (modal.overlay.isConnected) status.textContent = error.message; }
    return modal;
}
