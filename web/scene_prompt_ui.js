import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";
import { ChangeTracker } from "../../scripts/changeTracker.js";
import { createLLMController, LLM_TYPE, value as sceneLLMValue } from "./scene_prompt_llm.js";
import { createGPUController, GPU_HANDOFF_SETTINGS } from "./scene_prompt_gpu.js";
import { openCivitaiSearch, openCivitaiDetail, openCivitaiDelete, openModal, openLLMSettings, showAPIError, lookupCivitaiByHash, renderCivitaiDescription, waitForModalPaint } from "./scene_prompt_civitai.js";
import { collectPresetLLMTargets, preparePresetReference, presetOccurrenceChild, presetReferenceRevision, presetReferenceHasLLM, presetEditorDefinition, hydratePresetReference, createPresetOperation } from "./scene_llm_presets.js";
import { isSceneSwitch, isScenePromptGateNode, scenePromptGateEnabled, sceneSwitchNames, sceneSwitchIds, scenePresetSwitchIds, sceneSwitchBundle, sceneSwitchSettings, sceneMakeSwitchValues, sceneLiveSwitchValue, sceneLiveSwitchSelection, sceneLiveReferenceSwitchValues, createScenePresetSwitchContext, resolveSceneSwitchSettings } from "./scene_prompt_switches.js";
import {
    DEFAULT_SELECTED_JSON,
    MATRIX_DEFAULT_JSON,
    SCENE_MODEL_MODES,
    createMatrixLine,
    createMatrixState,
    createSelectionState,
    formatSceneExpandCounts,
    normalizeMissingPartIndexes,
    parseMatrixLine,
    parseMatrixState,
    parseSelectionState,
    serializeMatrixState,
    serializeSelectionState,
} from "./scene_prompt_state.js";

const PROMPT_NODE_NAMES = new Set(["ScenePrompter", "Scene Prompt"]);
const PROMPT_MATRIX_NODE_NAMES = new Set(["SceneMatrix", "Scene Matrix"]);
const SCENE_PATH_NODE_NAMES = new Set(["ScenePath", "Scene Path"]);
const SCENE_PROMPT_MERGE_NODE_NAMES = new Set(["ScenePrompterMerge", "Scene Prompt Merge"]);
const SCENE_PROMPT_COUNTER_NODE_NAMES = new Set(["ScenePromptCounter", "Scene Prompt Count"]);
const SCENE_PROMPT_DELETE_NODE_NAMES = new Set(["ScenePromptDelete", "Scene Prompt Delete"]);
const SCENE_PROMPT_TO_TEXT_NODE_NAMES = new Set(["ScenePromptToText", "Scene Prompt To Text"]);
const SCENE_PROMPT_REVERSE_NODE_NAMES = new Set(["ScenePromptReverse", "Scene Prompt Reverse"]);
const SCENE_PROMPT_QUEUE_NODE_NAMES = new Set(["ScenePrompterQueue", "Scene Prompt Queue"]);
const SCENE_PROMPT_RANDOM_ROUTE_NODE_NAMES = new Set(["ScenePromptRandomRoute", "Scene Prompt Random Route", "Scene Prompt Random Route Input"]);
const SCENE_PROMPT_RANDOM_ROUTE_OUTPUT_NODE_NAMES = new Set(["ScenePromptRandomRouteOutput", "Scene Prompt Random Route Output"]);
const SCENE_EMPTY_LATENT_NODE_NAMES = new Set(["SceneEmptyLatent", "Scene Empty Latent"]);
const SCENE_APPLY_MODEL_NODE_NAMES = new Set(["SceneApplyModel", "Scene Apply Model"]);
const SCENE_APPLY_LORA_NODE_NAMES = new Set(["SceneApplyLora", "Scene Apply LoRA"]);
const SCENE_PROMPT_EXPAND_NODE_NAMES = new Set(["ScenePrompterExpand", "Scene Prompt Expand"]);
const SCENE_SAVE_IMAGE_NODE_NAMES = new Set(["SceneSaveImage", "Scene Save Image"]);
const SCENE_PRESET_INPUT_NODE_NAMES = new Set(["ScenePresetInput", "Scene Preset Input"]);
const SCENE_PRESET_OUTPUT_NODE_NAMES = new Set(["ScenePresetOutput", "Scene Preset Output"]);
const SCENE_PRESET_REFERENCE_NODE_NAMES = new Set(["ScenePresetReference", "Scene Preset Reference"]);
const SCENE_PROMPT_CALLBACK_NODE_NAMES = new Set(["ScenePromptCallback", "Scene Prompt Callback"]);
const SCENE_PROMPT_CALLBACK_DISCORD_NODE_NAMES = new Set(["ScenePromptCallbackDiscord", "Scene Prompt Callback (Discord)"]);
const SCENE_PROMPT_CALLBACK_REQUEST_NODE_NAMES = new Set(["ScenePromptCallbackRequest", "Scene Prompt Callback (Request)"]);
const SCENE_PROMPT_CALLBACK_DESKTOP_NODE_NAMES = new Set(["ScenePromptCallbackDesktop", "Scene Prompt Callback (Desktop)"]);
const SCENE_UNDO_HISTORY_LIMIT_MIN = 50;
const SCENE_UNDO_HISTORY_LIMIT_MAX = 500;
const SCENE_UNDO_HISTORY_LIMIT_DEFAULT = 200;

function sceneUndoHistoryLimit(value) {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) {
        return SCENE_UNDO_HISTORY_LIMIT_DEFAULT;
    }
    return Math.min(
        SCENE_UNDO_HISTORY_LIMIT_MAX,
        Math.max(SCENE_UNDO_HISTORY_LIMIT_MIN, Math.round(numeric)),
    );
}

function setSceneUndoHistoryLimit(value) {
    const limit = sceneUndoHistoryLimit(value);
    ChangeTracker.MAX_HISTORY = limit;
    for (const workflow of app.extensionManager?.workflow?.openWorkflows || []) {
        const tracker = workflow?.changeTracker;
        for (const queue of [tracker?.undoQueue, tracker?.redoQueue]) {
            if (Array.isArray(queue) && queue.length > limit) {
                queue.splice(0, queue.length - limit);
            }
        }
    }
    return limit;
}
const SCENE_PLAN_NODE_CLASS_TYPES = new Set([
    "ScenePromptGate",
    "ScenePromptSetter",
    "ScenePromptGetter",
    "ScenePromptLLM",
    "ScenePrompter",
    "SceneMatrix",
    "SceneExpandedMatrix",
    "ScenePath",
    "ScenePrompterMerge",
    "ScenePromptCounter",
    "ScenePromptReverse",
    "ScenePromptDelete",
    "ScenePrompterQueue",
    "ScenePromptRandomRoute",
    "ScenePromptRandomRouteOutput",
    "SceneEmptyLatent",
    "SceneApplyModel",
    "SceneApplyLora",
    "ScenePresetReference",
    "ScenePresetInput",
    "ScenePromptCallback",
    "ScenePromptCallbackDiscord",
    "ScenePromptCallbackRequest",
    "ScenePromptCallbackDesktop",
]);
const SCENE_SOURCE_NODE_CLASS_TYPES = new Set([
    "ScenePromptGate",
    "ScenePromptSetter",
    "ScenePromptGetter",
    "ScenePromptLLM",
    "ScenePrompter",
    "SceneMatrix",
    "SceneExpandedMatrix",
    "ScenePath",
    "ScenePrompterMerge",
    "ScenePromptCounter",
    "ScenePromptReverse",
    "ScenePromptDelete",
    "ScenePrompterQueue",
    "ScenePromptRandomRoute",
    "ScenePromptRandomRouteOutput",
    "SceneEmptyLatent",
    "SceneApplyModel",
    "SceneApplyLora",
    "ScenePresetReference",
]);
const NODE_NAMES = new Set([
    "ScenePromptLLM",
    "ScenePromptMakeSwitch",
    "ScenePromptSetter",
    "ScenePromptGetter",
    ...PROMPT_NODE_NAMES,
    ...PROMPT_MATRIX_NODE_NAMES,
    ...SCENE_PATH_NODE_NAMES,
    ...SCENE_PROMPT_MERGE_NODE_NAMES,
    ...SCENE_PROMPT_COUNTER_NODE_NAMES,
    "ScenePromptGate",
    ...SCENE_PROMPT_REVERSE_NODE_NAMES,
    ...SCENE_PROMPT_DELETE_NODE_NAMES,
    ...SCENE_PROMPT_TO_TEXT_NODE_NAMES,
    ...SCENE_PROMPT_QUEUE_NODE_NAMES,
    ...SCENE_PROMPT_RANDOM_ROUTE_NODE_NAMES,
    ...SCENE_PROMPT_RANDOM_ROUTE_OUTPUT_NODE_NAMES,
    ...SCENE_EMPTY_LATENT_NODE_NAMES,
    ...SCENE_APPLY_MODEL_NODE_NAMES,
    ...SCENE_APPLY_LORA_NODE_NAMES,
    ...SCENE_PROMPT_EXPAND_NODE_NAMES,
    ...SCENE_SAVE_IMAGE_NODE_NAMES,
    ...SCENE_PRESET_INPUT_NODE_NAMES,
    ...SCENE_PRESET_OUTPUT_NODE_NAMES,
    ...SCENE_PRESET_REFERENCE_NODE_NAMES,
    ...SCENE_PROMPT_CALLBACK_NODE_NAMES,
    ...SCENE_PROMPT_CALLBACK_DISCORD_NODE_NAMES,
    ...SCENE_PROMPT_CALLBACK_REQUEST_NODE_NAMES,
    ...SCENE_PROMPT_CALLBACK_DESKTOP_NODE_NAMES,
]);
const POPUP_MIN_WIDTH = 420;
const POPUP_MIN_HEIGHT = 180;
const POPUP_DEFAULT_WIDTH = 560;
const POPUP_DEFAULT_HEIGHT = 620;
const SELECTED_LIST_MIN_HEIGHT = 28;
const CHIP_HEIGHT = 19;
const CHIP_GAP = 4;
const CHIP_LINE_GAP = 4;
const CHIP_TEXT_PAD_X = 6;
const SELECTED_LIST_WIDTH_GUARD = 12;
const SELECTED_LIST_HEIGHT_GUARD = 6;
const WIDGET_ROW_HEIGHT = 24;
const SCENE_PROMPT_QUEUE_INPUT_COUNT = 10;
const SCENE_PROMPT_SOCKET_TYPE = "SCENE_PROMPT";
const SCENE_PROMPT_QUEUE_INPUT_NAMES = new Set(Array.from(
    { length: SCENE_PROMPT_QUEUE_INPUT_COUNT },
    (_value, index) => `scene_prompt${index + 1}`,
));
const SCENE_PROMPT_MERGE_INPUT_NAMES = new Set(["scene_prompt1", "scene_prompt2"]);
const MATRIX_NODE_DEFAULT_WIDTH = 340;
const MATRIX_NODE_MIN_WIDTH = 320;
const MATRIX_SECTION_VISIBLE_ROWS = 12;
const SCENE_QUEUE_DISPLAY_PREVIEW_ROWS = 160;
const SCENE_DETAIL_MIN_SCALE = 0.98;
const SCENE_COMPACT_WIDGET_HEIGHT = 18;
const SCENE_NODE_AUTO_FIT_MAX_HEIGHT = 720;
const SCENE_WIDGET_CANVAS_MAX_PIXELS = 2500000;
const SCENE_SAVE_PREVIEW_LIMIT = 1;
const SCENE_QUEUE_GROUP_COLORS = [
    "#c9a4ff",
    "#ff7777",
    "#ff9b45",
    "#ffe36d",
    "#b9f56a",
    "#5ee58c",
    "#64b7ff",
    "#4269ff",
];
const SCENE_COUNT_MAX = Number.MAX_SAFE_INTEGER;
const SCENE_PROMPT_V030_WIDGET_VALUE_COUNT = 10;
const SCENE_PROMPT_SERIALIZED_WIDGET_NAMES = [
    "prompt_name",
    "positive_base",
    "positive_json",
    "negative_base",
    "negative_json",
    "category_order",
    "seed",
    "control_after_generate",
    "randomize",
    "run_handle",
    "filename_enabled",
    "model_mode",
];
const PATH_MODE_DIRECTORY = "フォルダに分ける";
const PATH_MODE_APPEND = "前のフォルダ名に結合";
const SCENE_WIDGET_LABELS = {
    category: "カテゴリ",
    count: "生成回数",
    reverse_scope: "対象",
    prompt_name: "ノード名",
    filename_enabled: "ファイル名付与",
    path_name: "ノード名",
    positive_base: "ポジティブ基本文",
    negative_base: "ネガティブ基本文",
    scene_prompt: "scene_prompt",
    matrix: "matrix",
    path_mode: "保存パスの扱い",
    folder_name_mode: "フォルダ名",
    current_index: "生成番号",
    run_id: "実行ID",
    seed_base: "開始シード",
    timestamp_dir: "タイムスタンプディレクトリ",
    prefix: "ファイル名プレフィックス",
    counter_position: "連番の位置",
    enable_downstream_count: "後続Countを有効化",
    model_mode: "モデル種別",
    width: "width",
    height: "height",
    batch_size: "batch_size",
    scene_info: "メタ情報",
    images: "画像",
    path: "保存パス",
    preset_id: "Preset ID",
    preset_name: "表示名",
    webhook_url: "Webhook URL",
    text: "テキスト",
    username: "表示名",
    method: "メソッド",
    url: "URL",
    body_type: "本文形式",
    headers_json: "ヘッダー（JSON）",
    title: "タイトル",
    callback_first: "開始時Callback",
    callback_each: "毎回Callback",
    callback_last: "完了時Callback",
    callback_failure_mode: "Callback失敗時",
    frequency: "実行頻度",
    timeout_seconds: "タイムアウト（秒）",
    failure_mode: "失敗時",
    lora_name: "LoRA",
    strength_model: "モデル強度",
    strength_clip: "CLIP強度",
    order_mode: "並び順",
    alternate_block_size: "1行の回数",
    downstream_count_mode: "後続Count",
};
const SCENE_NODE_DISPLAY_NAMES = {
    ScenePrompter: "Scene Prompt",
    SceneMatrix: "Scene Matrix",
    ScenePath: "Scene Path",
    ScenePrompterMerge: "Scene Prompt Merge",
    ScenePromptCounter: "Scene Prompt Count",
    ScenePromptGate: "Scene Prompt Gate",
    ScenePromptSetter: "Scene Prompt Setter",
    ScenePromptGetter: "Scene Prompt Getter",
    ScenePromptReverse: "Scene Prompt Reverse",
    ScenePromptDelete: "Scene Prompt Delete",
    ScenePromptToText: "Scene Prompt To Text",
    ScenePrompterQueue: "Scene Prompt Queue",
    ScenePromptRandomRoute: "Scene Prompt Random Route Input",
    ScenePromptRandomRouteOutput: "Scene Prompt Random Route Output",
    SceneEmptyLatent: "Scene Empty Latent",
    SceneApplyModel: "Scene Apply Model",
    SceneApplyLora: "Scene Apply LoRA",
    ScenePrompterExpand: "Scene Prompt Expand",
    SceneSaveImage: "Scene Save Image",
    ScenePresetInput: "Scene Preset Input",
    ScenePresetOutput: "Scene Preset Output",
    ScenePresetReference: "Scene Preset Reference",
    ScenePromptCallback: "Scene Prompt Callback",
    ScenePromptCallbackDiscord: "Scene Prompt Callback (Discord)",
    ScenePromptCallbackRequest: "Scene Prompt Callback (Request)",
    ScenePromptCallbackDesktop: "Scene Prompt Callback (Desktop)",
};

let promptItems = null;
const promptCatalogIndexes = new WeakMap();
let savedPrompts = null;
let savedPromptsLayoutRevision = 0;
let promptItemsPromise = null;
let savedPromptsPromise = null;
let promptItemsLatestPromise = null;
let savedPromptsLatestPromise = null;
let promptItemsRequestGeneration = 0;
let savedPromptsRequestGeneration = 0;
const FAVORITES_USER_DATA_FILE = "scene_prompt_tools/favorites.json";
let favoriteKeys = null;
let favoritesPromise = null;
let favoriteWriteQueue = Promise.resolve();
let favoritesError = "";
let activePopup = null;
let activePopupContext = null;
let popupRequestIntent = 0;
const popupSessionsByNode = new WeakMap();
const matrixTextAreaAutocompleteInstances = new WeakMap();
let matrixTextAreaAutocompleteModulePromise = null;
let sceneBatchRun = null;
const sceneBatchRunsById = new Map();
const sceneBatchPendingRuns = [];
const sceneBatchPendingReleases = new Map();
const sceneBatchDetachedRuns = new Map();
const sceneBatchFinalizingRuns = new Set();
const sceneBatchTerminalEvents = new Map();
const scenePromptSubmissionsById = new Map();
const sceneProgressNodeIdsByPromptId = new Map();
let sceneExecutingPromptId = "";
const sceneDesktopNotificationRequests = new Map();
const SCENE_DETACHED_RETRY_MS = 30 * 1000;
let chipMeasureContext = null;
let sceneDownstreamRefreshTimer = null;
let sceneComputedQueryKeys = null;
let sceneQueuePromptSyncPaused = 0;
let sceneWorkflowLoadDepth = 0;
const sceneWorkflowLoadSources = new Set();
let hideInternalDomWidgetsScheduled = false;
let hideInternalDomWidgetsTimerShort = null;
let hideInternalDomWidgetsTimerLong = null;
const sceneDownstreamRefreshSources = new Set();
const sceneTitleSyncNodes = new Set();
const sceneLoadedRefreshNodes = new Set();
let sceneLoadedRefreshTimer = null;
let sceneLastPromptValidationErrorKey = "";
let sceneLastPromptValidationErrorAt = 0;
let scenePresetDisplayGraphs = new Map();
const sceneMatrixPreparedPresets = new WeakMap();
let scenePresetList = null;
let scenePresetListErrors = [];
let scenePresetListRequestGeneration = 0;
let scenePresetListPromise = null;
let scenePresetListLatestPromise = null;
let scenePresetListCacheCurrent = false;
let scenePresetNotificationTimer = null;
const sceneRunHandlesByPromptId = new Map();
const sceneRunTerminalPromptIds = new Map();
const sceneRunReleaseStates = new Map();
const SCENE_RUN_TERMINAL_RETENTION_MS = 10 * 60 * 1000;
const SCENE_CALLBACK_FINALIZE_POLL_MS = 250;

const VISIBLE_INPUT_NAMES = new Set(["scene_prompt"]);
const INTERNAL_INPUT_NAMES = new Set([
    "prompt_name",
    "path_name",
    "positive_json",
    "negative_json",
    "matrix_json",
    "category_order",
    "seed",
    "current_index",
    "run_id",
    "seed_base",
    "seed_base_literal",
    "randomize",
]);

function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
}

import { injectStyle } from "./scene_prompt_style.js";

async function loadPromptItems(force = false) {
    if (promptItems && !force) {
        return promptItems;
    }
    if (!force && promptItemsPromise) {
        return promptItemsPromise;
    }
    const generation = ++promptItemsRequestGeneration;
    let request = null;
    const latest = () => !promptItemsLatestPromise || promptItemsLatestPromise === request ? promptItems : promptItemsLatestPromise;
    request = (async () => {
        try {
            const response = await api.fetchApi(`/scene_prompt/items${force ? "?reload=1" : ""}`);
            if (generation !== promptItemsRequestGeneration) return latest();
            const data = await readApiJson(response, "候補データの読込に失敗しました");
            if (generation !== promptItemsRequestGeneration) return latest();
            if (!response.ok) throw new Error(data.error || "候補データの読込に失敗しました");
            if (!Array.isArray(data.items)) throw new Error("候補データの応答形式が不正です。");
            promptItems = data.items;
            return promptItems;
        } catch (error) {
            if (generation !== promptItemsRequestGeneration) return latest();
            console.error("[Scene Prompt] 候補データの読込に失敗しました", error);
            showSceneBatchError("候補データを読み込めませんでした。", error);
            throw error;
        }
    })();
    promptItemsPromise = request;
    promptItemsLatestPromise = request;
    try {
        return await request;
    } finally {
        if (promptItemsPromise === request) promptItemsPromise = null;
        if (promptItemsLatestPromise === request) promptItemsLatestPromise = null;
    }
}

async function loadSavedPrompts(force = false) {
    if (savedPrompts && !force) {
        return savedPrompts;
    }
    if (!force && savedPromptsPromise) {
        return savedPromptsPromise;
    }
    const generation = ++savedPromptsRequestGeneration;
    let request = null;
    const latest = () => !savedPromptsLatestPromise || savedPromptsLatestPromise === request ? savedPrompts : savedPromptsLatestPromise;
    request = (async () => {
        try {
            const response = await api.fetchApi(`/scene_prompt/saved_prompts${force ? "?reload=1" : ""}`);
            if (generation !== savedPromptsRequestGeneration) return latest();
            const data = await readApiJson(response, "保存済みプロンプトの読込に失敗しました");
            if (generation !== savedPromptsRequestGeneration) return latest();
            if (!response.ok) throw new Error(data.error || "保存済みプロンプトの読込に失敗しました");
            if (!Array.isArray(data.saved_prompts)) throw new Error("保存済みプロンプトの応答形式が不正です。");
            savedPrompts = data.saved_prompts;
            clearSceneSelectedListLayoutCaches();
            return savedPrompts;
        } catch (error) {
            if (generation !== savedPromptsRequestGeneration) return latest();
            console.error("[Scene Prompt] 保存済みプロンプトの読込に失敗しました", error);
            showSceneBatchError("保存済みプロンプトを読み込めませんでした。", error);
            throw error;
        }
    })();
    savedPromptsPromise = request;
    savedPromptsLatestPromise = request;
    try {
        return await request;
    } finally {
        if (savedPromptsPromise === request) savedPromptsPromise = null;
        if (savedPromptsLatestPromise === request) savedPromptsLatestPromise = null;
    }
}
function clearSceneSelectedListLayoutCaches() {
    savedPromptsLayoutRevision++;
    for (const node of app.graph?._nodes || []) {
        if (node?.sceneSelectedListLayoutCache) {
            node.sceneSelectedListLayoutCache = null;
        }
        if (node?.sceneSelectedListPositiveRenderCache) {
            node.sceneSelectedListPositiveRenderCache = null;
        }
        if (node?.sceneSelectedListNegativeRenderCache) {
            node.sceneSelectedListNegativeRenderCache = null;
        }
    }
}

async function readApiJson(response, errorMessage) {
    const text = await response.text();
    if (!text.trim()) {
        return {};
    }
    try {
        return JSON.parse(text);
    } catch (error) {
        const detail = text.trim().slice(0, 180);
        if (response.status === 404 || response.status === 405) {
            throw new Error(`${errorMessage} APIが読み込まれていません。ComfyUIを再起動してください。(${response.status}: ${detail})`);
        }
        throw new Error(`${errorMessage} サーバー応答をJSONとして読めません。${detail || error.message}`);
    }
}

async function saveCurrentPrompt(name, description, items) {
    const generation = ++savedPromptsRequestGeneration;
    const response = await api.fetchApi("/scene_prompt/saved_prompts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, description, items }),
    });
    const data = await readApiJson(response, "プロンプトまとめの保存に失敗しました");
    if (!response.ok) {
        throw new Error(data.error || "プロンプトまとめの保存に失敗しました");
    }
    if (generation === savedPromptsRequestGeneration) {
        savedPrompts = Array.isArray(data.saved_prompts) ? data.saved_prompts : null;
    } else {
        // Another request may have read before this write completed.
        savedPromptsRequestGeneration++;
        savedPrompts = savedPromptsPromise = savedPromptsLatestPromise = null;
    }
    clearSceneSelectedListLayoutCaches();
    return data.saved_prompt;
}

async function createPromptItem(payload) {
    const generation = ++promptItemsRequestGeneration;
    const response = await api.fetchApi("/scene_prompt/items", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
    });
    const data = await readApiJson(response, "プロンプト作成に失敗しました");
    if (!response.ok) {
        throw new Error(data.error || "プロンプト作成に失敗しました");
    }
    if (generation === promptItemsRequestGeneration) {
        promptItems = Array.isArray(data.items) ? data.items : null;
    } else {
        promptItemsRequestGeneration++;
        promptItems = promptItemsPromise = promptItemsLatestPromise = null;
    }
    return data.item;
}

async function updatePromptItem(payload) {
    const generation = ++promptItemsRequestGeneration;
    const response = await api.fetchApi("/scene_prompt/items", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...payload, mode: "update" }),
    });
    const data = await readApiJson(response, "プロンプト更新に失敗しました");
    if (!response.ok) {
        throw new Error(data.error || "プロンプト更新に失敗しました");
    }
    if (generation === promptItemsRequestGeneration) {
        promptItems = Array.isArray(data.items) ? data.items : null;
    } else {
        promptItemsRequestGeneration++;
        promptItems = promptItemsPromise = promptItemsLatestPromise = null;
    }
    return data.item;
}

function findWidget(node, name) {
    return node?.widgets?.find((widget) => widget.name === name);
}

function setWidgetValue(node, name, value, options = {}) {
    if (!node) {
        return false;
    }
    const widget = findWidget(node, name);
    if (!widget) {
        return false;
    }
    const previousWidgetValue = widget.value;
    widget.value = value;
    node.widgets_values = Array.isArray(node.widgets_values) ? node.widgets_values : [];
    const widgetIndex = Array.isArray(node.widgets) ? node.widgets.indexOf(widget) : -1;
    const previousStoredValue = widgetIndex >= 0 ? node.widgets_values[widgetIndex] : undefined;
    if (widgetIndex >= 0) {
        node.widgets_values[widgetIndex] = value;
    }
    const changed = previousWidgetValue !== value || previousStoredValue !== value;
    if (changed && !options.silent) {
        notifyWidgetChanged(node, widget, value);
    }
    return changed;
}

function notifyWidgetChanged(node, widget, value) {
    try {
        widget?.callback?.(value, app.canvas, node, app.canvas?.graph_mouse);
    } catch (_error) {
        // Some Comfy widgets do not accept callback notifications.
    }
    try {
        node?.onWidgetChanged?.(widget?.name, value, value, widget);
    } catch (_error) {
    }
}

function normalizePathMode(value) {
    const text = String(value || "").trim();
    if (text === PATH_MODE_APPEND) {
        return PATH_MODE_APPEND;
    }
    return PATH_MODE_DIRECTORY;
}

function pathModeOptionLabel(value) {
    return normalizePathMode(value);
}

function widgetOptionValues(widget) {
    const values = widget?.options?.values;
    try {
        return typeof values === "function" ? values() : values;
    } catch (_error) {
        return [];
    }
}

function optionValuesInclude(widget, value) {
    const values = widgetOptionValues(widget);
    return Array.isArray(values) && values.map((item) => String(item)).includes(String(value));
}

function applyWidgetLabel(widget, label) {
    if (!widget || !label) {
        return;
    }
    widget.label = label;
    widget.options = widget.options || {};
    widget.options.display_name = label;
    widget.options.label = label;
}

function applySceneWidgetLabels(node) {
    for (const widget of node.widgets || []) {
        applyWidgetLabel(widget, SCENE_WIDGET_LABELS[widget?.name]);
    }

    const pathMode = findWidget(node, "path_mode");
    if (pathMode) {
        pathMode.options = pathMode.options || {};
        pathMode.options.getOptionLabel = pathModeOptionLabel;
        if (optionValuesInclude(pathMode, PATH_MODE_DIRECTORY)) {
            pathMode.value = normalizePathMode(pathMode.value);
        }
    }

}

function activeStateWidgetName(node) {
    return node?.sceneStateWidgetName || node?.sceneDefaultStateWidgetName || "positive_json";
}

function setActiveStateWidget(node, stateWidgetName) {
    node.sceneStateWidgetName = stateWidgetName || node.sceneDefaultStateWidgetName || "positive_json";
}

function matrixLineStateWidgetName(side) {
    return `matrix_line_${side}_json`;
}

function setMatrixLineDraftContext(node, index, draft, side, renderRows, commitDrafts) {
    const stateWidgetName = matrixLineStateWidgetName(side);
    node.sceneMatrixLineDraftContext = { index, draft, side, stateWidgetName, renderRows, commitDrafts };
    return stateWidgetName;
}

function matrixLineDraftContextFor(node, stateWidgetName) {
    const widgetName = stateWidgetName || activeStateWidgetName(node);
    const context = node?.sceneMatrixLineDraftContext;
    if (!context?.draft || context.stateWidgetName !== widgetName) {
        return null;
    }
    return context;
}

function matrixLineDraftSelectionState(draft, side) {
    const key = side === "negative" ? "negative_json" : "positive_json";
    return selectionStateObjectFromValue(draft?.[key]);
}

function refreshMatrixLineDraftComputedFields(draft) {
    if (!draft) {
        return;
    }
    const order = String(draft.category_order || "").trim();
    const positiveBase = String(draft.positive_base || "").trim();
    const negativeBase = String(draft.negative_base || "").trim();
    const positiveState = selectionStateObjectFromValue(draft.positive_json);
    const negativeState = selectionStateObjectFromValue(draft.negative_json);
    const { positiveParts, negativeParts } = mergePositiveNegativeParts(
        promptPartsFromState(positiveBase, positiveState, order),
        promptPartsFromState(negativeBase, negativeState, order),
        [],
        [],
    );
    draft.positive_parts = positiveParts;
    draft.negative_parts = negativeParts;
    draft.display_labels = [
        ...promptDisplayLabelsFromBaseAndState(positiveBase, positiveState, order),
        ...promptDisplayLabelsFromBaseAndState(negativeBase, negativeState, order),
    ];
}

function writeMatrixLineDraftSelectionState(draft, side, state) {
    if (!draft) {
        return;
    }
    const key = side === "negative" ? "negative_json" : "positive_json";
    draft[key] = serializedSelectionStateObject(state);
    refreshMatrixLineDraftComputedFields(draft);
}

function clearMatrixLineDraftContext(node) {
    if (!node) {
        return;
    }
    node.sceneMatrixLineDraftContext?.commitDrafts?.();
    node.sceneMatrixLineDraftContext = null;
    node.sceneMatrixLinePopupSecondary = false;
}

function commitActiveMatrixLineDraft() {
    activePopupContext?.node?.sceneMatrixLineDraftContext?.commitDrafts?.();
}

function popupStateWidgetName(node, options = {}) {
    return options.stateWidgetName
        || (activePopupContext?.node === node ? activePopupContext.stateWidgetName : null)
        || activeStateWidgetName(node);
}

function activatePopupStateWidget(node, options = {}) {
    const stateWidgetName = popupStateWidgetName(node, options);
    setActiveStateWidget(node, stateWidgetName);
    return stateWidgetName;
}

function createPopupSession() {
    return {
        list: { kind: "categories", path: [] },
        candidateQueries: {},
        searchQuery: "",
        favoritesQuery: "",
        forms: {
            save: { name: "", description: "" },
            create: { category: "", subcategory: "", name: "", prompt: "", description: "" },
        },
        selected: { detailId: null },
        scrollTops: {},
    };
}

function popupSessionScopeKey(node, stateWidgetName) {
    const widgetName = stateWidgetName || activeStateWidgetName(node);
    const matrixContext = matrixLineDraftContextFor(node, widgetName);
    if (!matrixContext) {
        return widgetName;
    }
    const rowId = String(matrixContext.draft?.row_id || matrixContext.index);
    return `${widgetName}::matrix-row:${rowId}`;
}

function popupSessionFor(node, stateWidgetName, scopeKey = null) {
    let sessions = popupSessionsByNode.get(node);
    if (!sessions) {
        sessions = new Map();
        popupSessionsByNode.set(node, sessions);
    }
    const key = scopeKey || popupSessionScopeKey(node, stateWidgetName);
    if (!sessions.has(key)) {
        sessions.set(key, createPopupSession());
    }
    return sessions.get(key);
}

function discardPopupSession(node, scopeKey) {
    const sessions = popupSessionsByNode.get(node);
    if (!sessions) {
        return;
    }
    sessions.delete(scopeKey);
    if (!sessions.size) {
        popupSessionsByNode.delete(node);
    }
}

function setPopupListLocation(session, kind, path = []) {
    session.list = { kind, path: [...path] };
}

function popupListScrollKey(kind, path = []) {
    return `list:${kind}:${pathKey(path)}`;
}

function rememberPopupScroll(session, key, element) {
    if (!element) {
        return;
    }
    element.addEventListener("scroll", () => {
        if (!element.isConnected) return;
        if (element.scenePendingScrollRestore?.appliedTop === element.scrollTop) return;
        element.scenePendingScrollRestore = null;
        session.scrollTops[key] = element.scrollTop;
    });
    element.scenePendingScrollRestore = { top: session.scrollTops[key] || 0, appliedTop: element.scrollTop };
    for (const event of ["wheel", "keydown", "pointerdown", "touchstart"]) {
        element.addEventListener(event, () => { element.scenePendingScrollRestore = null; }, { passive: true });
    }
    requestAnimationFrame(() => {
        if (element.isConnected) restorePopupScroll(element, !element.sceneListRender);
    });
}

function restorePopupScroll(element, complete = false) {
    const pending = element.scenePendingScrollRestore;
    if (!pending) return;
    element.scrollTop = pending.top;
    pending.appliedTop = element.scrollTop;
    if (complete || element.scrollTop >= pending.top) element.scenePendingScrollRestore = null;
}

function resetPopupForm(session, formName) {
    if (formName === "save") {
        session.forms.save = { name: "", description: "" };
    } else if (formName === "create") {
        session.forms.create = { category: "", subcategory: "", name: "", prompt: "", description: "" };
    }
}

function bindPopupFormSubmit(button, session, formName, submit, disabled = false) {
    const pending = session.pendingForms ||= {};
    const refresh = () => { button.disabled = disabled || Boolean(pending[formName]); };
    if (pending[formName]) pending[formName].refresh = refresh;
    refresh();
    button.addEventListener("click", async () => {
        if (disabled || pending[formName]) return;
        const submission = { refresh };
        pending[formName] = submission;
        refresh();
        try {
            await submit();
        } finally {
            delete pending[formName];
            submission.refresh();
        }
    });
}

function readStateFromWidget(node, stateWidgetName) {
    const widgetName = stateWidgetName || activeStateWidgetName(node);
    const matrixLineContext = matrixLineDraftContextFor(node, widgetName);
    if (matrixLineContext) {
        return matrixLineDraftSelectionState(matrixLineContext.draft, matrixLineContext.side);
    }
    const widget = findWidget(node, widgetName);
    const raw = serializedSelectionStateValue(node, widget, widgetName);
    return parseSelectionState(raw);
}

function serializedSelectionStateValue(node, widget, widgetName) {
    if (widget?.value != null && String(widget.value).trim()) {
        return widget.value;
    }
    if (!Array.isArray(node?.widgets_values)) {
        return "";
    }
    const widgetIndex = Array.isArray(node?.widgets) && widget ? node.widgets.indexOf(widget) : -1;
    if (widgetIndex >= 0 && node.widgets_values[widgetIndex] != null && String(node.widgets_values[widgetIndex]).trim()) {
        return node.widgets_values[widgetIndex];
    }
    if (widgetName) {
        const namedIndex = (node.widgets || []).findIndex((candidate) => candidate?.name === widgetName);
        if (namedIndex >= 0 && node.widgets_values[namedIndex] != null && String(node.widgets_values[namedIndex]).trim()) {
            return node.widgets_values[namedIndex];
        }
    }
    return "";
}

function readState(node) {
    return readStateFromWidget(node, activeStateWidgetName(node));
}

function writeStateToWidget(node, state, stateWidgetName) {
    const widgetName = stateWidgetName || activeStateWidgetName(node);
    const matrixLineContext = matrixLineDraftContextFor(node, widgetName);
    if (matrixLineContext) {
        writeMatrixLineDraftSelectionState(matrixLineContext.draft, matrixLineContext.side, state);
        matrixLineContext.renderRows?.();
        return;
    }
    const widget = findWidget(node, widgetName);
    const nextValue = JSON.stringify(state);
    if (widget) {
        widget.value = nextValue;
        node.widgets_values = Array.isArray(node.widgets_values) ? node.widgets_values : [];
        const widgetIndex = Array.isArray(node.widgets) ? node.widgets.indexOf(widget) : -1;
        if (widgetIndex >= 0) {
            node.widgets_values[widgetIndex] = nextValue;
        }
        notifyWidgetChanged(node, widget, nextValue);
    }
}

function writeState(node, state, options = {}) {
    const stateWidgetName = options.stateWidgetName || activeStateWidgetName(node);
    setActiveStateWidget(node, stateWidgetName);
    if (matrixLineDraftContextFor(node, stateWidgetName)) {
        writeStateToWidget(node, state, stateWidgetName);
        return;
    }
    const widget = findWidget(node, stateWidgetName);
    if (!widget || widget.value === JSON.stringify(state)) return;
    return withSceneUserChange(node, () => {
        writeStateToWidget(node, state, stateWidgetName);
        clearSceneComputedCaches(node);
        refreshNode(node, { expand: true, reserveSelectedListLine: !!options.reserveSelectedListLine });
        if (isScenePromptNode(node) || isSceneApplyLoraNode(node)) {
            refreshDownstreamSceneNodes(node);
        }
        if (options.fitHeight) {
            scheduleFitHeight(node, options.fitDelay ?? 80);
        }
        node.graph?.change?.();
    });
}

function itemPath(item) {
    const path = item.category_path;
    if (!Array.isArray(path)) {
        return [];
    }
    return path.map((part) => String(part).trim()).filter(Boolean);
}

function pathKey(path) {
    return path.join(" > ");
}

function pathLabel(path) {
    return pathKey(path);
}

function stripCountSuffix(label) {
    return String(label || "")
        .replace(/\s*\(\s*\d+\s*(?:\/\s*\d+\s*)?\)\s*$/u, "")
        .trim();
}

function displayPathLabel(path) {
    return path.map(stripCountSuffix).filter(Boolean).join(" > ");
}

function displayCategoryLabel(category) {
    return String(category || "")
        .split(" > ")
        .map(stripCountSuffix)
        .filter(Boolean)
        .join(" > ");
}

function itemCategoryKey(item) {
    return item.category_key || pathKey(itemPath(item));
}

function itemCategoryLabel(item) {
    return item.category_label || pathLabel(itemPath(item));
}

function pathsEqual(left, right) {
    return left.length === right.length && left.every((part, index) => part === right[index]);
}

function pathStartsWith(path, prefix) {
    return prefix.every((part, index) => path[index] === part);
}

function itemMatchesPath(item, path) {
    return pathsEqual(itemPath(item), path);
}

function itemStartsWithPath(item, path) {
    return pathStartsWith(itemPath(item), path);
}

function itemKey(item) {
    return `${itemCategoryKey(item)}::${item.id || item.label || item.prompt || ""}`;
}

function refreshFavoriteUI(refreshList = false) {
    for (const button of document.querySelectorAll(".pc-favorite")) {
        const checked = !!favoriteKeys?.has(button.dataset.favoriteKey);
        button.textContent = checked ? "★" : "☆";
        button.setAttribute("aria-pressed", String(checked));
        button.title = checked ? "お気に入りから解除" : "お気に入りに追加";
        button.setAttribute("aria-label", button.title);
        button.disabled = favoriteKeys === null;
    }
    for (const status of document.querySelectorAll(".pc-favorites-status")) {
        status.hidden = !favoritesError;
        status.querySelector(".pc-error").textContent = favoritesError;
        status.querySelector("button").hidden = favoriteKeys !== null;
    }
    if (refreshList) {
        activePopupContext?.refreshFavorites?.();
    }
}

function loadFavorites() {
    if (favoriteKeys !== null) {
        return Promise.resolve(favoriteKeys);
    }
    if (!favoritesPromise) {
        favoritesPromise = (async () => {
            try {
                const response = await api.getUserData(FAVORITES_USER_DATA_FILE);
                if (!response.ok && response.status !== 404) {
                    throw new Error(`HTTP ${response.status}`);
                }
                const keys = response.status === 404 ? [] : await response.json();
                if (!Array.isArray(keys) || keys.some((key) => typeof key !== "string")) {
                    throw new Error("保存データの形式が不正です。");
                }
                favoriteKeys = new Set(keys);
                favoritesError = "";
                return favoriteKeys;
            } catch (error) {
                favoritesError = `お気に入りを読み込めませんでした。${error.message}`;
                throw error;
            } finally {
                favoritesPromise = null;
                refreshFavoriteUI(true);
            }
        })();
    }
    return favoritesPromise;
}

function toggleFavorite(key) {
    const operation = favoriteWriteQueue.then(async () => {
        await loadFavorites();
        const next = new Set(favoriteKeys);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        await api.storeUserData(FAVORITES_USER_DATA_FILE, [...next], {
            overwrite: true, stringify: true, throwOnError: true,
        });
        favoriteKeys = next;
        favoritesError = "";
        refreshFavoriteUI(true);
    });
    favoriteWriteQueue = operation.catch((error) => {
        favoritesError = `お気に入りを保存できませんでした。${error.message}`;
        refreshFavoriteUI();
    });
    return favoriteWriteQueue;
}

function appendFavoriteButton(container, item) {
    const button = createButton("☆", "pc-favorite");
    button.dataset.favoriteKey = itemKey(item);
    const checked = !!favoriteKeys?.has(itemKey(item));
    button.textContent = checked ? "★" : "☆";
    button.title = checked ? "お気に入りから解除" : "お気に入りに追加";
    button.setAttribute("aria-label", button.title);
    button.setAttribute("aria-pressed", String(checked));
    button.disabled = favoriteKeys === null;
    button.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        void toggleFavorite(itemKey(item));
    });
    container.appendChild(button);
}

function normalizeWeight(value) {
    const number = typeof value === "number" ? value : Number.parseFloat(String(value ?? "").trim());
    if (!Number.isFinite(number)) {
        throw new Error("強度は有限の数値で指定してください。");
    }
    return number;
}

function weightForStorage(value) {
    const weight = normalizeWeight(value ?? 1);
    if (Math.abs(weight - 1) < 0.0005) {
        return null;
    }
    return Number(weight.toFixed(3));
}

function itemWeight(item) {
    return normalizeWeight(item?.weight ?? 1);
}

function formatWeight(value) {
    const weight = normalizeWeight(value);
    return weight.toFixed(3).replace(/0+$/u, "").replace(/\.$/u, "");
}

function splitPromptParts(text) {
    const parts = [];
    let current = "";
    let depth = 0;
    for (const character of String(text || "")) {
        if (character === "{") depth += 1;
        if (character === "}" && depth) depth -= 1;
        if ((character === "," || character === "\n") && depth === 0) {
            if (current.trim()) parts.push(current.trim());
            current = "";
        } else {
            current += character;
        }
    }
    if (current.trim()) parts.push(current.trim());
    return parts.map((part, index) => ({ index, text: part }));
}

function promptIdentity(part) {
    const text = String(part ?? "").trim();
    let start = 0, end = text.length, weight = 1;
    while (text[start] === "(" && text[end - 1] === ")") {
        const colon = text.lastIndexOf(":", end - 2);
        if (colon < start + 1) break;
        const raw = text.slice(colon + 1, end - 1).trim();
        if (!/^[+-]?(?:[0-9](?:_?[0-9])*(?:\.(?:[0-9](?:_?[0-9])*)?)?|\.[0-9](?:_?[0-9])*)(?:[eE][+-]?[0-9](?:_?[0-9])*)?$/u.test(raw)) break;
        const number = Number(raw.replaceAll("_", ""));
        if (!Number.isFinite(number)) break;
        // ComfyUI replaces an outer explicit weight with the innermost one.
        weight = number;
        start++;
        end = colon;
        while (start < end && /\s/u.test(text[start])) start++;
        while (end > start && /\s/u.test(text[end - 1])) end--;
    }
    return { key: text.slice(start, end).replace(/\s+/gu, " ").toLowerCase(), weight };
}

function promptOverrideKey(part) {
    return promptIdentity(part).key;
}

function uniquePromptParts(parts, blockedOverrideKeys = new Set()) {
    const winners = new Map();
    const out = [];
    for (const part of parts || []) {
        const text = String(part ?? "").trim();
        const { key, weight } = promptIdentity(text);
        if (!key || blockedOverrideKeys.has(key)) continue;
        const previous = winners.get(key);
        if (!previous) {
            winners.set(key, { index: out.length, weight });
            out.push(text);
        } else if (weight > previous.weight) {
            previous.weight = weight;
            out[previous.index] = text;
        }
    }
    return out;
}

function promptOverrideKeys(parts) {
    return new Set((parts || []).map((part) => promptOverrideKey(part)).filter(Boolean));
}

function mergePositiveNegativeParts(basePositive, baseNegative, addedPositive, addedNegative) {
    const negativeParts = uniquePromptParts([...(baseNegative || []), ...(addedNegative || [])]);
    const positiveParts = uniquePromptParts(
        [...(basePositive || []), ...(addedPositive || [])],
        promptOverrideKeys(negativeParts),
    );
    return { positiveParts, negativeParts };
}

function itemPromptParts(item) {
    return splitPromptParts(item?.prompt);
}

function itemHasMultipleParts(item) {
    return itemPromptParts(item).length > 1;
}

function partKey(part) {
    return `${Number(part?.index) || 0}::${String(part?.text || "").trim()}`;
}

function normalizedSelectedParts(item, source = item) {
    const parts = itemPromptParts(item);
    if (!parts.length || !Array.isArray(source?.selected_parts)) {
        return null;
    }

    if (!source.selected_parts.length) {
        throw new Error("選択済みのプロンプト要素が空です。");
    }
    const sourceParts = itemPromptParts(source);
    const samePrompt = item.prompt === source.prompt;
    const used = new Set();
    const fallbackOccurrences = new Map();
    return normalizeMissingPartIndexes(source.selected_parts.map((raw) => {
        if (!raw || typeof raw !== "object" || !Number.isInteger(raw.index) || raw.index < 0
            || typeof raw.text !== "string" || !raw.text.trim()) {
            throw new Error("選択済みのプロンプト要素が不正です。");
        }
        if (Object.hasOwn(raw, "missing") && typeof raw.missing !== "boolean") {
            throw new Error("選択済みのプロンプト要素が不正です。");
        }
        const text = raw.text.trim();
        let occurrence = null;
        if (!raw.missing && raw.index < sourceParts.length && sourceParts[raw.index]?.text === text) {
            occurrence = sourceParts
                .slice(0, raw.index + 1)
                .filter((part) => part.text === text)
                .length - 1;
        }
        if (occurrence === null) {
            const missingOccurrence = fallbackOccurrences.get(text) || 0;
            occurrence = sourceParts.filter((part) => part.text === text).length + missingOccurrence;
            fallbackOccurrences.set(text, missingOccurrence + 1);
        }

        let matched = samePrompt && !raw.missing && parts[raw.index]?.text === text && !used.has(raw.index) ? parts[raw.index] : null;
        let seen = -1;
        for (const part of samePrompt ? [] : parts) {
            if (part.text !== text) {
                continue;
            }
            seen += 1;
            if (seen === occurrence && !used.has(part.index)) {
                matched = part;
                break;
            }
        }

        const selectedPart = matched
            ? { index: matched.index, text: matched.text }
            : { index: raw.index, text, missing: true };
        if (matched) {
            used.add(matched.index);
        }
        const stored = weightForStorage(raw.weight ?? 1);
        if (stored !== null) selectedPart.weight = stored;
        return selectedPart;
    }), parts.length);
}

function itemHasPartSelection(item) {
    return !!normalizedSelectedParts(item, item);
}

function itemHasPartialSelection(item) {
    const selectedParts = normalizedSelectedParts(item, item);
    return !!selectedParts && (
        selectedParts.some((part) => part.missing)
        || selectedParts.filter((part) => !part.missing).length < itemPromptParts(item).length
    );
}

function itemWeightSuffix(item) {
    if (!item || itemHasPartSelection(item)) {
        return "";
    }
    const weight = itemWeight(item);
    return Math.abs(weight - 1) < 0.0005 ? "" : `:${formatWeight(weight)}`;
}

function itemBaseLabel(item, options = {}) {
    const label = item?.label || item?.prompt || item?.id || "prompt";
    const weightedLabel = options.showWeight === false ? label : `${label}${itemWeightSuffix(item)}`;
    return itemHasPartialSelection(item) ? `${weightedLabel}（一部）` : weightedLabel;
}

function selectedItemFor(state, item) {
    const key = itemKey(item);
    return selectedItems(state).find((selected) => itemKey(selected) === key) || null;
}

function itemForState(item, weightSource = item) {
    const selected = { ...item };
    const selectedParts = normalizedSelectedParts(item, weightSource);
    if (selectedParts) {
        selected.selected_parts = selectedParts;
        delete selected.weight;
    } else {
        delete selected.selected_parts;
        const stored = weightForStorage(weightSource?.weight);
        if (stored === null) {
            delete selected.weight;
        } else {
            selected.weight = stored;
        }
    }
    return selected;
}

function itemForEditedState(updatedItem, previousItem) {
    return itemForState(updatedItem, previousItem);
}

function replacePromptItemInState(state, originalCategory, originalKey, updatedItem, updatedCategory) {
    let changed = false;
    const nextCategories = Object.create(null);
    const matchKeys = new Set([originalKey]);
    for (const [category, items] of Object.entries(state.categories || {})) {
        const nextItems = [];
        for (const item of items || []) {
            if ((category === originalCategory || itemCategoryKey(item) === originalCategory) && matchKeys.has(itemKey(item))) {
                const replacement = itemForEditedState(updatedItem, item);
                if (replacement) {
                    const replacementCategory = itemCategoryKey(replacement) || updatedCategory;
                    if (replacementCategory === category && itemKey(item) === itemKey(replacement)
                        && item.label === replacement.label && item.prompt === replacement.prompt
                        && (item.description || "") === (replacement.description || "")
                        && itemSelectionSignature(item) === itemSelectionSignature(replacement)) {
                        nextItems.push(item);
                        continue;
                    }
                    if (replacementCategory === category) {
                        nextItems.push(replacement);
                    } else {
                        nextCategories[replacementCategory] = nextCategories[replacementCategory] || [];
                        nextCategories[replacementCategory].push(replacement);
                    }
                }
                changed = true;
            } else {
                nextItems.push(item);
            }
        }
        if (nextItems.length) {
            nextCategories[category] = [...(nextCategories[category] || []), ...nextItems];
        } else if ((items || []).length && !nextCategories[category]) {
            changed = true;
        }
    }

    if (!changed) {
        return { state, changed: false };
    }
    return {
        state: {
            ...state,
            categories: nextCategories,
        },
        changed: true,
    };
}

function replaceSelectedPromptItem(node, originalItem, updatedItem, options = {}) {
    if (!node || !updatedItem) {
        return false;
    }
    const originalCategory = itemCategoryKey(originalItem);
    const updatedCategory = itemCategoryKey(updatedItem);
    const originalKey = itemKey(originalItem);
    if (!originalCategory || !updatedCategory || !originalKey) {
        return false;
    }

    let anyChanged = false;
    const previousStateWidgetName = activeStateWidgetName(node);
    const matrixLineContext = matrixLineDraftContextFor(node, options.stateWidgetName);
    if (matrixLineContext) {
        let draftChanged = false;
        for (const side of ["positive", "negative"]) {
            const currentState = matrixLineDraftSelectionState(matrixLineContext.draft, side);
            const result = replacePromptItemInState(currentState, originalCategory, originalKey, updatedItem, updatedCategory);
            if (result.changed) {
                writeMatrixLineDraftSelectionState(matrixLineContext.draft, side, result.state);
                draftChanged = true;
                anyChanged = true;
            }
        }
        if (draftChanged) {
            matrixLineContext.renderRows?.();
        }
    }

    const stateWidgetNames = matrixLineContext
        ? selectionStateWidgetNames(node)
        : [
            options.stateWidgetName,
            ...selectionStateWidgetNames(node),
        ].filter(Boolean);
    for (const stateWidgetName of [...new Set(stateWidgetNames)]) {
        const state = readStateFromWidget(node, stateWidgetName);
        const result = replacePromptItemInState(state, originalCategory, originalKey, updatedItem, updatedCategory);
        if (result.changed) {
            writeStateToWidget(node, result.state, stateWidgetName);
            anyChanged = true;
        }
    }
    setActiveStateWidget(node, previousStateWidgetName);
    return anyChanged;
}

function replacePromptItemInMatrixState(state, originalCategory, originalKey, updatedItem, updatedCategory) {
    let changed = false;
    const nextSets = [];
    for (const line of state?.sets || []) {
        let nextLine = { ...line };
        let lineChanged = false;
        for (const side of ["positive", "negative"]) {
            const key = side === "negative" ? "negative_json" : "positive_json";
            const result = replacePromptItemInState(
                selectionStateObjectFromValue(nextLine[key]),
                originalCategory,
                originalKey,
                updatedItem,
                updatedCategory,
            );
            if (result.changed) {
                nextLine[key] = serializedSelectionStateObject(result.state);
                lineChanged = true;
                changed = true;
            }
        }
        if (lineChanged) {
            refreshMatrixLineDraftComputedFields(nextLine);
            nextLine = normalizeMatrixLine(nextLine);
        }
        nextSets.push(nextLine);
    }

    return {
        state: {
            ...(state || {}),
            version: 1,
            sets: nextSets,
        },
        changed,
    };
}

function graphNodes() {
    return Array.isArray(app?.graph?._nodes) ? app.graph._nodes.filter(Boolean) : [];
}

function preflightPromptItemReplacement(node, originalItem, updatedItem, options = {}) {
    const originalCategory = itemCategoryKey(originalItem);
    const updatedCategory = itemCategoryKey(updatedItem);
    const originalKey = itemKey(originalItem);
    if (!originalCategory || !updatedCategory || !originalKey) {
        return;
    }

    const matrixLineContext = matrixLineDraftContextFor(node, options.stateWidgetName);
    if (matrixLineContext) {
        for (const side of ["positive", "negative"]) {
            replacePromptItemInState(
                matrixLineDraftSelectionState(matrixLineContext.draft, side),
                originalCategory,
                originalKey,
                updatedItem,
                updatedCategory,
            );
        }
    }

    for (const graphNode of graphNodes()) {
        if (isScenePromptNode(graphNode) || isSceneApplyLoraNode(graphNode)) {
            for (const stateWidgetName of selectionStateWidgetNames(graphNode)) {
                replacePromptItemInState(
                    readStateFromWidget(graphNode, stateWidgetName),
                    originalCategory,
                    originalKey,
                    updatedItem,
                    updatedCategory,
                );
            }
        }
        if (isPromptMatrixNode(graphNode)) {
            replacePromptItemInMatrixState(
                readMatrixState(graphNode),
                originalCategory,
                originalKey,
                updatedItem,
                updatedCategory,
            );
        }
    }
}

function replacePromptItemEverywhere(originalItem, updatedItem, nodes = graphNodes()) {
    if (!updatedItem) {
        return false;
    }
    const originalCategory = itemCategoryKey(originalItem);
    const updatedCategory = itemCategoryKey(updatedItem);
    const originalKey = itemKey(originalItem);
    if (!originalCategory || !updatedCategory || !originalKey) {
        return false;
    }

    let anyChanged = false;
    for (const graphNode of nodes) {
        if (isScenePromptNode(graphNode) || isSceneApplyLoraNode(graphNode)) {
            let nodeChanged = false;
            const previousStateWidgetName = activeStateWidgetName(graphNode);
            for (const stateWidgetName of selectionStateWidgetNames(graphNode)) {
                const state = readStateFromWidget(graphNode, stateWidgetName);
                const result = replacePromptItemInState(state, originalCategory, originalKey, updatedItem, updatedCategory);
                if (result.changed) {
                    writeStateToWidget(graphNode, result.state, stateWidgetName);
                    nodeChanged = true;
                }
            }
            setActiveStateWidget(graphNode, previousStateWidgetName);
            if (nodeChanged) {
                clearSceneComputedCaches(graphNode);
                refreshNode(graphNode);
                refreshDownstreamSceneNodes(graphNode);
                graphNode.graph?.change?.();
                anyChanged = true;
            }
        }

        if (isPromptMatrixNode(graphNode)) {
            const result = replacePromptItemInMatrixState(
                readMatrixState(graphNode),
                originalCategory,
                originalKey,
                updatedItem,
                updatedCategory,
            );
            if (result.changed) {
                writeMatrixState(graphNode, result.state, { fitHeight: false });
                anyChanged = true;
            }
        }
    }

    return anyChanged;
}

function itemSearchHaystack(item) {
    return [
        itemCategoryLabel(item),
        ...itemPath(item),
        item.label,
        item.description,
        item.prompt,
        item.id,
    ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
}

function pathSearchHaystack(path) {
    return [
        displayPathLabel(path),
        path[path.length - 1],
        ...path,
    ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
}

function allCategoryPaths(items) {
    return promptCatalogIndex(items).paths;
}

function catalogPathKey(path) {
    return JSON.stringify(path);
}

function promptCatalogIndex(items) {
    const cached = promptCatalogIndexes.get(items);
    if (cached) return cached;
    const rootKey = catalogPathKey([]);
    const branches = new Map([[rootKey, { path: [], children: new Set(), items: [], total: 0 }]]);
    const categories = new Set();
    const byKey = new Map();
    const fallback = new Map();
    for (const item of items) {
        const path = itemPath(item);
        let parent = branches.get(rootKey);
        parent.total += 1;
        for (let depth = 1; depth <= path.length; depth += 1) {
            const prefix = path.slice(0, depth);
            const key = catalogPathKey(prefix);
            let branch = branches.get(key);
            if (!branch) {
                branch = { path: prefix, children: new Set(), items: [], total: 0 };
                branches.set(key, branch);
            }
            parent.children.add(path[depth - 1]);
            branch.total += 1;
            parent = branch;
        }
        parent.items.push(item);
        const category = itemCategoryKey(item);
        if (category) categories.add(category);
        byKey.set(itemKey(item), item);
        let labels = fallback.get(category);
        if (!labels) fallback.set(category, labels = new Map());
        let prompts = labels.get(item.label);
        if (!prompts) labels.set(item.label, prompts = new Map());
        // null retains the existing rejection of ambiguous legacy-ID matches.
        prompts.set(item.prompt, prompts.has(item.prompt) ? null : item);
    }
    for (const branch of branches.values()) {
        branch.children = [...branch.children].sort((a, b) => a.localeCompare(b, "ja"));
    }
    const paths = [...branches.values()].filter((branch) => branch.path.length).map((branch) => branch.path)
        .sort((a, b) => displayPathLabel(a).localeCompare(displayPathLabel(b), "ja"));
    const index = { branches, paths, categories, byKey, fallback };
    promptCatalogIndexes.set(items, index);
    return index;
}

function selectionPathCounts(state) {
    const exact = new Map();
    const branch = new Map();
    for (const item of selectedItems(state)) {
        const path = itemPath(item);
        const key = catalogPathKey(path);
        exact.set(key, (exact.get(key) || 0) + 1);
        for (let depth = 0; depth <= path.length; depth += 1) {
            const prefix = catalogPathKey(path.slice(0, depth));
            branch.set(prefix, (branch.get(prefix) || 0) + 1);
        }
    }
    return { exact, branch };
}

function searchCategoryPaths(items, query, depth) {
    return allCategoryPaths(items)
        .filter((path) => (depth === 1 ? path.length === 1 : path.length > 1))
        .filter((path) => pathSearchHaystack(path).includes(query));
}

function selectedItems(state) {
    return Object.values(state.categories || {}).flat().filter(Boolean);
}

function promptTextFromSelectedItem(item) {
    const selectedParts = normalizedSelectedParts(item, item);
    if (selectedParts) {
        return selectedParts
            .filter((part) => !part.missing)
            .map((part) => {
                const weight = itemWeight(part);
                return Math.abs(weight - 1) < 0.0005 ? part.text : `(${part.text}:${formatWeight(weight)})`;
            })
            .filter(Boolean);
    }

    const prompt = String(item?.prompt || "").trim();
    if (!prompt) {
        return [];
    }
    const weight = itemWeight(item);
    return [Math.abs(weight - 1) < 0.0005 ? prompt : `(${prompt}:${formatWeight(weight)})`];
}

function orderedSelectionCategories(state, orderText = "") {
    const categories = Object.keys(state?.categories || {});
    const order = String(orderText || "")
        .split(/[,、\n]/u)
        .map((part) => part.trim())
        .filter(Boolean);
    const ordered = [];
    const used = new Set();

    for (const wanted of order) {
        const match = categories.find((category) => category === wanted || category.endsWith(` > ${wanted}`));
        if (match && !used.has(match)) {
            ordered.push(match);
            used.add(match);
        }
    }

    for (const category of categories) {
        if (!used.has(category)) {
            ordered.push(category);
        }
    }
    return ordered;
}

function promptPartsFromState(baseText, state, orderText = "") {
    const parts = splitPromptParts(baseText).map((part) => part.text);
    for (const category of orderedSelectionCategories(state, orderText)) {
        for (const item of state?.categories?.[category] || []) {
            parts.push(...promptTextFromSelectedItem(item));
        }
    }
    return parts.map((part) => String(part || "").trim()).filter(Boolean);
}

function promptEntriesFromState(state, orderText = "") {
    const entries = [];
    for (const category of orderedSelectionCategories(state, orderText)) {
        for (const item of state?.categories?.[category] || []) {
            const positiveParts = promptTextFromSelectedItem(item)
                .map((part) => String(part || "").trim())
                .filter(Boolean);
            if (!positiveParts.length) {
                continue;
            }
            entries.push({
                label: itemBaseLabel(item, { showWeight: false }),
                positive_parts: positiveParts,
            });
        }
    }
    return entries;
}

function promptLabelsFromState(state, orderText = "") {
    const labels = [];
    for (const category of orderedSelectionCategories(state, orderText)) {
        for (const item of state?.categories?.[category] || []) {
            const label = String(item?.label || "").trim();
            if (label) {
                labels.push(label);
            }
        }
    }
    return labels;
}

function promptDisplayLabelsFromBaseAndState(baseText, state, orderText = "") {
    return promptLabelsFromState(state, orderText)
        .map((part) => String(part || "").trim())
        .filter(Boolean);
}

function selectedKeys(state) {
    return new Set(selectedItems(state).map(itemKey));
}

function selectedItemMap(state, firstWins = false) {
    const selected = new Map();
    for (const item of selectedItems(state)) {
        const key = itemKey(item);
        if (!firstWins || !selected.has(key)) selected.set(key, item);
    }
    return selected;
}

function cloneSelectionState(state) {
    const cloned = { version: state?.version || 1, categories: Object.create(null) };
    for (const [category, items] of Object.entries(state?.categories || {})) {
        const clonedItems = (items || []).filter(Boolean).map((item) => itemForState(item, item));
        if (clonedItems.length) {
            cloned.categories[category] = clonedItems;
        }
    }
    return cloned;
}

function mergeSelectedItemsForDisplay(displayState, sourceState) {
    if (!displayState.categories || typeof displayState.categories !== "object") {
        displayState.categories = Object.create(null);
    }

    for (const [sourceCategory, items] of Object.entries(sourceState?.categories || {})) {
        for (const item of items || []) {
            if (!item) {
                continue;
            }
            const category = itemCategoryKey(item) || sourceCategory;
            if (!category) {
                continue;
            }
            const targetItems = displayState.categories[category] || [];
            const key = itemKey(item);
            const nextItem = itemForState(item, item);
            const existingIndex = targetItems.findIndex((existing) => itemKey(existing) === key);
            if (existingIndex >= 0) {
                targetItems[existingIndex] = nextItem;
            } else {
                targetItems.push(nextItem);
            }
            displayState.categories[category] = targetItems;
        }
    }
    return displayState;
}

function savedPromptKey(savedPrompt) {
    return String(savedPrompt?.id || savedPrompt?.name || "");
}

function savedPromptPath(savedPrompt) {
    const path = Array.isArray(savedPrompt?.category_path) ? savedPrompt.category_path : [];
    const normalized = path.map((part) => stripCountSuffix(part)).filter(Boolean);
    if (normalized.length) {
        return normalized;
    }
    return [savedPrompt?.name || savedPrompt?.id || "保存済みプロンプト"].filter(Boolean);
}

function savedPromptStartsWithPath(savedPrompt, path) {
    return pathStartsWith(savedPromptPath(savedPrompt), path);
}

function savedPromptMatchesPath(savedPrompt, path) {
    return pathsEqual(savedPromptPath(savedPrompt), path);
}

function getSavedPromptChildSegments(saved, path) {
    const names = new Set();
    for (const savedPrompt of saved || []) {
        const promptPath = savedPromptPath(savedPrompt);
        if (promptPath.length > path.length && pathStartsWith(promptPath, path)) {
            names.add(promptPath[path.length]);
        }
    }
    return [...names].sort((a, b) => a.localeCompare(b, "ja"));
}

function savedPromptsForPath(saved, path) {
    return (saved || []).filter((savedPrompt) => savedPromptMatchesPath(savedPrompt, path));
}

function savedPromptCountForPath(saved, state, path) {
    const selected = selectedKeys(state);
    const branch = (saved || []).filter((savedPrompt) => savedPromptStartsWithPath(savedPrompt, path));
    return {
        total: branch.length,
        selected: branch.filter((savedPrompt) => savedPromptMatches(savedPrompt, selected)).length,
    };
}

function savedPromptMatches(savedPrompt, selected) {
    const items = Array.isArray(savedPrompt?.items) ? savedPrompt.items : [];
    if (!items.length) {
        return false;
    }
    if (selected instanceof Map) {
        return items.every((item) => {
            const current = selected.get(itemKey(item));
            return current && itemSelectionSignature(current) === itemSelectionSignature(item);
        });
    }
    return items.every((item) => selected.has(itemKey(item)));
}

function itemSelectionSignature(item) {
    const selectedParts = normalizedSelectedParts(item, item);
    if (selectedParts) {
        return JSON.stringify({
            mode: "parts",
            parts: selectedParts.map((part) => ({
                index: part.index,
                text: part.text,
                missing: !!part.missing,
                weight: weightForStorage(part.weight),
            })),
        });
    }
    return JSON.stringify({
        mode: "all",
        weight: weightForStorage(item?.weight),
    });
}

function matchedSavedPrompts(state, saved = savedPrompts || []) {
    const selected = selectedItemMap(state);
    return (saved || []).filter((savedPrompt) => savedPromptMatches(savedPrompt, selected));
}

function itemsCoveredBySavedPrompts(saved) {
    const covered = new Set();
    for (const savedPrompt of saved || []) {
        for (const item of savedPrompt.items || []) {
            covered.add(itemKey(item));
        }
    }
    return covered;
}

function uncoveredCategories(state, saved) {
    const covered = itemsCoveredBySavedPrompts(saved);
    const categories = [];
    for (const [category, items] of Object.entries(state.categories || {})) {
        const visibleItems = (items || []).filter((item) => !covered.has(itemKey(item)));
        if (visibleItems.length) {
            categories.push([category, visibleItems]);
        }
    }
    return categories;
}

function addItemsToState(state, items) {
    for (const item of items || []) {
        const category = itemCategoryKey(item);
        if (!category) {
            continue;
        }
        const categoryItems = state.categories[category] || [];
        const key = itemKey(item);
        if (!categoryItems.some((existing) => itemKey(existing) === key)) {
            categoryItems.push(itemForState(item));
        }
        state.categories[category] = categoryItems;
    }
}

function setSavedPromptChecked(node, savedPrompt, checked, options = {}) {
    const stateWidgetName = popupStateWidgetName(node, options);
    const state = readStateFromWidget(node, stateWidgetName);
    if (checked) {
        addItemsToState(state, savedPrompt.items || []);
    } else {
        const keys = new Set((savedPrompt.items || []).map(itemKey));
        for (const [category, items] of Object.entries(state.categories || {})) {
            state.categories[category] = (items || []).filter((item) => !keys.has(itemKey(item)));
            if (!state.categories[category].length) {
                delete state.categories[category];
            }
        }
    }
    writeState(node, state, checked
        ? { reserveSelectedListLine: true, stateWidgetName }
        : { fitHeight: true, stateWidgetName });
}

function pruneStateToData(node, state, items, options = {}) {
    const { categories: validCategories, byKey: currentItems, fallback } = promptCatalogIndex(items);
    let changed = false;
    const nextCategories = Object.create(null);

    for (const [category, selected] of Object.entries(state.categories || {})) {
        if (!validCategories.has(category)) throw new Error(`選択済みカテゴリ「${category}」が候補データにありません。`);

        const kept = [];
        for (const item of selected || []) {
            let currentItem = currentItems.get(itemKey(item));
            if (!currentItem || itemCategoryKey(currentItem) !== category) {
                currentItem = fallback.get(category)?.get(item.label)?.get(item.prompt);
                if (!currentItem) {
                    throw new Error(`選択済み候補「${item.label || item.prompt}」が候補データにありません。`);
                }
            }
            const keptItem = itemForState(currentItem, item);
            kept.push(keptItem);
            if (itemKey(item) !== itemKey(keptItem)
                || item.label !== keptItem.label || item.prompt !== keptItem.prompt
                || (item.description || "") !== (keptItem.description || "")
                || itemSelectionSignature(item) !== itemSelectionSignature(keptItem)) changed = true;
        }

        if (kept.length) {
            nextCategories[category] = kept;
        }
    }

    if (changed) {
        state.categories = nextCategories;
        writeStateToWidget(node, state, options.stateWidgetName || activeStateWidgetName(node));
    }
    return state;
}

function selectionStateWidgetNames(node) {
    const names = [];
    for (const name of ["positive_json", "negative_json"]) {
        if (findWidget(node, name)) {
            names.push(name);
        }
    }
    return names.length ? names : [activeStateWidgetName(node)];
}

function pruneAllSelectionStatesToData(node, items) {
    const previous = activeStateWidgetName(node);
    for (const stateWidgetName of selectionStateWidgetNames(node)) {
        pruneStateToData(node, readStateFromWidget(node, stateWidgetName), items, { stateWidgetName });
    }
    setActiveStateWidget(node, previous);
}

function getChildSegments(items, path) {
    return promptCatalogIndex(items).branches.get(catalogPathKey(path))?.children || [];
}

function itemsForPath(items, path) {
    return promptCatalogIndex(items).branches.get(catalogPathKey(path))?.items || [];
}

function rootCategories(items) {
    return [...new Set(getChildSegments(items, []).map(stripCountSuffix))].sort((a, b) => a.localeCompare(b, "ja"));
}

function subcategoriesFor(items, category) {
    const selectedCategory = stripCountSuffix(category);
    const subcategories = new Set();
    for (const root of getChildSegments(items, [])) {
        if (stripCountSuffix(root) === selectedCategory) {
            for (const child of getChildSegments(items, [root])) subcategories.add(stripCountSuffix(child));
        }
    }
    return [...subcategories].sort((a, b) => a.localeCompare(b, "ja"));
}

function countForPath(items, state, path, counts = selectionPathCounts(state)) {
    return {
        total: promptCatalogIndex(items).branches.get(catalogPathKey(path))?.total || 0,
        selected: counts.branch.get(catalogPathKey(path)) || 0,
    };
}

function countExactForPath(items, state, path, counts = selectionPathCounts(state)) {
    return {
        total: itemsForPath(items, path).length,
        selected: counts.exact.get(catalogPathKey(path)) || 0,
    };
}

function formatCategoryCount(counts) {
    return counts.selected ? ` ${counts.selected} / ${counts.total} ` : `${counts.total}`;
}

function setItemChecked(node, item, checked, options = {}) {
    flushSceneWeightDraft();
    const stateWidgetName = popupStateWidgetName(node, options);
    const state = readStateFromWidget(node, stateWidgetName);
    const category = itemCategoryKey(item);
    if (!category) {
        return;
    }
    const items = state.categories[category] || [];
    const key = itemKey(item);
    const exists = items.some((existing) => itemKey(existing) === key);

    if (checked && !exists) {
        items.push(itemForState(item));
        state.categories[category] = items;
    } else if (!checked && exists) {
        state.categories[category] = items.filter((existing) => itemKey(existing) !== key);
    }

    if (!state.categories[category]?.length) {
        delete state.categories[category];
    }
    writeState(node, state, checked
        ? { reserveSelectedListLine: true, stateWidgetName }
        : { fitHeight: true, stateWidgetName });
}

function setItemWeight(node, item, value, options = {}) {
    const stateWidgetName = popupStateWidgetName(node, options);
    const state = readStateFromWidget(node, stateWidgetName);
    const category = itemCategoryKey(item);
    if (!category) {
        return null;
    }
    const items = state.categories[category] || [];
    const key = itemKey(item);
    let target = items.find((existing) => itemKey(existing) === key);
    if (!target) {
        target = itemForState(item);
        items.push(target);
        state.categories[category] = items;
    }

    const stored = weightForStorage(value);
    if (stored === null) {
        delete target.weight;
    } else {
        target.weight = stored;
    }

    writeState(node, state, { reserveSelectedListLine: true, stateWidgetName });
    return target;
}

function partSelectionsForItem(item, selectedItem = null) {
    const parts = itemPromptParts(item);
    const selectedParts = normalizedSelectedParts(item, selectedItem);
    if (selectedParts) {
        const selectedMap = new Map(
            selectedParts.filter((part) => !part.missing).map((part) => [partKey(part), part]),
        );
        const current = parts.map((part) => {
            const selectedPart = selectedMap.get(partKey(part));
            return {
                ...part,
                checked: !!selectedPart,
                weight: selectedPart ? itemWeight(selectedPart) : 1,
            };
        });
        const missing = selectedParts
            .filter((part) => part.missing)
            .map((part) => ({ ...part, checked: true, weight: itemWeight(part) }));
        return [...current, ...missing];
    }

    const wholeSelected = !!selectedItem;
    const weight = wholeSelected ? itemWeight(selectedItem) : 1;
    return parts.map((part) => ({
        ...part,
        checked: wholeSelected,
        weight,
    }));
}

function writeItemPartSelections(node, item, selections, options = {}) {
    const stateWidgetName = popupStateWidgetName(node, options);
    const state = readStateFromWidget(node, stateWidgetName);
    const category = itemCategoryKey(item);
    if (!category) {
        return null;
    }

    const allParts = itemPromptParts(item);
    const allKeys = new Set(allParts.map(partKey));
    const checked = (selections || [])
        .filter((part) => part.checked && (part.missing || allKeys.has(partKey(part))))
        .map((part) => ({
            index: part.index,
            text: part.text,
            ...(part.missing ? { missing: true } : {}),
            weight: itemWeight(part),
        }));

    const categoryItems = state.categories[category] || [];
    const key = itemKey(item);
    const withoutItem = categoryItems.filter((existing) => itemKey(existing) !== key);

    if (!checked.length) {
        if (withoutItem.length) {
            state.categories[category] = withoutItem;
        } else {
            delete state.categories[category];
        }
        writeState(node, state, { fitHeight: true, stateWidgetName });
        return null;
    }

    const selected = itemForState(item);
    const allChecked = !checked.some((part) => part.missing) && checked.length === allParts.length;
    const firstWeight = weightForStorage(checked[0]?.weight);
    const sameWeight = checked.every((part) => weightForStorage(part.weight) === firstWeight);
    if (allChecked && sameWeight) {
        if (firstWeight === null) {
            delete selected.weight;
        } else {
            selected.weight = firstWeight;
        }
        delete selected.selected_parts;
    } else {
        delete selected.weight;
        selected.selected_parts = checked.map((part) => {
            const selectedPart = { index: part.index, text: part.text };
            if (part.missing) selectedPart.missing = true;
            const stored = weightForStorage(part.weight);
            if (stored !== null) {
                selectedPart.weight = stored;
            }
            return selectedPart;
        });
    }

    withoutItem.push(selected);
    state.categories[category] = withoutItem;
    writeState(node, state, { reserveSelectedListLine: true, stateWidgetName });
    return selected;
}

function setItemPartChecked(node, item, part, checked, options = {}) {
    flushSceneWeightDraft();
    const stateWidgetName = popupStateWidgetName(node, options);
    const selectedItem = selectedItemFor(readStateFromWidget(node, stateWidgetName), item);
    const selections = partSelectionsForItem(item, selectedItem).map((selection) => {
        if (partKey(selection) === partKey(part)) {
            return { ...selection, checked };
        }
        return selection;
    });
    return writeItemPartSelections(node, item, selections, { stateWidgetName });
}

function setItemPartWeight(node, item, part, value, options = {}) {
    const stateWidgetName = popupStateWidgetName(node, options);
    const selectedItem = selectedItemFor(readStateFromWidget(node, stateWidgetName), item);
    const selections = partSelectionsForItem(item, selectedItem).map((selection) => {
        if (partKey(selection) === partKey(part)) {
            return { ...selection, checked: true, weight: normalizeWeight(value) };
        }
        return selection;
    });
    return writeItemPartSelections(node, item, selections, { stateWidgetName });
}

function setAllItemParts(node, item, checked, options = {}) {
    flushSceneWeightDraft();
    const stateWidgetName = popupStateWidgetName(node, options);
    const selectedItem = selectedItemFor(readStateFromWidget(node, stateWidgetName), item);
    const selections = partSelectionsForItem(item, selectedItem).map((selection) => ({
        ...selection,
        checked,
    }));
    return writeItemPartSelections(node, item, selections, { stateWidgetName });
}

function clearSelection(node, stateWidgetName = null) {
    const targetStateWidgetName = stateWidgetName || activeStateWidgetName(node);
    setActiveStateWidget(node, targetStateWidgetName);
    writeState(node, { version: 1, categories: Object.create(null) }, { fitHeight: true, fitDelay: 0, stateWidgetName: targetStateWidgetName });
}

function summarizeSelection(state) {
    const categories = Object.keys(state.categories || {});
    const items = selectedItems(state);
    if (!items.length) {
        return "";
    }
    return `${categories.length}カテゴリ / ${items.length}候補`;
}

function createButton(text, className = "") {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `pc-button ${className}`.trim();
    button.textContent = text;
    return button;
}

function beginPopupRequest(node) {
    popupRequestIntent += 1;
    const requestId = Number(node?.scenePromptPopupRequestId || 0) + 1;
    if (node) {
        node.scenePromptPopupRequestId = requestId;
    }
    return { requestId, intent: popupRequestIntent };
}

function isCurrentPopupRequest(node, request) {
    return !!node
        && node.scenePromptPopupRequestId === request?.requestId
        && popupRequestIntent === request?.intent
        && node.graph === app.graph;
}

function invalidatePopupRequests(node) {
    popupRequestIntent += 1;
    if (node) {
        node.scenePromptPopupRequestId = Number(node.scenePromptPopupRequestId || 0) + 1;
    }
}

async function loadPopupRequest(node, loader, failureMessage) {
    const request = beginPopupRequest(node);
    try {
        const value = await loader();
        return isCurrentPopupRequest(node, request) ? value : null;
    } catch (error) {
        if (isCurrentPopupRequest(node, request)) {
            showSceneBatchError(failureMessage, error);
        }
        return null;
    }
}

function readPopupSelectionState(node, stateWidgetName, data) {
    try {
        return pruneStateToData(node, readStateFromWidget(node, stateWidgetName), data, { stateWidgetName });
    } catch (error) {
        const context = matrixLineDraftContextFor(node, stateWidgetName);
        const side = (context?.side || stateWidgetName || activeStateWidgetName(node)).includes("negative") ? "ネガティブ" : "ポジティブ";
        const row = context?.draft?.name ? ` / Matrix行「${context.draft.name}」` : "";
        showSceneBatchError(`${sceneErrorNodeLabel(node)}${row}の${side}候補を読み込めませんでした。`, error);
        return null;
    }
}

function closePopup(options = {}) {
    flushSceneWeightDraft(activePopup);
    if (activePopup) {
        cancelPopupRendering(activePopup);
        const closingContext = activePopupContext;
        const parent = activePopupContext?.parent || null;
        if (closingContext?.onClose && (!closingContext.secondary || options.discardPopupSession !== false)) {
            closingContext.onClose();
        }
        if (options.invalidateRequests !== false) {
            invalidatePopupRequests(closingContext?.node);
        }
        if (closingContext?.secondary && closingContext?.node) {
            rememberSecondaryPopupRect(closingContext.node, activePopup);
            if (options.discardPopupSession !== false) {
                discardPopupSession(closingContext.node, closingContext.popupSessionScopeKey);
            }
            if (parent?.context?.stateWidgetName) {
                setActiveStateWidget(closingContext.node, parent.context.stateWidgetName);
            }
            if (options.discardPopupSession !== false) {
                matrixLineDraftContextFor(closingContext.node, closingContext.stateWidgetName)?.renderRows?.();
                clearMatrixLineDraftContext(closingContext.node);
            }
        }
        if (closingContext?.node && !closingContext?.secondary) {
            rememberPopupRect(closingContext.node, activePopup);
            clearMatrixLineDraftContext(closingContext.node);
            if (options.discardPopupSession !== false) {
                discardPopupSession(closingContext.node, closingContext.popupSessionScopeKey);
            }
        }
        disposeMatrixTextAreaAutocompleteIn(activePopup);
        activePopup.scenePopupDragDispose?.();
        activePopup.remove();
        activePopup = parent?.popup || null;
        activePopupContext = parent?.context || null;
        return;
    }
    activePopupContext = null;
}

function closeAllPopups(options = {}) {
    while (activePopup) {
        closePopup(options);
    }
}

function nodeScreenRect(node) {
    const canvas = app?.canvas;
    const canvasRect = canvas?.canvas?.getBoundingClientRect?.();
    if (!canvasRect || !Array.isArray(node?.pos) || !Array.isArray(node?.size)) {
        return null;
    }
    const scale = canvas?.ds?.scale || 1;
    const offset = canvas?.ds?.offset || [0, 0];
    const left = canvasRect.left + (node.pos[0] + offset[0]) * scale;
    const top = canvasRect.top + (node.pos[1] + offset[1]) * scale;
    return {
        left,
        top,
        bottom: top + node.size[1] * scale,
        width: node.size[0] * scale,
        height: node.size[1] * scale,
    };
}

function popupInitialRect(node) {
    const viewportWidth = window.innerWidth || 1280;
    const viewportHeight = window.innerHeight || 720;
    const cached = node.scenePromptPopupRect || {};
    const width = clamp(cached.width || POPUP_DEFAULT_WIDTH, POPUP_MIN_WIDTH, viewportWidth - 24);
    const preferredHeight = Math.max(cached.height || 0, POPUP_DEFAULT_HEIGHT);
    const height = clamp(preferredHeight, POPUP_MIN_HEIGHT, viewportHeight - 24);
    const nodeRect = nodeScreenRect(node);
    const defaultLeft = nodeRect ? nodeRect.left + 18 : 64;
    const defaultTop = nodeRect ? nodeRect.top + 46 : 64;
    return {
        left: clamp(cached.left ?? defaultLeft, 12, viewportWidth - width - 12),
        top: clamp(cached.top ?? defaultTop, 12, viewportHeight - height - 12),
        width,
        height,
    };
}

function rememberPopupRect(node, popup) {
    const rect = popup.getBoundingClientRect();
    node.scenePromptPopupRect = {
        left: Math.round(rect.left),
        top: Math.round(rect.top),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
    };
}

function rememberSecondaryPopupRect(node, popup) {
    const rect = popup.getBoundingClientRect();
    node.sceneMatrixLineSecondaryPopupRect = {
        left: Math.round(rect.left),
        top: Math.round(rect.top),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
    };
}

function applyPopupRect(popup, rect) {
    popup.style.left = `${rect.left}px`;
    popup.style.top = `${rect.top}px`;
    popup.style.width = `${rect.width}px`;
    popup.style.height = `${rect.height}px`;
}

function fitPopupToContent(popup) {
    if (popup.sceneFitFrame != null || !popup.isConnected) return;
    popup.sceneFitFrame = requestAnimationFrame(() => {
        popup.sceneFitFrame = null;
        if (!popup.isConnected) return;
        const maxWidth = (window.innerWidth || 1280) - 24;
        const maxHeight = (window.innerHeight || 720) - 24;
        popup.classList.add("pc-fit-content");
        popup.style.height = "auto";
        const height = clamp(popup.scrollHeight + 4, POPUP_MIN_HEIGHT, maxHeight);
        popup.style.height = `${Math.round(height)}px`;
        const rect = popup.getBoundingClientRect();
        const width = clamp(rect.width, POPUP_MIN_WIDTH, maxWidth);
        popup.style.width = `${Math.round(width)}px`;
        const left = clamp(rect.left, 12, Math.max(12, (window.innerWidth || 1280) - width - 12));
        const top = clamp(rect.top, 12, Math.max(12, (window.innerHeight || 720) - height - 12));
        popup.style.left = `${Math.round(left)}px`;
        popup.style.top = `${Math.round(top)}px`;
        const list = popup.sceneListRender?.list;
        if (list) restorePopupScroll(list);
    });
}

function cancelPopupListRender(popup) {
    const task = popup.sceneListRender;
    if (!task) return;
    if (task.frame != null) cancelAnimationFrame(task.frame);
    if (task.list.sceneListRender === task) task.list.sceneListRender = null;
    popup.sceneListRender = null;
}

function cancelPopupRendering(popup) {
    cancelPopupListRender(popup);
    if (popup.sceneFitFrame != null) cancelAnimationFrame(popup.sceneFitFrame);
    popup.sceneFitFrame = null;
}

function renderPopupListItems(popup, list, items, appendChunk) {
    cancelPopupListRender(popup);
    const task = { list, frame: null };
    popup.sceneListRender = task;
    list.sceneListRender = task;
    let offset = 0;
    const renderChunk = (size) => {
        task.frame = null;
        if (popup.sceneListRender !== task || list.sceneListRender !== task
            || !popup.isConnected || !list.isConnected || !popup.contains(list)) {
            if (popup.sceneListRender === task) cancelPopupListRender(popup);
            return;
        }
        appendChunk(items.slice(offset, offset + size));
        offset += size;
        restorePopupScroll(list, offset >= items.length);
        fitPopupToContent(popup);
        if (offset < items.length) {
            task.frame = requestAnimationFrame(() => renderChunk(64));
        } else {
            cancelPopupListRender(popup);
        }
    };
    // Small leaves are immediate; broad searches yield before creating all rows.
    renderChunk(items.length <= 64 ? 64 : 24);
}

function makePopupDraggable(node, popup, handle) {
    let cleanup = null;
    handle.addEventListener("pointerdown", (event) => {
        if (event.button !== 0) {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        const rect = popup.getBoundingClientRect();
        const offsetX = event.clientX - rect.left;
        const offsetY = event.clientY - rect.top;

        const move = (moveEvent) => {
            const width = popup.offsetWidth;
            const height = popup.offsetHeight;
            const left = clamp(moveEvent.clientX - offsetX, 8, window.innerWidth - width - 8);
            const top = clamp(moveEvent.clientY - offsetY, 8, window.innerHeight - height - 8);
            popup.style.left = `${Math.round(left)}px`;
            popup.style.top = `${Math.round(top)}px`;
        };

        const finish = () => {
            document.removeEventListener("pointermove", move, true);
            document.removeEventListener("pointerup", finish, true);
            document.removeEventListener("pointercancel", finish, true);
            cleanup = null;
            if (popup.sceneSecondaryPopup) {
                rememberSecondaryPopupRect(node, popup);
            } else {
                rememberPopupRect(node, popup);
            }
        };

        document.addEventListener("pointermove", move, true);
        document.addEventListener("pointerup", finish, true);
        document.addEventListener("pointercancel", finish, true);
        cleanup = finish;
    });
    return () => cleanup?.();
}

function openPopupShell(node, titleText, options = {}) {
    popupRequestIntent += 1;
    const stateWidgetName = options.stateWidgetName || activeStateWidgetName(node);
    const matrixLineContext = matrixLineDraftContextFor(node, stateWidgetName);
    const popupSessionScopeKeyValue = options.popupSessionScopeKey || popupSessionScopeKey(node, stateWidgetName);
    const popupSession = options.popupSession || popupSessionFor(node, stateWidgetName, popupSessionScopeKeyValue);
    const isSecondary = !!options.secondary
        || !!matrixLineContext
        || (!!node?.sceneMatrixLinePopupSecondary && !!matrixLineContext)
        || (!!activePopupContext?.secondary && !!matrixLineContext);
    let parent = null;
    if (isSecondary) {
        if (activePopupContext?.secondary) {
            closePopup({ invalidateRequests: false, discardPopupSession: false });
        }
        parent = activePopup && activePopupContext
            ? { popup: activePopup, context: activePopupContext }
            : null;
    } else {
        const preservesCurrentSession = activePopupContext?.node === node
            && activePopupContext?.popupSessionScopeKey === popupSessionScopeKeyValue;
        closeAllPopups({ invalidateRequests: false, discardPopupSession: !preservesCurrentSession });
    }
    if (isSecondary) {
        node.sceneMatrixLinePopupSecondary = true;
    }
    setActiveStateWidget(node, stateWidgetName);

    const popup = document.createElement("div");
    popup.className = "pc-popup";
    popup.sceneSecondaryPopup = isSecondary;
    for (const eventName of ["pointerdown", "pointermove", "pointerup", "mousedown", "mouseup", "click", "wheel"]) {
        popup.addEventListener(eventName, (event) => event.stopPropagation(), { passive: eventName === "wheel" });
    }

    const rect = popupInitialRect(node);
    if (isSecondary && node.sceneMatrixLineSecondaryPopupRect) {
        const cached = node.sceneMatrixLineSecondaryPopupRect;
        rect.width = clamp(cached.width || rect.width, POPUP_MIN_WIDTH, window.innerWidth - 24);
        rect.height = clamp(cached.height || rect.height, POPUP_MIN_HEIGHT, window.innerHeight - 24);
        rect.left = clamp(cached.left ?? rect.left, 12, window.innerWidth - rect.width - 12);
        rect.top = clamp(cached.top ?? rect.top, 12, window.innerHeight - rect.height - 12);
    } else if (parent?.popup) {
        const parentRect = parent.popup.getBoundingClientRect();
        rect.left = clamp(parentRect.left + 34, 12, window.innerWidth - rect.width - 12);
        rect.top = clamp(parentRect.top + 34, 12, window.innerHeight - rect.height - 12);
    }
    applyPopupRect(popup, rect);

    const head = document.createElement("div");
    head.className = "pc-popup-head";

    const grip = document.createElement("div");
    grip.className = "pc-popup-grip";
    grip.textContent = "::::";
    head.appendChild(grip);

    const title = document.createElement("div");
    title.className = "pc-popup-title";
    title.textContent = titleText;
    head.appendChild(title);

    const actions = document.createElement("div");
    actions.className = "pc-popup-actions";

    if (!options.hideReload) {
        const reload = createButton("設定再読み込み");
        reload.addEventListener("click", async () => {
            cancelPopupRendering(popup);
            setActiveStateWidget(node, stateWidgetName);
            promptItems = null;
            savedPrompts = null;
            clearSceneSelectedListLayoutCaches();
            const [items] = await Promise.all([loadPromptItems(true), loadSavedPrompts(true)]);
            if (matrixLineDraftContextFor(node, stateWidgetName)) {
                pruneStateToData(node, readStateFromWidget(node, stateWidgetName), items, { stateWidgetName });
            } else {
                pruneAllSelectionStatesToData(node, items);
            }
            setActiveStateWidget(node, stateWidgetName);
            refreshNode(node, { fitHeight: true });
            if (activePopupContext?.popup === popup) activePopupContext.reopen?.();
        });
        actions.appendChild(reload);
    }

    if (!options.hideClear) {
        const clear = createButton("選択クリア");
        clear.addEventListener("click", () => {
            clearSelection(node, stateWidgetName);
            setActiveStateWidget(node, stateWidgetName);
            activePopupContext?.reopen?.();
        });
        actions.appendChild(clear);
    }

    const close = createButton("閉じる");
    close.addEventListener("click", () => {
        closePopup();
    });
    actions.appendChild(close);
    head.appendChild(actions);

    popup.appendChild(head);
    document.body.appendChild(popup);
    popup.scenePopupDragDispose = makePopupDraggable(node, popup, head);

    activePopup = popup;
    activePopupContext = {
        node,
        popup,
        reopen: null,
        stateWidgetName,
        popupSession,
        popupSessionScopeKey: popupSessionScopeKeyValue,
        secondary: isSecondary,
        parent,
        onClose: options.onClose || matrixLineContext?.commitDrafts || null,
    };
    return popup;
}

function openListFromPopupSession(node, options = {}) {
    const stateWidgetName = popupStateWidgetName(node, options);
    const session = popupSessionFor(node, stateWidgetName);
    const location = session.list;
    if (location.kind === "saved") {
        openSavedPromptLevelPicker(node, location.path, { stateWidgetName, popupSession: session });
    } else if (location.kind === "candidates") {
        openPromptCandidatePopup(node, location.path, { stateWidgetName, popupSession: session });
    } else {
        openCategoryLevelPicker(node, location.path, { stateWidgetName, popupSession: session });
    }
}

function openSelectedFromPopupSession(node, options = {}) {
    const stateWidgetName = popupStateWidgetName(node, options);
    const session = popupSessionFor(node, stateWidgetName);
    openSelectedPopup(node, { stateWidgetName, popupSession: session, restoreDetail: true });
}

function appendPopupNavButtons(toolbar, node, current = "", options = {}) {
    const stateWidgetName = popupStateWidgetName(node, options);
    const list = createButton("一覧");
    list.classList.toggle("pc-on", current === "list");
    list.addEventListener("click", () => openListFromPopupSession(node, { stateWidgetName }));
    toolbar.appendChild(list);

    const selected = createButton("選択済み一覧");
    selected.classList.toggle("pc-on", current === "selected");
    selected.addEventListener("click", () => openSelectedFromPopupSession(node, { stateWidgetName }));
    toolbar.appendChild(selected);

    const save = createButton("プロンプトまとめて保存");
    save.classList.toggle("pc-on", current === "save");
    save.addEventListener("click", () => openSavePromptPopup(node, { stateWidgetName }));
    toolbar.appendChild(save);

    const create = createButton("プロンプト作成");
    create.classList.toggle("pc-on", current === "create");
    create.addEventListener("click", () => openCreatePromptPopup(node, { stateWidgetName }));
    toolbar.appendChild(create);

    const search = createButton("検索");
    search.classList.toggle("pc-on", current === "search");
    search.addEventListener("click", () => openSearchPopup(node, { stateWidgetName }));
    toolbar.appendChild(search);

    const favorites = createButton("お気に入り");
    favorites.classList.toggle("pc-on", current === "favorites");
    favorites.addEventListener("click", () => openSearchPopup(node, { stateWidgetName, favorites: true }));
    toolbar.appendChild(favorites);

    const status = document.createElement("div");
    status.className = "pc-favorites-status";
    const error = document.createElement("div");
    error.className = "pc-error";
    status.appendChild(error);
    const retry = createButton("お気に入りを再読み込み");
    retry.addEventListener("click", () => { void loadFavorites().catch(() => {}); });
    status.appendChild(retry);
    status.hidden = !favoritesError;
    error.textContent = favoritesError;
    retry.hidden = favoriteKeys !== null;
    toolbar.appendChild(status);
    void loadFavorites().catch(() => {});
}

function appendMatrixLineEditReturn(popup, node, options = {}) {
    const stateWidgetName = popupStateWidgetName(node, options);
    const matrixLineContext = matrixLineDraftContextFor(node, stateWidgetName);
    if (!matrixLineContext) {
        return;
    }
    const row = document.createElement("div");
    row.className = "pc-toolbar";
    row.style.justifyContent = "flex-start";
    row.style.flex = "0 0 auto";
    const edit = createButton("行編集へ戻る");
    edit.addEventListener("click", () => {
        closePopup();
    });
    row.appendChild(edit);
    popup.appendChild(row);
}

function appendMatrixLineBasePromptInput(popup, node, options = {}) {
    const stateWidgetName = popupStateWidgetName(node, options);
    const matrixLineContext = matrixLineDraftContextFor(node, stateWidgetName);
    if (!matrixLineContext) {
        return;
    }
    const input = createMatrixLineBaseInput(matrixLineContext.draft, matrixLineContext.side);
    input.style.flex = "0 0 auto";
    popup.appendChild(input);
}

function appendBackButton(container, text, onClick) {
    const back = createButton(text, "pc-back-button");
    back.addEventListener("click", onClick);
    container.appendChild(back);
    return back;
}

function appendSearchHeading(container, text) {
    const heading = document.createElement("div");
    heading.className = "pc-search-heading";
    heading.textContent = text;
    container.appendChild(heading);
    return heading;
}

function searchNavigationOptions(options, stateWidgetName, popupSession) {
    const searchEntryPath = Array.isArray(options.searchEntryPath)
        ? [...options.searchEntryPath]
        : null;
    return {
        stateWidgetName,
        popupSession,
        ...(searchEntryPath ? { searchEntryPath } : {}),
    };
}

function isSearchNavigation(options = {}) {
    return Array.isArray(options.searchEntryPath);
}

function searchNavigationTab(options = {}) {
    return isSearchNavigation(options) ? "search" : "list";
}

function openSearchNavigationBack(node, path, options = {}) {
    const stateWidgetName = popupStateWidgetName(node, options);
    const session = options.popupSession || popupSessionFor(node, stateWidgetName);
    if (isSearchNavigation(options) && pathKey(path) === pathKey(options.searchEntryPath)) {
        openSearchPopup(node, { stateWidgetName, popupSession: session });
        return;
    }
    openCategoryLevelPicker(node, path.slice(0, -1), searchNavigationOptions(options, stateWidgetName, session));
}

function openPathFromSearch(node, items, path, options = {}) {
    const stateWidgetName = popupStateWidgetName(node, options);
    const session = options.popupSession || popupSessionFor(node, stateWidgetName);
    const searchOptions = searchNavigationOptions(
        { ...options, searchEntryPath: path },
        stateWidgetName,
        session,
    );
    const children = getChildSegments(items, path);
    const directItems = itemsForPath(items, path);
    if (!children.length && directItems.length) {
        openPromptCandidatePopup(node, path, searchOptions);
    } else {
        openCategoryLevelPicker(node, path, searchOptions);
    }
}

function appendSearchPathRow(container, node, items, state, path, options = {}) {
    const stateWidgetName = popupStateWidgetName(node, options);
    const counts = countForPath(items, state, path, options.pathCounts);
    const row = document.createElement("button");
    row.type = "button";
    row.className = "pc-button pc-search-path";
    row.classList.toggle("pc-on", !!counts.selected);
    row.title = displayPathLabel(path);

    const title = document.createElement("div");
    title.className = "pc-search-path-title";
    title.textContent = `${stripCountSuffix(path[path.length - 1])} (${formatCategoryCount(counts)})`;
    row.appendChild(title);

    const meta = document.createElement("div");
    meta.className = "pc-search-path-meta";
    meta.textContent = displayPathLabel(path);
    row.appendChild(meta);

    row.addEventListener("click", () => openPathFromSearch(node, items, path, options));
    container.appendChild(row);
    return row;
}

function flushSceneWeightDraft(container = null) {
    const input = document.activeElement;
    if (!container || container.contains(input)) input?.sceneCommitWeight?.();
}

function bindSceneWeightDraft(input, commit) {
    let saved = input.value;
    let dirty = false;
    input.addEventListener("focus", () => { if (!dirty) saved = input.value; });
    input.addEventListener("input", () => { dirty = true; });
    input.sceneCommitWeight = () => {
        if (!dirty) return;
        dirty = false;
        const value = input.value.trim();
        if (!value || !Number.isFinite(Number(value))) {
            input.value = saved;
            return;
        }
        const normalized = formatWeight(Number(value));
        input.value = normalized;
        if (normalized === saved) return;
        try {
            // Mark clean before committing: the callback may replace this DOM.
            commit(normalized);
            saved = normalized;
            input.setCustomValidity("");
        } catch (error) {
            input.value = saved;
            showSceneBatchError("強度を保存できませんでした。", error);
        }
    };
    input.addEventListener("change", input.sceneCommitWeight);
    input.addEventListener("blur", input.sceneCommitWeight);
}

function createWeightControl(node, item, selectedItem, onUpdate, options = {}) {
    const stateWidgetName = popupStateWidgetName(node, options);
    const wrap = document.createElement("div");
    wrap.className = `pc-weight-control ${options.className || ""}`.trim();
    const input = document.createElement("input");
    input.className = "pc-weight-input";
    input.type = "number";
    input.step = "0.05";
    input.value = formatWeight(itemWeight(selectedItem));
    input.disabled = !!options.disabled;
    input.setAttribute("aria-label", "強度");
    input.title = "1 is normal. Non-1 values output as (prompt:1.5).";
    for (const type of ["click", "mousedown", "pointerdown", "keydown"]) {
        input.addEventListener(type, (event) => event.stopPropagation());
    }
    bindSceneWeightDraft(input, (value) => {
        setItemWeight(node, item, value, { stateWidgetName });
        matrixLineDraftContextFor(node, stateWidgetName)?.commitDrafts?.();
        onUpdate?.();
    });
    wrap.appendChild(input);
    wrap.sceneWeightInput = input;
    return wrap;
}

function createPartWeightInput(value, disabled, onChange) {
    const input = document.createElement("input");
    input.className = "pc-weight-input";
    input.type = "number";
    input.step = "0.05";
    input.value = formatWeight(value);
    input.disabled = !!disabled;
    input.setAttribute("aria-label", "強度");
    input.title = "1が通常。1以外は生成時に(prompt:1.5)として出力します。";
    for (const type of ["click", "mousedown", "pointerdown", "keydown"]) {
        input.addEventListener(type, (event) => event.stopPropagation());
    }
    bindSceneWeightDraft(input, (weight) => onChange(weight, { notify: true }));
    return input;
}

function appendPartRow(container, node, item, partSelection, onUpdate, options = {}) {
    const stateWidgetName = popupStateWidgetName(node, options);
    const row = document.createElement("label");
    row.className = `pc-part-row ${partSelection.checked ? "pc-on" : ""}`.trim();

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = !!partSelection.checked;
    row.appendChild(checkbox);

    const text = document.createElement("div");
    text.className = "pc-part-text";
    text.textContent = partSelection.missing
        ? `${partSelection.text}（現在の候補にありません）`
        : partSelection.text;
    row.appendChild(text);

    const weight = createPartWeightInput(partSelection.weight, !partSelection.checked, (value, options = {}) => {
        setItemPartWeight(node, item, partSelection, value, { stateWidgetName });
        if (options.notify !== false) {
            onUpdate?.();
        }
    });
    row.appendChild(weight);

    checkbox.addEventListener("change", () => {
        setItemPartChecked(node, item, partSelection, checkbox.checked, { stateWidgetName });
        onUpdate?.();
    });

    container.appendChild(row);
    return row;
}

async function openItemPartPopup(node, item, backHandler = null, options = {}) {
    const stateWidgetName = activatePopupStateWidget(node, options);
    const popup = openPopupShell(node, `${itemBaseLabel(item)} 個別選択`, { stateWidgetName });
    if (activePopupContext?.popup === popup) {
        activePopupContext.reopen = () => openItemPartPopup(node, item, backHandler, { stateWidgetName });
    }

    const toolbar = document.createElement("div");
    toolbar.className = "pc-toolbar";
    appendPopupNavButtons(toolbar, node, "", { stateWidgetName });
    popup.appendChild(toolbar);

    const list = document.createElement("div");
    list.className = "pc-popup-list pc-popup-category-list";
    popup.appendChild(list);

    const renderParts = () => {
        flushSceneWeightDraft(list);
        const selectedItem = selectedItemFor(readStateFromWidget(node, stateWidgetName), item);
        const selections = partSelectionsForItem(item, selectedItem);
        list.innerHTML = "";

        if (backHandler) {
            appendBackButton(list, "←戻る", backHandler);
        }

        const actions = document.createElement("div");
        actions.className = "pc-part-actions";
        const selectAll = createButton("全て選択");
        selectAll.addEventListener("click", () => {
            setAllItemParts(node, item, true, { stateWidgetName });
            renderParts();
        });
        actions.appendChild(selectAll);

        const clearAll = createButton("全て解除");
        clearAll.addEventListener("click", () => {
            setAllItemParts(node, item, false, { stateWidgetName });
            renderParts();
        });
        actions.appendChild(clearAll);
        list.appendChild(actions);

        for (const selection of selections) {
            appendPartRow(list, node, item, selection, renderParts, { stateWidgetName });
        }
        fitPopupToContent(popup);
    };

    renderParts();
    fitPopupToContent(popup);
}

function appendCandidateRow(container, node, item, selected, onUpdate, options = {}) {
    const stateWidgetName = popupStateWidgetName(node, options);
    const showPath = !!options.showPath;
    const state = options.state || readStateFromWidget(node, stateWidgetName);
    let selectedItem = options.selectedItems ? options.selectedItems.get(itemKey(item)) : selectedItemFor(state, item);
    const key = itemKey(item);
    const row = document.createElement("label");
    row.className = `pc-candidate ${selectedItem ? "pc-selected-item" : ""}`.trim();
    row.title = item.prompt || "";

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = !!selectedItem;
    checkbox.indeterminate = itemHasPartialSelection(selectedItem);
    row.appendChild(checkbox);

    const main = document.createElement("div");
    main.className = "pc-candidate-main";

    const title = document.createElement("div");
    title.className = "pc-candidate-title";
    title.textContent = itemBaseLabel(selectedItem || item, { showWeight: false });
    const header = document.createElement("div");
    header.className = "pc-candidate-header";
    header.appendChild(title);
    appendFavoriteButton(header, item);
    main.appendChild(header);

    if (showPath) {
        const path = document.createElement("div");
        path.className = "pc-candidate-path";
        path.textContent = displayCategoryLabel(itemCategoryLabel(item));
        main.appendChild(path);
    }

    const prompt = document.createElement("div");
    prompt.className = "pc-candidate-prompt";
    prompt.textContent = item.prompt || "";
    main.appendChild(prompt);

    if (item.description) {
        const desc = document.createElement("div");
        desc.className = "pc-candidate-desc";
        desc.textContent = item.description;
        main.appendChild(desc);
    }

    const actions = document.createElement("div");
    actions.className = "pc-candidate-actions";
    const returnToCandidate = options.returnToCandidate || (() => {
        openPromptCandidatePopup(node, itemPath(item), { stateWidgetName });
    });

    const weightControl = createWeightControl(node, item, selectedItem, onUpdate, {
        disabled: !selectedItem || itemHasPartSelection(selectedItem),
        stateWidgetName,
    });
    actions.appendChild(weightControl);

    if (itemHasMultipleParts(item)) {
        const partsButton = createButton("個別選択");
        partsButton.addEventListener("click", (event) => {
            event.preventDefault();
            event.stopPropagation();
            openItemPartPopup(node, item, returnToCandidate, { stateWidgetName });
        });
        actions.appendChild(partsButton);
    }
    if (options.allowEdit !== false) {
        const editButton = createButton("編集");
        editButton.addEventListener("click", (event) => {
            event.preventDefault();
            event.stopPropagation();
            openEditPromptItemPopup(node, item, returnToCandidate, { stateWidgetName });
        });
        actions.appendChild(editButton);
    }
    main.appendChild(actions);

    row.appendChild(main);

    const toggle = () => {
        setItemChecked(node, item, checkbox.checked, { stateWidgetName });
        selectedItem = checkbox.checked ? selectedItemFor(readStateFromWidget(node, stateWidgetName), item) : null;
        row.classList.toggle("pc-selected-item", checkbox.checked);
        checkbox.indeterminate = false;
        title.textContent = itemBaseLabel(selectedItem || item, { showWeight: false });
        weightControl.sceneWeightInput.disabled = !checkbox.checked || itemHasPartSelection(selectedItem);
        weightControl.sceneWeightInput.value = formatWeight(itemWeight(selectedItem));
        onUpdate?.();
    };
    checkbox.addEventListener("change", toggle);

    container.appendChild(row);
}

function appendCandidateChip(container, node, item, selected, onUpdate, options = {}) {
    const stateWidgetName = popupStateWidgetName(node, options);
    const key = itemKey(item);
    let selectedItem = selectedItemFor(readStateFromWidget(node, stateWidgetName), item);
    const checked = !!selectedItem && selected.has(key);
    const chip = document.createElement("label");
    chip.className = `pc-selected-chip ${checked ? "" : "pc-off"}`.trim();
    chip.title = item.prompt || item.description || "";

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = checked;
    checkbox.indeterminate = itemHasPartialSelection(selectedItem);
    chip.appendChild(checkbox);

    const label = document.createElement("span");
    label.textContent = itemBaseLabel(selectedItem || item, { showWeight: false });
    chip.appendChild(label);
    appendFavoriteButton(chip, item);

    const openParts = (event) => {
        event.preventDefault();
        event.stopPropagation();
        openItemPartPopup(node, item, () => openSelectedPopup(node, { stateWidgetName }), { stateWidgetName });
    };
    if (itemHasMultipleParts(item)) {
        label.title = "個別選択";
        label.addEventListener("click", openParts);
    }

    const weightControl = createWeightControl(node, item, selectedItem, () => {
        selectedItem = selectedItemFor(readStateFromWidget(node, stateWidgetName), item);
        label.textContent = itemBaseLabel(selectedItem || item, { showWeight: false });
        onUpdate?.();
    }, {
        disabled: !checked || itemHasPartSelection(selectedItem),
        stateWidgetName,
    });
    chip.appendChild(weightControl);

    if (itemHasMultipleParts(item)) {
        const partsButton = createButton("個別");
        partsButton.addEventListener("click", openParts);
        chip.appendChild(partsButton);
    }
    if (options.allowEdit) {
        const editButton = createButton("編集");
        editButton.addEventListener("click", (event) => {
            event.preventDefault();
            event.stopPropagation();
            openEditPromptItemPopup(node, item, () => openSelectedPopup(node, { stateWidgetName }), { stateWidgetName });
        });
        chip.appendChild(editButton);
    }

    checkbox.addEventListener("change", () => {
        setItemChecked(node, item, checkbox.checked, { stateWidgetName });
        selectedItem = checkbox.checked ? selectedItemFor(readStateFromWidget(node, stateWidgetName), item) : null;
        chip.classList.toggle("pc-off", !checkbox.checked);
        checkbox.indeterminate = false;
        weightControl.sceneWeightInput.disabled = !checkbox.checked || itemHasPartSelection(selectedItem);
        weightControl.sceneWeightInput.value = formatWeight(itemWeight(selectedItem));
        label.textContent = itemBaseLabel(selectedItem || item, { showWeight: false });
        if (options.keepVisibleWhenUnchecked && !checkbox.checked) {
            if (activePopup) {
                fitPopupToContent(activePopup);
            }
            return;
        }
        onUpdate?.();
    });

    container.appendChild(chip);
    return chip;
}

function appendPreviewChip(container, item) {
    const chip = document.createElement("span");
    chip.className = "pc-preview-chip";
    chip.title = item.prompt || item.description || "";

    const label = document.createElement("span");
    label.textContent = itemBaseLabel(item);
    chip.appendChild(label);

    container.appendChild(chip);
    return chip;
}

function appendSavedPromptRow(container, savedPrompt, onClick) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "pc-saved-prompt";
    row.title = savedPrompt.description || "";

    const title = document.createElement("div");
    title.className = "pc-saved-title";
    title.textContent = savedPrompt.name || savedPrompt.id || "保存済みプロンプト";
    row.appendChild(title);

    if (savedPrompt.description) {
        const desc = document.createElement("div");
        desc.className = "pc-saved-desc";
        desc.textContent = savedPrompt.description;
        row.appendChild(desc);
    }

    row.addEventListener("click", onClick);
    container.appendChild(row);
    return row;
}

async function openSavePromptPopup(node, options = {}) {
    const stateWidgetName = activatePopupStateWidget(node, options);
    const data = await loadPopupRequest(node, () => loadPromptItems(), "候補を読み込めませんでした。");
    if (!data) {
        return;
    }
    const session = options.popupSession || popupSessionFor(node, stateWidgetName);
    setActiveStateWidget(node, stateWidgetName);
    const state = pruneStateToData(node, readStateFromWidget(node, stateWidgetName), data, { stateWidgetName });
    const items = selectedItems(state);
    const popup = openPopupShell(node, "プロンプトまとめて保存", { stateWidgetName, popupSession: session });
    if (activePopupContext?.popup === popup) {
        activePopupContext.reopen = () => openSavePromptPopup(node, { stateWidgetName, popupSession: session });
    }

    const nav = document.createElement("div");
    nav.className = "pc-toolbar";
    appendPopupNavButtons(nav, node, "save", { stateWidgetName });
    popup.appendChild(nav);

    const form = document.createElement("div");
    form.className = "pc-form";

    const nameLabel = document.createElement("label");
    nameLabel.textContent = "名前";
    const nameInput = document.createElement("input");
    nameInput.placeholder = "例: ギャルOL基本セット";
    nameInput.value = session.forms.save.name;
    nameLabel.appendChild(nameInput);
    form.appendChild(nameLabel);

    const descLabel = document.createElement("label");
    descLabel.textContent = "説明";
    const descInput = document.createElement("textarea");
    descInput.placeholder = "用途や狙いをメモ";
    descInput.value = session.forms.save.description;
    descLabel.appendChild(descInput);
    form.appendChild(descLabel);

    nameInput.addEventListener("input", () => {
        session.forms.save.name = nameInput.value;
    });
    descInput.addEventListener("input", () => {
        session.forms.save.description = descInput.value;
    });

    const note = document.createElement("div");
    note.className = "pc-form-note";
    note.textContent = `${items.length}件の選択済み候補を保存します。`;
    form.appendChild(note);

    if (items.length) {
        const preview = document.createElement("div");
        preview.className = "pc-chip-list";
        for (const item of items) {
            appendPreviewChip(preview, item);
        }
        form.appendChild(preview);
    }

    const error = document.createElement("div");
    error.className = "pc-error";
    form.appendChild(error);

    const toolbar = document.createElement("div");
    toolbar.className = "pc-toolbar";
    const save = createButton("保存");
    bindPopupFormSubmit(save, session, "save", async () => {
        error.textContent = "";
        const submitted = { name: nameInput.value, description: descInput.value };
        try {
            await saveCurrentPrompt(submitted.name, submitted.description, items);
            if (activePopupContext?.popup !== popup || node.graph !== app.graph) return;
            if (!Object.entries(submitted).every(([key, value]) => session.forms.save[key] === value)) return;
            resetPopupForm(session, "save");
            refreshNode(node, { fitHeight: true });
            await openSelectedPopup(node, { stateWidgetName, popupSession: session });
        } catch (saveError) {
            if (activePopupContext?.popup !== popup || node.graph !== app.graph) return;
            error.textContent = saveError.message || "プロンプトまとめの保存に失敗しました";
            fitPopupToContent(popup);
        }
    }, !items.length);
    toolbar.appendChild(save);

    const back = createButton("←戻る");
    back.addEventListener("click", () => openSelectedFromPopupSession(node, { stateWidgetName }));
    toolbar.appendChild(back);
    form.appendChild(toolbar);

    popup.appendChild(form);
    rememberPopupScroll(session, "save", popup);
    fitPopupToContent(popup);
    nameInput.focus();
}

async function openCreatePromptPopup(node, options = {}) {
    const stateWidgetName = activatePopupStateWidget(node, options);
    const data = await loadPopupRequest(node, () => loadPromptItems(), "候補を読み込めませんでした。");
    if (!data) {
        return;
    }
    const session = options.popupSession || popupSessionFor(node, stateWidgetName);
    setActiveStateWidget(node, stateWidgetName);
    const popup = openPopupShell(node, "プロンプト作成", { stateWidgetName, popupSession: session });
    if (activePopupContext?.popup === popup) {
        activePopupContext.reopen = () => openCreatePromptPopup(node, { stateWidgetName, popupSession: session });
    }

    const nav = document.createElement("div");
    nav.className = "pc-toolbar";
    appendPopupNavButtons(nav, node, "create", { stateWidgetName });
    popup.appendChild(nav);

    const form = document.createElement("div");
    form.className = "pc-form";

    const categoryLabel = document.createElement("label");
    categoryLabel.textContent = "カテゴリ（必須）";
    const categoryInput = document.createElement("input");
    categoryInput.placeholder = "新規入力、または既存カテゴリを選択";
    categoryInput.value = session.forms.create.category;
    categoryLabel.appendChild(categoryInput);
    const categorySelect = document.createElement("select");
    categoryLabel.appendChild(categorySelect);
    form.appendChild(categoryLabel);

    const subcategoryLabel = document.createElement("label");
    subcategoryLabel.textContent = "サブカテゴリ（任意）";
    const subcategoryInput = document.createElement("input");
    subcategoryInput.placeholder = "新規入力、または既存サブカテゴリを選択";
    subcategoryInput.value = session.forms.create.subcategory;
    subcategoryLabel.appendChild(subcategoryInput);
    const subcategorySelect = document.createElement("select");
    subcategoryLabel.appendChild(subcategorySelect);
    form.appendChild(subcategoryLabel);

    const nameLabel = document.createElement("label");
    nameLabel.textContent = "名前";
    const nameInput = document.createElement("input");
    nameInput.placeholder = "例: アングルセット";
    nameInput.value = session.forms.create.name;
    nameLabel.appendChild(nameInput);
    form.appendChild(nameLabel);

    const promptLabel = document.createElement("label");
    promptLabel.textContent = "プロンプト";
    const promptInput = document.createElement("textarea");
    promptInput.placeholder = "例: low angle, from below";
    promptInput.value = session.forms.create.prompt;
    promptLabel.appendChild(promptInput);
    form.appendChild(promptLabel);

    const descLabel = document.createElement("label");
    descLabel.textContent = "説明";
    const descInput = document.createElement("textarea");
    descInput.placeholder = "用途やニュアンスをメモ";
    descInput.value = session.forms.create.description;
    descLabel.appendChild(descInput);
    form.appendChild(descLabel);

    const error = document.createElement("div");
    error.className = "pc-error";
    form.appendChild(error);

    const fillSelect = (select, placeholder, values) => {
        select.innerHTML = "";
        const empty = document.createElement("option");
        empty.value = "";
        empty.textContent = placeholder;
        select.appendChild(empty);
        for (const value of values) {
            const option = document.createElement("option");
            option.value = value;
            option.textContent = value;
            select.appendChild(option);
        }
    };

    fillSelect(categorySelect, "既存カテゴリを選択", rootCategories(data));

    let currentCategory = "";
    const refreshSubcategories = () => {
        fillSelect(subcategorySelect, "既存サブカテゴリを選択", subcategoriesFor(data, categoryInput.value));
    };
    const syncCategorySelect = () => {
        const categories = rootCategories(data);
        categorySelect.value = categories.includes(categoryInput.value) ? categoryInput.value : "";
    };
    const setCategory = (value) => {
        if (categoryInput.value !== value) {
            categoryInput.value = value;
            subcategoryInput.value = "";
            subcategorySelect.value = "";
        }
        currentCategory = categoryInput.value;
        syncCategorySelect();
        refreshSubcategories();
        session.forms.create.category = categoryInput.value;
        session.forms.create.subcategory = subcategoryInput.value;
    };

    categorySelect.addEventListener("change", () => {
        setCategory(categorySelect.value);
    });
    categoryInput.addEventListener("input", () => {
        if (categoryInput.value !== currentCategory) {
            subcategoryInput.value = "";
            subcategorySelect.value = "";
        }
        currentCategory = categoryInput.value;
        syncCategorySelect();
        refreshSubcategories();
    });
    subcategorySelect.addEventListener("change", () => {
        subcategoryInput.value = subcategorySelect.value;
        session.forms.create.subcategory = subcategoryInput.value;
    });
    currentCategory = categoryInput.value;
    syncCategorySelect();
    categoryInput.addEventListener("input", () => {
        session.forms.create.category = categoryInput.value;
        session.forms.create.subcategory = subcategoryInput.value;
    });
    subcategoryInput.addEventListener("input", () => {
        session.forms.create.subcategory = subcategoryInput.value;
    });
    nameInput.addEventListener("input", () => {
        session.forms.create.name = nameInput.value;
    });
    promptInput.addEventListener("input", () => {
        session.forms.create.prompt = promptInput.value;
    });
    descInput.addEventListener("input", () => {
        session.forms.create.description = descInput.value;
    });
    refreshSubcategories();

    const toolbar = document.createElement("div");
    toolbar.className = "pc-toolbar";
    const create = createButton("作成");
    bindPopupFormSubmit(create, session, "create", async () => {
        error.textContent = "";
        const submitted = {
            category: categoryInput.value,
            subcategory: subcategoryInput.value,
            name: nameInput.value,
            prompt: promptInput.value,
            description: descInput.value,
        };
        try {
            const item = await createPromptItem(submitted);
            if (activePopupContext?.popup !== popup || node.graph !== app.graph) return;
            if (!Object.entries(submitted).every(([key, value]) => session.forms.create[key] === value)) return;
            resetPopupForm(session, "create");
            refreshNode(node, { fitHeight: true });
            await openPromptCandidatePopup(node, item.category_path || [categoryInput.value].filter(Boolean), { stateWidgetName, popupSession: session });
        } catch (createError) {
            if (activePopupContext?.popup !== popup || node.graph !== app.graph) return;
            error.textContent = createError.message || "プロンプト作成に失敗しました";
            fitPopupToContent(popup);
        }
    });
    toolbar.appendChild(create);

    const back = createButton("←戻る");
    back.addEventListener("click", () => openListFromPopupSession(node, { stateWidgetName }));
    toolbar.appendChild(back);
    form.appendChild(toolbar);

    popup.appendChild(form);
    rememberPopupScroll(session, "create", popup);
    fitPopupToContent(popup);
    categoryInput.focus();
}

async function openEditPromptItemPopup(node, item, backHandler = null, options = {}) {
    const stateWidgetName = activatePopupStateWidget(node, options);
    setActiveStateWidget(node, stateWidgetName);
    const popup = openPopupShell(node, "候補を編集", { stateWidgetName });
    if (activePopupContext?.popup === popup) {
        activePopupContext.reopen = () => openEditPromptItemPopup(node, item, backHandler, { stateWidgetName });
    }

    const form = document.createElement("div");
    form.className = "pc-form";

    const categoryNote = document.createElement("div");
    categoryNote.className = "pc-form-note";
    categoryNote.textContent = displayCategoryLabel(itemCategoryLabel(item));
    form.appendChild(categoryNote);

    const nameLabel = document.createElement("label");
    nameLabel.textContent = "名前";
    const nameInput = document.createElement("input");
    nameInput.value = item.label || item.id || "";
    nameLabel.appendChild(nameInput);
    form.appendChild(nameLabel);

    const promptLabel = document.createElement("label");
    promptLabel.textContent = "プロンプト";
    const promptInput = document.createElement("textarea");
    promptInput.value = item.prompt || "";
    promptLabel.appendChild(promptInput);
    form.appendChild(promptLabel);

    const descLabel = document.createElement("label");
    descLabel.textContent = "説明";
    const descInput = document.createElement("textarea");
    descInput.value = item.description || "";
    descLabel.appendChild(descInput);
    form.appendChild(descLabel);

    const error = document.createElement("div");
    error.className = "pc-error";
    form.appendChild(error);

    const toolbar = document.createElement("div");
    toolbar.className = "pc-toolbar";
    const save = createButton("保存", "pc-on");
    save.addEventListener("click", async () => {
        error.textContent = "";
        save.disabled = true;
        const ownerGraph = node.graph;
        const ownerNodes = [...(ownerGraph?._nodes || [])];
        try {
            const prospective = {
                ...item,
                label: nameInput.value,
                prompt: promptInput.value,
                description: descInput.value,
            };
            preflightPromptItemReplacement(node, item, prospective, { stateWidgetName });
            const updated = await updatePromptItem({
                category_path: itemPath(item),
                original: {
                    id: item.id || "",
                    label: item.label || "",
                    prompt: item.prompt || "",
                    description: item.description || "",
                },
                label: nameInput.value,
                prompt: promptInput.value,
                description: descInput.value,
            });
            const currentNodes = new Set(ownerGraph?._nodes || []);
            const retainedNodes = ownerNodes.filter((target) => target.graph === ownerGraph && currentNodes.has(target));
            if (retainedNodes.includes(node)) {
                withSceneUserChange(node, () => {
                    const selectedChanged = replaceSelectedPromptItem(node, item, updated, { stateWidgetName });
                    const graphChanged = replacePromptItemEverywhere(item, updated, retainedNodes);
                    if (selectedChanged || graphChanged) {
                        clearSceneComputedCaches(node);
                        refreshNode(node, { fitHeight: true });
                        refreshDownstreamSceneNodes(node);
                        ownerGraph.change?.();
                    }
                });
            }
            if (activePopupContext?.popup !== popup || node.graph !== app.graph) return;
            if (backHandler) {
                backHandler(updated);
            } else {
                openSelectedPopup(node, { stateWidgetName });
            }
        } catch (editError) {
            save.disabled = false;
            error.textContent = editError.message || "プロンプト更新に失敗しました";
            fitPopupToContent(popup);
        }
    });
    toolbar.appendChild(save);

    const back = createButton("←戻る");
    back.addEventListener("click", () => {
        if (backHandler) {
            backHandler();
        } else {
            openSelectedPopup(node, { stateWidgetName });
        }
    });
    toolbar.appendChild(back);
    form.appendChild(toolbar);

    popup.appendChild(form);
    fitPopupToContent(popup);
    nameInput.focus();
}

async function openCategoryLevelPicker(node, path = [], options = {}) {
    const stateWidgetName = activatePopupStateWidget(node, options);
    const session = options.popupSession || popupSessionFor(node, stateWidgetName);
    const navigationOptions = searchNavigationOptions(options, stateWidgetName, session);
    const loaded = await loadPopupRequest(
        node,
        () => Promise.all([loadPromptItems(), loadSavedPrompts()]),
        "候補を読み込めませんでした。",
    );
    if (!loaded) {
        return;
    }
    const [data, saved] = loaded;
    setActiveStateWidget(node, stateWidgetName);
    const state = readPopupSelectionState(node, stateWidgetName, data);
    if (!state) {
        return;
    }
    const children = getChildSegments(data, path);
    const directItems = itemsForPath(data, path);
    const pathCounts = selectionPathCounts(state);

    if (!children.length && directItems.length) {
        openPromptCandidatePopup(node, path, navigationOptions);
        return;
    }

    if (!isSearchNavigation(options)) {
        setPopupListLocation(session, "categories", path);
    }
    const popup = openPopupShell(node, path.length ? displayPathLabel(path) : "カテゴリ", { stateWidgetName, popupSession: session });
    if (activePopupContext?.popup === popup) {
        activePopupContext.reopen = () => openCategoryLevelPicker(node, path, navigationOptions);
    }

    appendMatrixLineEditReturn(popup, node, { stateWidgetName });
    const toolbar = document.createElement("div");
    toolbar.className = "pc-toolbar";
    appendPopupNavButtons(toolbar, node, searchNavigationTab(options), { stateWidgetName });
    popup.appendChild(toolbar);

    appendMatrixLineBasePromptInput(popup, node, { stateWidgetName });
    const list = document.createElement("div");
    list.className = "pc-popup-list pc-popup-category-list";
    popup.appendChild(list);
    rememberPopupScroll(session, popupListScrollKey("categories", path), list);

    if (path.length) {
        appendBackButton(list, "←戻る", () => openSearchNavigationBack(node, path, navigationOptions));
    }

    if (directItems.length && children.length) {
        const directCounts = countExactForPath(data, state, path, pathCounts);
        const directCount = formatCategoryCount(directCounts);
        const direct = createButton(`この階層の候補 (${directCount})`);
        direct.classList.toggle("pc-on", !!directCounts.selected);
        direct.addEventListener("click", () => openPromptCandidatePopup(node, path, navigationOptions));
        list.appendChild(direct);
    }

    if (!path.length && saved.length) {
        const counts = savedPromptCountForPath(saved, state, []);
        const countLabel = formatCategoryCount(counts);
        const option = createButton(`保存済みプロンプト (${countLabel})`);
        option.classList.toggle("pc-on", !!counts.selected);
        option.addEventListener("click", () => openSavedPromptLevelPicker(node, [], { stateWidgetName, popupSession: session }));
        list.appendChild(option);
    }

    if (!children.length && !directItems.length) {
        if (!list.children.length) {
            const empty = document.createElement("div");
            empty.className = "pc-empty";
            empty.textContent = "カテゴリなし";
            list.appendChild(empty);
        }
        fitPopupToContent(popup);
        return;
    }

    for (const segment of children) {
        const nextPath = [...path, segment];
        const counts = countForPath(data, state, nextPath, pathCounts);
        const countLabel = formatCategoryCount(counts);
        const option = createButton(`${stripCountSuffix(segment)} (${countLabel})`);
        option.classList.toggle("pc-on", !!counts.selected);
        option.addEventListener("click", () => {
            const hasChildren = getChildSegments(data, nextPath).length > 0;
            const hasDirectItems = itemsForPath(data, nextPath).length > 0;
            if (hasChildren) {
                openCategoryLevelPicker(node, nextPath, navigationOptions);
            } else if (hasDirectItems) {
                openPromptCandidatePopup(node, nextPath, navigationOptions);
            } else {
                openCategoryLevelPicker(node, nextPath, navigationOptions);
            }
        });
        list.appendChild(option);
    }
    fitPopupToContent(popup);
}

async function openSavedPromptLevelPicker(node, path = [], options = {}) {
    const stateWidgetName = activatePopupStateWidget(node, options);
    const session = options.popupSession || popupSessionFor(node, stateWidgetName);
    const loaded = await loadPopupRequest(
        node,
        () => Promise.all([loadPromptItems(), loadSavedPrompts()]),
        "保存済みプロンプトを読み込めませんでした。",
    );
    if (!loaded) {
        return;
    }
    const [data, saved] = loaded;
    setActiveStateWidget(node, stateWidgetName);
    const state = readPopupSelectionState(node, stateWidgetName, data);
    if (!state) {
        return;
    }
    const children = getSavedPromptChildSegments(saved, path);
    const directPrompts = savedPromptsForPath(saved, path);
    const title = path.length ? `保存済みプロンプト > ${displayPathLabel(path)}` : "保存済みプロンプト";

    setPopupListLocation(session, "saved", path);
    const popup = openPopupShell(node, title, { stateWidgetName, popupSession: session });
    if (activePopupContext?.popup === popup) {
        activePopupContext.reopen = () => openSavedPromptLevelPicker(node, path, { stateWidgetName, popupSession: session });
    }

    appendMatrixLineEditReturn(popup, node, { stateWidgetName });
    const toolbar = document.createElement("div");
    toolbar.className = "pc-toolbar";
    appendPopupNavButtons(toolbar, node, "list", { stateWidgetName });
    popup.appendChild(toolbar);

    appendMatrixLineBasePromptInput(popup, node, { stateWidgetName });
    const list = document.createElement("div");
    list.className = "pc-popup-list pc-popup-category-list";
    popup.appendChild(list);
    rememberPopupScroll(session, popupListScrollKey("saved", path), list);

    appendBackButton(list, "←戻る", () => {
        if (path.length) {
            openSavedPromptLevelPicker(node, path.slice(0, -1), { stateWidgetName, popupSession: session });
        } else {
            openCategoryLevelPicker(node, [], { stateWidgetName, popupSession: session });
        }
    });

    const selected = selectedKeys(state);
    for (const savedPrompt of directPrompts) {
        const row = appendSavedPromptRow(list, savedPrompt, () => {
            const nextSelected = selectedKeys(readStateFromWidget(node, stateWidgetName));
            setSavedPromptChecked(node, savedPrompt, !savedPromptMatches(savedPrompt, nextSelected), { stateWidgetName });
            openSavedPromptLevelPicker(node, path, { stateWidgetName, popupSession: session });
        });
        row.classList.toggle("pc-on", savedPromptMatches(savedPrompt, selected));
    }

    for (const segment of children) {
        const nextPath = [...path, segment];
        const childDirect = savedPromptsForPath(saved, nextPath);
        const childSegments = getSavedPromptChildSegments(saved, nextPath);
        const counts = savedPromptCountForPath(saved, state, nextPath);
        const countLabel = formatCategoryCount(counts);
        const option = createButton(`${stripCountSuffix(segment)} (${countLabel})`);
        option.classList.toggle("pc-on", !!counts.selected);
        option.addEventListener("click", () => {
            if (!childSegments.length && childDirect.length === 1) {
                openSavedPromptLevelPicker(node, nextPath, { stateWidgetName, popupSession: session });
            } else {
                openSavedPromptLevelPicker(node, nextPath, { stateWidgetName, popupSession: session });
            }
        });
        list.appendChild(option);
    }

    if (!directPrompts.length && !children.length) {
        const empty = document.createElement("div");
        empty.className = "pc-empty";
        empty.textContent = "保存済みプロンプトなし";
        list.appendChild(empty);
    }

    fitPopupToContent(popup);
}

async function openPromptCandidatePopup(node, path, options = {}) {
    const stateWidgetName = activatePopupStateWidget(node, options);
    const session = options.popupSession || popupSessionFor(node, stateWidgetName);
    const navigationOptions = searchNavigationOptions(options, stateWidgetName, session);
    const data = await loadPopupRequest(node, () => loadPromptItems(), "候補を読み込めませんでした。");
    if (!data) {
        return;
    }
    setActiveStateWidget(node, stateWidgetName);
    if (!isSearchNavigation(options)) {
        setPopupListLocation(session, "candidates", path);
    }
    const popup = openPopupShell(node, displayPathLabel(path), { stateWidgetName, popupSession: session });
    if (activePopupContext?.popup === popup) {
        activePopupContext.reopen = () => openPromptCandidatePopup(node, path, navigationOptions);
    }

    appendMatrixLineEditReturn(popup, node, { stateWidgetName });
    const toolbar = document.createElement("div");
    toolbar.className = "pc-toolbar";
    appendPopupNavButtons(toolbar, node, searchNavigationTab(options), { stateWidgetName });
    popup.appendChild(toolbar);

    appendMatrixLineBasePromptInput(popup, node, { stateWidgetName });
    const filter = document.createElement("input");
    filter.className = "pc-searchbox";
    filter.placeholder = "この階層内を検索";
    const candidatePathKey = pathKey(path);
    filter.value = session.candidateQueries[candidatePathKey] || "";
    popup.appendChild(filter);

    const list = document.createElement("div");
    list.className = "pc-popup-list";
    popup.appendChild(list);
    rememberPopupScroll(session, popupListScrollKey("candidates", path), list);

    const renderList = () => {
        flushSceneWeightDraft(list);
        cancelPopupListRender(popup);
        const state = readPopupSelectionState(node, stateWidgetName, data);
        if (!state) {
            return;
        }
        const query = filter.value.trim().toLowerCase();
        const candidates = itemsForPath(data, path)
            .filter((item) => !query || itemSearchHaystack(item).includes(query));

        list.scenePendingScrollRestore ||= { top: list.scrollTop, appliedTop: list.scrollTop };
        list.innerHTML = "";
        if (path.length) {
            appendBackButton(list, "←戻る", () => openSearchNavigationBack(node, path, navigationOptions));
        }
        if (!candidates.length) {
            const empty = document.createElement("div");
            empty.className = "pc-empty";
            empty.textContent = "候補なし";
            list.appendChild(empty);
            restorePopupScroll(list, true);
            fitPopupToContent(popup);
            return;
        }

        renderPopupListItems(popup, list, candidates, (chunk) => {
            const currentState = readStateFromWidget(node, stateWidgetName);
            const selected = selectedItemMap(currentState, true);
            for (const item of chunk) {
                appendCandidateRow(list, node, item, null, null, {
                    stateWidgetName,
                    state: currentState,
                    selectedItems: selected,
                    returnToCandidate: () => openPromptCandidatePopup(node, path, navigationOptions),
                });
            }
        });
    };

    filter.addEventListener("input", () => {
        session.candidateQueries[candidatePathKey] = filter.value;
        renderList();
    });
    renderList();
    fitPopupToContent(popup);
    filter.focus();
}

async function openSelectedPopup(node, options = {}) {
    const stateWidgetName = activatePopupStateWidget(node, options);
    const session = options.popupSession || popupSessionFor(node, stateWidgetName);
    const loaded = await loadPopupRequest(
        node,
        () => Promise.all([loadPromptItems(), loadSavedPrompts()]),
        "選択済み候補を読み込めませんでした。",
    );
    if (!loaded) {
        return;
    }
    const [data, saved] = loaded;
    setActiveStateWidget(node, stateWidgetName);
    if (options.restoreDetail && session.selected.detailId) {
        const savedPrompt = saved.find((candidate) => String(candidate.id || candidate.name || "") === session.selected.detailId);
        if (savedPrompt) {
            openSavedPromptDetailPopup(node, savedPrompt, { stateWidgetName, popupSession: session });
            return;
        }
    }
    session.selected.detailId = null;
    const initialState = readPopupSelectionState(node, stateWidgetName, data);
    if (!initialState) {
        return;
    }
    const displayState = cloneSelectionState(initialState);
    const popup = openPopupShell(node, "選択済み一覧", { stateWidgetName, popupSession: session });
    if (activePopupContext?.popup === popup) {
        activePopupContext.reopen = () => openSelectedPopup(node, { stateWidgetName, popupSession: session });
    }

    appendMatrixLineEditReturn(popup, node, { stateWidgetName });
    const toolbar = document.createElement("div");
    toolbar.className = "pc-toolbar";
    appendPopupNavButtons(toolbar, node, "selected", { stateWidgetName });
    popup.appendChild(toolbar);

    appendMatrixLineBasePromptInput(popup, node, { stateWidgetName });
    const list = document.createElement("div");
    list.className = "pc-popup-list";
    popup.appendChild(list);
    rememberPopupScroll(session, "selected", list);

    const renderSelected = () => {
        flushSceneWeightDraft(list);
        const state = readPopupSelectionState(node, stateWidgetName, data);
        if (!state) {
            return;
        }
        mergeSelectedItemsForDisplay(displayState, state);
        const matchedSaved = matchedSavedPrompts(displayState, saved);
        const categories = uncoveredCategories(displayState, matchedSaved);
        const selected = selectedKeys(state);

        list.innerHTML = "";
        if (matchedSaved.length) {
            const heading = document.createElement("div");
            heading.className = "pc-saved-heading";
            heading.textContent = "保存済みプロンプト";
            list.appendChild(heading);
            for (const savedPrompt of matchedSaved) {
                appendSavedPromptRow(list, savedPrompt, () => openSavedPromptDetailPopup(node, savedPrompt, { stateWidgetName, popupSession: session }));
            }
        }

        if (!matchedSaved.length && !categories.length) {
            fitPopupToContent(popup);
            return;
        }

        for (const [category, items] of categories) {
            const heading = document.createElement("div");
            heading.className = "pc-selected-heading";
            heading.textContent = displayCategoryLabel(category);
            list.appendChild(heading);

            const chipList = document.createElement("div");
            chipList.className = "pc-chip-list";
            list.appendChild(chipList);

            for (const item of items) {
                appendCandidateChip(chipList, node, item, selected, renderSelected, {
                    allowEdit: true,
                    keepVisibleWhenUnchecked: true,
                    stateWidgetName,
                });
            }
        }
        fitPopupToContent(popup);
    };

    renderSelected();
    fitPopupToContent(popup);
}

async function openSavedPromptDetailPopup(node, savedPrompt, options = {}) {
    const stateWidgetName = activatePopupStateWidget(node, options);
    const session = options.popupSession || popupSessionFor(node, stateWidgetName);
    const data = await loadPopupRequest(node, () => loadPromptItems(), "候補を読み込めませんでした。");
    if (!data) {
        return;
    }
    setActiveStateWidget(node, stateWidgetName);
    session.selected.detailId = String(savedPrompt.id || savedPrompt.name || "");
    const popup = openPopupShell(node, savedPrompt.name || "保存済みプロンプト", { stateWidgetName, popupSession: session });
    if (activePopupContext?.popup === popup) {
        activePopupContext.reopen = () => openSavedPromptDetailPopup(node, savedPrompt, { stateWidgetName, popupSession: session });
    }

    appendMatrixLineEditReturn(popup, node, { stateWidgetName });
    const toolbar = document.createElement("div");
    toolbar.className = "pc-toolbar";
    appendPopupNavButtons(toolbar, node, "selected", { stateWidgetName });
    popup.appendChild(toolbar);

    appendMatrixLineBasePromptInput(popup, node, { stateWidgetName });
    const list = document.createElement("div");
    list.className = "pc-popup-list";
    popup.appendChild(list);
    rememberPopupScroll(session, `selected:${session.selected.detailId}`, list);

    const renderItems = () => {
        flushSceneWeightDraft(list);
        const selected = selectedKeys(readStateFromWidget(node, stateWidgetName));
        list.innerHTML = "";
        appendBackButton(list, "←戻る", () => openSelectedPopup(node, { stateWidgetName, popupSession: session }));
        const chipList = document.createElement("div");
        chipList.className = "pc-chip-list";
        for (const item of savedPrompt.items || []) {
            appendCandidateChip(chipList, node, item, selected, renderItems, { stateWidgetName });
        }
        if (chipList.children.length) {
            list.appendChild(chipList);
        } else {
            const empty = document.createElement("div");
            empty.className = "pc-empty";
            empty.textContent = "候補なし";
            list.appendChild(empty);
        }
        fitPopupToContent(popup);
    };

    renderItems();
    fitPopupToContent(popup);
}

async function openSearchPopup(node, options = {}) {
    const stateWidgetName = activatePopupStateWidget(node, options);
    const session = options.popupSession || popupSessionFor(node, stateWidgetName);
    const favorites = !!options.favorites;
    const mode = favorites ? "favorites" : "search";
    const queryKey = favorites ? "favoritesQuery" : "searchQuery";
    const reopen = () => openSearchPopup(node, { stateWidgetName, popupSession: session, favorites });
    const data = await loadPopupRequest(node, () => loadPromptItems(), "候補を読み込めませんでした。");
    if (!data) {
        return;
    }
    setActiveStateWidget(node, stateWidgetName);
    const popup = openPopupShell(node, favorites ? "お気に入り" : "候補検索", { stateWidgetName, popupSession: session });
    if (activePopupContext?.popup === popup) {
        activePopupContext.reopen = reopen;
    }

    appendMatrixLineEditReturn(popup, node, { stateWidgetName });
    const toolbar = document.createElement("div");
    toolbar.className = "pc-toolbar";
    appendPopupNavButtons(toolbar, node, mode, { stateWidgetName });
    popup.appendChild(toolbar);

    appendMatrixLineBasePromptInput(popup, node, { stateWidgetName });
    const input = document.createElement("input");
    input.className = "pc-searchbox";
    input.placeholder = "カテゴリ / サブカテゴリ / ラベル / 説明 / prompt を検索";
    input.value = session[queryKey];
    popup.appendChild(input);

    const list = document.createElement("div");
    list.className = "pc-popup-list";
    popup.appendChild(list);
    rememberPopupScroll(session, mode, list);

    const renderResults = () => {
        flushSceneWeightDraft(list);
        cancelPopupListRender(popup);
        const state = readPopupSelectionState(node, stateWidgetName, data);
        if (!state) {
            return;
        }
        const query = input.value.trim().toLowerCase();
        const matchedCategories = query && !favorites ? searchCategoryPaths(data, query, 1) : [];
        const matchedSubcategories = query && !favorites ? searchCategoryPaths(data, query, 2) : [];
        const favoriteItems = [];
        const otherItems = [];
        if (query || favorites) {
            for (const item of data) {
                if (query && !itemSearchHaystack(item).includes(query)) continue;
                if (favoriteKeys?.has(itemKey(item))) favoriteItems.push(item);
                else if (!favorites) otherItems.push(item);
            }
        }
        const matchedItems = favoriteItems.concat(otherItems);

        const scrollTop = list.scrollTop;
        list.scenePendingScrollRestore ||= { top: scrollTop, appliedTop: scrollTop };
        list.innerHTML = "";
        if (!query && !favorites) {
            const empty = document.createElement("div");
            empty.className = "pc-empty";
            empty.textContent = "検索語を入力";
            list.appendChild(empty);
            restorePopupScroll(list, true);
            fitPopupToContent(popup);
            return;
        }
        if (!matchedCategories.length && !matchedSubcategories.length && !matchedItems.length) {
            const empty = document.createElement("div");
            empty.className = "pc-empty";
            empty.textContent = favorites && favoriteKeys === null
                ? favoritesError ? "お気に入りを再読み込みしてください。" : "お気に入りを読み込み中です。"
                : favorites && !query ? "お気に入りはありません。候補の☆から追加できます。" : "一致なし";
            list.appendChild(empty);
            restorePopupScroll(list, true);
            fitPopupToContent(popup);
            return;
        }
        const results = [];
        for (const [heading, paths] of [["カテゴリ", matchedCategories], ["サブカテゴリ", matchedSubcategories]]) {
            if (paths.length) results.push({ heading }, ...paths.map((path) => ({ path })));
        }
        if (matchedItems.length) results.push({ heading: "候補" });
        for (const item of matchedItems) results.push({ item });
        renderPopupListItems(popup, list, results, (chunk) => {
            const currentState = readStateFromWidget(node, stateWidgetName);
            const selected = selectedItemMap(currentState, true);
            let pathCounts = null;
            for (const result of chunk) {
                if (result.heading) {
                    appendSearchHeading(list, result.heading);
                    continue;
                }
                if (result.path) {
                    pathCounts ||= selectionPathCounts(currentState);
                    appendSearchPathRow(list, node, data, currentState, result.path, { stateWidgetName, popupSession: session, pathCounts });
                    continue;
                }
                const item = result.item;
                appendCandidateRow(list, node, item, null, null, {
                    showPath: true,
                    stateWidgetName,
                    state: currentState,
                    selectedItems: selected,
                    returnToCandidate: reopen,
                });
            }
        });
    };

    input.addEventListener("input", () => {
        session[queryKey] = input.value;
        renderResults();
    });
    if (activePopupContext?.popup === popup) {
        activePopupContext.refreshFavorites = renderResults;
    }
    renderResults();
    fitPopupToContent(popup);
    input.focus();
}

function hideWidget(widget) {
    if (!widget) return;
    const element = widget.inputEl || widget.element || widget.domElement;
    const container = element?.closest?.(".dom-widget") || element;
    if (!widget.sceneHiddenState) {
        widget.sceneHiddenState = {
            type: widget.type, draw: widget.draw, computeSize: widget.computeSize,
            hidden: widget.hidden, hiddenOwn: Object.hasOwn(widget, "hidden"),
            optionsHidden: widget.options?.hidden,
            optionsHiddenOwn: !!widget.options && Object.hasOwn(widget.options, "hidden"),
        };
    }
    const state = widget.sceneHiddenState;
    if (state.container !== container) {
        // DOM widgets can attach or replace their container after node creation.
        state.container = container;
        state.display = container?.style?.getPropertyValue("display");
        state.displayPriority = container?.style?.getPropertyPriority("display");
        state.ownedClass = !!container?.classList?.contains("scene-prompt-owned-widget");
    }
    widget.hidden = true;
    widget.options = widget.options || {};
    widget.options.hidden = true;
    widget.type = "hidden";
    widget.computeSize = () => [0, 0];
    widget.draw = () => {};
    if (container?.style) {
        container.classList?.add("scene-prompt-owned-widget");
        container.style.setProperty("display", "none", "important");
    }
}

function showWidget(widget) {
    const state = widget?.sceneHiddenState;
    if (!state) return;
    widget.type = state.type;
    widget.draw = state.draw;
    widget.computeSize = state.computeSize;
    // Restore through native setters before removing properties we introduced.
    widget.hidden = state.hidden;
    if (!state.hiddenOwn) delete widget.hidden;
    if (widget.options) {
        widget.options.hidden = state.optionsHidden;
        if (!state.optionsHiddenOwn) delete widget.options.hidden;
    }
    const container = state.container;
    if (container?.style) {
        if (!state.ownedClass) container.classList?.remove("scene-prompt-owned-widget");
        if (state.display) container.style.setProperty("display", state.display, state.displayPriority);
        else container.style.removeProperty("display");
    }
    delete widget.sceneHiddenState;
}

function hideScenePromptWidgets(node) {
    const visibleWidgets = new Set(["model_mode", "positive_base", "negative_base"]);
    for (const widget of node.widgets || []) {
        if (widget?.sceneRole || visibleWidgets.has(widget?.name)) {
            showWidget(widget);
        } else {
            hideWidget(widget);
        }
    }
}

function hideScenePathWidgets(node) {
    const visibleWidgets = new Set(["path_mode", "folder_name_mode"]);
    for (const widget of node.widgets || []) {
        if (widget?.sceneRole || visibleWidgets.has(widget?.name)) {
            showWidget(widget);
        } else {
            hideWidget(widget);
        }
    }
}

function hideScenePromptCounterWidgets(node) {
    const visibleWidgets = new Set(["count", "enable_downstream_count"]);
    for (const widget of node.widgets || []) {
        if (widget?.sceneRole || visibleWidgets.has(widget?.name)) {
            showWidget(widget);
        } else {
            hideWidget(widget);
        }
    }
}

function scenePromptTitle(node) {
    const title = String(node?.title || "").trim();
    if (title && title !== "ScenePrompter" && title !== "Scene Prompt") {
        return title;
    }
    return "Scene Prompt";
}

function sceneSourceNodeName(node) {
    const classType = nodeClassName(node);
    if (classType === "ScenePromptCounter" && node.properties?.scene_prompt_trace_kind === "whole") {
        const sourceName = String(node.properties.scene_preset_source_name || "").trim();
        if (sourceName) return sourceName;
    }
    const defaultName = SCENE_NODE_DISPLAY_NAMES[classType] || classType || "Scene Prompt";
    const title = String(node?.title || "").trim();
    return title && title !== classType && title !== defaultName ? title : defaultName;
}

function syncScenePromptNameFromTitle(node) {
    const widget = findWidget(node, "prompt_name");
    if (!widget) {
        return;
    }
    const nextName = scenePromptTitle(node);
    if (widget.value !== nextName) {
        setWidgetValue(node, "prompt_name", nextName);
    }
}

function scenePathTitle(node) {
    const title = String(node?.title || "").trim();
    if (title && title !== "ScenePath" && title !== "Scene Path") {
        return title;
    }
    return title || "Scene Path";
}

function scenePathLabel(node) {
    const mode = scenePrimitiveInputValue(node, "folder_name_mode", "string") ?? findWidget(node, "folder_name_mode")?.value;
    if (mode === "タイムスタンプ") return "〈実行時刻〉";
    return scenePathTitle(node) + (mode === "ノード名+タイムスタンプ" ? "〈実行時刻〉" : "");
}

function syncScenePathNameFromTitle(node) {
    const widget = findWidget(node, "path_name");
    if (!widget) {
        return;
    }
    const nextName = scenePathTitle(node);
    if (widget.value !== nextName) {
        setWidgetValue(node, "path_name", nextName);
    }
}

function hidePromptMatrixWidgets(node) {
    const visibleWidgets = new Set();
    for (const widget of node.widgets || []) {
        if (widget?.sceneRole || visibleWidgets.has(widget?.name)) {
            showWidget(widget);
        } else {
            hideWidget(widget);
        }
    }
}

function hideNonSceneRoleWidgets(node) {
    const visibleWidgets = new Set();
    for (const widget of node.widgets || []) {
        if (widget?.sceneRole || visibleWidgets.has(widget?.name)) {
            showWidget(widget);
        } else {
            hideWidget(widget);
        }
    }
}

function hideSceneUtilityWidgets(node, nodeName) {
    const visibleWidgets = SCENE_PROMPT_TO_TEXT_NODE_NAMES.has(nodeName)
        ? new Set(["scope"])
        : nodeName === "ScenePromptSetter" || nodeName === "ScenePromptGetter"
            ? new Set(["name"])
        : SCENE_PROMPT_DELETE_NODE_NAMES.has(nodeName)
            ? new Set(["positive", "negative"])
        : SCENE_SAVE_IMAGE_NODE_NAMES.has(nodeName)
        ? new Set(["path", "metadata_mode", "expand_preset_contents"])
        : SCENE_APPLY_LORA_NODE_NAMES.has(nodeName)
            ? new Set(["strength_model", "strength_clip", "model_mode", "positive", "negative"])
        : isSceneExpandNodeName(nodeName)
            ? new Set([
                "timestamp_dir", "prefix", "counter_position", "model_mode", "replace_underscores", "convert_anima_weights",
                "callback_first", "callback_each", "callback_last",
                "callback_failure_mode",
            ])
            : SCENE_EMPTY_LATENT_NODE_NAMES.has(nodeName)
                ? new Set(["width", "height", "batch_size"])
                : SCENE_PROMPT_REVERSE_NODE_NAMES.has(nodeName)
                    ? new Set(["reverse_scope"])
                    : new Set();
    for (const widget of node.widgets || []) {
        if (widget?.sceneRole || visibleWidgets.has(widget?.name)) {
            showWidget(widget);
        } else {
            hideWidget(widget);
        }
    }
}

function hideSceneCallbackWidgets(node) {
    const visibleWidgets = new Set(["frequency", "timeout_seconds", "failure_mode"]);
    for (const widget of node.widgets || []) {
        if (widget?.sceneRole || visibleWidgets.has(widget?.name)) {
            showWidget(widget);
        } else {
            hideWidget(widget);
        }
    }
}

function hideSceneCallbackProducerWidgets(node, nodeName) {
    const isDesktop = SCENE_PROMPT_CALLBACK_DESKTOP_NODE_NAMES.has(nodeName);
    const visibleWidgets = SCENE_PROMPT_CALLBACK_DISCORD_NODE_NAMES.has(nodeName)
        ? new Set(["webhook_url", "text", "username"])
        : isDesktop
            ? new Set(["title", "text"])
            : new Set(["method", "url", "text", "body_type", "headers_json"]);
    const isGet = !isDesktop && String(findWidget(node, "method")?.value || "POST").toUpperCase() === "GET";
    for (const widget of node.widgets || []) {
        if (widget?.sceneRole || (visibleWidgets.has(widget?.name) && !(isGet && widget?.name === "text"))) {
            showWidget(widget);
        } else {
            hideWidget(widget);
        }
    }
}

function hideInternalDomWidgets() {
    for (const node of app.graph?._nodes || []) {
        if (!nodeClassNames(node).some((name) => NODE_NAMES.has(name))) {
            continue;
        }
        for (const widget of node.widgets || []) {
            if (widget?.sceneHiddenState) {
                hideWidget(widget);
            }
        }
    }
}

function scheduleHideInternalDomWidgets() {
    if (hideInternalDomWidgetsScheduled) {
        return;
    }
    hideInternalDomWidgetsScheduled = true;
    requestAnimationFrame(() => {
        hideInternalDomWidgetsScheduled = false;
        hideInternalDomWidgets();
        clearTimeout(hideInternalDomWidgetsTimerShort);
        clearTimeout(hideInternalDomWidgetsTimerLong);
        hideInternalDomWidgetsTimerShort = setTimeout(hideInternalDomWidgets, 80);
        hideInternalDomWidgetsTimerLong = setTimeout(hideInternalDomWidgets, 250);
    });
}

function removeInternalInputSockets(node, options = {}) {
    if (!Array.isArray(node.inputs)) {
        return;
    }
    const visibleNames = options.visibleNames || VISIBLE_INPUT_NAMES;
    const removeAllExceptVisible = !!options.removeAllExceptVisible;
    for (let index = node.inputs.length - 1; index >= 0; index -= 1) {
        const input = node.inputs[index];
        const name = String(input?.name || "");
        if (visibleNames.has(name)) {
            continue;
        }
        if (removeAllExceptVisible || INTERNAL_INPUT_NAMES.has(name)) {
            if (typeof node.removeInput === "function") {
                node.removeInput(index);
            } else {
                node.inputs.splice(index, 1);
            }
        }
    }
}

function syncInputLinkTargetSlots(node) {
    const graph = node?.graph || app.graph;
    if (!node || !Array.isArray(node.inputs) || !graph?.links) {
        return;
    }
    node.inputs.forEach((input, index) => {
        if (input?.link == null) {
            return;
        }
        const link = graph.links[input.link];
        if (!link) {
            return;
        }
        link.target_id = node.id;
        link.target_slot = index;
    });
}

function removeLegacyToTextModelInput(node) {
    const index = node.inputs?.findIndex((input) => input.name === "model_mode") ?? -1;
    if (index < 0) return;
    if (typeof node.removeInput === "function") {
        node.removeInput(index);
    } else {
        node.inputs.splice(index, 1);
    }
    syncInputLinkTargetSlots(node);
}

function moveScenePromptInputFirst(node) {
    if (!Array.isArray(node?.inputs)) {
        return;
    }
    const index = node.inputs.findIndex((input) => input?.name === "scene_prompt");
    if (index <= 0) {
        return;
    }
    const [scenePromptInput] = node.inputs.splice(index, 1);
    node.inputs.unshift(scenePromptInput);
    syncInputLinkTargetSlots(node);
}

function syncOutputLinkOriginSlots(node) {
    const graph = node?.graph || app.graph;
    if (!node || !Array.isArray(node.outputs) || !graph?.links) {
        return;
    }
    node.outputs.forEach((output, index) => {
        for (const linkId of output?.links || []) {
            const link = graph.links[linkId];
            if (!link) {
                continue;
            }
            link.origin_id = node.id;
            link.origin_slot = index;
        }
    });
}

function labelScenePromptInputSocket(input, name = "scene_prompt") {
    if (!input) {
        return;
    }
    input.name = name;
    input.type = SCENE_PROMPT_SOCKET_TYPE;
    input.label = name;
    input.display_name = name;
    input.localized_name = name;
}

function labelScenePromptOutputSocket(output, name = "scene_prompt") {
    if (!output) {
        return;
    }
    output.name = name;
    output.type = SCENE_PROMPT_SOCKET_TYPE;
    output.label = name;
    output.display_name = name;
    output.localized_name = name;
}

function ensureScenePromptInput(node, name = "scene_prompt") {
    node.inputs = Array.isArray(node.inputs) ? node.inputs : [];
    let input = node.inputs.find((candidate) => candidate?.name === name);
    if (!input && typeof node.addInput === "function") {
        node.addInput(name, SCENE_PROMPT_SOCKET_TYPE, {
            display_name: name,
            label: name,
        });
        input = node.inputs.find((candidate) => candidate?.name === name);
    }
    if (!input) {
        input = {
            name,
            type: SCENE_PROMPT_SOCKET_TYPE,
            link: null,
        };
        node.inputs.push(input);
    }
    labelScenePromptInputSocket(input, name);
    return input;
}

function ensureScenePromptOutput(node, name = "scene_prompt") {
    node.outputs = Array.isArray(node.outputs) ? node.outputs : [];
    let output = node.outputs.find((candidate) => candidate?.name === name);
    if (!output && typeof node.addOutput === "function") {
        node.addOutput(name, SCENE_PROMPT_SOCKET_TYPE, {
            display_name: name,
            label: name,
        });
        output = node.outputs.find((candidate) => candidate?.name === name);
    }
    if (!output) {
        output = {
            name,
            type: SCENE_PROMPT_SOCKET_TYPE,
            links: [],
        };
        node.outputs.push(output);
    }
    output.links = Array.isArray(output.links) ? output.links : [];
    labelScenePromptOutputSocket(output, name);
    return output;
}

function normalizeSceneMatrixSockets(node) {
    if (!node) {
        return;
    }
    ensureScenePromptInput(node, "scene_prompt");
    removeInternalInputSockets(node, {
        visibleNames: new Set(["scene_prompt", "switches"]),
        removeAllExceptVisible: true,
    });
    if (!linkedInput(node, "switches")) node.addInput?.("switches", "SCENE_SWITCHES", { shape: 7 });
    if (linkedInput(node, "switches")) linkedInput(node, "switches").label = "スイッチ一式";
    syncInputLinkTargetSlots(node);

    const sceneOutput = ensureScenePromptOutput(node, "scene_prompt");
    labelScenePromptOutputSocket(sceneOutput, "scene_prompt");
    syncOutputLinkOriginSlots(node);
}

function normalizeScenePromptMergeSockets(node) {
    if (!node) {
        return;
    }
    ensureScenePromptInput(node, "scene_prompt1");
    ensureScenePromptInput(node, "scene_prompt2");
    removeInternalInputSockets(node, {
        visibleNames: SCENE_PROMPT_MERGE_INPUT_NAMES,
        removeAllExceptVisible: true,
    });
    syncInputLinkTargetSlots(node);

    const sceneOutput = ensureScenePromptOutput(node, "scene_prompt");
    labelScenePromptOutputSocket(sceneOutput, "scene_prompt");
    syncOutputLinkOriginSlots(node);
}

function ensureScenePromptQueueInputs(node) {
    if (!node) {
        return;
    }
    node.inputs = Array.isArray(node.inputs) ? node.inputs : [];
    for (let index = 1; index <= SCENE_PROMPT_QUEUE_INPUT_COUNT; index += 1) {
        const name = `scene_prompt${index}`;
        let input = node.inputs.find((candidate) => candidate?.name === name);
        if (!input) {
            if (typeof node.addInput === "function") {
                node.addInput(name, SCENE_PROMPT_SOCKET_TYPE, {
                    display_name: name,
                    label: name,
                });
                input = node.inputs.find((candidate) => candidate?.name === name);
            } else {
                input = {
                    name,
                    type: SCENE_PROMPT_SOCKET_TYPE,
                    link: null,
                };
                node.inputs.push(input);
            }
        }
        labelScenePromptInput(input, index);
    }
}

function normalizeScenePromptQueueInputs(node) {
    if (!node) {
        return;
    }
    ensureScenePromptQueueInputs(node);
    removeInternalInputSockets(node, {
        visibleNames: new Set([...SCENE_PROMPT_QUEUE_INPUT_NAMES,
            ...(isScenePromptQueueNode(node) ? SCENE_QUEUE_CONTROL_NAMES : [])]),
        removeAllExceptVisible: true,
    });
    syncScenePromptQueueInputs(node);
    syncInputLinkTargetSlots(node);
}

function findSceneWidget(node, role) {
    return node.widgets?.find((widget) => widget.sceneRole === role);
}

function addSceneCustomWidget(node, widget) {
    if (typeof node.addCustomWidget === "function") {
        return node.addCustomWidget(widget);
    }
    node.widgets = node.widgets || [];
    node.widgets.push(widget);
    return widget;
}

function triggerSceneWidgetDraws(node) {
    for (const widget of node.widgets || []) {
        if (widget?.sceneRole) {
            widget.triggerDraw?.();
        }
    }
}

function addSceneButton(node, role, name, callback) {
    const existing = findSceneWidget(node, role);
    if (existing) {
        existing.name = name;
        existing.callback = callback;
        showWidget(existing);
        return existing;
    }
    const widget = node.addWidget("button", name, null, callback, { serialize: false });
    widget.sceneRole = role;
    widget.serialize = false;
    return widget;
}

function estimateChipWidth(label, availableWidth) {
    if (!chipMeasureContext && typeof document !== "undefined") {
        const canvas = document.createElement("canvas");
        chipMeasureContext = canvas.getContext("2d");
    }
    if (chipMeasureContext) {
        chipMeasureContext.font = "11px sans-serif";
        const measured = Math.ceil(chipMeasureContext.measureText(String(label || "")).width) + CHIP_TEXT_PAD_X * 2;
        return Math.min(Math.max(38, measured), Math.max(40, availableWidth));
    }

    const textWidth = Array.from(String(label || "")).reduce((sum, char) => {
        return sum + (char.charCodeAt(0) > 255 ? 9 : 7);
    }, 0);
    return Math.min(Math.max(38, textWidth + CHIP_TEXT_PAD_X * 2), Math.max(40, availableWidth));
}

function selectedListSections(node, options = {}) {
    if (Array.isArray(options.sections)) {
        return options.sections;
    }
    const state = options.state || readStateFromWidget(node, options.stateWidgetName || activeStateWidgetName(node));
    const saved = matchedSavedPrompts(state);
    const categories = uncoveredCategories(state, saved);
    const sections = [];
    for (const savedPrompt of saved) {
        sections.push({
            title: savedPrompt.name || savedPrompt.id || "保存済みプロンプト",
            type: "saved",
            items: savedPrompt.items || [],
        });
    }
    for (const [category, items] of categories) {
        sections.push({
            title: displayCategoryLabel(category),
            type: "category",
            items,
        });
    }
    return sections;
}

function selectedListLayout(node, width, ctx = null, options = {}) {
    const sections = selectedListSections(node, options);
    if (!sections.length) {
        return { empty: true, height: SELECTED_LIST_MIN_HEIGHT, sections: [] };
    }

    const x0 = 10;
    const nodeWidth = width || node.size?.[0] || 360;
    const lineRight = Math.max(x0 + 120, nodeWidth - 10);
    const available = Math.max(48, lineRight - x0);
    const layouts = [];
    let cursorY = 12;
    let maxBottom = 0;

    for (const section of sections) {
        const sectionLayout = {
            title: section.title,
            type: section.type,
            titleY: cursorY,
            chips: [],
        };
        maxBottom = Math.max(maxBottom, cursorY + 8);
        cursorY += 18;

        let cursorX = x0;
        for (const item of section.items || []) {
            const label = itemBaseLabel(item);
            const chipWidth = estimateChipWidthWithContext(label, available, ctx);
            if (cursorX > x0 && cursorX + chipWidth > lineRight) {
                cursorX = x0;
                cursorY += CHIP_HEIGHT + CHIP_LINE_GAP;
            }
            const chipY = cursorY - 9;
            sectionLayout.chips.push({
                item,
                label,
                x: cursorX,
                y: chipY,
                width: chipWidth,
            });
            maxBottom = Math.max(maxBottom, chipY + CHIP_HEIGHT);
            cursorX += chipWidth + CHIP_GAP;
        }
        if (!sectionLayout.chips.length) {
            maxBottom = Math.max(maxBottom, cursorY + 6);
        }
        cursorY += CHIP_HEIGHT + 7;
        layouts.push(sectionLayout);
    }

    return {
        empty: false,
        height: Math.max(SELECTED_LIST_MIN_HEIGHT, Math.ceil(maxBottom + 14)),
        sections: layouts,
    };
}

function estimateChipWidthWithContext(label, availableWidth, ctx = null) {
    if (ctx) {
        const previousFont = ctx.font;
        ctx.font = "11px sans-serif";
        const measured = Math.ceil(ctx.measureText(String(label || "")).width) + CHIP_TEXT_PAD_X * 2;
        ctx.font = previousFont;
        return Math.min(Math.max(38, measured), Math.max(40, availableWidth));
    }
    return estimateChipWidth(label, availableWidth);
}

function selectedListLayoutWidth(node, width = null) {
    const nodeWidth = node.size?.[0] || 0;
    const drawWidth = Number.isFinite(width) ? width : 0;
    return Math.max(120, (nodeWidth || drawWidth || 360) - SELECTED_LIST_WIDTH_GUARD);
}

function selectedListLayoutCacheKey(node, width, options = {}) {
    const stateWidgetName = options.stateWidgetName || activeStateWidgetName(node);
    const stateWidget = findWidget(node, stateWidgetName);
    const key = {
        stateWidgetName,
        role: options.role || (stateWidgetName === "negative_json" ? "negative_selected_list" : "positive_selected_list"),
        width: Math.ceil(width || 0),
        state: String(stateWidget?.value || DEFAULT_SELECTED_JSON),
        savedPromptsRevision: savedPromptsLayoutRevision,
    };
    const cached = node.sceneSelectedListLayoutCache?.get(stateWidgetName)?.cacheKey;
    return cached && Object.keys(key).every((name) => cached[name] === key[name]) ? cached : key;
}

function cachedSelectedListLayout(node, width, options = {}) {
    const stateWidgetName = options.stateWidgetName || activeStateWidgetName(node);
    const role = options.role || (stateWidgetName === "negative_json" ? "negative_selected_list" : "positive_selected_list");
    const cache = node.sceneSelectedListLayoutCache;
    const previousRole = cache?.get(stateWidgetName)?.cacheKey.role;
    if (options.sections || options.state) {
        cache?.delete(stateWidgetName);
        if (previousRole && previousRole !== role) node[selectedListRenderCacheName(previousRole)] = null;
        node[selectedListRenderCacheName(role)] = null;
        return selectedListLayout(node, width, null, options);
    }
    const cacheKey = selectedListLayoutCacheKey(node, width, options);
    if (cache?.get(stateWidgetName)?.cacheKey === cacheKey) {
        return cache.get(stateWidgetName).layout;
    }
    const layout = selectedListLayout(node, width, null, {
        ...options,
        stateWidgetName,
        state: readStateFromWidget(node, stateWidgetName),
    });
    const nextCache = cache || new Map();
    if (previousRole && previousRole !== role) node[selectedListRenderCacheName(previousRole)] = null;
    nextCache.set(stateWidgetName, { cacheKey, layout });
    node.sceneSelectedListLayoutCache = nextCache;
    node[selectedListRenderCacheName(role)] = null;
    return layout;
}

function selectedListHeight(node, width = null, options = {}) {
    if (!sceneShouldDrawDetails()) {
        return SCENE_COMPACT_WIDGET_HEIGHT;
    }
    return cachedSelectedListLayout(node, selectedListLayoutWidth(node, width), options).height + SELECTED_LIST_HEIGHT_GUARD;
}

function roundedRect(ctx, x, y, width, height, radius) {
    if (ctx.roundRect) {
        ctx.roundRect(x, y, width, height, radius);
        return;
    }
    const r = Math.min(radius, width / 2, height / 2);
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + width - r, y);
    ctx.quadraticCurveTo(x + width, y, x + width, y + r);
    ctx.lineTo(x + width, y + height - r);
    ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
    ctx.lineTo(x + r, y + height);
    ctx.quadraticCurveTo(x, y + height, x, y + height - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
}

function fitCanvasText(ctx, value, maxWidth) {
    const text = String(value || "");
    if (!Number.isFinite(maxWidth) || maxWidth <= 0 || ctx.measureText(text).width <= maxWidth) {
        return text;
    }

    const chars = Array.from(text);
    const suffix = "...";
    let low = 0;
    let high = chars.length;
    while (low < high) {
        const mid = Math.ceil((low + high) / 2);
        const candidate = `${chars.slice(0, mid).join("")}${suffix}`;
        if (ctx.measureText(candidate).width <= maxWidth) {
            low = mid;
        } else {
            high = mid - 1;
        }
    }
    return `${chars.slice(0, Math.max(0, low)).join("")}${suffix}`;
}

function selectedListRenderCacheName(role) {
    return role === "negative_selected_list"
        ? "sceneSelectedListNegativeRenderCache"
        : "sceneSelectedListPositiveRenderCache";
}

function drawSelectedListContent(ctx, layout) {
    const x0 = 10;
    if (layout.empty) {
        return;
    }

    ctx.font = "12px sans-serif";
    ctx.textBaseline = "middle";
    for (const section of layout.sections) {
        const isSaved = section.type === "saved";
        ctx.fillStyle = isSaved ? "#e7d6ff" : "#dfe8f5";
        ctx.font = "bold 11px sans-serif";
        ctx.fillText(section.title, x0, section.titleY);

        ctx.font = "11px sans-serif";
        for (const chip of section.chips) {
            ctx.fillStyle = isSaved ? "#3b285a" : "#244832";
            ctx.strokeStyle = isSaved ? "#8564c7" : "#4d9b63";
            ctx.beginPath();
            roundedRect(ctx, chip.x, chip.y, chip.width, CHIP_HEIGHT, 5);
            ctx.fill();
            ctx.stroke();

            ctx.fillStyle = isSaved ? "#f4edff" : "#effff3";
            const measured = Math.ceil(ctx.measureText(chip.label).width) + CHIP_TEXT_PAD_X * 2;
            const text = measured > chip.width
                ? `${chip.label.slice(0, Math.max(1, Math.floor((chip.width - CHIP_TEXT_PAD_X * 2 - 10) / 7)))}...`
                : chip.label;
            ctx.fillText(text, chip.x + CHIP_TEXT_PAD_X, chip.y + 10);
        }
    }
}

function drawSelectedList(ctx, node, width, y, height, options = {}) {
    const drawWidth = sceneWidgetDrawWidth(node, width, 360);
    if (!sceneShouldDrawDetails()) {
        drawSceneCompactWidget(ctx, node, drawWidth, y, height, "selected");
        return;
    }
    const role = options.role || "positive_selected_list";
    const layout = cachedSelectedListLayout(node, selectedListLayoutWidth(node, drawWidth), { ...options, role });
    const drawHeight = sceneWidgetDrawHeight(
        node,
        role,
        y,
        height,
        layout.height + SELECTED_LIST_HEIGHT_GUARD,
        SELECTED_LIST_MIN_HEIGHT,
    );
    const canvas = cachedSceneWidgetCanvas(
        node,
        selectedListRenderCacheName(role),
        drawWidth,
        drawHeight,
        (renderCtx) => drawSelectedListContent(renderCtx, layout),
    );

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, y, drawWidth, drawHeight);
    ctx.clip();
    if (canvas) {
        ctx.drawImage(canvas, 0, y, drawWidth, drawHeight);
    } else {
        ctx.translate(0, y);
        drawSelectedListContent(ctx, layout);
    }
    ctx.restore();
}

function addSelectedListWidget(node, options = {}) {
    const role = options.role || "positive_selected_list";
    const stateWidgetName = options.stateWidgetName || activeStateWidgetName(node);
    const existing = findSceneWidget(node, role);
    if (existing) {
        existing.stateWidgetName = stateWidgetName;
        return existing;
    }
    const widget = {
        type: "scene_selected_list",
        name: "選択済み一覧",
        value: "",
        serialize: false,
        options: { serialize: false },
        sceneRole: role,
        stateWidgetName,
        computeSize(width) {
            const drawWidth = sceneWidgetDrawWidth(node, width, 360);
            return [drawWidth, selectedListHeight(node, drawWidth, { stateWidgetName })];
        },
        draw(ctx, drawNode, width, y, height) {
            drawSelectedList(ctx, drawNode, width, y, height, { role, stateWidgetName });
        },
    };
    if (options.name) {
        widget.name = options.name;
    }
    return addSceneCustomWidget(node, widget);
}

function visibleWidgetTotalHeight(node, options = {}) {
    let total = 12;
    for (const widget of node.widgets || []) {
        if (widget.hidden || widget.type === "hidden" || widget.options?.hidden) {
            continue;
        }
        total += sceneWidgetMeasuredHeight(node, widget, node.size?.[0] || 420) + 1;
    }
    return total;
}

function sceneWidgetNaturalHeight(node, widget, width) {
    const role = widget?.sceneRole || "";
    const detailsForSizing = !!node?.sceneForceNaturalWidgetHeight || sceneShouldDrawDetails();
    if (role.endsWith("_selected_list")) {
        return selectedListHeight(node, width, { stateWidgetName: widget.stateWidgetName });
    }
    if (role === "matrix_connected_list") {
        return detailsForSizing ? matrixDisplayCache(node, width).naturalHeight : SCENE_COMPACT_WIDGET_HEIGHT;
    }
    if (role === "scene_prompt_merge_list") {
        return detailsForSizing ? scenePromptMergeDisplayCache(node, width).naturalHeight : SCENE_COMPACT_WIDGET_HEIGHT;
    }
    if (role === "scene_prompt_queue_list") {
        return SCENE_COMPACT_WIDGET_HEIGHT;
    }
    if (role === "expand_total_count") {
        return 22;
    }
    if (widget.sceneMeasuringHeight) {
        return WIDGET_ROW_HEIGHT;
    }
    widget.sceneMeasuringHeight = true;
    try {
        const size = widget.computeSize?.(width) || [0, WIDGET_ROW_HEIGHT];
        return Math.max(0, Number(size[1] ?? WIDGET_ROW_HEIGHT));
    } finally {
        widget.sceneMeasuringHeight = false;
    }
}

function sceneWidgetMeasuredHeight(node, widget, width) {
    if (widget.hidden || widget.type === "hidden" || widget.options?.hidden) {
        return 0;
    }
    const computed = Number(widget.computedHeight || 0);
    if (!node?.sceneForceNaturalWidgetHeight && Number.isFinite(computed) && computed > 0) {
        return computed;
    }
    return sceneWidgetNaturalHeight(node, widget, width);
}

function resizableSceneWidgetHeight(node, role, naturalHeight, minimumHeight = 40) {
    const natural = Math.max(minimumHeight, Number(naturalHeight || 0));
    const cappedNaturalHeight = Math.min(natural, SCENE_NODE_AUTO_FIT_MAX_HEIGHT);
    if (node?.sceneForceNaturalWidgetHeight) {
        return cappedNaturalHeight;
    }

    const nodeHeight = Number(node?.size?.[1] || 0);
    if (!nodeHeight) {
        return cappedNaturalHeight;
    }

    let used = 12;
    for (const widget of node.widgets || []) {
        if (widget.hidden || widget.type === "hidden" || widget.options?.hidden || widget.sceneRole === role) {
            continue;
        }
        used += sceneWidgetMeasuredHeight(node, widget, node.size?.[0] || 420) + 1;
    }

    return clamp(nodeHeight - used - 4, 0, natural);
}

function sceneWidgetDrawHeight(node, role, y, height, naturalHeight, minimumHeight = 40) {
    const widget = findSceneWidget(node, role);
    const candidates = [height, widget?.computedHeight, naturalHeight]
        .map((value) => Number(value || 0))
        .filter((value) => Number.isFinite(value) && value > 0);
    let drawHeight = Math.max(minimumHeight, ...candidates);
    const nodeHeight = Number(node?.size?.[1] || 0);
    const top = Number(y || 0);
    if (nodeHeight > 0 && Number.isFinite(top)) {
        const available = Math.max(0, nodeHeight - top - 6);
        drawHeight = Math.min(drawHeight, available);
    }
    return Math.max(0, drawHeight);
}

function sceneWidgetDrawWidth(node, width, defaultWidth = 360) {
    const nodeWidth = Number(node?.size?.[0] || 0);
    if (Number.isFinite(nodeWidth) && nodeWidth > 0) {
        return Math.max(80, nodeWidth);
    }
    const drawWidth = Number(width || 0);
    if (Number.isFinite(drawWidth) && drawWidth > 0) {
        return Math.max(80, drawWidth);
    }
    return Math.max(80, defaultWidth);
}

function sceneCanvasScale() {
    const scale = Number(app?.canvas?.ds?.scale || 1);
    return Number.isFinite(scale) && scale > 0 ? scale : 1;
}

function sceneShouldDrawDetails() {
    return sceneCanvasScale() >= SCENE_DETAIL_MIN_SCALE;
}

function sceneWidgetCanvasRatio() {
    return Math.min(3, Math.max(1, Number(window.devicePixelRatio || 1)));
}

function drawSceneCompactWidget(ctx, node, width, y, height, tone = "matrix") {
    const drawWidth = sceneWidgetDrawWidth(node, width, tone === "matrix" ? MATRIX_NODE_DEFAULT_WIDTH : 360);
    const drawHeight = Math.min(
        Math.max(SCENE_COMPACT_WIDGET_HEIGHT, Number(height || SCENE_COMPACT_WIDGET_HEIGHT)),
        SCENE_COMPACT_WIDGET_HEIGHT,
    );
    ctx.save();
    ctx.globalAlpha = 0.75;
    ctx.strokeStyle = "#6da0c2";
    ctx.beginPath();
    roundedRect(ctx, 10, y + 3, Math.max(50, drawWidth - 20), Math.max(8, drawHeight - 6), 4);
    ctx.stroke();
    ctx.restore();
}

function cachedSceneWidgetCanvas(node, cacheName, width, height, render) {
    const drawWidth = Math.max(1, Math.ceil(width || 1));
    const drawHeight = Math.max(1, Math.ceil(height || 1));
    const ratio = sceneWidgetCanvasRatio();
    if (drawWidth * drawHeight * ratio * ratio > SCENE_WIDGET_CANVAS_MAX_PIXELS) {
        node[cacheName] = null;
        return null;
    }
    const cache = node?.[cacheName];
    if (cache?.canvas && cache.width === drawWidth && cache.height === drawHeight && cache.ratio === ratio) {
        return cache.canvas;
    }

    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(drawWidth * ratio);
    canvas.height = Math.ceil(drawHeight * ratio);
    const renderCtx = canvas.getContext("2d");
    renderCtx.imageSmoothingEnabled = true;
    renderCtx.imageSmoothingQuality = "high";
    renderCtx.scale(ratio, ratio);
    render(renderCtx, drawWidth, drawHeight);
    node[cacheName] = {
        canvas,
        width: drawWidth,
        height: drawHeight,
        ratio,
    };
    return canvas;
}

function setNodeSize(node, width, height, options = {}) {
    const minWidth = options.minWidth ?? 430;
    const nextWidth = Math.max(minWidth, Math.ceil(width || minWidth));
    const nextHeight = Math.max(80, Math.ceil(height || 80));
    const currentWidth = Math.ceil(node.size?.[0] || 0);
    const currentHeight = Math.ceil(node.size?.[1] || 0);
    if (currentWidth === nextWidth && currentHeight === nextHeight) {
        return;
    }
    if (typeof node.setSize === "function") {
        node.setSize([nextWidth, nextHeight]);
    } else if (node.size) {
        node.size[0] = nextWidth;
        node.size[1] = nextHeight;
    }
}

function sceneAutoFitHeight(height) {
    return Math.min(Math.max(80, Math.ceil(height || 80)), SCENE_NODE_AUTO_FIT_MAX_HEIGHT);
}

function clearSceneFitHeightTimer(node) {
    if (!node?.sceneFitHeightTimer) {
        return;
    }
    clearTimeout(node.sceneFitHeightTimer);
    node.sceneFitHeightTimer = null;
}

function scheduleFitHeight(node, delay = 0) {
    if (!node) {
        return;
    }
    if (node.sceneFitHeightTimer) {
        clearTimeout(node.sceneFitHeightTimer);
    }
    node.sceneFitHeightTimer = setTimeout(() => {
        node.sceneFitHeightTimer = null;
        refreshNode(node, { fitHeight: true, skipDeferredFit: true });
    }, delay);
}

function nodeClassName(node) {
    return node?.comfyClass || node?.type || "";
}

function nodeClassNames(node) {
    return [
        node?.comfyClass,
        node?.type,
        node?.properties?.["Node name for S&R"],
    ].map((name) => String(name || "").trim()).filter(Boolean);
}

function isRerouteNode(node) {
    return nodeClassNames(node).some((name) => /Reroute/u.test(name));
}

function isScenePromptNode(node) {
    return nodeClassNames(node).some((name) => PROMPT_NODE_NAMES.has(name));
}

function isSceneLLMNode(node) {
    return nodeClassNames(node).includes(LLM_TYPE);
}

function beginSceneGraphChange(graph, canvas = app.canvas) {
    graph.beforeChange?.();
    canvas?.emitBeforeChange?.();
}

function endSceneGraphChange(graph, canvas = app.canvas) {
    try { graph.afterChange?.(); }
    finally { canvas?.emitAfterChange?.(); }
}

function sceneNodeHasCurrentOwner(node) {
    return node.graph?.getNodeById?.(node.id) === node;
}

function withSceneUserChange(node, commit) {
    if (!sceneNodeHasCurrentOwner(node)) return false;
    const graph = node.graph, canvas = app.canvas;
    if (graph !== app.graph || canvas?.graph !== graph) return commit();
    beginSceneGraphChange(graph, canvas);
    try { return commit(); }
    finally { endSceneGraphChange(graph, canvas); }
}

const sceneGPUController = createGPUController({ app, api });
const sceneLLMController = createLLMController({
    app, api, resources: sceneGPUController,
    beginChange: beginSceneGraphChange, endChange: endSceneGraphChange,
    createNode: (type) => globalThis.LiteGraph.createNode(type),
    refresh: (node) => {
        if (isScenePresetReferenceNode(node)) refreshScenePresetReference(node);
        refreshDownstreamSceneNodes(node);
    },
    presetTargets: (node, operation) => collectPresetLLMTargets(node, operation?.definitions || scenePresetDisplayGraphs),
    presetHasTargets: (node) => presetReferenceHasLLM(node),
    prepareTargets: prepareSceneLLMPresetSources,
    onError: showAPIError,
    onBusy: (node, busy, phase) => {
        const button = findSceneWidget(node, isSceneLLMNode(node) ? "llm_generate" : "expand_llm_generate");
        if (button) { button.disabled = busy || (isSceneLLMNode(node) ? !String(sceneLLMValue(node, "description")).trim() : !sceneLLMController.canGenerate(node)); button.name = phase === "queued" ? "待機中" : busy ? "プロンプト生成中…" : "プロンプト生成"; }
        node.setDirtyCanvas?.(true, true);
    },
});

function attachSceneLLM(node) {
    injectStyle();
    installSceneConnectionWatcher(node);
    hideWidget(findWidget(node, "generation_state_json"));
    const generate = addSceneButton(node, "llm_generate", "プロンプト生成", () => sceneLLMController.generate(node, true));
    generate.disabled = sceneLLMController.busy.has(node) || !String(sceneLLMValue(node, "description")).trim();
    node.widgets.splice(node.widgets.indexOf(generate), 1);
    node.widgets.splice(node.widgets.indexOf(findWidget(node, "description")) + 1, 0, generate);
    const settings = addSceneButton(node, "llm_settings", "LLM接続設定", () => openLLMSettings(api));
    node.widgets.splice(node.widgets.indexOf(settings), 1);
    node.widgets.unshift(settings);
    if (!findSceneWidget(node, "llm_status")) {
        const status = node.addCustomWidget({ name: "LLM status", sceneRole: "llm_status", serialize: false,
            computeSize: () => [node.size?.[0] || 300, 24],
            draw: (ctx, _node, width, y) => { ctx.fillStyle = "#bbb"; ctx.font = "12px sans-serif"; ctx.fillText(node.sceneLLMStatus || "", 10, y + 16, width - 20); } });
        status.serialize = false;
    }
    for (const name of ["description", "model_mode", "positive", "negative"]) {
        const widget = findWidget(node, name);
        if (!widget || widget.sceneLLMWrapped) continue;
        const callback = widget.callback;
        widget.callback = function (...args) { callback?.apply(this, args); generate.disabled = sceneLLMController.busy.has(node) || !String(sceneLLMValue(node, "description")).trim(); clearSceneComputedCaches(node); refreshDownstreamSceneNodes(node); };
        widget.sceneLLMWrapped = true;
    }
}

function openSceneCivitaiSearch(node, initialSearch) {
    injectStyle();
    return openCivitaiSearch({ node, api, initialSearch,
        getCatalog: loadSceneLoraCatalog, onDeleted: applySceneLoraDeletion,
        onAcquired: async (target, downloaded, current) => {
            if (sceneLoraCatalogRequest) await sceneLoraCatalogRequest;
            const catalog = await loadSceneLoraCatalog();
            if (target.graph?.getNodeById(target.id) !== target || !current()) return;
            const widget = findWidget(target, "lora_name");
            if (widget?.options) widget.options.values = catalog.map(item => item.path);
            seedSceneAcquiredLora(catalog, downloaded);
            return catalog;
        }, activeGraph: () => app.graph, beginChange: beginSceneGraphChange, endChange: endSceneGraphChange,
        refresh: (target) => { syncSceneLoraSelectLabel(target); clearSceneComputedCaches(target); refreshDownstreamSceneNodes(target); } });
}

function isPromptMatrixNode(node) {
    return nodeClassNames(node).some((name) => PROMPT_MATRIX_NODE_NAMES.has(name));
}

function isScenePathNode(node) {
    return nodeClassNames(node).some((name) => SCENE_PATH_NODE_NAMES.has(name));
}

function isScenePromptMergeNode(node) {
    return nodeClassNames(node).some((name) => SCENE_PROMPT_MERGE_NODE_NAMES.has(name));
}

function isSceneExpandNodeName(nodeName) {
    return SCENE_PROMPT_EXPAND_NODE_NAMES.has(nodeName);
}

function sceneExpandConfigureValues(config) {
    const values = config?.widgets_values;
    if (!Array.isArray(values)) {
        return config;
    }
    const converted = [...values];
    const linkedMode = config.inputs?.some((input) => input.name === "model_mode");
    let modelMode = "Illustrious";
    if (converted[5] === "先頭" || converted[5] === "最後"
        || (converted[5] == null && config.inputs?.some((input) => input.name === "counter_position"))) {
        const hasMode = SCENE_MODEL_MODES.includes(converted[6])
            || (converted[6] == null && linkedMode);
        if (hasMode) {
            return { ...config, widgets_values: converted };
        }
        // v0.5.10 has conversion widgets immediately after counter position.
    } else if (SCENE_MODEL_MODES.includes(converted[5])
        || (converted[5] == null && linkedMode)) {
        modelMode = converted[5];
        const enabled = modelMode === "Anima";
        converted.splice(5, 1, "最後", enabled, enabled);
    } else if (typeof converted[5] === "boolean" && typeof converted[6] === "boolean") {
        converted.splice(5, 0, "最後");
    } else if (converted.length >= 5) {
        converted.splice(5, 0, "最後", false, false);
    }
    if ((converted[8] === null || typeof converted[8] === "number" || typeof converted[8] === "boolean")
        && (converted[9] === "続行" || converted[9] === "停止" || converted.length >= 11)) {
        converted.splice(8, 1);
    }
    if (converted.length >= 5) converted.splice(6, 0, modelMode);
    return { ...config, widgets_values: converted };
}

const SCENE_LORA_STORED_WIDGET_NAMES = ["lora_name", "strength_model", "strength_clip", "model_mode", "positive", "negative", "positive_json", "negative_json", "category_order"];
const SCENE_LORA_DISPLAY_WIDGET_NAMES = ["model_mode", "strength_model", "strength_clip", "positive", "negative", "lora_name", "positive_json", "negative_json", "category_order"];

function sceneCounterConfiguredValues(config) {
    const values = config?.widgets_values || [];
    const names = typeof values[1] === "boolean"
        ? ["count", "enable_downstream_count", "source_node_id", "source_node_name"]
        : ["count", "source_node_id", "source_node_name"];
    return { enable_downstream_count: true,
        ...Object.fromEntries(names.slice(0, values.length).map((name, index) => [name, values[index]])),
        ...config?.widgets_values_named };
}

function sceneCounterConfigureValues(node, config, named) {
    const widgets = (node.widgets || []).filter((widget) => widget.serialize !== false);
    return { ...config, widgets_values: widgets.map((widget) => Object.hasOwn(named, widget.name) ? named[widget.name] : widget.value),
        widgets_values_named: { ...config?.widgets_values_named, ...named } };
}

function sceneLoraStoredValues(node) {
    return SCENE_LORA_STORED_WIDGET_NAMES.map((name) => {
        const widget = findWidget(node, name);
        if (node.inputs?.some((input) => input.name === name && input.link != null)) return null;
        return widget?.value ?? (["positive", "negative", "category_order"].includes(name) ? "" : ["positive_json", "negative_json"].includes(name) ? '{"version":1,"categories":{}}' : null);
    });
}

function sceneLoraConfiguredValues(config) {
    const stored = Array.isArray(config?.widgets_values) ? config.widgets_values : [];
    const displayOrder = stored.length >= SCENE_LORA_STORED_WIDGET_NAMES.length
        && SCENE_MODEL_MODES.includes(stored[0]);
    const names = displayOrder ? SCENE_LORA_DISPLAY_WIDGET_NAMES : SCENE_LORA_STORED_WIDGET_NAMES;
    const named = Object.fromEntries(names.slice(0, stored.length).map((name, index) => [name, stored[index]]));
    const savedNames = config?.widgets_values_named;
    if (savedNames && typeof savedNames === "object" && !Array.isArray(savedNames)) {
        for (const name of SCENE_LORA_STORED_WIDGET_NAMES) {
            if (Object.hasOwn(savedNames, name)) named[name] = savedNames[name];
        }
    }
    return named;
}

function sceneLoraConfigureValues(node, config, named) {
    if (!config || (!Array.isArray(config.widgets_values) && !config.widgets_values_named)) return config;
    const widgets = (node.widgets || []).filter((widget) => widget.serialize !== false);
    const values = widgets.map((widget) => Object.hasOwn(named, widget.name) ? named[widget.name] : widget.value);
    const namedValues = Object.fromEntries(widgets.map((widget, index) => [widget.name, values[index]]));
    return { ...config, widgets_values: values, widgets_values_named: { ...config.widgets_values_named, ...namedValues } };
}

function syncSceneLoraSelectLabel(node) {
    const button = findSceneWidget(node, "lora_select");
    if (!button) return;
    const linked = node.inputs?.some((input) => input.name === "lora_name" && input.link != null);
    const path = linked ? "" : String(findWidget(node, "lora_name")?.value || "").trim();
    const prefix = "LoRAを選択";
    const filename = path.split(/[\\/]/u).at(-1) || path;
    const fullLabel = linked ? `${prefix}（入力接続）` : path ? `${prefix}: ${filename}` : prefix;
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    const maxWidth = Math.max(80, (node.size?.[0] || 300) - 40);
    let label = fullLabel;
    if (context) {
        context.font = "14px Arial";
        while (label.length > prefix.length + 2 && context.measureText(label).width > maxWidth) {
            label = `${label.slice(0, -2)}…`;
        }
    }
    applyWidgetLabel(button, label);
    button.tooltip = linked ? "LoRA名は接続先から入力されます" : path;
    button.options.tooltip = button.tooltip;
    node.setDirtyCanvas?.(true, true);
}

function installSceneLoraNameSync(node) {
    const widget = findWidget(node, "lora_name");
    if (!widget || widget.sceneLoraNameSyncWrapped) return;
    const originalCallback = widget.callback;
    widget.callback = function (...args) {
        const result = originalCallback?.apply(this, args);
        syncSceneLoraSelectLabel(node);
        return result;
    };
    widget.sceneLoraNameSyncWrapped = true;
}

function sceneLoraSplitPrompt(value) {
    const parts = [];
    let start = 0;
    const stack = [];
    const closing = { "(": ")", "[": "]", "{": "}", "<": ">" };
    for (let i = 0; i < value.length; i++) {
        const char = value[i];
        if (closing[char]) stack.push(closing[char]);
        else if (char === stack.at(-1)) stack.pop();
        else if ((char === "," || char === "\n") && !stack.length) {
            parts.push(value.slice(start, i));
            start = i + 1;
        }
    }
    parts.push(value.slice(start));
    return parts;
}

function sceneLoraWordIdentity(value) {
    let word = promptIdentity(value).key;
    while (word.startsWith("(") && word.endsWith(")")) {
        word = promptIdentity(word.slice(1, -1)).key;
    }
    return word;
}

function injectSceneLoraWord(node, value) {
    const word = String(value || "").trim();
    const widget = findWidget(node, "positive");
    if (!word || !widget) return false;
    const current = String(widget.value || "");
    const existing = new Set([
        ...sceneLoraSplitPrompt(current),
        ...promptPartsFromState("", readStateFromWidget(node, "positive_json")),
    ].map(sceneLoraWordIdentity));
    const additions = sceneLoraSplitPrompt(word).map((part) => part.trim()).filter((part) => {
        const identity = sceneLoraWordIdentity(part);
        if (!identity || existing.has(identity)) return false;
        existing.add(identity);
        return true;
    });
    if (!additions.length) return false;
    const separator = !current.trim() || /[,\n]\s*$/u.test(current) ? "" : ", ";
    return withSceneUserChange(node, () => {
        const changed = setWidgetValue(node, "positive", `${current.trim() ? current : ""}${separator}${additions.join(", ")}`);
        node.graph.change?.();
        return changed;
    });
}

const SCENE_LORA_CACHE_KEY = "scene_prompt_lora_names_v1";
let sceneLoraCatalog = [];
let sceneLoraCatalogRequest = null;
let sceneLoraCatalogLoaded = false;
let sceneLoraCatalogRevision = 0;
let sceneLoraTitlesLoaded = false;
const sceneLoraSessionCache = new Map();
const sceneLoraFileIdentities = new Map();
const sceneLoraResolutions = new Map();

function loadSceneLoraCatalog() {
    if (sceneLoraCatalogRequest) return sceneLoraCatalogRequest;
    const revision = sceneLoraCatalogRevision;
    const request = (async () => {
        const response = await api.fetchApi("/scene_prompt/loras/list");
        const data = await readApiJson(response, "LoRA一覧を取得できませんでした");
        if (!response.ok) throw new Error(data.error || "LoRA一覧を取得できませんでした。");
        if (revision !== sceneLoraCatalogRevision) return sceneLoraCatalog;
        sceneLoraCatalog = Array.isArray(data) ? data : [];
        reconcileSceneLoraTitles(sceneLoraCatalog);
        return sceneLoraCatalog;
    })();
    sceneLoraCatalogRequest = request;
    void request.finally(() => { if (sceneLoraCatalogRequest === request) sceneLoraCatalogRequest = null; }).catch(() => {});
    return request;
}

function sceneLoraCacheKey(item) {
    return `${sceneLoraPathIdentity(item.path || item.name)}\u0000${item.size ?? ""}\u0000${item.mtime_ns ?? ""}${item.file_revision ? `\u0000${item.file_revision}` : ""}`;
}

function applySceneLoraDeletion(node, result, isCurrent = () => true) {
    sceneLoraCatalogRevision++;
    sceneLoraCatalog = result.items;
    reconcileSceneLoraTitles(sceneLoraCatalog);
    if (!isCurrent()) return false;
    const widget = findWidget(node, "lora_name");
    if (widget?.options) widget.options.values = sceneLoraCatalog.map(item => item.path);
    syncSceneLoraSelectLabel(node);
    node.sceneLoraPickerRender?.();
    return true;
}

function readSceneLoraCache() {
    try {
        const parsed = JSON.parse(localStorage.getItem(SCENE_LORA_CACHE_KEY) || "[]");
        return Array.isArray(parsed) ? parsed : [];
    } catch (_error) {
        return [];
    }
}

function cachedSceneLora(item) {
    if (item.size == null || item.mtime_ns == null) return null;
    loadSceneLoraTitles();
    const path = sceneLoraPathIdentity(item.path || item.name);
    const key = sceneLoraCacheKey(item);
    const cached = sceneLoraSessionCache.get(path);
    const current = sceneLoraFileIdentities.get(path);
    return cached?.key === key && (!current || current.key === key) ? cached : null;
}

function loadSceneLoraTitles() {
    if (sceneLoraTitlesLoaded) return;
    sceneLoraTitlesLoaded = true;
    for (const entry of readSceneLoraCache()) {
        const path = sceneLoraPathIdentity(entry.path || String(entry.key || "").split("\u0000")[0]);
        const key = [path, ...String(entry.key || "").split("\u0000").slice(1)].join("\u0000");
        if (path && !sceneLoraSessionCache.has(path)) sceneLoraSessionCache.set(path, { ...entry, path, key });
    }
}

function persistSceneLoraTitles() {
    try { localStorage.setItem(SCENE_LORA_CACHE_KEY, JSON.stringify([...sceneLoraSessionCache.values()])); } catch (_error) {}
}

function reconcileSceneLoraTitles(catalog) {
    loadSceneLoraTitles();
    const identities = new Map(catalog.map((item) => {
        const path = sceneLoraPathIdentity(item.path), key = sceneLoraCacheKey(item), previous = sceneLoraFileIdentities.get(path);
        return [path, previous?.key === key ? previous : { key }];
    }));
    sceneLoraCatalogLoaded = true;
    sceneLoraFileIdentities.clear();
    for (const [path, identity] of identities) sceneLoraFileIdentities.set(path, identity);
    for (const [path, entry] of sceneLoraSessionCache) {
        if (identities.get(path)?.key !== entry.key) sceneLoraSessionCache.delete(path);
    }
    for (const key of sceneLoraResolutions.keys()) {
        if (identities.get(key.split("\u0000")[0])?.key !== key) sceneLoraResolutions.delete(key);
    }
    persistSceneLoraTitles();
}

function observeSceneLoraFile(item) {
    const path = sceneLoraPathIdentity(item.path), key = sceneLoraCacheKey(item);
    const previous = sceneLoraFileIdentities.get(path);
    if (previous?.key === key) return previous;
    const identity = { key };
    sceneLoraFileIdentities.set(path, identity);
    if (sceneLoraSessionCache.has(path) && sceneLoraSessionCache.get(path).key !== key) {
        sceneLoraSessionCache.delete(path);
        persistSceneLoraTitles();
    }
    const catalogItem = sceneLoraCatalog.find((entry) => sceneLoraPathIdentity(entry.path) === path);
    if (catalogItem) Object.assign(catalogItem, { size: item.size, mtime_ns: item.mtime_ns, file_revision: item.file_revision });
    return identity;
}

function saveSceneLoraCache(item, local, version, status) {
    const key = sceneLoraCacheKey(item);
    loadSceneLoraTitles();
    const title = String(version?.model?.name || "").trim();
    const entry = {
        key, path: sceneLoraPathIdentity(item.path || item.name), title, status, versionName: String(version?.name || "").trim(),
        modelId: version?.modelId, versionId: version?.id, baseModel: typeof version?.baseModel === "string" ? version.baseModel : "",
        trainedWords: Array.isArray(version?.trainedWords) ? version.trainedWords : [],
        localWords: Array.isArray(local?.trigger_phrases) ? local.trigger_phrases : [],
    };
    sceneLoraSessionCache.set(entry.path, entry);
    persistSceneLoraTitles();
    return entry;
}

function seedSceneAcquiredLora(catalog, downloaded) {
    const candidate = downloaded?.candidate;
    if (!candidate) return;
    const matches = catalog.filter(item => sceneLoraPathIdentity(item.path) === sceneLoraPathIdentity(downloaded.lora_name));
    if (matches.length !== 1 || matches[0].size == null || matches[0].mtime_ns == null) return;
    const item = matches[0];
    if (sceneLoraFileIdentities.get(sceneLoraPathIdentity(item.path))?.key !== sceneLoraCacheKey(item)) return;
    const identity = observeSceneLoraFile(item);
    if (sceneLoraFileIdentities.get(sceneLoraPathIdentity(item.path)) !== identity) return;
    saveSceneLoraCache(item, null, { model: { name: candidate.name }, name: candidate.version_name,
        baseModel: candidate.base_model, trainedWords: candidate.triggers, modelId: candidate.model_id, id: candidate.version_id }, "found");
}

function sceneLoraPathIdentity(path) {
    return String(path || "").trim().replaceAll("\\", "/");
}

function sceneLoraCatalogItem(path) {
    return sceneLoraCatalog.find((item) => sceneLoraPathIdentity(item.path) === sceneLoraPathIdentity(path)) || { path, title: path.split(/[\\/]/u).at(-1) || path, source: "ファイル名" };
}

function sceneLoraDisplay(item) {
    const cached = cachedSceneLora(item);
    return { title: cached?.title || item.path.split(/[\\/]/u).at(-1) || item.path, status: cached?.status || "unknown",
        baseModel: !cached || cached.status === "found" && !Object.hasOwn(cached, "baseModel") ? "確認中…" : cached.baseModel || "モデル不明" };
}

function currentSceneLoraResult(item, result) {
    const identity = sceneLoraFileIdentities.get(sceneLoraPathIdentity(item.path));
    return identity ? identity.key === result.key : !sceneLoraCatalogLoaded;
}

async function resolveSceneLora(item) {
    const cached = cachedSceneLora(item);
    if (cached && (cached.status !== "found" || Object.hasOwn(cached, "baseModel"))) return cached;
    const key = sceneLoraCacheKey(item);
    if (sceneLoraResolutions.has(key)) return sceneLoraResolutions.get(key);
    const resolution = cached ? (async () => {
        const response = await api.fetchApi(`/scene_prompt/civitai/descriptions?${new URLSearchParams({ model_id: cached.modelId, version_id: cached.versionId })}`);
        const data = await readApiJson(response, "LoRA情報を取得できませんでした");
        if (!response.ok) throw new Error(data.error || "LoRA情報を取得できませんでした。");
        if (!currentSceneLoraResult(item, cached)) throw new Error("LoRAファイルが更新されました。再表示してください。");
        const result = { ...cached, baseModel: typeof data.base_model === "string" ? data.base_model : "" };
        sceneLoraSessionCache.set(result.path, result); persistSceneLoraTitles(); return result;
    })() : resolveSceneLoraUncached(item);
    const path = sceneLoraPathIdentity(item.path), requestedIdentity = sceneLoraFileIdentities.get(path);
    sceneLoraResolutions.set(key, resolution);
    try { return await resolution; }
    finally {
        if (sceneLoraResolutions.get(key) === resolution) sceneLoraResolutions.delete(key);
        if ((item.size == null || item.mtime_ns == null) && requestedIdentity?.key === key
            && sceneLoraFileIdentities.get(path) === requestedIdentity && !sceneLoraSessionCache.has(path))
            sceneLoraFileIdentities.delete(path);
    }
}

async function resolveSceneLoraUncached(item) {
    const path = sceneLoraPathIdentity(item.path);
    let expected = sceneLoraFileIdentities.get(path);
    if (!expected) {
        if (sceneLoraCatalogLoaded && item.size != null && item.mtime_ns != null)
            throw new Error("LoRAファイルが更新されました。再表示してください。");
        expected = { key: sceneLoraCacheKey(item) };
        sceneLoraFileIdentities.set(path, expected);
    }
    const response = await api.fetchApi(`/scene_prompt/loras/info?name=${encodeURIComponent(item.path)}`);
    const local = await readApiJson(response, "LoRA情報を取得できませんでした");
    if (!response.ok) throw new Error(local.error || "LoRA情報を取得できませんでした。");
    if (sceneLoraFileIdentities.get(path) !== expected)
        throw new Error("LoRAファイルが更新されました。再表示してください。");
    const actual = { ...item, size: local.size ?? item.size, mtime_ns: local.mtime_ns ?? item.mtime_ns, file_revision: local.file_revision ?? item.file_revision };
    const identity = observeSceneLoraFile(actual);
    const current = cachedSceneLora(actual);
    if (current) return current;
    let version = null;
    let status = "unavailable";
    if (local.sha256) {
        version = await lookupCivitaiByHash(api, local.sha256);
        status = version ? "found" : "not_found";
    }
    if (status === "unavailable") throw new Error("Civitai名を取得できませんでした。");
    if (sceneLoraFileIdentities.get(path) !== identity) throw new Error("LoRAファイルが更新されました。再表示してください。");
    return saveSceneLoraCache(actual, local, version, status);
}

function closeSceneLoraPicker(node) {
    node.sceneLoraPickerCleanup?.();
    node.sceneLoraPickerCleanup = null;
    node.sceneLoraPickerRender = null;
}

async function openSceneLoraPicker(node) {
    closeSceneLoraDetails(node);
    closeSceneLoraPicker(node);
    injectStyle();
    const overlay = document.createElement("div");
    overlay.className = "pc-lora-overlay";
    const dialog = document.createElement("div");
    dialog.className = "pc-lora-dialog pc-lora-picker";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-label", "LoRAを選択");
    const head = document.createElement("div");
    head.className = "pc-lora-head";
    const heading = document.createElement("strong");
    heading.textContent = "LoRAを選択";
    const close = document.createElement("button");
    close.type = "button";
    close.className = "pc-button";
    close.textContent = "閉じる";
    const civitaiSearch = document.createElement("button");
    civitaiSearch.className = "pc-button";
    civitaiSearch.textContent = "Civitai Search";
    civitaiSearch.onclick = () => { closeSceneLoraPicker(node); openSceneCivitaiSearch(node); };
    const headActions = document.createElement("div");
    headActions.className = "pc-lora-head-actions";
    headActions.append(civitaiSearch, close);
    head.append(heading, headActions);
    const search = document.createElement("input");
    search.type = "search";
    search.className = "pc-lora-search";
    search.placeholder = "パス・取得済みCivitai名で検索";
    search.setAttribute("aria-label", "パス・取得済みCivitai名で検索");
    const filters = document.createElement("div"); filters.className = "pc-lora-filters";
    const model = document.createElement("select"); model.className = "pc-lora-model-filter"; model.setAttribute("aria-label", "Base Model");
    for (const mode of ["", ...SCENE_MODEL_MODES]) {
        const option = document.createElement("option"); option.value = mode; option.textContent = mode || "All"; model.append(option);
    }
    filters.append(search, model);
    const list = document.createElement("div");
    list.className = "pc-lora-list";
    list.textContent = "LoRAを読み込んでいます…";
    list.setAttribute("role", "status");
    dialog.append(head, filters, list);
    overlay.append(dialog);
    document.body.append(overlay);
    const onKey = (event) => { if (!overlay.inert && event.key === "Escape") closeSceneLoraPicker(node); };
    let generation = 0;
    let pending = [];
    let busy = false;
    let observer = null;
    const cleanup = () => {
        generation += 1;
        pending = [];
        observer?.disconnect();
        document.removeEventListener("keydown", onKey);
        overlay.remove();
        node.sceneLoraPickerOverlay = null;
    };
    node.sceneLoraPickerOverlay = overlay;
    node.sceneLoraPickerCleanup = cleanup;
    close.onclick = () => closeSceneLoraPicker(node);
    overlay.onclick = (event) => { if (event.target === overlay) closeSceneLoraPicker(node); };
    document.addEventListener("keydown", onKey);
    search.focus();
    const work = async () => {
        if (busy) return;
        busy = true;
        while (pending.length && node.sceneLoraPickerCleanup === cleanup) {
            const { item, row, title, source, badge, revision } = pending.shift();
            if (revision !== generation || !row.isConnected) continue;
            try {
                const result = await resolveSceneLora(item);
                if (revision === generation && row.isConnected) {
                    if (result.key !== sceneLoraCacheKey(item) || !currentSceneLoraResult(item, result)) source.textContent = "再表示";
                    else {
                        if (!matchesModel(result)) { row.remove(); if (!list.childElementCount) list.textContent = "該当するLoRAはありません。"; continue; }
                        title.textContent = result.title || item.path.split(/[\\/]/u).at(-1) || item.path;
                        updateSource(source, result.status); badge.textContent = result.baseModel || "モデル不明"; badge.removeAttribute("title");
                    }
                }
            } catch (_error) {
                if (revision === generation && row.isConnected) { source.textContent = "再確認"; source.disabled = false; source.title = _error.message; badge.textContent = "取得失敗"; badge.title = _error.message; }
            }
        }
        busy = false;
    };
    function updateSource(source, status) {
        source.removeAttribute("title");
        source.classList.toggle("pc-lora-local", status === "not_found");
        source.textContent = status === "found" ? "Civitai" : status === "not_found" ? "Local" : "確認中…";
        source.disabled = status !== "found";
        if (status === "not_found") { source.setAttribute("role", "status"); source.setAttribute("aria-label", "Local: Civitaiに登録なし"); }
        else source.removeAttribute("role");
    }
    const normalizeSearchText = (text) => text.replace(/\s+/gu, "").toLowerCase();
    function matchesModel(result) {
        if (!model.value || !result || result.status === "found" && !Object.hasOwn(result, "baseModel")) return true;
        const base = String(result.baseModel || "").toLowerCase(), mode = model.value.toLowerCase();
        return result.status === "found" && (base === mode || ["Illustrious", "NoobAI"].includes(model.value) && base === mode + " xl");
    }
    const render = () => {
        generation += 1;
        pending = [];
        observer?.disconnect();
        const revision = generation;
        const query = normalizeSearchText(search.value);
        const selectedPath = sceneLoraPathIdentity(findWidget(node, "lora_name")?.value);
        const shown = sceneLoraCatalog.filter((item) => {
            const cached = cachedSceneLora(item);
            return matchesModel(cached) && [item.path, cached?.title || "", cached?.versionName || ""]
                .some((text) => normalizeSearchText(text).includes(query));
        }).sort((a, b) => Number(sceneLoraPathIdentity(b.path) === selectedPath) - Number(sceneLoraPathIdentity(a.path) === selectedPath));
        list.replaceChildren();
        if (!shown.length) { list.textContent = "該当するLoRAはありません。"; return; }
        observer = new IntersectionObserver((entries) => {
            for (const entry of entries) {
                if (!entry.isIntersecting) continue;
                observer.unobserve(entry.target);
                const job = entry.target.sceneLoraJob;
                if (job && job.revision === generation) pending.push(job);
            }
            void work();
        }, { root: list });
        for (const catalogItem of shown) {
            const item = { ...catalogItem };
            const display = sceneLoraDisplay(item);
            const row = document.createElement("div");
            const selected = sceneLoraPathIdentity(item.path) === selectedPath;
            row.className = `pc-lora-row${selected ? " pc-lora-selected" : ""}`;
            const select = document.createElement("button");
            select.type = "button";
            select.className = "pc-lora-select";
            select.setAttribute("aria-pressed", String(selected));
            const path = document.createElement("span");
            path.className = "pc-lora-path";
            path.textContent = item.path;
            const title = document.createElement("strong");
            title.className = "pc-lora-title";
            title.textContent = display.title;
            select.append(title, path);
            if (selected) {
                const marker = document.createElement("span");
                marker.className = "pc-lora-selected-marker";
                marker.textContent = "選択中";
                select.append(marker);
            }
            const source = document.createElement("button");
            source.type = "button";
            source.className = "pc-lora-source";
            source.setAttribute("aria-label", `${item.path} の詳細確認`);
            updateSource(source, display.status);
            source.onclick = () => {
                if (cachedSceneLora(item)?.status === "found") { openSceneLoraDetails(node, item, source); return; }
                updateSource(source, "unknown"); badge.textContent = "確認中…"; badge.removeAttribute("title"); pending.push(row.sceneLoraJob); void work();
            };
            const metadata = document.createElement("div"); metadata.className = "pc-lora-metadata";
            const badge = document.createElement("span"); badge.className = "pc-lora-base-model"; badge.textContent = display.baseModel;
            metadata.append(source, badge); row.append(select, metadata);
            const cached = cachedSceneLora(item);
            if (!cached || cached.status === "found" && !Object.hasOwn(cached, "baseModel")) {
                row.sceneLoraJob = { item, row, title, source, badge, revision };
                observer.observe(row);
            }
            row.onclick = async (event) => {
                if (source.contains(event.target)) return;
                closeSceneLoraDetails(node);
                if (findWidget(node, "lora_name")?.value !== item.path) {
                    withSceneUserChange(node, () => {
                        setWidgetValue(node, "lora_name", item.path);
                        node.graph.change?.();
                    });
                }
                closeSceneLoraPicker(node);
                try { await resolveSceneLora(item); } catch (_error) {}
            };
            list.append(row);
        }
    };
    node.sceneLoraPickerRender = render;
    search.oninput = render; model.onchange = render;
    try {
        await waitForModalPaint();
        if (node.sceneLoraPickerCleanup !== cleanup) return;
        await loadSceneLoraCatalog();
        if (node.sceneLoraPickerCleanup === cleanup) render();
    } catch (error) {
        if (node.sceneLoraPickerCleanup === cleanup) list.textContent = error.message;
    }
}

function closeSceneLoraDetails(node) {
    node.sceneLoraDetailsCleanup?.();
    node.sceneLoraDetailsCleanup = null;
}

async function openSceneLoraDetails(node, previewItem = null, returnFocus = document.activeElement) {
    closeSceneLoraDetails(node);
    const descriptionRequest = new AbortController();
    injectStyle();
    const pickerOverlay = node.sceneLoraPickerOverlay;
    if (pickerOverlay) pickerOverlay.inert = true;
    const cleanup = () => modal.dismiss();
    const modal = openModal("LoRA 詳細確認", () => {
        descriptionRequest.abort();
        if (node.sceneLoraDetailsCleanup === cleanup) node.sceneLoraDetailsCleanup = null;
        if (pickerOverlay) pickerOverlay.inert = false;
    }, returnFocus);
    const { overlay, dialog } = modal;
    const content = document.createElement("div");
    content.className = "pc-lora-content";
    content.textContent = "情報を取得しています…";
    content.setAttribute("role", "status");
    dialog.append(content);
    node.sceneLoraDetailsCleanup = cleanup;
    const selectedName = String(findWidget(node, "lora_name")?.value || "").trim();
    const selectedAtOpen = sceneLoraPathIdentity(selectedName);
    let item = previewItem || sceneLoraCatalogItem(selectedName);
    const localActions = document.createElement("div"), localStatus = document.createElement("p");
    localActions.className = "pc-civitai-detail-actions"; localStatus.setAttribute("role", "status"); dialog.insertBefore(localActions, content); dialog.insertBefore(localStatus, content);
    const graph = node.graph;
    const ownsLocal = () => node.sceneLoraDetailsCleanup === cleanup && app.graph === graph && node.graph === graph && graph?.getNodeById(node.id) === node;
    const deletedLocal = (result, isCurrent = ownsLocal) => {
        if (!applySceneLoraDeletion(node, result, () => isCurrent() && ownsLocal())) return;
        descriptionRequest.abort();
        localActions.replaceChildren(); content.replaceChildren(); localStatus.textContent = "ローカルのLoRAを削除しました。選択中のファイル名は変更していません。";
    };
    let resultIdentity;
    const canInject = () => sceneLoraPathIdentity(item.path) === selectedAtOpen
        && sceneLoraPathIdentity(findWidget(node, "lora_name")?.value) === selectedAtOpen
        && (!resultIdentity || sceneLoraFileIdentities.get(sceneLoraPathIdentity(item.path)) === resultIdentity);
    const makeInjectButton = (text, title) => {
        const inject = document.createElement("button");
        inject.className = "pc-button";
        inject.type = "button";
        inject.textContent = "注入";
        inject.disabled = !canInject();
        inject.title = inject.disabled ? "このLoRAを選択してから注入してください。" : title;
        inject.onclick = () => {
            if (!canInject()) {
                closeSceneLoraDetails(node);
                return;
            }
            injectSceneLoraWord(node, text);
        };
        return inject;
    };
    try {
        await waitForModalPaint();
        if (node.sceneLoraDetailsCleanup !== cleanup) return;
        if (!item.path) throw new Error("LoRAを選択してください。");
        if (!item.file_revision) {
            const catalog = await loadSceneLoraCatalog();
            if (!ownsLocal()) return;
            item = catalog.find(entry => sceneLoraPathIdentity(entry.path) === sceneLoraPathIdentity(item.path)) || item;
        }
        if (item.file_revision) {
            const remove = document.createElement("button"); remove.type = "button"; remove.className = "pc-button pc-civitai-delete"; remove.textContent = "削除";
            remove.onclick = () => openCivitaiDelete({ api, item, owner: modal, isCurrent: ownsLocal, onDeleted: deletedLocal }); localActions.append(remove);
        }
        const result = await resolveSceneLora(item);
        if (node.sceneLoraDetailsCleanup !== cleanup || descriptionRequest.signal.aborted) return;
        if (!currentSceneLoraResult(item, result)) throw new Error("LoRAファイルが更新されました。再表示してください。");
        resultIdentity = sceneLoraFileIdentities.get(sceneLoraPathIdentity(item.path));
        if (!previewItem && !canInject()) {
            closeSceneLoraDetails(node);
            return;
        }
        content.replaceChildren();
        const filename = document.createElement("div");
        filename.textContent = item.path;
        content.append(filename);
        if (result.title) {
            const modelName = document.createElement("strong");
            modelName.textContent = `${result.title}${result.versionName ? ` / ${result.versionName}` : ""}`;
            content.append(modelName);
        }
        if (Number.isSafeInteger(Number(result.modelId)) && Number(result.modelId) > 0
            && Number.isSafeInteger(Number(result.versionId)) && Number(result.versionId) > 0) {
            const link = document.createElement("button");
            link.type = "button";
            link.className = "pc-button pc-lora-civitai-link";
            link.textContent = "Civitai で確認";
            link.onclick = () => {
                const graph = node.graph, selected = findWidget(node, "lora_name")?.value;
                openCivitaiDetail({ api, modelID: Number(result.modelId), versionID: Number(result.versionId), localItem: item, onDeleted: deletedLocal, isCurrent: ownsLocal,
                    onAuthor: (author, host) => { closeSceneLoraDetails(node); closeSceneLoraPicker(node); openSceneCivitaiSearch(node, { search_type: "Users", query: author, host }); },
                    onSelect: async () => {
                        const current = () => app.graph === graph && node.graph === graph && graph?.getNodeById(node.id) === node
                            && findWidget(node, "lora_name")?.value === selected && currentSceneLoraResult(item, result);
                        if (!current()) throw new Error("選択対象またはLoRAファイルが変わりました。詳細を開き直してください。");
                        const catalog = await loadSceneLoraCatalog();
                        if (!current()) throw new Error("選択対象またはLoRAファイルが変わりました。詳細を開き直してください。");
                        const local = catalog.find(entry => sceneLoraPathIdentity(entry.path) === sceneLoraPathIdentity(item.path));
                        if (!item.file_revision || local?.file_revision !== item.file_revision) throw new Error("LoRAファイルが更新されました。詳細を開き直してください。");
                        const widget = findWidget(node, "lora_name");
                        if (widget?.options) widget.options.values = catalog.map(entry => entry.path);
                        const nativeName = local.path;
                        beginSceneGraphChange(graph); try { widget.value = nativeName; } finally { endSceneGraphChange(graph); }
                        syncSceneLoraSelectLabel(node); clearSceneComputedCaches(node); refreshDownstreamSceneNodes(node);
                    } });
            };
            content.append(link);
        } else {
            const message = document.createElement("div");
            message.textContent = "Civitaiの名前は未取得です。";
            content.append(message);
        }
        const label = document.createElement("strong");
        label.textContent = "TRIGGER WORDS";
        content.append(label);
        const words = [...result.trainedWords, ...result.localWords];
        const unique = [...new Map(words.map((word) => String(word || "").trim()).filter(Boolean)
            .map((word) => [sceneLoraWordIdentity(word), word])).values()];
        if (!unique.length) {
            const empty = document.createElement("div");
            empty.textContent = "登録された Trigger Word はありません。";
            content.append(empty);
        }
        for (const word of unique) {
            const row = document.createElement("div");
            row.className = "pc-lora-word";
            const text = document.createElement("span");
            text.textContent = word;
            const inject = makeInjectButton(word, "選択中のLoRAのTrigger Wordを注入");
            row.append(text, inject);
            content.append(row);
        }
        if (result.status === "found") {
            const descriptions = document.createElement("section");
            descriptions.className = "pc-lora-descriptions";
            descriptions.setAttribute("role", "status");
            descriptions.textContent = "Civitaiの説明を取得しています…";
            content.append(descriptions);
            const ownsDescription = () => node.sceneLoraDetailsCleanup === cleanup && overlay.isConnected
                && !descriptionRequest.signal.aborted && currentSceneLoraResult(item, result)
                && sceneLoraFileIdentities.get(sceneLoraPathIdentity(item.path)) === resultIdentity;
            try {
                const response = await api.fetchApi(`/scene_prompt/civitai/descriptions?model_id=${result.modelId}&version_id=${result.versionId}`,
                    { signal: descriptionRequest.signal });
                const data = await readApiJson(response, "Civitaiの説明を取得できませんでした");
                if (!response.ok) throw new Error(data.error || "Civitaiの説明を取得できませんでした。");
                if (!ownsDescription()) return;
                descriptions.replaceChildren();
                for (const [heading, html] of [["CIVITAI DESCRIPTION", data.description], ["VERSION DESCRIPTION", data.version_description]]) {
                    const body = renderCivitaiDescription(html);
                    if (!body.textContent.trim()) continue;
                    for (const pre of body.querySelectorAll("pre")) {
                        const text = pre.textContent;
                        if (!text.trim()) continue;
                        const row = document.createElement("div");
                        row.className = "pc-lora-code-row";
                        pre.replaceWith(row);
                        row.append(pre, makeInjectButton(text, "選択中のLoRAの説明のコードを注入"));
                    }
                    const label = document.createElement("strong");
                    label.textContent = heading;
                    descriptions.append(label, body);
                }
                if (!descriptions.childElementCount) descriptions.textContent = "Civitaiに説明は登録されていません。";
            } catch (error) {
                if (ownsDescription() && error.name !== "AbortError") descriptions.textContent = `Civitaiの説明を取得できませんでした。 ${error.message}`;
            }
        }
    } catch (error) {
        if (descriptionRequest.signal.aborted) return;
        if (node.sceneLoraDetailsCleanup === cleanup) {
            if (!previewItem && !canInject()) closeSceneLoraDetails(node);
            else content.textContent = error.message;
        }
    }
}

function ensureSceneLoraControls(node) {
    node.sceneDefaultStateWidgetName = "positive_json";
    setActiveStateWidget(node, "positive_json");
    addSceneButton(node, "lora_select", "LoRAを選択", () => openSceneLoraPicker(node));
    const button = addSceneButton(node, "lora_details", "詳細確認", () => openSceneLoraDetails(node));
    ensurePromptSelectionControls(node);
    applyWidgetLabel(findWidget(node, "positive"), "positiveテキスト");
    applyWidgetLabel(findWidget(node, "negative"), "negativeテキスト");
    const order = ["model_mode", "lora_select", "strength_model", "strength_clip", "lora_details", "positive", "positive_open", "positive_selected_list", "negative", "negative_open", "negative_selected_list"];
    const rank = (widget) => order.indexOf(widget.sceneRole || widget.name);
    const previous = new Map(node.widgets.map((widget, index) => [widget, node.widgets_values?.[index] ?? widget.value]));
    node.widgets.sort((a, b) => (rank(a) >= 0 ? rank(a) : order.length) - (rank(b) >= 0 ? rank(b) : order.length));
    if (Array.isArray(node.widgets_values)) node.widgets_values = node.widgets.map((widget) => previous.get(widget));
    button.serialize = false;
    installSceneLoraNameSync(node);
    syncSceneLoraSelectLabel(node);
    node.setDirtyCanvas?.(true, true);
}

function isSceneExpandNode(node) {
    return nodeClassNames(node).some((name) => isSceneExpandNodeName(name));
}

function isScenePromptQueueNode(node) {
    return nodeClassNames(node).some((name) => SCENE_PROMPT_QUEUE_NODE_NAMES.has(name));
}

function isScenePromptRandomRouteOutputNode(node) {
    return nodeClassNames(node).some((name) => SCENE_PROMPT_RANDOM_ROUTE_OUTPUT_NODE_NAMES.has(name));
}

function isScenePromptJoinNode(node) {
    return isScenePromptQueueNode(node) || isScenePromptRandomRouteOutputNode(node);
}

function isScenePromptRandomRouteNode(node) {
    return nodeClassNames(node).some((name) => SCENE_PROMPT_RANDOM_ROUTE_NODE_NAMES.has(name));
}

function isSceneEmptyLatentNode(node) {
    return nodeClassNames(node).some((name) => SCENE_EMPTY_LATENT_NODE_NAMES.has(name));
}

function isScenePromptCounterNode(node) {
    return nodeClassNames(node).some((name) => SCENE_PROMPT_COUNTER_NODE_NAMES.has(name));
}

function isScenePromptDeleteNode(node) {
    return nodeClassNames(node).some((name) => SCENE_PROMPT_DELETE_NODE_NAMES.has(name));
}

function isScenePromptReverseNode(node) {
    return nodeClassNames(node).some((name) => SCENE_PROMPT_REVERSE_NODE_NAMES.has(name));
}

function isSceneApplyModelNode(node) {
    return nodeClassNames(node).some((name) => SCENE_APPLY_MODEL_NODE_NAMES.has(name));
}

function isSceneApplyLoraNode(node) {
    return nodeClassNames(node).some((name) => SCENE_APPLY_LORA_NODE_NAMES.has(name));
}

function isScenePresetInputNode(node) {
    return nodeClassNames(node).some((name) => SCENE_PRESET_INPUT_NODE_NAMES.has(name));
}

function isScenePresetOutputNode(node) {
    return nodeClassNames(node).some((name) => SCENE_PRESET_OUTPUT_NODE_NAMES.has(name));
}

function isScenePresetReferenceNode(node) {
    return nodeClassNames(node).some((name) => SCENE_PRESET_REFERENCE_NODE_NAMES.has(name));
}

function isScenePromptCallbackNode(node) {
    return nodeClassNames(node).some((name) => SCENE_PROMPT_CALLBACK_NODE_NAMES.has(name));
}

function isScenePromptCallbackProducerNode(node) {
    return nodeClassNames(node).some((name) => (
        SCENE_PROMPT_CALLBACK_DISCORD_NODE_NAMES.has(name)
        || SCENE_PROMPT_CALLBACK_REQUEST_NODE_NAMES.has(name)
        || SCENE_PROMPT_CALLBACK_DESKTOP_NODE_NAMES.has(name)
    ));
}

function isScenePromptSourceNode(node) {
    return isSceneLLMNode(node) || isScenePromptNode(node)
        || isPromptMatrixNode(node)
        || isScenePathNode(node)
        || isScenePromptMergeNode(node)
        || isScenePromptCounterNode(node)
        || isScenePromptGateNode(node)
        || nodeClassName(node) === "ScenePromptSetter"
        || nodeClassName(node) === "ScenePromptGetter"
        || nodeClassName(node) === "SceneExpandedMatrix"
        || isScenePromptReverseNode(node)
        || isScenePromptDeleteNode(node)
        || isScenePromptQueueNode(node)
        || isScenePromptRandomRouteOutputNode(node)
        || isScenePromptRandomRouteNode(node)
        || isSceneEmptyLatentNode(node)
        || isSceneApplyModelNode(node)
        || isSceneApplyLoraNode(node)
        || isScenePresetReferenceNode(node)
        || isScenePresetInputNode(node)
        || isSceneSwitch(node)
        || isScenePromptCallbackNode(node);
}

function liteGraphNodeMode(name, defaultValue) {
    const value = globalThis.LiteGraph?.[name] ?? globalThis.LiteGraph?.NodeMode?.[name];
    const number = Number(value);
    return Number.isFinite(number) ? number : defaultValue;
}

function sceneNodeMode(node) {
    const number = Number(node?.mode ?? 0);
    return Number.isFinite(number) ? number : 0;
}

function isSceneNodeBypassed(node) {
    return sceneNodeMode(node) === liteGraphNodeMode("BYPASS", 4);
}

function isSceneNodeMuted(node) {
    return sceneNodeMode(node) === liteGraphNodeMode("NEVER", 2);
}

function linkedInput(node, inputName) {
    return (node.inputs || []).find((candidate) => candidate?.name === inputName) || null;
}

function graphLink(graph, linkId) {
    return linkId != null ? graph?.links?.[linkId] || null : null;
}

function firstLinkedInput(node) {
    return (node?.inputs || []).find((input) => input?.link != null) || null;
}

function linkKey(link) {
    return [
        link?.id ?? "",
        link?.origin_id ?? "",
        link?.origin_slot ?? "",
        link?.target_id ?? "",
        link?.target_slot ?? "",
    ].map((part) => String(part ?? "")).join(":");
}

function resolveLinkedSourceFromLink(graph, link, seen = new Set()) {
    if (!link) {
        return { source: null, slot: 0, keyParts: [] };
    }
    const key = linkKey(link);
    if (seen.has(key)) {
        return { source: null, slot: 0, keyParts: [key] };
    }
    seen.add(key);
    const source = graph?.getNodeById?.(link.origin_id) || null;
    const keyParts = [key, `node:${source?.id ?? ""}:${nodeClassName(source)}`];
    if (source && isRerouteNode(source)) {
        const upstreamInput = firstLinkedInput(source);
        const upstream = resolveLinkedSourceFromLink(graph, graphLink(graph, upstreamInput?.link), seen);
        return {
            source: upstream.source,
            slot: upstream.slot,
            keyParts: [...keyParts, ...upstream.keyParts],
        };
    }
    return { source, slot: Number(link.origin_slot) || 0, keyParts };
}

function resolveLinkedSourceFromInput(graph, input) {
    const link = input?.link != null ? graph?.links?.[input.link] : null;
    return resolveLinkedSourceFromLink(graph, link);
}

function linkedSourceNode(node, inputName) {
    const input = linkedInput(node, inputName);
    const graph = node.graph || app.graph;
    return resolveLinkedSourceFromInput(graph, input).source;
}

function linkedInputKey(node, inputName) {
    const input = linkedInput(node, inputName);
    const graph = node.graph || app.graph;
    const resolved = resolveLinkedSourceFromInput(graph, input);
    if (!resolved.keyParts.length) {
        return input?.link == null ? "" : String(input.link);
    }
    return resolved.keyParts.join("|");
}

function emptyMatrixRow() {
    return {
        labels: [],
        positive_parts: [],
        negative_parts: [],
        path_parts: [],
        display_labels: [],
        display_label_groups: [],
        set_refs: [],
    };
}

function matrixRowBaseKey(row) {
    return JSON.stringify({
        labels: (row?.labels || []).map((item) => String(item).trim()).filter(Boolean),
        path_parts: (row?.path_parts || []).map((item) => String(item).trim()).filter(Boolean),
    });
}

function matrixRowSetRefs(row) {
    return (row?.set_refs || [])
        .filter((ref) => ref && typeof ref === "object")
        .map((ref) => ({
            category: String(ref.category || "").trim(),
            name: String(ref.name || "").trim(),
            path_label: String(ref.path_label || ref.name || "").trim(),
            node_id: ref.node_id == null ? "" : String(ref.node_id).trim(),
        }))
        .filter((ref) => ref.category || ref.name || ref.path_label || ref.node_id);
}

function matrixRowKey(row) {
    const refs = matrixRowSetRefs(row);
    if (!refs.length) {
        return matrixRowBaseKey(row);
    }
    return JSON.stringify({
        labels: (row?.labels || []).map((item) => String(item).trim()).filter(Boolean),
        path_parts: (row?.path_parts || []).map((item) => String(item).trim()).filter(Boolean),
        set_refs: refs,
    });
}

function matrixRowLabel(row) {
    const labels = (row?.labels || []).map((item) => String(item).trim()).filter(Boolean);
    const pathParts = (row?.path_parts || []).map((item) => String(item).trim()).filter(Boolean);
    return labels.join(" / ") || pathParts.join(" / ") || "Scene";
}

function scenePathLabelParts(items) {
    const parts = [];
    for (const item of items || []) {
        for (const part of String(item || "").split(/[\/\\／＞>]+/u)) {
            const cleanPart = part.trim();
            if (cleanPart) {
                parts.push(cleanPart);
            }
        }
    }
    return parts;
}

function sceneQueueEntryParts(entry) {
    const sourceParts = Array.isArray(entry?.display_parts)
        ? entry.display_parts
        : (Array.isArray(entry?.parts) ? entry.parts : []);
    const parts = scenePathLabelParts(sourceParts);
    if (parts.length) {
        return parts;
    }
    return sceneQueueRowSignatureParts(entry?.row);
}

function sceneQueueRowSignatureParts(row) {
    const labels = scenePathLabelParts(row?.labels);
    if (labels.length) {
        return labels;
    }
    const pathParts = scenePathLabelParts(row?.path_parts);
    if (pathParts.length) {
        return pathParts;
    }
    return ["Scene"];
}

function matrixRowDisplayLabels(row) {
    return (row?.display_labels || [])
        .map((item) => String(item).trim())
        .filter(Boolean);
}

function matrixRowDisplayLabelGroups(row) {
    return (row?.display_label_groups || [])
        .map((group) => (Array.isArray(group) ? group : [group])
            .map((item) => String(item).trim())
            .filter(Boolean));
}

function matrixLineDisplayLabels(matrixLine) {
    return matrixRowDisplayLabels(matrixLine);
}

function matrixLineRef(matrixLine) {
    const label = matrixLineLabel(matrixLine);
    return {
        category: String(matrixLine?.category || "").trim(),
        name: label,
        path_label: label,
        node_id: matrixLine?.node_id == null ? "" : String(matrixLine.node_id),
    };
}

function appendScenePathPart(pathParts, label, pathMode) {
    const mode = normalizePathMode(pathMode);
    const cleanLabel = String(label || "").trim();
    if (!cleanLabel) {
        return [...pathParts];
    }
    const nextParts = [...pathParts];
    if (mode === PATH_MODE_APPEND && nextParts.length) {
        nextParts[nextParts.length - 1] = `${nextParts[nextParts.length - 1]}_${cleanLabel}`;
    } else {
        nextParts.push(cleanLabel);
    }
    return nextParts;
}

function selectionStateObjectFromValue(value) {
    return parseSelectionState(value);
}

function serializedSelectionStateObject(value) {
    return serializeSelectionState(value);
}

function normalizeMatrixLine(value) {
    return parseMatrixLine(value);
}

function matrixLineLabel(matrixLine) {
    return String(matrixLine?.name || "Matrix 行").trim();
}

function matrixLineOutputLabel(matrixLine) {
    const labels = matrixLineDisplayLabels(matrixLine);
    return labels.join(" / ") || matrixLineLabel(matrixLine);
}

function matrixRowDisplayText(row) {
    const labels = matrixRowDisplayLabels(row);
    return labels.join(" / ") || matrixRowLabel(row);
}

function currentMatrixJsonValue(node, widget) {
    const values = [widget?.value, node?.properties?.scene_matrix_json, serializedMatrixJsonValue(node)];
    let lastError = null;
    let firstValid = null;
    for (const value of values) {
        if (value == null || !String(value).trim()) continue;
        try {
            const state = parseMatrixState(value);
            if (!firstValid) firstValid = state;
            if (state.sets.length) return serializeMatrixState(state);
        } catch (error) {
            lastError = error;
        }
    }
    if (firstValid) return serializeMatrixState(firstValid);
    if (lastError) throw lastError;
    return serializeMatrixState(createMatrixState());
}

function cachedMatrixState(node, widget) {
    const cache = node.sceneMatrixStateCache;
    return widget && cache?.widget === widget
        && cache.widgetValue === widget.value
        && cache.propertyValue === node.properties?.scene_matrix_json
        && cache.serializedValue === serializedMatrixJsonValue(node)
        ? cache.state : null;
}

function normalizeMatrixWidgetValues(node, widget) {
    if (!node || !widget) {
        return;
    }
    if (cachedMatrixState(node, widget)) return;
    node.sceneMatrixStateCache = null;
    node.sceneMatrixPresetDependencies = null;
    node.widgets_values = Array.isArray(node.widgets_values) ? node.widgets_values : [];
    node.properties = node.properties || {};

    const matrixValue = currentMatrixJsonValue(node, widget);
    const matrixIndex = Array.isArray(node.widgets) ? node.widgets.indexOf(widget) : -1;
    if (widget.value !== matrixValue) {
        widget.value = matrixValue;
    }
    if (matrixIndex >= 0 && node.widgets_values[matrixIndex] !== matrixValue) {
        node.widgets_values[matrixIndex] = matrixValue;
    }
    if (node.properties.scene_matrix_json !== matrixValue) {
        node.properties.scene_matrix_json = matrixValue;
    }
    node.sceneMatrixStateCache = { widget, widgetValue: widget.value,
        propertyValue: node.properties.scene_matrix_json, serializedValue: serializedMatrixJsonValue(node),
        state: parseMatrixStateValue(matrixValue) };
}

function ensureMatrixJsonWidget(node) {
    let widget = findWidget(node, "matrix_json");
    if (widget) {
        widget.serialize = true;
        widget.options = widget.options || {};
        widget.options.serialize = true;
        widget.options.hidden = true;
        widget.computeSize = () => [0, 0];
        widget.draw = () => {};
        normalizeMatrixWidgetValues(node, widget);
        hideWidget(widget);
        return widget;
    }

    const initialValue = serializeMatrixState(parseMatrixState(serializedMatrixJsonValue(node)));

    if (typeof node.addWidget === "function") {
        widget = node.addWidget("text", "matrix_json", initialValue, null, { serialize: true });
    } else {
        widget = {
            type: "text",
            name: "matrix_json",
            value: initialValue,
            serialize: true,
            options: { serialize: true },
        };
        node.widgets = node.widgets || [];
        node.widgets.push(widget);
    }
    widget.serialize = true;
    widget.options = widget.options || {};
    widget.options.serialize = true;
    normalizeMatrixWidgetValues(node, widget);
    hideWidget(widget);
    return widget;
}

function serializedMatrixJsonValue(node) {
    if (!Array.isArray(node?.widgets_values) || !Array.isArray(node?.widgets)) {
        return "";
    }
    const index = node.widgets.findIndex((widget) => widget?.name === "matrix_json");
    return index >= 0 ? node.widgets_values[index] || "" : "";
}

function parseMatrixStateValue(value) {
    return parseMatrixState(value);
}

function normalizeMatrixState(state) {
    return parseMatrixState(state);
}

function readMatrixState(node) {
    const state = cachedMatrixState(node, findWidget(node, "matrix_json"));
    if (state) return state;
    ensureMatrixJsonWidget(node);
    return node.sceneMatrixStateCache.state;
}

function writeMatrixState(node, state, options = {}) {
    node.properties = node.properties || {};
    const widget = ensureMatrixJsonWidget(node);
    const nextState = normalizeMatrixState(state);
    const nextValue = serializeMatrixState(nextState);
    if (widget) {
        widget.value = nextValue;
        node.widgets_values = Array.isArray(node.widgets_values) ? node.widgets_values : [];
        const widgetIndex = Array.isArray(node.widgets) ? node.widgets.indexOf(widget) : -1;
        if (widgetIndex >= 0) {
            node.widgets_values[widgetIndex] = nextValue;
        }
        notifyWidgetChanged(node, widget, nextValue);
    }
    node.properties.scene_matrix_json = nextValue;
    clearSceneComputedCaches(node);
    if (options.refresh !== false) {
        refreshNode(node, { fitHeight: !!options.fitHeight });
    }
    refreshDownstreamSceneNodes(node);
    node.graph?.change?.();
}

function installScenePromptWidgetSyncHandlers(node) {
    for (const widgetName of ["model_mode", "filename_enabled", "positive_base", "negative_base", "category_order"]) {
        const widget = findWidget(node, widgetName);
        if (!widget || widget.scenePromptSyncWrapped) {
            continue;
        }
        const originalCallback = widget.callback;
        widget.callback = function () {
            const result = originalCallback?.apply(this, arguments);
            // Prompt content does not change row counts, labels, or Queue boundaries.
            scheduleSceneNodeRefresh(node, { fitHeight: false }, 80);
            return result;
        };
        widget.scenePromptSyncWrapped = true;
    }
}

function installScenePathWidgetSyncHandlers(node) {
    for (const name of ["path_mode", "folder_name_mode"]) {
        const widget = findWidget(node, name);
        if (!widget || widget.scenePathSyncWrapped) continue;
        const originalCallback = widget.callback;
        widget.callback = function () {
            const result = originalCallback?.apply(this, arguments);
            clearSceneComputedCaches(node);
            refreshDownstreamSceneNodes(node);
            return result;
        };
        widget.scenePathSyncWrapped = true;
    }
}

function scenePromptReverseScope(node) {
    const value = String(findWidget(node, "reverse_scope")?.value || "").trim();
    return value === "直前のノード" ? "直前のノード" : "全てのノード";
}

function installScenePromptReverseWidgetSyncHandlers(node) {
    const widget = findWidget(node, "reverse_scope");
    if (!widget || widget.scenePromptReverseSyncWrapped) {
        return;
    }
    const originalCallback = widget.callback;
    widget.callback = function () {
        const result = originalCallback?.apply(this, arguments);
        clearSceneComputedCaches(node);
        refreshDownstreamSceneNodes(node);
        return result;
    };
    widget.scenePromptReverseSyncWrapped = true;
}

function installScenePromptDeleteWidgetSyncHandlers(node) {
    for (const name of ["positive", "negative"]) {
        const widget = findWidget(node, name);
        if (!widget || widget.scenePromptDeleteSyncWrapped) continue;
        const originalCallback = widget.callback;
        widget.callback = function () {
            const result = originalCallback?.apply(this, arguments);
            clearSceneComputedCaches(node);
            refreshDownstreamSceneNodes(node);
            return result;
        };
        widget.scenePromptDeleteSyncWrapped = true;
    }
}

function installScenePromptCounterWidgetSyncHandlers(node) {
    for (const name of ["count", "enable_downstream_count"]) {
        const widget = findWidget(node, name);
        if (!widget || widget.scenePromptCounterSyncWrapped) continue;
        const originalCallback = widget.callback;
        widget.callback = function () {
            const result = originalCallback?.apply(this, arguments);
            clearSceneComputedCaches(node);
            refreshDownstreamSceneNodes(node);
            return result;
        };
        widget.scenePromptCounterSyncWrapped = true;
    }
}

function installSceneEmptyLatentWidgetSyncHandlers(node) {
    for (const widgetName of ["width", "height", "batch_size"]) {
        const widget = findWidget(node, widgetName);
        if (!widget || widget.sceneEmptyLatentSyncWrapped) {
            continue;
        }
        const originalCallback = widget.callback;
        widget.callback = function () {
            const result = originalCallback?.apply(this, arguments);
            clearSceneComputedCaches(node);
            refreshDownstreamSceneNodes(node);
            return result;
        };
        widget.sceneEmptyLatentSyncWrapped = true;
    }
}

function matrixLinesForNode(node) {
    const state = readMatrixState(node);
    const sets = [];
    const seen = new Set();
    const pushMatrixLine = (matrixLine) => {
        if (!matrixLine) {
            return;
        }
        const key = matrixLine.row_id || matrixLine.node_id || `${matrixLine.category}::${matrixLine.name}`;
        if (!seen.has(key)) {
            seen.add(key);
            sets.push(matrixLine);
        }
    };

    for (const rawSet of state.sets || []) {
        if (rawSet.enabled === false) {
            continue;
        }
        pushMatrixLine({
            ...rawSet,
            positive_parts: [...rawSet.positive_parts],
            negative_parts: [...rawSet.negative_parts],
            display_labels: [...rawSet.display_labels],
            display_label_groups: rawSet.display_label_groups.map((group) => [...group]),
        });
    }

    return sets;
}

function matrixConfiguredLineCount(node) {
    return readMatrixState(node).sets.length;
}

function matrixDisplayCacheKey(node, width = null) {
    const inputSource = scenePromptInputSource(node);
    const key = {
        width: Math.ceil(width || node?.size?.[0] || MATRIX_NODE_DEFAULT_WIDTH),
        mode: sceneNodeMode(node),
        input: linkedInputKey(node, "scene_prompt"),
        input_source: inputSource,
        input_id: inputSource?.id ?? null,
        input_mode: sceneNodeMode(inputSource),
        input_revision: sceneNodeRevision(inputSource),
        matrix_json: String(ensureMatrixJsonWidget(node)?.value || MATRIX_DEFAULT_JSON),
        revision: sceneNodeRevision(node),
    };
    const cached = node.sceneMatrixDisplayCache?.cacheKey;
    return cached && Object.keys(key).every((name) => cached[name] === key[name]) ? cached : key;
}

function compactMatrixLabels(labels, limit = MATRIX_SECTION_VISIBLE_ROWS) {
    const cleanLabels = (labels || [])
        .map((label) => String(label || "").trim())
        .filter(Boolean);
    if (cleanLabels.length <= limit) {
        return cleanLabels.map((label) => ({ label }));
    }
    return [
        ...cleanLabels.slice(0, limit).map((label) => ({ label })),
        { label: `ほか ${cleanLabels.length - limit} 行`, muted: true },
    ];
}

function matrixInputItems(node) {
    const upstream = scenePromptInputSource(node);
    if (!upstream) {
        return [];
    }
    const previewEntries = scenePromptPreviewEntries(upstream, MATRIX_SECTION_VISIBLE_ROWS);
    const labels = previewEntries
        .map((entry) => sceneQueueEntryParts(entry).join(" / "))
        .filter(Boolean);
    const items = labels.map((label) => ({ label }));
    const overflow = Math.max(0, scenePromptStats(upstream).rows - previewEntries.length);
    if (overflow > 0) {
        items.push({ label: `ほか ${overflow} 行`, muted: true });
    }
    return items;
}

function matrixOutputItems(node) {
    const lines = matrixLinesForNode(node).filter(line => matrixLineLabel(line));
    return compactMatrixLabels(lines.map(line => matrixLineLabel(line))).map((item, index) =>
        item.muted ? item : { ...item, filenameEnabled: lines[index].filename_enabled === true,
            ...(lines[index].row_kind === "preset" ? { color: "#c4a7e7" } : {}) });
}

function matrixSectionHeight(section) {
    const titleHeight = section?.title ? 22 : 0;
    if (!section?.items?.length) {
        return titleHeight + (section?.empty ? 18 : 0) + 6;
    }
    return titleHeight + section.items.length * 18 + 6;
}

function computeMatrixDisplayCache(node, width = null, cacheKey = null) {
    const drawWidth = width || node?.size?.[0] || MATRIX_NODE_DEFAULT_WIDTH;
    const finalKey = cacheKey || matrixDisplayCacheKey(node, drawWidth);
    if (node.sceneMatrixDisplayCache?.cacheKey === finalKey) {
        return node.sceneMatrixDisplayCache;
    }

    const sections = [
        {
            title: "入力 matrix",
            color: "#d8b846",
            empty: "入力matrixなし",
            items: matrixInputItems(node),
        },
        {
            title: "出力 matrix",
            color: "#6da0c2",
            empty: "",
            items: matrixOutputItems(node),
        },
    ];
    const naturalHeight = Math.max(56, 8 + sections.reduce((total, section) => total + matrixSectionHeight(section), 0));
    const cache = {
        cacheKey: finalKey,
        width: drawWidth,
        sections,
        naturalHeight,
    };
    node.sceneMatrixDisplayCache = cache;
    node.sceneMatrixRenderCache = null;
    return cache;
}

function matrixDisplayCache(node, width = null) {
    const drawWidth = width || node?.size?.[0] || MATRIX_NODE_DEFAULT_WIDTH;
    const cached = node.sceneMatrixDisplayCache;
    const cacheKey = matrixDisplayCacheKey(node, drawWidth);
    if (cached && Math.ceil(cached.width || 0) === Math.ceil(drawWidth) && cached.cacheKey === cacheKey) {
        return cached;
    }
    return computeMatrixDisplayCache(node, drawWidth, cacheKey);
}

function drawMatrixSection(ctx, section, width, cursorY) {
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    if (section.title) {
        ctx.font = "bold 12px sans-serif";
        ctx.fillStyle = section.color;
        ctx.fillText(section.title, 10, cursorY + 10);
        cursorY += 22;
    }

    if (!section.items.length) {
        if (section.empty) {
            ctx.font = "11px sans-serif";
            ctx.fillStyle = "#aab3c4";
            ctx.fillText(section.empty, 10, cursorY + 10);
            cursorY += 18;
        }
        return cursorY + 6;
    }

    const itemWidth = Math.max(60, width - 20);
    ctx.font = "11px sans-serif";
    for (const item of section.items) {
        ctx.fillStyle = item.muted ? "#b7bdc8" : "#30343b";
        ctx.strokeStyle = item.muted ? "#59616e" : item.color || section.color;
        ctx.beginPath();
        roundedRect(ctx, 10, cursorY + 1, itemWidth, 15, 4);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = item.muted ? "#b7bdc8" : "#e7edf7";
        const badge = item.filenameEnabled ? fitCanvasText(ctx, "ファイル名ON", itemWidth - 12) : "";
        const badgeWidth = badge ? ctx.measureText(badge).width : 0;
        const labelWidth = itemWidth - 12 - (badge ? badgeWidth + 6 : 0);
        const label = labelWidth >= ctx.measureText("...").width ? fitCanvasText(ctx, item.label, labelWidth) : "";
        ctx.fillText(label, 16, cursorY + 9);
        if (badge) ctx.fillText(badge, 10 + itemWidth - 6 - badgeWidth, cursorY + 9);
        cursorY += 18;
    }
    return cursorY + 6;
}

function drawMatrixList(ctx, node, width, y, height) {
    const drawWidth = sceneWidgetDrawWidth(node, width, MATRIX_NODE_DEFAULT_WIDTH);
    if (!sceneShouldDrawDetails()) {
        drawSceneCompactWidget(ctx, node, drawWidth, y, height, "matrix");
        return;
    }

    const cache = matrixDisplayCache(node, drawWidth);
    const drawHeight = sceneWidgetDrawHeight(
        node,
        "matrix_connected_list",
        y,
        height,
        cache.naturalHeight,
        56,
    );
    const canvas = cachedSceneWidgetCanvas(
        node,
        "sceneMatrixRenderCache",
        drawWidth,
        drawHeight,
        (renderCtx, renderWidth) => {
            let cursorY = 4;
            for (const section of cache.sections) {
                cursorY = drawMatrixSection(renderCtx, section, renderWidth, cursorY);
            }
        },
    );
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, y, drawWidth, drawHeight);
    ctx.clip();
    if (canvas) {
        ctx.drawImage(canvas, 0, y, drawWidth, drawHeight);
    } else {
        ctx.translate(0, y);
        let cursorY = 4;
        for (const section of cache.sections) {
            cursorY = drawMatrixSection(ctx, section, drawWidth, cursorY);
        }
    }
    ctx.restore();
}

function addMatrixListWidget(node) {
    const existing = findSceneWidget(node, "matrix_connected_list");
    if (existing) {
        return existing;
    }
    const widget = {
        type: "matrix_connected_list",
        name: "matrix",
        value: "",
        serialize: false,
        options: { serialize: false },
        sceneRole: "matrix_connected_list",
        computeSize(width) {
            const drawDetails = !!node?.sceneForceNaturalWidgetHeight || sceneShouldDrawDetails();
            const drawWidth = sceneWidgetDrawWidth(node, width, MATRIX_NODE_DEFAULT_WIDTH);
            const naturalHeight = drawDetails
                ? matrixDisplayCache(node, drawWidth).naturalHeight
                : SCENE_COMPACT_WIDGET_HEIGHT;
            return [
                drawWidth,
                resizableSceneWidgetHeight(node, "matrix_connected_list", naturalHeight, drawDetails ? 56 : SCENE_COMPACT_WIDGET_HEIGHT),
            ];
        },
        draw(ctx, drawNode, width, y, height) {
            drawMatrixList(ctx, drawNode, width, y, height);
        },
    };
    return addSceneCustomWidget(node, widget);
}

function scenePromptMergeDisplayCacheKey(node, width = null) {
    const sources = connectedScenePromptSourcesForMerge(node);
    return JSON.stringify({
        width: Math.ceil(width || node?.size?.[0] || MATRIX_NODE_DEFAULT_WIDTH),
        inputs: sources.map(({ name, input, source }) => ({
            name,
            link: input?.link ?? null,
            source_id: source?.id ?? null,
            source_type: nodeClassName(source),
            source_title: String(source?.title || "").trim(),
            source_mode: sceneNodeMode(source),
        })),
        revision: sceneNodeRevision(node),
    });
}

function scenePromptSourceTitle(source) {
    return String(source?.title || "").trim();
}

function scenePromptMergeInputSections(node) {
    const colors = ["#d8b846", "#6da0c2"];
    return connectedScenePromptSourcesForMerge(node).map(({ source }, index) => {
        const connected = !!source;
        return {
            title: "",
            color: colors[index] || "#dfe8f5",
            empty: "未接続",
            items: connected
                ? [{ label: scenePromptSourceTitle(source) }]
                : [],
        };
    });
}

function computeScenePromptMergeDisplayCache(node, width = null, cacheKey = null) {
    const drawWidth = width || node?.size?.[0] || MATRIX_NODE_DEFAULT_WIDTH;
    const finalKey = cacheKey || scenePromptMergeDisplayCacheKey(node, drawWidth);
    if (node.scenePromptMergeDisplayCache?.cacheKey === finalKey) {
        return node.scenePromptMergeDisplayCache;
    }
    const sections = scenePromptMergeInputSections(node);
    const naturalHeight = Math.max(
        70,
        8 + sections.reduce((total, section) => total + matrixSectionHeight(section), 0),
    );
    const cache = {
        cacheKey: finalKey,
        width: drawWidth,
        sections,
        naturalHeight,
    };
    node.scenePromptMergeDisplayCache = cache;
    node.scenePromptMergeRenderCache = null;
    return cache;
}

function scenePromptMergeDisplayCache(node, width = null) {
    const drawWidth = width || node?.size?.[0] || MATRIX_NODE_DEFAULT_WIDTH;
    const cached = node.scenePromptMergeDisplayCache;
    const cacheKey = scenePromptMergeDisplayCacheKey(node, drawWidth);
    if (cached && Math.ceil(cached.width || 0) === Math.ceil(drawWidth) && cached.cacheKey === cacheKey) {
        return cached;
    }
    return computeScenePromptMergeDisplayCache(node, drawWidth, cacheKey);
}

function drawScenePromptMergeList(ctx, node, width, y, height) {
    const drawWidth = sceneWidgetDrawWidth(node, width, MATRIX_NODE_DEFAULT_WIDTH);
    if (!sceneShouldDrawDetails()) {
        drawSceneCompactWidget(ctx, node, drawWidth, y, height, "scene_prompt");
        return;
    }

    const cache = scenePromptMergeDisplayCache(node, drawWidth);
    const drawHeight = sceneWidgetDrawHeight(
        node,
        "scene_prompt_merge_list",
        y,
        height,
        cache.naturalHeight,
        70,
    );
    const canvas = cachedSceneWidgetCanvas(
        node,
        "scenePromptMergeRenderCache",
        drawWidth,
        drawHeight,
        (renderCtx, renderWidth) => {
            let cursorY = 4;
            for (const section of cache.sections) {
                cursorY = drawMatrixSection(renderCtx, section, renderWidth, cursorY);
            }
        },
    );
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, y, drawWidth, drawHeight);
    ctx.clip();
    if (canvas) {
        ctx.drawImage(canvas, 0, y, drawWidth, drawHeight);
    } else {
        ctx.translate(0, y);
        let cursorY = 4;
        for (const section of cache.sections) {
            cursorY = drawMatrixSection(ctx, section, drawWidth, cursorY);
        }
    }
    ctx.restore();
}

function addScenePromptMergeListWidget(node) {
    const existing = findSceneWidget(node, "scene_prompt_merge_list");
    if (existing) {
        return existing;
    }
    const widget = {
        type: "scene_prompt_merge_list",
        name: "プロンプト一覧",
        value: "",
        serialize: false,
        options: { serialize: false },
        sceneRole: "scene_prompt_merge_list",
        computeSize(width) {
            const drawDetails = !!node?.sceneForceNaturalWidgetHeight || sceneShouldDrawDetails();
            const drawWidth = sceneWidgetDrawWidth(node, width, MATRIX_NODE_DEFAULT_WIDTH);
            const naturalHeight = drawDetails
                ? scenePromptMergeDisplayCache(node, drawWidth).naturalHeight
                : SCENE_COMPACT_WIDGET_HEIGHT;
            return [
                drawWidth,
                resizableSceneWidgetHeight(node, "scene_prompt_merge_list", naturalHeight, drawDetails ? 70 : SCENE_COMPACT_WIDGET_HEIGHT),
            ];
        },
        draw(ctx, drawNode, width, y, height) {
            drawScenePromptMergeList(ctx, drawNode, width, y, height);
        },
    };
    return addSceneCustomWidget(node, widget);
}

function downstreamNodes(node) {
    const graph = node?.graph || app.graph;
    const nodes = [];
    for (const output of node?.outputs || []) {
        for (const linkId of output?.links || []) {
            const link = graph?.links?.[linkId];
            const target = link ? graph?.getNodeById?.(link.target_id) : null;
            if (target) {
                nodes.push(target);
            }
        }
    }
    return nodes;
}

function collectDownstreamSceneNodes(node, targets = new Set(), seen = new Set()) {
    if (!node || seen.has(node)) {
        return targets;
    }
    seen.add(node);
    for (const target of downstreamNodes(node)) {
        if (isRerouteNode(target)) {
            collectDownstreamSceneNodes(target, targets, seen);
            continue;
        }
        if (
            isPromptMatrixNode(target)
            || isScenePromptSourceNode(target)
            || isSceneExpandNode(target)
        ) {
            targets.add(target);
            if (!isSceneExpandNode(target)) {
                collectDownstreamSceneNodes(target, targets, seen);
            }
        }
    }
    return targets;
}

function clearSceneComputedCaches(node) {
    if (!node) {
        return;
    }
    if (sceneComputedQueryKeys) sceneComputedQueryKeys = new WeakMap();
    node.scenePromptRevision = (Number(node.scenePromptRevision || 0) + 1) % Number.MAX_SAFE_INTEGER;
    node.sceneMatrixDisplayCache = null;
    node.sceneMatrixRenderCache = null;
    node.scenePromptMergeDisplayCache = null;
    node.scenePromptMergeRenderCache = null;
    node.sceneSelectedListLayoutCache = null;
    node.sceneSelectedListPositiveRenderCache = null;
    node.sceneSelectedListNegativeRenderCache = null;
    node.scenePromptQueueDisplayCache = null;
    node.scenePromptQueueRenderCache = null;
    node.scenePromptTotalCache = null;
    node.scenePromptLocalKeyCache = null;
    node.scenePromptLineageKeyCache = null;
    node.scenePromptSourceKeyCache = null;
    node.scenePromptPreviewCache = null;
    node.sceneQueueScheduleCache = null;
    node.sceneMatrixStateCache = null;
    node.sceneMatrixPresetDependencies = null;
}

function flushDownstreamSceneRefreshes() {
    clearTimeout(sceneDownstreamRefreshTimer);
    const graph = app.graph;
    const sources = [...sceneDownstreamRefreshSources]
        .filter(source => source?.graph === graph && graph?.getNodeById?.(source.id) === source);
    sceneDownstreamRefreshSources.clear();
    sceneDownstreamRefreshTimer = null;
    if (sceneWorkflowLoadDepth > 0) {
        for (const source of sources) sceneWorkflowLoadSources.add(source);
        return;
    }
    const targets = new Set();
    const seen = new Set();
    for (const source of sources) {
        collectDownstreamSceneNodes(source, targets, seen);
    }
    for (const target of targets) {
        if (isScenePromptQueueNode(target)) syncSceneQueueControls(target);
        scheduleSceneNodeRefresh(target, { fitHeight: false }, 40);
    }
}

function refreshDownstreamSceneNodes(node) {
    if (node) refreshDownstreamSceneSources([node]);
}

function refreshDownstreamSceneSources(sources) {
    const targets = new Set();
    const seen = new Set();
    let queued = false;
    for (const source of sources) {
        if (sceneWorkflowLoadDepth > 0) {
            sceneWorkflowLoadSources.add(source);
            continue;
        }
        collectDownstreamSceneNodes(source, targets, seen);
        sceneDownstreamRefreshSources.add(source);
        queued = true;
    }
    for (const target of targets) clearSceneComputedCaches(target);
    if (!queued) return;
    clearTimeout(sceneDownstreamRefreshTimer);
    sceneDownstreamRefreshTimer = setTimeout(flushDownstreamSceneRefreshes, 100);
}

function handleSceneNodeModeChange(node) {
    const mode = sceneNodeMode(node);
    if (node.sceneLastMode === undefined) {
        node.sceneLastMode = mode;
        return false;
    }
    if (node.sceneLastMode === mode) {
        return false;
    }
    node.sceneLastMode = mode;
    clearSceneComputedCaches(node);
    scheduleSceneNodeRefresh(node, { fitHeight: false }, 40);
    refreshDownstreamSceneNodes(node);
    return true;
}

function sceneGraphNodes() {
    return app.graph?._nodes || app.graph?.nodes || [];
}

function syncSceneNodeModes() {
    let changed = false;
    for (const node of sceneGraphNodes()) {
        if (isScenePromptSourceNode(node) || isSceneExpandNode(node)) {
            changed = handleSceneNodeModeChange(node) || changed;
        }
    }
    flushDownstreamSceneRefreshes();
    if (changed) {
        app.graph?.change?.();
    }
    return changed;
}

function installSceneModeWatcher(node) {
    if (!node || node.sceneModeWatcherInstalled) {
        return;
    }
    let descriptor = Object.getOwnPropertyDescriptor(node, "mode");
    if (descriptor && descriptor.configurable === false) {
        node.sceneLastMode = sceneNodeMode(node);
        return;
    }
    for (let prototype = Object.getPrototypeOf(node); !descriptor && prototype; prototype = Object.getPrototypeOf(prototype)) {
        descriptor = Object.getOwnPropertyDescriptor(prototype, "mode");
    }

    let value = node.mode;
    node.sceneLastMode = sceneNodeMode(node);

    Object.defineProperty(node, "mode", {
        configurable: true,
        enumerable: true,
        get() {
            return descriptor?.get ? descriptor.get.call(this) : value;
        },
        set(nextValue) {
            const previous = Number(this.mode ?? 0);
            if (descriptor?.set) descriptor.set.call(this, nextValue);
            else value = nextValue;
            const next = Number(this.mode ?? 0);
            if (Number.isFinite(previous) && Number.isFinite(next) && previous !== next) {
                handleSceneNodeModeChange(this);
            }
        },
    });

    node.sceneModeWatcherInstalled = true;
}

function installSceneConnectionWatcher(node) {
    if (!node) {
        return;
    }
    installSceneModeWatcher(node);
    if (node.scenePromptConnectionWrapped || node.onConnectionsChange?.scenePromptConnectionWrapped) {
        return;
    }
    const originalOnConnectionsChange = node.onConnectionsChange;
    node.onConnectionsChange = function () {
        const result = originalOnConnectionsChange?.apply(this, arguments);
        if (sceneWorkflowLoadDepth > 0) {
            clearSceneComputedCaches(this);
            sceneWorkflowLoadSources.add(this);
            return result;
        }
        if (isSceneApplyLoraNode(this)) syncSceneLoraSelectLabel(this);
        if (isScenePromptQueueNode(this)) syncSceneQueueControls(this);
        if (isScenePromptRandomRouteNode(this)) syncSceneRandomRoute(this);
        clearSceneComputedCaches(this);
        scheduleSceneNodeRefresh(this, { fitHeight: false }, 40);
        refreshDownstreamSceneNodes(this);
        return result;
    };
    const originalOnModeChange = node.onModeChange;
    node.onModeChange = function () {
        const result = originalOnModeChange?.apply(this, arguments);
        handleSceneNodeModeChange(this);
        return result;
    };
    node.onModeChange.scenePromptConnectionWrapped = true;
    node.onConnectionsChange.scenePromptConnectionWrapped = true;
    node.scenePromptConnectionWrapped = true;
}

function scheduleSceneNodeRefresh(node, options = {}, delay = 80, allowDuringLoad = false) {
    if (!node) {
        return;
    }
    if (sceneWorkflowLoadDepth > 0 && !allowDuringLoad) {
        sceneWorkflowLoadSources.add(node);
        return;
    }
    const pending = node.scenePendingRefreshOptions || {};
    node.scenePendingRefreshOptions = {
        ...pending,
        ...options,
        fitHeight: !!pending.fitHeight || !!options.fitHeight,
        expand: !!pending.expand || !!options.expand,
    };
    clearTimeout(node.sceneRefreshTimer);
    node.sceneRefreshTimer = setTimeout(() => {
        const refreshOptions = node.scenePendingRefreshOptions || {};
        node.scenePendingRefreshOptions = null;
        node.sceneRefreshTimer = null;
        refreshNode(node, refreshOptions);
    }, delay);
}

function flushLoadedSceneNodeRefreshes() {
    const sources = [...sceneLoadedRefreshNodes].filter((node) => node?.graph === app.graph);
    sceneLoadedRefreshNodes.clear();
    sceneLoadedRefreshTimer = null;
    for (const source of sources) {
        clearSceneComputedCaches(source);
        source.setDirtyCanvas?.(true, true);
    }
}

function scheduleLoadedSceneNodeRefresh(node) {
    if (!node) {
        return;
    }
    sceneLoadedRefreshNodes.add(node);
    clearTimeout(sceneLoadedRefreshTimer);
    sceneLoadedRefreshTimer = setTimeout(flushLoadedSceneNodeRefreshes, 120);
}

function clampSceneCount(value, defaultValue = 0) {
    const number = Number(value);
    if (!Number.isSafeInteger(number) || number < 0) {
        return clamp(defaultValue, 0, SCENE_COUNT_MAX);
    }
    return number;
}

function sceneQueueLeafDisplayLabel(entry) {
    const parts = sceneQueueEntryParts(entry);
    return parts[parts.length - 1] || "Scene";
}

function aggregateConsecutiveDisplayRowsByParts(rows) {
    const entries = [];
    for (const row of rows || []) {
        const parts = sceneQueueEntryParts(row);
        const key = JSON.stringify(parts);
        const count = clampSceneCount(row?.count, 0);
        const previous = entries[entries.length - 1];
        if (previous?.displayKey === key) {
            previous.count += count;
            continue;
        }
        entries.push({
            ...row,
            parts,
            display_parts: parts,
            displayKey: key,
            count,
        });
    }
    return entries;
}

function compactConsecutiveDisplayRowsByParts(rows) {
    return aggregateConsecutiveDisplayRowsByParts(rows).map((entry) => {
        const { displayKey, ...cleaned } = entry;
        return cleaned;
    });
}

function sceneQueueDisplayEntriesFromRows(rows) {
    const orderedRows = aggregateConsecutiveDisplayRowsByParts(rows);
    const displayEntries = [];
    const pushChips = (items, level) => {
        const cleaned = (items || []).filter((item) => String(item?.label || "").trim());
        if (!cleaned.length) {
            return;
        }
        displayEntries.push({
            type: "chips",
            level,
            items: cleaned,
        });
    };
    const partAt = (entry, depth) => sceneQueueEntryParts(entry)[depth] || "";
    const canFoldSingleChild = (entries, depth) => {
        if (!entries.length) {
            return false;
        }
        const firstChild = partAt(entries[0], depth);
        if (!firstChild) {
            return false;
        }
        return entries.every((entry) => {
            const parts = sceneQueueEntryParts(entry);
            return parts.length > depth + 1 && partAt(entry, depth) === firstChild;
        });
    };
    const emitRange = (entries, pathDepth, level) => {
        let index = 0;
        const leafItems = [];
        const flushLeaves = () => {
            pushChips(leafItems.splice(0), level);
        };
        while (index < entries.length) {
            const entry = entries[index];
            const parts = sceneQueueEntryParts(entry);
            if (parts.length <= pathDepth + 1) {
                leafItems.push({
                    label: sceneQueueLeafDisplayLabel(entry),
                    count: entry.count,
                });
                index += 1;
                continue;
            }

            flushLeaves();
            const groupFirst = partAt(entry, pathDepth) || "Scene";
            let end = index + 1;
            while (end < entries.length) {
                const nextParts = sceneQueueEntryParts(entries[end]);
                if (nextParts.length <= pathDepth + 1 || partAt(entries[end], pathDepth) !== groupFirst) {
                    break;
                }
                end += 1;
            }
            const groupEntries = entries.slice(index, end);
            const labelParts = [groupFirst];
            let nextPathDepth = pathDepth + 1;
            while (canFoldSingleChild(groupEntries, nextPathDepth)) {
                labelParts.push(partAt(groupEntries[0], nextPathDepth));
                nextPathDepth += 1;
            }
            displayEntries.push({
                type: "group",
                level,
                label: labelParts.join(" / "),
            });
            emitRange(groupEntries, nextPathDepth, level + 1);
            index = end;
        }
        flushLeaves();
    };
    emitRange(orderedRows, 0, 0);
    return displayEntries;
}

function sceneQueuePreviewRows(node) {
    return scenePromptPreviewEntries(node, SCENE_QUEUE_DISPLAY_PREVIEW_ROWS);
}

function sceneQueueChipWidth(label, availableWidth, ctx = null) {
    return estimateChipWidthWithContext(label, availableWidth, ctx);
}

function sceneQueueChipRows(items, width, level = 0, ctx = null) {
    const left = 24 + Math.max(0, level) * 12;
    const available = Math.max(80, width - left - 10);
    let rows = 1;
    let cursorX = 0;
    for (const item of items || []) {
        const label = `${item.label} x${item.count}`;
        const chipWidth = sceneQueueChipWidth(label, available, ctx);
        if (cursorX > 0 && cursorX + chipWidth > available) {
            rows += 1;
            cursorX = 0;
        }
        cursorX += chipWidth + CHIP_GAP;
    }
    return rows;
}

function sceneQueueEntryHeight(entry, width, ctx = null) {
    if (entry?.type === "chips") {
        return sceneQueueChipRows(entry.items, width, entry.level || 0, ctx) * (CHIP_HEIGHT + CHIP_LINE_GAP);
    }
    return 20;
}

function sceneQueueEntriesHeight(entries, width, ctx = null) {
    return (entries || []).reduce((total, entry) => total + sceneQueueEntryHeight(entry, width, ctx), 0);
}

function sceneNodeById(nodeId) {
    return app.graph?.getNodeById?.(nodeId)
        || app.graph?.getNodeById?.(Number(nodeId))
        || (app.graph?._nodes || []).find((node) => String(node?.id) === String(nodeId))
        || null;
}

function sceneExpandScenePromptSourceNode(node) {
    const source = linkedSourceNode(node, "scene_prompt");
    return source && isScenePromptSourceNode(source) ? source : null;
}

function scenePromptSourceLocalCacheKey(node) {
    const common = { id: node?.id ?? null, mode: sceneNodeMode(node), revision: sceneNodeRevision(node) };
    const values = (names) => names.map((name) => findWidget(node, name)?.value ?? null);
    const finish = (fields) => {
        const descriptor = { ...common, ...fields };
        const signature = [];
        for (const [name, value] of Object.entries(descriptor)) {
            signature.push(name);
            if (name === "switch_values") {
                const vector = Array.isArray(value) ? value : value?.values;
                if (Array.isArray(vector) && vector.length === 10 && vector.every((entry) => typeof entry === "boolean")
                    && (Array.isArray(value) || Object.keys(value).every(key => ["values", "by_id"].includes(key)))
                    && (value?.by_id === undefined || value.by_id && typeof value.by_id === "object" && !Array.isArray(value.by_id)
                        && Object.values(value.by_id).every(entry => typeof entry === "boolean"))) {
                    signature.push("switch_bundle", Array.isArray(value), ...vector);
                    for (const id of Object.keys(value?.by_id || {}).sort()) signature.push(id, value.by_id[id]);
                    continue;
                }
            }
            signature.push(Array.isArray(value));
            const entries = Array.isArray(value) ? [value.length, ...value] : [value];
            for (const entry of entries) signature.push(typeof entry, entry && typeof entry === "object" ? JSON.stringify(entry) : entry);
        }
        const graph = node.graph || app.graph;
        const cache = node.scenePromptLocalKeyCache;
        if (cache?.node === node && cache.graph === graph && cache.signature.length === signature.length
            && signature.every((value, index) => value === cache.signature[index])) return cache.key;
        const key = JSON.stringify(descriptor);
        node.scenePromptLocalKeyCache = { node, graph, signature, key };
        return key;
    };
    if (nodeClassName(node) === "ScenePromptLLM") {
        return finish({ type: "llm", values: values([
            "model_mode", "description", "positive", "negative", "generation_state_json",
        ]) });
    }
    if (isScenePromptNode(node)) {
        return finish({ type: "prompt", title: scenePromptTitle(node) });
    }
    if (isPromptMatrixNode(node)) {
        const matrixJson = String(ensureMatrixJsonWidget(node)?.value || MATRIX_DEFAULT_JSON);
        if (node.sceneMatrixPresetDependencies?.serialized !== matrixJson) node.sceneMatrixPresetDependencies = {
            serialized: matrixJson, rows: matrixLinesForNode(node).filter(row => row.row_kind === "preset"),
        };
        return finish({ type: "matrix",
            matrix_json: matrixJson,
            preset_revisions: node.sceneMatrixPresetDependencies.rows.map(row =>
                `${row.preset_id}:${scenePresetDisplayGraphs.get(row.preset_id)?.metadata?.sha256 || ""}:${scenePresetSwitchIds(sceneMatrixPreparedPresets.get(scenePresetDisplayGraphs.get(row.preset_id)) || scenePresetDisplayGraphs.get(row.preset_id), false).map(encodeURIComponent).join(",")}`).join("|"),
        });
    }
    if (isScenePathNode(node)) {
        return finish({ type: "path", title: scenePathTitle(node),
            folder_name_mode: scenePrimitiveInputValue(node, "folder_name_mode", "string") ?? findWidget(node, "folder_name_mode")?.value ?? "ノード名",
            path_mode: normalizePathMode(scenePrimitiveInputValue(node, "path_mode", "string") ?? findWidget(node, "path_mode")?.value) });
    }
    if (isScenePromptMergeNode(node)) return finish({ type: "merge" });
    if (isScenePromptDeleteNode(node)) {
        return finish({ type: "delete", values: values(["positive", "negative"]) });
    }
    if (isScenePromptReverseNode(node)) {
        return finish({ type: "reverse", reverse_scope: scenePromptReverseScope(node) });
    }
    if (isScenePromptCounterNode(node)) {
        return finish({ type: "counter", values: values(["count", "enable_downstream_count"]),
            prompt_trace_kind: node.properties?.scene_prompt_trace_kind });
    }
    if (isScenePromptRandomRouteNode(node)) {
        return finish({ type: "random_route", values: values(["weights_json", "preserve_join"]) });
    }
    if (isSceneEmptyLatentNode(node)) {
        return finish({ type: "empty_latent", values: values(["width", "height", "batch_size"]) });
    }
    if (isScenePromptJoinNode(node)) {
        return finish({ type: isScenePromptRandomRouteOutputNode(node) ? "random_output" : "queue",
            controls: SCENE_QUEUE_CONTROL_NAMES.map((name) => findWidget(node, name)?.value ?? SCENE_QUEUE_CONTROL_DEFAULTS[name]),
            locked: node.sceneQueueControlLock || "" });
    }
    if (isScenePresetReferenceNode(node)) {
        const presetId = String(findWidget(node, "preset_id")?.value || "");
        const preset = node.scenePresetGraph || scenePresetDisplayGraphs.get(presetId);
        return finish({ type: "preset_reference", preset_id: presetId,
            snapshot: preset?.metadata?.sha256 || "", local_revision: node.scenePresetRevision || 0,
            switch_settings_json: findWidget(node, "switch_settings_json")?.value ?? "[]", switch_ids: scenePresetSwitchIds(preset, false) });
    }
    if (isScenePresetInputNode(node)) return finish({ type: "preset_input",
        switch_values: findWidget(node, "switch_values")?.value ?? node.properties?.scene_switch_values ?? null, switch_ids_json: findWidget(node, "switch_ids_json")?.value ?? "[]" });
    if (nodeClassName(node) === "ScenePromptMakeSwitch") return finish({ type: "make_switch",
        switch_values_json: findWidget(node, "switch_values_json")?.value ?? "[]", switch_ids_json: findWidget(node, "switch_ids_json")?.value ?? "[]" });
    if (isSceneSwitch(node)) return finish({ type: "switch", value: findWidget(node, "switch")?.value });
    if (isScenePromptGateNode(node)) return finish({ type: "gate", enabled: scenePromptGateEnabled(node) });
    if (["ScenePromptSetter", "ScenePromptGetter"].includes(nodeClassName(node))) {
        return finish({ type: nodeClassName(node), values: values(["name"]) });
    }
    if (isScenePromptCallbackNode(node)) return finish({ type: "callback" });
    if (isSceneApplyModelNode(node) || isSceneApplyLoraNode(node)) {
        return finish({ type: isSceneApplyModelNode(node) ? "apply_model" : "apply_lora" });
    }
    if (["PrimitiveNode", "PrimitiveInt", "PrimitiveFloat", "PrimitiveBoolean", "PrimitiveString", "PrimitiveStringMultiline"].includes(nodeClassName(node))) {
        return finish({ type: nodeClassName(node), value: findWidget(node, "value")?.value });
    }
    return finish({ type: nodeClassName(node) });
}

function withSceneComputedQuery(callback) {
    if (sceneComputedQueryKeys) return callback();
    // Only the outer synchronous count/schedule query owns these validated keys.
    sceneComputedQueryKeys = new WeakMap();
    try {
        return callback();
    } finally {
        sceneComputedQueryKeys = null;
    }
}

function scenePromptSourceCacheKey(node) {
    if (!node) return "";
    if (sceneComputedQueryKeys?.has(node)) return sceneComputedQueryKeys.get(node);
    const graph = node.graph || app.graph;
    const key = scenePromptLineageKey(node);
    sceneComputedQueryKeys?.set(node, key);
    if (node.scenePromptSourceKeyCache?.key === key && node.scenePromptSourceKeyCache.graph === graph) {
        return node.scenePromptSourceKeyCache.key;
    }
    node.scenePromptSourceKeyCache = { graph, key };
    return key;
}

function scenePromptTotalCount(node) {
    const stats = scenePromptStats(node);
    return stats.error ? null : stats.total;
}

function scenePresetGraphNodes(preset) {
    const nodes = preset?.api_graph?.output;
    return nodes && typeof nodes === "object" ? nodes : null;
}

function apiLink(value) {
    return Array.isArray(value) && value.length === 2
        && ((typeof value[0] === "string" && value[0] !== "") || (Number.isInteger(value[0]) && value[0] >= 0))
        && Number.isInteger(value[1]) && value[1] >= 0 ? String(value[0]) : "";
}

function apiInput(node, name) {
    return node?.inputs?.[name];
}

function scenePresetStats(presetId, upstream, stack = new Set(), preferredPreset = null, switchValues) {
    const preset = preferredPreset || scenePresetDisplayGraphs.get(String(presetId || ""));
    const nodes = scenePresetGraphNodes(preset);
    if (!nodes || stack.has(presetId)) {
        return emptyScenePromptStats();
    }
    const outputEntry = Object.entries(nodes).find(([, value]) => value?.class_type === "ScenePresetOutput");
    if (!outputEntry) {
        return emptyScenePromptStats();
    }
    const outputSource = apiLink(apiInput(outputEntry[1], "scene_prompt"));
    if (!outputSource) {
        return emptyScenePromptStats();
    }
    const nextStack = new Set(stack);
    nextStack.add(presetId);
    const memo = new Map();
    const visiting = new Set();
    const switches = createScenePresetSwitchContext(nodes, switchValues);
    let requiresSchedule = false;
    const statsForNode = (nodeId, outputSlot = 0) => {
        const key = `${nodeId}:${outputSlot}`;
        if (memo.has(key)) {
            return memo.get(key);
        }
        if (visiting.has(key)) return emptyScenePromptStats();
        const node = nodes[String(nodeId)];
        if (!node) return emptyScenePromptStats();
        visiting.add(key);
        const source = (name) => {
            const sourceId = apiLink(apiInput(node, name));
            return sourceId ? statsForNode(sourceId, Number(apiInput(node, name)[1]) || 0) : null;
        };
        let result = emptyScenePromptStats();
        try {
            if (node.class_type === "ScenePresetInput") {
                result = outputSlot === 0 ? upstream || sceneStatsSeed() : { ...result, error: "BooleanとswitchesはScene Promptではありません。" };
            } else if (isSceneSwitch(node)) {
                result = source(switches.selection(node)) || emptyScenePromptStats();
            } else if (node.class_type === "ScenePromptGate") {
                if (switches.scalar(node, "enabled", "boolean", true)) result = source("scene_prompt") || result;
            } else if (node.class_type === "ScenePromptSetter" || node.class_type === "ScenePromptGetter") {
                result = node.class_type === "ScenePromptGetter" && outputSlot === 1
                    ? { ...result, error: SCENE_VARIABLE_COUNT_DEFERRED } : source("scene_prompt") || result;
            } else if (node.class_type === "SceneExpandedMatrix") {
                result = { ...result, error: SCENE_VARIABLE_COUNT_DEFERRED };
            } else if (node.class_type === "ScenePrompter" || node.class_type === "ScenePromptLLM") {
                result = source("scene_prompt") || sceneStatsSeed();
            } else if (node.class_type === "SceneMatrix") {
                const base = source("scene_prompt") || sceneStatsSeed();
                const sets = parseMatrixStateValue(apiInput(node, "matrix_json")).sets;
                if (sets.some(row => row.enabled && row.row_kind === "preset")) requiresSchedule = true;
                const count = sets.filter((set) => set.enabled).length;
                result = sets.length ? sceneStatsMatrix(base, count) : base;
            } else if (node.class_type === "ScenePath") {
                result = source("scene_prompt") || sceneStatsSeed();
            } else if (node.class_type === "SceneEmptyLatent") {
                result = sceneStatsWithLatent(source("scene_prompt") || sceneStatsSeed(), clampSceneCount(switches.scalar(node, "batch_size", "number", 1), 1));
            } else if (node.class_type === "ScenePromptDelete") {
                result = source("scene_prompt") || sceneStatsSeed();
            } else if (node.class_type === "ScenePromptReverse") {
                result = source("scene_prompt") || emptyScenePromptStats();
            } else if (node.class_type === "ScenePromptCounter") {
                if (!switches.scalar(node, "enable_downstream_count", "boolean", true)) requiresSchedule = true;
                const base = source("scene_prompt") || sceneStatsSeed();
                const count = clampSceneCount(switches.scalar(node, "count", "number", 1), 1);
                result = sceneStatsCount(base, count);
            } else if (node.class_type === "ScenePromptRandomRoute") {
                requiresSchedule = true;
            } else if (node.class_type === "ScenePrompterMerge") {
                const first = source("scene_prompt1") || sceneStatsSeed();
                const second = source("scene_prompt2") || sceneStatsSeed();
                result = sceneStatsMerge(first, second);
            } else if (["ScenePrompterQueue", "ScenePromptRandomRouteOutput"].includes(node.class_type)) {
                result = emptyScenePromptStats();
                let hasSource = false;
                for (let index = 1; index <= SCENE_PROMPT_QUEUE_INPUT_COUNT; index += 1) {
                    const item = source(`scene_prompt${index}`);
                    if (item) {
                        hasSource = true;
                        result = sceneStatsQueue([result, item], true);
                    }
                }
                result = sceneStatsQueue([result], hasSource);
            } else if (node.class_type === "ScenePresetReference") {
                result = scenePresetStats(String(apiInput(node, "preset_id") || ""), source("scene_prompt"), nextStack,
                    preset?.scenePresetChildren?.get(String(nodeId)) || null, switches.childValues(node, preset?.scenePresetChildren?.get(String(nodeId)) || scenePresetDisplayGraphs.get(String(apiInput(node, "preset_id") || ""))));
            } else if (node.class_type === "SceneApplyModel" || node.class_type === "SceneApplyLora") {
                result = source("scene_prompt") || sceneStatsSeed();
            } else if (node.class_type === "ScenePromptCallback") {
                result = source("scene_prompt") || sceneStatsSeed();
            }
        } catch (error) { result = { ...emptyScenePromptStats(), error: error.message }; }
        if (result.hasCountHold) requiresSchedule = true;
        result = sceneStatsResult(result);
        visiting.delete(key);
        memo.set(key, result);
        return result;
    };
    const result = statsForNode(outputSource, Number(apiInput(outputEntry[1], "scene_prompt")[1]) || 0);
    if (!requiresSchedule) return result;
    const base = upstream?.error ? sceneScheduleError(upstream.error)
        : upstream ? sceneSchedulePlan([{ kind: "tail", ...upstream }]) : null;
    return sceneScheduleForPreset(presetId, base, stack, preferredPreset, String(presetId), switchValues).stats;
}

function emptyScenePromptStats() {
    return { rows: 0, total: 0, totalImages: 0, unsetBatches: 0 };
}

const SCENE_VARIABLE_COUNT_DEFERRED = "変数を解決して開始時に計算";

function scenePromptStatsForLinkedSource(node, name, source, seen, memo) {
    if (sceneGetterSavedOutput(node, name, source)) return { ...emptyScenePromptStats(), error: SCENE_VARIABLE_COUNT_DEFERRED };
    return scenePromptStats(source, seen, memo);
}

function sceneGetterSavedOutput(node, name, source) {
    return nodeClassName(source) === "ScenePromptGetter" && !isSceneNodeBypassed(source) && !isSceneNodeMuted(source)
        && resolveLinkedSourceFromInput(node.graph || app.graph, linkedInput(node, name)).slot === 1;
}

function sceneStatNumber(value) {
    const number = value ?? 0;
    if (typeof number !== "number") {
        return Number.NaN;
    }
    return Number.isSafeInteger(number) && number >= 0 ? number : Number.NaN;
}

function sceneStatProduct(...values) {
    const result = values.reduce((total, value) => total * sceneStatNumber(value), 1);
    return Number.isSafeInteger(result) ? result : Number.NaN;
}

function sceneStatSum(...values) {
    const result = values.reduce((total, value) => total + sceneStatNumber(value), 0);
    return Number.isSafeInteger(result) ? result : Number.NaN;
}

function sceneStatsSeed() {
    return { rows: 1, total: 1, totalImages: 1, unsetBatches: 1 };
}

function sceneStatsResult(stats) {
    if (stats?.error
        || !Number.isSafeInteger(stats?.rows) || stats.rows < 0
        || !Number.isSafeInteger(stats?.total) || stats.total < 0
        || !Number.isSafeInteger(stats?.totalImages ?? stats?.total) || (stats.totalImages ?? stats.total) < 0
        || !Number.isSafeInteger(stats?.unsetBatches ?? stats?.total) || (stats.unsetBatches ?? stats.total) < 0) {
        return { ...emptyScenePromptStats(), error: stats?.error || "件数が大きすぎます。" };
    }
    const result = {
        rows: sceneStatNumber(stats.rows),
        total: sceneStatNumber(stats.total),
        totalImages: sceneStatNumber(stats.totalImages ?? stats.total),
        unsetBatches: sceneStatNumber(stats.unsetBatches ?? stats.total),
    };
    if (stats.hasCountHold) Object.defineProperty(result, "hasCountHold", { value: true });
    return result;
}

function sceneStatsMatrix(stats, factor) {
    if (stats?.error) return stats;
    return {
        rows: sceneStatProduct(stats.rows, factor),
        total: sceneStatProduct(stats.total, factor),
        totalImages: sceneStatProduct(stats.totalImages, factor),
        unsetBatches: sceneStatProduct(stats.unsetBatches, factor),
    };
}

function sceneStatsCount(stats, factor) {
    if (stats?.error) return stats;
    return {
        ...stats,
        total: sceneStatProduct(stats.total, factor),
        totalImages: sceneStatProduct(stats.totalImages, factor),
        unsetBatches: sceneStatProduct(stats.unsetBatches, factor),
    };
}

function sceneStatsWithLatent(stats, batchSize) {
    if (stats?.error) return stats;
    return {
        ...stats,
        totalImages: sceneStatProduct(stats.total, batchSize),
        unsetBatches: 0,
    };
}

function sceneStatsMerge(left, right) {
    if (left?.error || right?.error) return { ...emptyScenePromptStats(), error: left?.error || right?.error };
    return {
        rows: sceneStatProduct(left.rows, right.rows),
        total: sceneStatProduct(left.total, right.total),
        totalImages: sceneStatSum(
            sceneStatProduct(left.total, right.totalImages - right.unsetBatches),
            sceneStatProduct(left.totalImages, right.unsetBatches),
        ),
        unsetBatches: sceneStatProduct(left.unsetBatches, right.unsetBatches),
    };
}

function sceneStatsQueue(items, hasConnectedSource) {
    if (!hasConnectedSource) {
        return sceneStatsSeed();
    }
    return items.reduce((total, item) => {
        if (total?.error || item?.error) return { ...emptyScenePromptStats(), error: total?.error || item?.error };
        return {
        rows: sceneStatSum(total.rows, item.rows),
        total: sceneStatSum(total.total, item.total),
        totalImages: sceneStatSum(total.totalImages, item.totalImages),
        unsetBatches: sceneStatSum(total.unsetBatches, item.unsetBatches),
        };
    }, emptyScenePromptStats());
}

function scenePromptStats(node, seen = new Set(), memo = new Map()) {
    if (!sceneComputedQueryKeys) return withSceneComputedQuery(() => scenePromptStats(node, seen, memo));
    if (!node || seen.has(node.id)) {
        return emptyScenePromptStats();
    }
    const cacheKey = scenePromptSourceCacheKey(node);
    if (cacheKey && node.scenePromptTotalCache?.cacheKey === cacheKey) {
        return node.scenePromptTotalCache.stats;
    }
    if (cacheKey && memo.has(cacheKey)) {
        return memo.get(cacheKey);
    }

    seen.add(node.id);
    const finish = (stats) => {
        const result = sceneStatsResult(stats);
        if (cacheKey) {
            memo.set(cacheKey, result);
            node.scenePromptTotalCache = { cacheKey, stats: result };
        }
        return result;
    };

    if (isSceneNodeMuted(node)) {
        return finish(emptyScenePromptStats());
    }
    if (isSceneNodeBypassed(node)) {
        const bypassSource = sceneBypassInputSource(node);
        return finish(bypassSource ? scenePromptStatsForLinkedSource(node, sceneBypassInputName(node), bypassSource, new Set(seen), memo) : emptyScenePromptStats());
    }
    if (nodeClassName(node) === "SceneExpandedMatrix") return finish({ ...emptyScenePromptStats(), error: SCENE_VARIABLE_COUNT_DEFERRED });

    const settingsError = scenePromptSettingsError(node);
    if (settingsError) return finish({ ...emptyScenePromptStats(), error: settingsError });
    const upstream = scenePromptInputSource(node);
    const upstreamStats = upstream ? scenePromptStatsForLinkedSource(node, isSceneSwitch(node) ? sceneLiveSwitchSelection(node) : "scene_prompt", upstream, new Set(seen), memo) : null;
    if (isSceneSwitch(node) || isScenePromptGateNode(node) || nodeClassName(node) === "ScenePromptSetter" || nodeClassName(node) === "ScenePromptGetter") {
        return finish(upstreamStats || emptyScenePromptStats());
    }
    if (isScenePresetInputNode(node)) return finish(upstreamStats || sceneStatsSeed());
    if (upstreamStats?.hasCountHold)
        return finish(sceneScheduleForNode(node).stats);
    if (isScenePromptRandomRouteNode(node) || (upstream && sceneRandomRouteInNode(upstream) && !isScenePromptJoinNode(node))) {
        return finish(sceneScheduleForNode(node).stats);
    }
    if (isScenePromptMergeNode(node) && connectedScenePromptSourcesForMerge(node)
        .some(({ input, source }) => sceneGetterSavedOutput(node, input?.name, source) || sceneRandomRouteInNode(source) || scenePromptStats(source, new Set(seen), memo).hasCountHold))
        return finish(sceneScheduleForNode(node).stats);
    if (isScenePromptNode(node)) {
        return finish(upstreamStats || sceneStatsSeed());
    }
    if (isPromptMatrixNode(node)) {
        if (matrixLinesForNode(node).some(row => row.row_kind === "preset")) return finish(sceneScheduleForNode(node).stats);
        const matrixCount = matrixLinesForNode(node).length;
        const base = upstreamStats || sceneStatsSeed();
        return finish(matrixCount || matrixConfiguredLineCount(node) ? sceneStatsMatrix(base, matrixCount) : base);
    }
    if (isScenePathNode(node)) {
        return finish(upstreamStats || sceneStatsSeed());
    }
    if (isScenePromptMergeNode(node)) {
        const sources = connectedScenePromptSourcesForMerge(node).map((entry) => entry.source);
        const firstSource = sources[0] || null;
        const secondSource = sources[1] || null;
        const first = firstSource ? scenePromptStats(firstSource, new Set(seen), memo) : sceneStatsSeed();
        const second = secondSource ? scenePromptStats(secondSource, new Set(seen), memo) : sceneStatsSeed();
        return finish(sceneStatsMerge(first, second));
    }
    if (isScenePromptDeleteNode(node)) {
        return finish(upstreamStats || sceneStatsSeed());
    }
    if (isScenePromptReverseNode(node)) {
        return finish(upstreamStats || emptyScenePromptStats());
    }
    if (isScenePromptCounterNode(node)) {
        const base = upstreamStats || sceneStatsSeed();
        if (!scenePromptCounterDownstreamEnabled(node) || (upstream && sceneQueueBoundaryInNode(upstream))) {
            return finish(sceneScheduleForNode(node).stats);
        }
        return finish(sceneStatsCount(base, scenePromptCounterCount(node)));
    }
    if (isScenePromptJoinNode(node)) {
        return finish(sceneScheduleForNode(node).stats);
    }
    if (isSceneEmptyLatentNode(node)) {
        const base = upstreamStats || sceneStatsSeed();
        return finish(sceneStatsWithLatent(base, sceneEmptyLatentConfig(node).batch_size));
    }
    if (isScenePresetReferenceNode(node)) {
        const presetId = String(findWidget(node, "preset_id")?.value || "").trim();
        const base = upstreamStats || sceneStatsSeed();
        const presetGraph = scenePresetGraphNodes(node.scenePresetGraph || scenePresetDisplayGraphs.get(presetId));
        if (sceneQueueBoundaryInNode(node) || Object.values(presetGraph || {}).some((entry) => entry?.class_type === "ScenePromptRandomRoute"))
            return finish(sceneScheduleForNode(node).stats);
        return finish(scenePresetStats(presetId, base, new Set(), node.scenePresetGraph || null, sceneLiveReferenceSwitchValues(node, node.scenePresetGraph || scenePresetDisplayGraphs.get(String(findWidget(node, "preset_id")?.value || "")))));
    }
    if (isScenePromptCallbackNode(node)) {
        return finish(upstreamStats || sceneStatsSeed());
    }
    if (isSceneApplyModelNode(node) || isSceneApplyLoraNode(node) || nodeClassName(node) === "ScenePromptLLM") {
        return finish(upstreamStats || sceneStatsSeed());
    }
    return finish(emptyScenePromptStats());
}

function scenePromptInputNumber(input) {
    const match = String(input?.name || "").match(/^scene_prompt(\d+)$/u);
    return match ? Number.parseInt(match[1], 10) : null;
}

function scenePromptQueueInputIndexes(node) {
    return (node.inputs || [])
        .map((input, index) => ({ input, index }))
        .filter(({ input }) => /^scene_prompt\d+$/u.test(String(input?.name || "")))
        .sort((a, b) => scenePromptInputNumber(a.input) - scenePromptInputNumber(b.input));
}

function labelScenePromptInput(input, index) {
    if (!input) {
        return;
    }
    const label = `scene_prompt${index}`;
    input.label = label;
    input.display_name = label;
    input.localized_name = label;
}

function syncScenePromptQueueInputs(node) {
    if (!node) {
        return;
    }
    for (const input of node.inputs || []) {
        const inputIndex = scenePromptInputNumber(input);
        if (inputIndex) {
            labelScenePromptInput(input, inputIndex);
        }
    }
}

function connectedScenePromptSourcesForQueue(node) {
    const graph = node?.graph || app.graph;
    return scenePromptQueueInputIndexes(node)
        .map(({ input }) => {
            const source = resolveLinkedSourceFromInput(graph, input).source;
            return {
                input,
                source: source && isScenePromptSourceNode(source) ? source : null,
            };
        })
        .filter(({ source }) => !!source);
}

// The preview stores a schedule, never one object per generated batch. Each
// top-level unit has the same Count boundary as the execution plan.
function sceneSchedulePlan(units = [], boundary = false, randomGuards = []) {
    const stats = units.reduce((sum, unit) => ({
        rows: sceneStatSum(sum.rows, unit.rows),
        total: sceneStatSum(sum.total, unit.total),
        totalImages: sceneStatSum(sum.totalImages, unit.totalImages),
        unsetBatches: sceneStatSum(sum.unsetBatches, unit.unsetBatches),
    }), emptyScenePromptStats());
    const plan = { units, stats: sceneStatsResult(stats), boundary, randomGuards };
    if (units.some(sceneCountHasHold)) {
        Object.defineProperty(plan, "hasCountHold", { value: true });
        Object.defineProperty(plan.stats, "hasCountHold", { value: true });
    }
    return plan;
}

function sceneCountHasHold(unit) {
    if (!Object.hasOwn(unit, "hasCountHold")) {
        const held = unit.kind === "count_hold" || !!(unit.unit && sceneCountHasHold(unit.unit))
            || !!unit.plan?.hasCountHold || !!unit.left?.hasCountHold || !!unit.right?.hasCountHold
            || !!unit.plans?.some((plan) => plan.hasCountHold);
        Object.defineProperty(unit, "hasCountHold", { value: held });
    }
    return unit.hasCountHold;
}

function sceneCountPolicyAdd(first, second, subtract = false) {
    return first.map((value, index) => value === null || second[index] === null ? null
        : value + (subtract ? -1 : 1) * second[index]);
}

function sceneCountPolicyProduct(first, second) {
    const multiply = (a, b) => a === 0 || b === 0 ? 0 : a === null || b === null ? null : a * b;
    const ownImages = multiply(first[0], second[1] === null || second[2] === null ? null : second[1] - second[2]);
    const inheritedImages = multiply(first[1], second[2]);
    return [multiply(first[0], second[0]), ownImages === null || inheritedImages === null ? null : ownImages + inheritedImages,
        multiply(first[2], second[2])];
}

function sceneCountPlanPolicy(plan) {
    return plan.units.reduce((sum, unit) => sceneCountUnitPolicy(unit)
        .map((part, index) => sceneCountPolicyAdd(sum[index], part)), [[0, 0, 0], [0, 0, 0], [0, 0, 0]]);
}

function sceneCountUnitPolicy(unit) {
    if (Object.hasOwn(unit, "countPolicy")) return unit.countPolicy;
    const zero = [0, 0, 0];
    const totals = (source) => [source.total, source.totalImages, source.unsetBatches];
    const total = totals(unit);
    let result;
    if (["run", "tail", "row_product"].includes(unit.kind)) result = [zero, zero, total];
    else if (unit.kind === "count_hold") result = [total, zero, zero];
    else if (unit.kind === "sequence") result = sceneCountPlanPolicy(unit.plan);
    else if (unit.kind === "alternate") result = unit.plans.reduce((sum, plan) =>
        sceneCountPlanPolicy(plan).map((part, index) => sceneCountPolicyAdd(sum[index], part)), [zero, zero, zero]);
    else if (unit.kind === "random_choice") {
        const parts = unit.plans.map(sceneCountPlanPolicy);
        result = parts[0].map((part, index) => part.map((value, metric) =>
            parts.every((policy) => policy[index][metric] === value) ? value : null));
    } else if (unit.kind === "product") {
        const left = sceneCountPlanPolicy(unit.left), right = sceneCountPlanPolicy(unit.right);
        const free = sceneCountPolicyProduct(left[2], right[2]);
        const nonstrict = sceneCountPolicyProduct(sceneCountPolicyAdd(totals(unit.left.stats), left[0], true),
            sceneCountPolicyAdd(totals(unit.right.stats), right[0], true));
        result = [sceneCountPolicyAdd(total, nonstrict, true), sceneCountPolicyAdd(nonstrict, free, true), free];
    } else {
        const child = unit.unit ? sceneCountUnitPolicy(unit.unit) : sceneCountPlanPolicy(unit.plan);
        if (unit.kind === "fixed") result = [child[0], sceneCountPolicyAdd(total, child[0], true), zero];
        else if (unit.kind === "count_scale") result = unit.factor === 0 ? [child[0], zero, zero]
            : [child[0], child[1], child[2].map((value) => value === null ? null : value * unit.factor)];
        else if (unit.kind === "map") result = unit.latentSize == null ? child
            : child.map((part) => [part[0], part[0] === null ? null : part[0] * unit.latentSize, 0]);
        else {
            const factor = ["matrix", "matrix_rows"].includes(unit.kind) ? unit.matrixRows.length : unit.factor;
            result = child.map((part) => factor === 0 ? zero : part.map((value) => value === null ? null : value * factor));
        }
    }
    Object.defineProperty(unit, "countPolicy", { value: result });
    return result;
}

function sceneCountPrefixPlan(plan, end, memo = new Map()) {
    let result = [0, 0, 0];
    for (const unit of plan.units) {
        const length = Math.min(end, unit.total);
        const prefix = sceneCountPrefixUnit(unit, length, memo);
        result = result.map((value, index) => value + prefix[index]);
        end -= length;
        if (!end) break;
    }
    return result;
}

function sceneCountPrefixUnit(unit, end, memo = new Map()) {
    let values = memo.get(unit);
    if (!values) memo.set(unit, values = new Map());
    const key = `prefix:${end}`;
    if (!values.has(key)) values.set(key, sceneCountPrefixUnitUncached(unit, end, memo));
    const entry = values.get(key);
    return [...entry];
}

function sceneCountPrefixUnitUncached(unit, end, memo) {
    if (!end) return [0, 0, 0];
    const add = (first, second) => first.map((value, index) => value + second[index]);
    if (["run", "tail", "row_product"].includes(unit.kind)) return [0, 0, end];
    if (unit.kind === "count_hold") return [end, 0, 0];
    if (unit.kind === "sequence") return sceneCountPrefixPlan(unit.plan, end, memo);
    // Preview retains the existing Random placeholder. Use the same arm for its
    // prefix and ordinal mapping; execution selects the seeded arm in Python.
    if (unit.kind === "random_choice") return sceneCountPrefixPlan(unit.plans[0], end, memo);
    if (unit.kind === "alternate") {
        const sizes = unit.plans.map((plan) => plan.stats.total), block = unit.blockSize;
        let low = 0, high = Math.ceil(Math.max(0, ...sizes) / block);
        const start = (round) => Math.min(Number.MAX_SAFE_INTEGER, round * block);
        const through = (round) => sizes.reduce((sum, size) => sum + Math.min(size, start(round)), 0);
        while (low < high) {
            const middle = low + Math.floor((high - low + 1) / 2);
            if (through(middle) <= end) low = middle;
            else high = middle - 1;
        }
        let remaining = end - through(low), result = [0, 0, 0];
        unit.plans.forEach((plan, index) => {
            const from = Math.min(sizes[index], start(low));
            const within = Math.min(remaining, block, sizes[index] - from);
            result = add(result, sceneCountPrefixPlan(plan, from + within, memo));
            remaining -= within;
        });
        return result;
    }
    if (unit.kind === "product") {
        const length = unit.right.stats.total;
        const full = Math.floor(end / length), within = end % length;
        const left = sceneCountPrefixPlan(unit.left, full, memo), right = sceneCountPrefixPlan(unit.right, length, memo);
        const result = [0, 0, 0];
        for (let a = 0; a < 3; a += 1) for (let b = 0; b < 3; b += 1) result[Math.min(a, b)] += left[a] * right[b];
        if (within) {
            const after = sceneCountPrefixPlan(unit.left, full + 1, memo), prefix = sceneCountPrefixPlan(unit.right, within, memo);
            for (let a = 0; a < 3; a += 1) for (let b = 0; b < 3; b += 1) result[Math.min(a, b)] += (after[a] - left[a]) * prefix[b];
        }
        return result;
    }
    if (unit.kind === "count_scale") {
        if (unit.factor === 0) return [end, 0, 0];
        const first = Math.min(end, unit.unit.total), result = sceneCountPrefixUnit(unit.unit, first, memo);
        result[2] += end - first;
        return result;
    }
    if (unit.kind === "fixed") {
        const strict = sceneCountPrefixUnit(unit.unit, end, memo)[0];
        return [strict, end - strict, 0];
    }
    if (unit.kind === "map") return sceneCountPrefixUnit(unit.unit, end, memo);
    if (unit.kind === "repeat") {
        const length = unit.unit.total, cycles = Math.floor(end / length);
        return add(sceneCountPrefixUnit(unit.unit, length, memo).map((value) => value * cycles), sceneCountPrefixUnit(unit.unit, end % length, memo));
    }
    if (unit.kind === "matrix_rows") {
        const size = unit.matrixRows.length, probe = Math.floor((end - 1) / size);
        const entry = sceneScheduleAtUnit(unit.unit, probe, memo);
        const start = probe - entry.repeatIndex + 1;
        const before = sceneCountPrefixUnit(unit.unit, start, memo);
        const after = sceneCountPrefixUnit(unit.unit, start + 1, memo);
        return before.map((value, index) => value * size + (after[index] - value) * (end - start * size));
    }
    const factor = unit.kind === "matrix" ? unit.matrixRows.length : unit.factor;
    const full = Math.floor(end / factor), within = end % factor;
    const prefix = unit.unit ? sceneCountPrefixUnit(unit.unit, full, memo) : sceneCountPrefixPlan(unit.plan, full, memo);
    const after = within ? unit.unit ? sceneCountPrefixUnit(unit.unit, full + 1, memo) : sceneCountPrefixPlan(unit.plan, full + 1, memo) : prefix;
    return prefix.map((value, index) => value * factor + (after[index] - value) * within);
}

function sceneCountEligibleIndex(unit, ordinal, policy, memo = new Map()) {
    let low = 0, high = unit.total;
    while (low < high) {
        const middle = low + Math.floor((high - low) / 2);
        if (sceneCountPrefixUnit(unit, middle + 1, memo)[policy] <= ordinal) low = middle + 1;
        else high = middle;
    }
    return low;
}

function sceneScheduleRun(entry) {
    const count = sceneStatNumber(entry.count ?? 1);
    const batchSize = sceneStatNumber(entry.row?.latent?.batch_size ?? 1);
    return {
        kind: "run", entry, total: count, totalImages: sceneStatProduct(count, batchSize),
        unsetBatches: entry.row?.latent ? 0 : count, rows: 1,
    };
}

function sceneScheduleWrapper(kind, unit, factor = 1) {
    if (kind === "repeat" && unit.kind === "run") {
        return sceneScheduleRun({ ...unit.entry, count: sceneStatProduct(unit.total, factor) });
    }
    if (kind === "repeat" && unit.kind !== "fixed" && !sceneScheduleHasComposite({ units: [unit] })) {
        kind = "row_repeat";
        if (unit.kind === kind) {
            factor = sceneStatProduct(unit.factor, factor);
            unit = unit.unit;
        }
    }
    return {
        kind, unit, factor, total: sceneStatProduct(unit.total, factor),
        totalImages: sceneStatProduct(unit.totalImages, factor),
        unsetBatches: sceneStatProduct(unit.unsetBatches, factor), rows: unit.rows,
    };
}

function sceneScheduleRepeatEach(plan, factor) {
    return sceneSchedulePlan([{ kind: "repeat_each", plan, factor,
        total: sceneStatProduct(plan.stats.total, factor),
        totalImages: sceneStatProduct(plan.stats.totalImages, factor),
        unsetBatches: sceneStatProduct(plan.stats.unsetBatches, factor),
        rows: plan.stats.rows }], plan.boundary, plan.randomGuards);
}

function sceneScheduleSequence(plan) {
    return { kind: "sequence", plan, ...plan.stats };
}

function sceneScheduleAlternate(plans, blockSize) {
    const stats = sceneSchedulePlan(plans.flatMap((plan) => plan.units)).stats;
    return { kind: "alternate", plans, blockSize, ...stats };
}

function sceneScheduleError(message) {
    const plan = sceneSchedulePlan();
    plan.stats = { ...plan.stats, error: message };
    return plan;
}

function sceneRandomGuard(plan) {
    return plan?.randomGuards?.at(-1) || null;
}

function sceneRandomChoicePlan(plans, queueBoundary = true) {
    const first = plans[0];
    const unit = { kind: "random_choice", plans,
        total: first.stats.total, totalImages: first.stats.totalImages,
        unsetBatches: first.stats.unsetBatches, rows: first.stats.rows };
    return sceneSchedulePlan([unit], queueBoundary || plans.some((plan) => plan.boundary), first.randomGuards.slice(0, -1));
}

function sceneRandomZeroArm(plan) {
    const guard = sceneRandomGuard(plan);
    return guard && guard.weights[guard.armIndex] === 0;
}

function sceneRandomJoinReady(plans) {
    const gate = sceneRandomGuard(plans[0]);
    if (!gate || !plans.every((plan) => sceneRandomGuard(plan)?.gateId === gate.gateId)) return false;
    const parent = JSON.stringify(plans[0].randomGuards.slice(0, -1));
    if (!plans.every((plan) => JSON.stringify(plan.randomGuards.slice(0, -1)) === parent
        && JSON.stringify(sceneRandomGuard(plan).weights) === JSON.stringify(gate.weights))) return false;
    const expected = gate.weights.map((weight, index) => weight > 0 ? index : -1).filter((index) => index >= 0);
    const actual = plans.map((plan) => sceneRandomGuard(plan).armIndex);
    return plans.every((plan) => ["rows", "total", "totalImages", "unsetBatches"]
        .every((key) => plan.stats[key] === plans[0].stats[key]))
        && expected.length === actual.length && new Set(actual).size === expected.length
        && expected.every((index) => actual.includes(index));
}

function sceneScheduleAtUnit(unit, index, memo = new Map()) {
    let values = memo.get(unit);
    if (!values) memo.set(unit, values = new Map());
    const key = `select:${index}`;
    if (!values.has(key)) values.set(key, sceneScheduleAtUnitUncached(unit, index, memo));
    const entry = values.get(key);
    return entry ? { ...entry } : null;
}

function sceneScheduleAtUnitUncached(unit, index, memo) {
    if (unit.kind === "run") return { ...unit.entry, repeatIndex: index + 1 };
    if (unit.kind === "sequence") return sceneScheduleAt(unit.plan, index, memo);
    if (unit.kind === "random_choice") return { parts: ["ランダム候補"], count: 1, row: emptyMatrixRow() };
    if (unit.kind === "repeat_each") return sceneScheduleAt(unit.plan, Math.floor(index / unit.factor), memo);
    if (unit.kind === "count_hold") return sceneScheduleAtUnit(unit.unit, index, memo);
    if (unit.kind === "count_scale") {
        const child = unit.unit;
        if (unit.factor === 0) return sceneScheduleAtUnit(child, sceneCountEligibleIndex(child, index, 0, memo), memo);
        if (index < child.total) return sceneScheduleAtUnit(child, index, memo);
        const free = sceneCountPrefixUnit(child, child.total, memo)[2];
        return sceneScheduleAtUnit(child, sceneCountEligibleIndex(child, (index - child.total) % free, 2, memo), memo);
    }
    if (unit.kind === "repeat" || unit.kind === "fixed") {
        return unit.unit.total ? sceneScheduleAtUnit(unit.unit, index % unit.unit.total, memo) : null;
    }
    if (unit.kind === "map") return unit.transform(sceneScheduleAtUnit(unit.unit, index, memo));
    if (unit.kind === "row_repeat") {
        const entry = sceneScheduleAtUnit(unit.unit, Math.floor(index / unit.factor), memo);
        return entry && { ...entry, count: sceneStatProduct(entry.count, unit.factor),
            repeatIndex: (entry.repeatIndex - 1) * unit.factor + index % unit.factor + 1 };
    }
    if (unit.kind === "matrix" || unit.kind === "matrix_rows") {
        const rows = unit.matrixRows;
        const probe = Math.floor(index / rows.length);
        const entry = sceneScheduleAtUnit(unit.unit, probe, memo);
        if (!entry) return null;
        const local = index - (probe - entry.repeatIndex + 1) * rows.length;
        const matrixIndex = unit.kind === "matrix_rows" ? Math.floor(local / entry.count) : index % rows.length;
        const matrixRow = rows[matrixIndex];
        const label = matrixLineLabel(matrixRow);
        const row = entry?.row || emptyMatrixRow();
        return entry && {
            ...entry, repeatIndex: unit.kind === "matrix_rows" ? local % entry.count + 1 : entry.repeatIndex,
            parts: [...(entry.parts || []), label],
            row: { ...row, labels: [...(row.labels || []), label], path_parts: [...(row.path_parts || [])] },
        };
    }
    if (unit.kind === "row_product") {
        const rightTotal = unit.right.stats.total;
        const leftProbe = Math.floor(index / rightTotal), left = sceneScheduleAt(unit.left, leftProbe, memo);
        if (!left) return null;
        const local = index - (leftProbe - left.repeatIndex + 1) * rightTotal;
        const rightProbe = Math.floor(local / left.count), right = sceneScheduleAt(unit.right, rightProbe, memo);
        return right && { ...mergeScenePromptEntryPair(left, right),
            repeatIndex: local - (rightProbe - right.repeatIndex + 1) * left.count + 1 };
    }
    if (unit.kind === "product") {
        const rightCount = unit.right.stats.total;
        if (!rightCount) return null;
        const left = sceneScheduleAt(unit.left, Math.floor(index / rightCount), memo);
        const right = sceneScheduleAt(unit.right, index % rightCount, memo);
        return left && right ? mergeScenePromptEntryPair({ ...left, count: 1 }, { ...right, count: 1 }) : null;
    }
    if (unit.kind === "alternate") {
        const sizes = unit.plans.map((plan) => plan.stats.total);
        const k = unit.blockSize;
        let low = 0;
        let high = Math.ceil(Math.max(0, ...sizes) / k);
        const roundStart = (round) => round > Math.floor(Number.MAX_SAFE_INTEGER / k)
            ? Number.MAX_SAFE_INTEGER : k * round;
        const through = (round) => sizes.reduce((sum, size) =>
            sum + Math.min(Number.MAX_SAFE_INTEGER - sum, size, roundStart(round)), 0);
        while (low < high) {
            const middle = Math.floor((low + high + 1) / 2);
            if (through(middle) <= index) low = middle;
            else high = middle - 1;
        }
        let offset = index - through(low);
        for (let socket = 0; socket < sizes.length; socket += 1) {
            const start = roundStart(low);
            const available = Math.min(k, Math.max(0, sizes[socket] - start));
            if (offset < available) return sceneScheduleAt(unit.plans[socket], start + offset, memo);
            offset -= available;
        }
    }
    return null;
}

function sceneScheduleAt(plan, index, memo = new Map()) {
    if (!Number.isSafeInteger(index) || index < 0 || index >= plan.stats.total) return null;
    for (const unit of plan.units) {
        if (index < unit.total) return sceneScheduleAtUnit(unit, index, memo);
        index -= unit.total;
    }
    return null;
}

function sceneSchedulePrefix(plan, limit) {
    const entries = [];
    for (let index = 0, end = Math.min(limit, plan.stats.total); index < end; index += 1) {
        const entry = sceneScheduleAt(plan, index);
        if (entry) entries.push({ ...entry, count: 1, display_parts: sceneQueueDisplayPartsForEntry(entry) });
    }
    return entries;
}

function sceneScheduleCount(plan, factor, enableDownstreamCount = true, promptTraceKind = "") {
    if (promptTraceKind === "whole" && factor === 1 && enableDownstreamCount === true) return plan;
    if (plan.stats.error) return plan;
    if (plan.randomGuards.length && !sceneRandomZeroArm(plan))
        return sceneScheduleError("ランダム分岐はOutputまたはQueueで合流してからCountを接続してください。");
    let units;
    const allStrict = plan.hasCountHold && sceneCountPlanPolicy(plan)[0]?.[0] === plan.stats.total;
    if (allStrict) units = plan.units;
    else {
        units = [];
        for (const unit of plan.units) {
            // Input-order siblings remain separate; composite units keep their cycle.
            const policy = plan.hasCountHold ? sceneCountUnitPolicy(unit) : null;
            const original = [unit.total, unit.totalImages, unit.unsetBatches];
            const matches = (values, expected) => values.every((value, index) => value === expected[index]);
            if (policy && matches(policy[0], original)) units.push(unit);
            else if (policy && !matches(policy[2], original)
                && !(unit.kind === "fixed" && matches(policy[0], [0, 0, 0]))) {
                const projection = policy[factor === 0 ? 0 : 2];
                if (projection.some((value) => value === null) && factor !== 1)
                    return sceneScheduleError("ランダム分岐の各経路のCount適用後の件数が一致しません。");
                const totals = factor === 1 ? original : factor === 0 ? projection : original
                    .map((value, index) => value + (factor - 1) * projection[index]);
                units.push({ kind: "count_scale", unit, factor, rows: unit.rows,
                    total: totals[0], totalImages: totals[1], unsetBatches: totals[2] });
            } else units.push(factor === 0 ? sceneScheduleWrapper("repeat", unit, 0)
                : unit.kind === "fixed" ? unit : sceneScheduleWrapper("repeat", unit, factor));
        }
    }
    if (!enableDownstreamCount && !allStrict) {
        const child = units.length === 1 ? units[0] : sceneScheduleSequence(sceneSchedulePlan(units));
        units = [{ kind: "count_hold", unit: child, total: child.total,
            totalImages: child.totalImages, unsetBatches: child.unsetBatches, rows: child.rows }];
    }
    return sceneSchedulePlan(units, plan.boundary, plan.randomGuards);
}

function sceneScheduleMap(plan, transform, latentSize = null) {
    if (plan.stats.error) return plan;
    const apply = (entry) => {
        const mapped = transform(entry);
        return latentSize === null ? mapped : { ...mapped,
            row: { ...mapped.row, latent: { ...mapped.row?.latent, batch_size: latentSize } } };
    };
    const mapUnit = (unit) => ["fixed", "count_hold"].includes(unit.kind)
        ? sceneScheduleWrapper(unit.kind, mapUnit(unit.unit))
        : unit.kind === "run" ? sceneScheduleRun(apply(unit.entry))
        : { kind: "map", unit, transform: apply, latentSize, total: unit.total,
            totalImages: latentSize === null ? unit.totalImages : sceneStatProduct(unit.total, latentSize),
            unsetBatches: latentSize === null ? unit.unsetBatches : 0, rows: unit.rows };
    return sceneSchedulePlan(plan.units.map(mapUnit), plan.boundary, plan.randomGuards);
}

function sceneScheduleMatrix(plan, matrixRows, configured = true) {
    if (plan.stats.error) return plan;
    if (plan.randomGuards.length && !sceneRandomZeroArm(plan))
        return sceneScheduleError("ランダム分岐はOutputまたはQueueで合流してからMatrixを接続してください。");
    if (!configured) return plan;
    if (!matrixRows.length) return sceneSchedulePlan([], plan.boundary, plan.randomGuards);
    const matrixEntry = (entry, matrixRow) => {
        const label = matrixLineLabel(matrixRow);
        const row = entry?.row || emptyMatrixRow();
        return { ...entry, parts: [...(entry.parts || []), label],
            row: { ...row, labels: [...(row.labels || []), label], path_parts: [...(row.path_parts || [])] } };
    };
    const mapUnit = (unit) => {
        if (["fixed", "count_hold"].includes(unit.kind)) return mapUnit(unit.unit)
            .map((child) => sceneScheduleWrapper(unit.kind, child));
        if (unit.kind === "run" && matrixRows.length === 1) return [sceneScheduleRun(matrixEntry(unit.entry, matrixRows[0]))];
        return [{
            kind: sceneScheduleHasComposite({ units: [unit] }) ? "matrix" : "matrix_rows", unit, matrixRows,
            total: sceneStatProduct(unit.total, matrixRows.length),
            totalImages: sceneStatProduct(unit.totalImages, matrixRows.length),
            unsetBatches: sceneStatProduct(unit.unsetBatches, matrixRows.length),
            rows: sceneStatProduct(unit.rows, matrixRows.length),
        }];
    };
    return sceneSchedulePlan(plan.units.flatMap(mapUnit), plan.boundary, plan.randomGuards);
}

function sceneScheduleHasComposite(plan) {
    const hasUnit = (unit) => unit.kind === "alternate" || unit.kind === "sequence" || unit.kind === "repeat_each"
        || unit.kind === "random_choice"
        || unit.kind === "count_hold" || unit.kind === "count_scale"
        || (unit.unit && hasUnit(unit.unit))
        || (unit.left && sceneScheduleHasComposite(unit.left))
        || (unit.right && sceneScheduleHasComposite(unit.right));
    return plan.units.some(hasUnit);
}

function sceneScheduleMerge(left, right) {
    if (left.stats.error) return left;
    if (right.stats.error) return right;
    if (sceneRandomZeroArm(left) && !right.randomGuards.length) return left;
    if (sceneRandomZeroArm(right) && !left.randomGuards.length) return right;
    if (left.randomGuards?.length || right.randomGuards?.length)
        return sceneScheduleError("ランダム分岐はOutputまたはQueueで合流してからMergeを接続してください。");
    const boundary = left.boundary || right.boundary;
    if (!left.stats.rows || !right.stats.rows) return sceneSchedulePlan([], boundary);
    if (left.units.length === 1 && right.units.length === 1) {
        const run = (unit) => {
            while (["fixed", "count_hold"].includes(unit.kind)) unit = unit.unit;
            if (unit.kind === "map") {
                const child = run(unit.unit);
                return child && unit.transform(child);
            }
            if (unit.total === 1) {
                if (unit.kind === "sequence" && unit.plan.units.length === 1) return run(unit.plan.units[0]);
                if (unit.kind === "alternate" && unit.plans.length === 1 && unit.plans[0].units.length === 1)
                    return run(unit.plans[0].units[0]);
            }
            return unit.kind === "run" ? unit.entry : null;
        };
        const first = run(left.units[0]), second = run(right.units[0]);
        if (first && second) {
            let result = sceneScheduleRun(mergeScenePromptEntryPair(first, second));
            if (left.hasCountHold || right.hasCountHold) result = sceneScheduleWrapper("count_hold", result);
            return sceneSchedulePlan([result], boundary);
        }
    }
    const l = left.stats;
    const r = right.stats;
    const composite = sceneScheduleHasComposite(left) || sceneScheduleHasComposite(right);
    const unit = { kind: composite ? "product" : "row_product", left, right,
        total: sceneStatProduct(l.total, r.total),
        totalImages: sceneStatSum(sceneStatProduct(l.total, r.totalImages - r.unsetBatches),
            sceneStatProduct(l.totalImages, r.unsetBatches)),
        unsetBatches: sceneStatProduct(l.unsetBatches, r.unsetBatches),
        rows: sceneStatProduct(l.rows, r.rows) };
    return sceneSchedulePlan([unit], boundary);
}

function sceneScheduleQueue(plans, socketNames, controls, queueBoundary = true) {
    const factor = controls.alternate_block_size ?? 1;
    if (!Number.isSafeInteger(factor) || factor < 1)
        return sceneScheduleError("Queueの1行の回数は1以上の整数で指定してください。");
    const invalid = plans.find((plan) => plan?.stats?.error);
    if (invalid) return invalid;
    const active = plans.some((plan) => sceneRandomGuard(plan))
        ? plans.filter((plan) => !sceneRandomZeroArm(plan)) : plans;
    if (!active.length && plans.length)
        return sceneScheduleError("ランダム分岐の0%を超える出力を同じQueueへ接続してください。");
    if (sceneRandomJoinReady(active)) return sceneRandomChoicePlan(active, queueBoundary);
    if (active.some((plan) => sceneRandomGuard(plan)))
        return sceneScheduleError("ランダム分岐の0%を超える出力を同じQueueへ接続してください。");
    if (!plans.length) {
        const seed = sceneScheduleRun({ parts: [], count: 1, row: emptyMatrixRow() });
        const repeated = factor === 1 ? seed : sceneScheduleRepeatEach(sceneSchedulePlan([seed]), factor).units[0];
        return sceneSchedulePlan([controls.downstream_count_mode === "fixed"
            ? sceneScheduleWrapper("fixed", repeated) : repeated], queueBoundary);
    }
    if (plans.some((plan) => plan.boundary)) return sceneSchedulePlan(plans.flatMap((plan) => plan.units), true);
    const adjusted = factor === 1 ? plans : plans.map((plan) => sceneScheduleRepeatEach(plan, factor));
    if (factor === 1 && controls.order_mode !== "alternate") {
        const units = adjusted.flatMap((plan) => plan.units);
        return sceneSchedulePlan(controls.downstream_count_mode === "fixed"
            ? units.map((unit) => sceneScheduleWrapper("fixed", unit)) : units, queueBoundary);
    }
    const cycle = controls.order_mode === "alternate"
        ? sceneScheduleAlternate(adjusted, factor)
        : sceneScheduleSequence(sceneSchedulePlan(adjusted.flatMap((plan) => plan.units)));
    return sceneSchedulePlan([controls.downstream_count_mode === "fixed"
        ? sceneScheduleWrapper("fixed", cycle) : cycle], queueBoundary);
}

function sceneScheduleMatrixPresets(base, rows, stack, instancePath, incoming) {
    if (base.stats.error) return base;
    if (incoming === null) return sceneScheduleError("接続されたスイッチ一式を確定できません。");
    const plans = [];
    for (const row of rows) {
        const seed = sceneSchedulePlan([sceneScheduleRun({ parts: [], count: 1, row: emptyMatrixRow() })]);
        let child = seed;
        if (row.row_kind === "preset") {
            if (!row.preset_id) return sceneScheduleError(`Matrix行「${row.name}」でPresetが選択されていません。`);
            if (stack.has(row.preset_id)) return sceneScheduleError(`Preset参照が循環しています: ${row.preset_id}`);
            if (!scenePresetDisplayGraphs.has(row.preset_id)) return sceneScheduleError(`Preset「${row.preset_id}」を読み込めません。`);
            const definition = scenePresetDisplayGraphs.get(row.preset_id);
            if (!sceneMatrixPreparedPresets.has(definition)) sceneMatrixPreparedPresets.set(definition,
                preparePresetReference({ widgets: [{ name: "preset_id", value: row.preset_id }] }, scenePresetDisplayGraphs).root);
            child = sceneScheduleForPreset(row.preset_id, seed, stack, sceneMatrixPreparedPresets.get(definition), `${instancePath}/rows/${row.row_id}`,
                resolveSceneSwitchSettings(incoming, row.switch_settings_json, scenePresetSwitchIds(definition)));
        }
        plans.push(sceneScheduleMatrix(child, [row], true));
    }
    return sceneScheduleMerge(base, sceneScheduleQueue(plans, plans.map((_, index) => `scene_prompt${index + 1}`), {}, false));
}

function sceneScheduleForPreset(presetId, upstream, stack = new Set(), preferredPreset = null, instancePath = String(presetId || ""), switchValues) {
    const id = String(presetId || "");
    const preset = preferredPreset || scenePresetDisplayGraphs.get(id);
    const nodes = scenePresetGraphNodes(preset);
    if (!nodes || stack.has(id)) return upstream || sceneSchedulePlan();
    const output = Object.values(nodes).find((entry) => entry?.class_type === "ScenePresetOutput");
    const root = apiLink(apiInput(output, "scene_prompt"));
    const nextStack = new Set(stack);
    nextStack.add(id);
    const memo = new Map();
    const visiting = new Set();
    const switches = createScenePresetSwitchContext(nodes, switchValues);
    const visit = (nodeId, outputSlot = 0) => {
        if (!nodeId) return null;
        const memoKey = `${nodeId}:${outputSlot}`;
        if (memo.has(memoKey)) return memo.get(memoKey);
        if (visiting.has(memoKey)) return sceneSchedulePlan();
        const entry = nodes[String(nodeId)];
        if (!entry) return null;
        visiting.add(memoKey);
        const source = (name) => {
            const link = apiInput(entry, name);
            return Array.isArray(link) && link.length === 2 ? visit(String(link[0]), Number(link[1]) || 0) : null;
        };
        let plan = null;
        try {
            if (entry.class_type === "ScenePresetInput") plan = outputSlot === 0
                ? upstream || sceneSchedulePlan([sceneScheduleRun({ parts: [], count: 1, row: emptyMatrixRow() })])
                : sceneScheduleError("BooleanとswitchesはScene Promptではありません。");
            else if (isSceneSwitch(entry)) plan = source(switches.selection(entry)) || sceneSchedulePlan();
            else if (entry.class_type === "ScenePromptGate")
                plan = (switches.scalar(entry, "enabled", "boolean", true) && source("scene_prompt")) || sceneSchedulePlan();
            else if (entry.class_type === "ScenePromptSetter" || entry.class_type === "ScenePromptGetter")
                plan = entry.class_type === "ScenePromptGetter" && outputSlot === 1
                    ? sceneScheduleError(SCENE_VARIABLE_COUNT_DEFERRED) : source("scene_prompt") || sceneSchedulePlan();
            else if (entry.class_type === "SceneExpandedMatrix") plan = sceneScheduleError(SCENE_VARIABLE_COUNT_DEFERRED);
            else if (["ScenePrompterQueue", "ScenePromptRandomRouteOutput"].includes(entry.class_type)) {
                const names = Array.from(SCENE_PROMPT_QUEUE_INPUT_NAMES).sort((a, b) => Number(a.slice(12)) - Number(b.slice(12)));
                const connected = names.map((name) => ({ name, plan: source(name) })).filter(({ plan: child }) => !!child);
                plan = entry.class_type === "ScenePromptRandomRouteOutput" && !connected.length
                    ? sceneScheduleError("Scene Prompt Random Route Output に経路が接続されていません。")
                    : sceneScheduleQueue(connected.map(({ plan: child }) => child), connected.map(({ name }) => name),
                        entry.class_type === "ScenePromptRandomRouteOutput" ? {} : Object.fromEntries(SCENE_QUEUE_CONTROL_NAMES.map((name) =>
                            [name, switches.scalar(entry, name, name === "alternate_block_size" ? "number" : "string",
                                SCENE_QUEUE_CONTROL_DEFAULTS[name])])), entry.class_type === "ScenePrompterQueue");
            } else if (entry.class_type === "ScenePromptCounter") {
                const base = source("scene_prompt") || sceneSchedulePlan([sceneScheduleRun({ parts: [], count: 1, row: emptyMatrixRow() })]);
                plan = sceneScheduleCount(base, clampSceneCount(switches.scalar(entry, "count", "number", 1), 1), switches.scalar(entry, "enable_downstream_count", "boolean", true), apiInput(entry, "prompt_trace_kind"));
            } else if (entry.class_type === "SceneEmptyLatent") {
                const base = source("scene_prompt") || sceneSchedulePlan([sceneScheduleRun({ parts: [], count: 1, row: emptyMatrixRow() })]);
                plan = base.randomGuards.length && !sceneRandomZeroArm(base)
                    ? sceneScheduleError("ランダム分岐はOutputまたはQueueで合流してからEmpty Latentを接続してください。")
                    : sceneScheduleMap(base, (item) => item, clampSceneCount(switches.scalar(entry, "batch_size", "number", 1), 1));
            } else if (entry.class_type === "ScenePresetReference") {
                plan = sceneScheduleForPreset(apiInput(entry, "preset_id"), source("scene_prompt"), nextStack,
                    preset?.scenePresetChildren?.get(String(nodeId)) || null, `${instancePath}/${nodeId}`, switches.childValues(entry, preset?.scenePresetChildren?.get(String(nodeId)) || scenePresetDisplayGraphs.get(String(apiInput(entry, "preset_id") || ""))));
            } else if (entry.class_type === "ScenePromptRandomRoute") {
                let weights;
                try { weights = JSON.parse(String(apiInput(entry, "weights_json") || "")); } catch { weights = null; }
                if (!Array.isArray(weights) || weights.length !== 10
                    || !weights.every((weight) => Number.isInteger(weight) && weight >= 0 && weight <= 10000)
                    || weights.reduce((sum, weight) => sum + weight, 0) !== 10000) {
                    plan = sceneScheduleError("ランダム分岐の確率の合計を100%にしてください。");
                } else {
                    const base = source("scene_prompt") || sceneSchedulePlan([sceneScheduleRun({ parts: [], count: 1, row: emptyMatrixRow() })]);
                    plan = base.stats.error ? base : !weights[outputSlot] ? sceneSchedulePlan([], base.boundary,
                        [...base.randomGuards, { gateId: `${instancePath}/${nodeId}`, armIndex: outputSlot, weights }])
                        : weights.filter((weight) => weight > 0).length === 1 && !apiInput(entry, "preserve_join") ? base
                            : sceneSchedulePlan(base.units, base.boundary,
                                [...base.randomGuards, { gateId: `${instancePath}/${nodeId}`, armIndex: outputSlot, weights }]);
                }
            } else if (entry.class_type === "ScenePrompterMerge") {
                const seed = () => sceneSchedulePlan([sceneScheduleRun({ parts: [], count: 1, row: emptyMatrixRow() })]);
                plan = sceneScheduleMerge(source("scene_prompt1") || seed(), source("scene_prompt2") || seed());
            } else if (entry.class_type === "SceneMatrix") {
                const base = source("scene_prompt") || sceneSchedulePlan([sceneScheduleRun({ parts: [], count: 1, row: emptyMatrixRow() })]);
                const configured = parseMatrixStateValue(apiInput(entry, "matrix_json")).sets;
                const enabled = configured.filter((row) => row.enabled);
                plan = enabled.some(row => row.row_kind === "preset")
                    ? sceneScheduleMatrixPresets(base, enabled, nextStack, `${instancePath}/${nodeId}`, switches.childValues(entry, preset?.scenePresetChildren?.get(String(nodeId)) || scenePresetDisplayGraphs.get(String(apiInput(entry, "preset_id") || ""))))
                    : sceneScheduleMatrix(base, enabled, configured.length > 0);
            } else if (entry.class_type === "ScenePrompter") {
                const base = source("scene_prompt") || sceneSchedulePlan([sceneScheduleRun({ parts: [], count: 1, row: emptyMatrixRow() })]);
                const title = String(apiInput(entry, "prompt_name") || "Scene Prompt");
                plan = sceneScheduleMap(base, (item) => item && ({ ...item, parts: [...(item.parts || []), title],
                    row: { ...(item.row || emptyMatrixRow()), labels: [...(item.row?.labels || []), title] } }));
            } else {
                plan = source("scene_prompt") || sceneSchedulePlan([sceneScheduleRun({ parts: [], count: 1, row: emptyMatrixRow() })]);
            }
        } catch (error) { plan = sceneScheduleError(error.message); }
        visiting.delete(memoKey);
        memo.set(memoKey, plan);
        return plan;
    };
    const outputLink = apiInput(output, "scene_prompt");
    return visit(root, Array.isArray(outputLink) ? Number(outputLink[1]) || 0 : 0) || sceneSchedulePlan();
}

function sceneScheduleForLinkedInput(node, name, seen = new Set()) {
    const resolved = resolveLinkedSourceFromInput(node?.graph || app.graph, linkedInput(node, name));
    return resolved.source && isScenePromptSourceNode(resolved.source)
        ? sceneScheduleForNode(resolved.source, seen, resolved.slot) : null;
}

function sceneScheduleForNode(node, seen = new Set(), outputSlot = 0) {
    if (!sceneComputedQueryKeys) return withSceneComputedQuery(() => sceneScheduleForNode(node, seen, outputSlot));
    if (!node || seen.has(node.id) || isSceneNodeMuted(node)) return sceneSchedulePlan();
    const cacheKey = `${scenePromptSourceCacheKey(node)}:${outputSlot}`;
    if (cacheKey && node.sceneQueueScheduleCache?.cacheKey === cacheKey) return node.sceneQueueScheduleCache.plan;
    seen.add(node.id);
    const finish = (plan) => {
        if (cacheKey) node.sceneQueueScheduleCache = { cacheKey, plan };
        return plan;
    };
    if (isSceneNodeBypassed(node)) return finish(sceneScheduleForLinkedInput(node, sceneBypassInputName(node), seen) || sceneSchedulePlan());
    if (nodeClassName(node) === "SceneExpandedMatrix") return finish(sceneScheduleError(SCENE_VARIABLE_COUNT_DEFERRED));
    const settingsError = scenePromptSettingsError(node);
    if (settingsError) return finish(sceneScheduleError(settingsError));
    if (isSceneSwitch(node)) return finish(sceneScheduleForLinkedInput(node, sceneLiveSwitchSelection(node), new Set(seen)) || sceneSchedulePlan());
    if (isScenePromptGateNode(node)) return finish((scenePromptGateEnabled(node)
        && sceneScheduleForLinkedInput(node, "scene_prompt", new Set(seen))) || sceneSchedulePlan());
    if (nodeClassName(node) === "ScenePromptSetter" || nodeClassName(node) === "ScenePromptGetter") {
        return finish(nodeClassName(node) === "ScenePromptGetter" && outputSlot === 1
            ? sceneScheduleError(SCENE_VARIABLE_COUNT_DEFERRED)
            : sceneScheduleForLinkedInput(node, "scene_prompt", new Set(seen)) || sceneSchedulePlan());
    }
    if (isScenePresetInputNode(node)) return finish(outputSlot === 0
        ? sceneScheduleForLinkedInput(node, "scene_prompt", new Set(seen))
            || sceneSchedulePlan([sceneScheduleRun({ parts: [], count: 1, row: emptyMatrixRow() })])
        : sceneScheduleError("BooleanとswitchesはScene Promptではありません。"));
    if (isScenePromptRandomRouteNode(node)) {
        if (!sceneRandomWeightsValid(node)) return finish(sceneScheduleError("ランダム分岐の確率の合計を100%にしてください。"));
        const weights = sceneRandomWeights(node);
        const base = sceneScheduleForLinkedInput(node, "scene_prompt", new Set(seen))
            || sceneSchedulePlan([sceneScheduleRun({ parts: [], count: 1, row: emptyMatrixRow() })]);
        if (base.stats.error) return finish(base);
        if (!weights[outputSlot]) return finish(sceneSchedulePlan([], base.boundary,
            [...base.randomGuards, { gateId: String(node.id), armIndex: outputSlot, weights }]));
        if (weights.filter((weight) => weight > 0).length === 1 && !findWidget(node, "preserve_join")?.value)
            return finish(base);
        return finish(sceneSchedulePlan(base.units, base.boundary,
            [...base.randomGuards, { gateId: String(node.id), armIndex: outputSlot, weights }]));
    }
    if (isScenePromptJoinNode(node)) {
        const sources = connectedScenePromptSourcesForQueue(node);
        if (isScenePromptRandomRouteOutputNode(node) && !sources.length)
            return finish(sceneScheduleError("Scene Prompt Random Route Output に経路が接続されていません。"));
        const plans = sources.map(({ input }) => sceneScheduleForLinkedInput(node, input.name, new Set(seen)));
        const controls = isScenePromptRandomRouteOutputNode(node) ? {} : Object.fromEntries(
            SCENE_QUEUE_CONTROL_NAMES.map((name) => [name, findWidget(node, name)?.value ?? SCENE_QUEUE_CONTROL_DEFAULTS[name]]));
        if (isScenePromptQueueNode(node)) {
            for (const name of SCENE_QUEUE_CONTROL_NAMES) {
                const linked = scenePrimitiveInputValue(node, name, name === "alternate_block_size" ? "number" : "string");
                if (linked !== undefined) controls[name] = linked;
            }
        }
        return finish(sceneScheduleQueue(plans, sources.map(({ input }) => input.name), controls, isScenePromptQueueNode(node)));
    }
    const upstream = scenePromptInputSource(node);
    if (isPromptMatrixNode(node) && matrixLinesForNode(node).some(row => row.row_kind === "preset")) {
        const base = sceneScheduleForLinkedInput(node, "scene_prompt", new Set(seen))
            || sceneSchedulePlan([sceneScheduleRun({ parts: [], count: 1, row: emptyMatrixRow() })]);
        return finish(sceneScheduleMatrixPresets(base, matrixLinesForNode(node), new Set(), String(node.id),
            sceneLiveSwitchValue(node, "switches", "bundle")));
    }
    if (isScenePromptCounterNode(node)) {
        const base = upstream ? sceneScheduleForLinkedInput(node, "scene_prompt", new Set(seen))
            : sceneSchedulePlan([sceneScheduleRun({ parts: [], count: 1, row: emptyMatrixRow() })]);
        return finish(sceneScheduleCount(base, scenePromptCounterCount(node), scenePromptCounterDownstreamEnabled(node), node.properties?.scene_prompt_trace_kind));
    }
    if (isScenePresetReferenceNode(node)) {
        const base = upstream ? sceneScheduleForLinkedInput(node, "scene_prompt", new Set(seen))
            : sceneSchedulePlan([sceneScheduleRun({ parts: [], count: 1, row: emptyMatrixRow() })]);
        return finish(sceneScheduleForPreset(findWidget(node, "preset_id")?.value, base,
            new Set(), node.scenePresetGraph || null, String(node.id), sceneLiveReferenceSwitchValues(node, node.scenePresetGraph || scenePresetDisplayGraphs.get(String(findWidget(node, "preset_id")?.value || "")))));
    }
    if (isScenePromptMergeNode(node)) {
        const sources = connectedScenePromptSourcesForMerge(node);
        const seed = () => sceneSchedulePlan([sceneScheduleRun({ parts: [], count: 1, row: emptyMatrixRow() })]);
        const left = sources[0]?.source ? sceneScheduleForLinkedInput(node, "scene_prompt1", new Set(seen)) : seed();
        const right = sources[1]?.source ? sceneScheduleForLinkedInput(node, "scene_prompt2", new Set(seen)) : seed();
        return finish(sceneScheduleMerge(left, right));
    }
    const heldUpstream = upstream && scenePromptStats(upstream).hasCountHold;
    if (isPromptMatrixNode(node) && upstream && (heldUpstream || sceneQueueBoundaryInNode(upstream) || sceneRandomRouteInNode(upstream))) {
        const base = sceneScheduleForLinkedInput(node, "scene_prompt", new Set(seen));
        const matrixRows = matrixLinesForNode(node);
        return finish(sceneScheduleMatrix(base, matrixRows, matrixRows.length > 0 || matrixConfiguredLineCount(node) > 0));
    }
    if (upstream && (heldUpstream || sceneQueueBoundaryInNode(upstream) || sceneRandomRouteInNode(upstream))) {
        const base = sceneScheduleForLinkedInput(node, "scene_prompt", new Set(seen));
        if (base.stats.error) return finish(base);
        if (isSceneEmptyLatentNode(node) && base.randomGuards.length && !sceneRandomZeroArm(base))
            return finish(sceneScheduleError("ランダム分岐はOutputまたはQueueで合流してからEmpty Latentを接続してください。"));
        if (isScenePromptNode(node) || isScenePathNode(node) || isSceneEmptyLatentNode(node)) {
            const transform = (entry) => {
                if (!entry) return null;
                const row = entry.row || emptyMatrixRow();
                if (isScenePromptNode(node)) {
                    const title = scenePromptTitle(node);
                    return { ...entry, parts: [...(entry.parts || []), title], row: { ...row, labels: [...(row.labels || []), title] } };
                }
                if (isScenePathNode(node)) return { ...entry, row: { ...row, path_parts: appendScenePathPart(row.path_parts || [], scenePathLabel(node), normalizePathMode(scenePrimitiveInputValue(node, "path_mode", "string") ?? findWidget(node, "path_mode")?.value)) } };
                return { ...entry, row: { ...row, latent: sceneEmptyLatentConfig(node) } };
            };
            return finish(sceneScheduleMap(base, transform,
                isSceneEmptyLatentNode(node) ? sceneEmptyLatentConfig(node).batch_size : null));
        }
        return finish(base);
    }
    const full = scenePromptStats(node);
    if (full.error) return finish(sceneScheduleError(full.error));
    let rowLimit = SCENE_QUEUE_DISPLAY_PREVIEW_ROWS;
    let rows = [];
    let units = [];
    let visible = emptyScenePromptStats();
    do {
        rows = scenePromptPreviewEntries(node, rowLimit);
        units = rows.map(sceneScheduleRun);
        visible = sceneSchedulePlan(units).stats;
        if (visible.total >= Math.min(SCENE_QUEUE_DISPLAY_PREVIEW_ROWS, full.total)
            || rows.length < rowLimit || rowLimit >= full.rows) break;
        rowLimit = Math.min(full.rows, rowLimit * 2);
    } while (true);
    // Only the first 160 events are rendered. Keep their exact units and a
    // scalar tail for totals; tail events are never requested by this preview.
    if (!full.error && full.total > visible.total) {
        units.push({ kind: "tail", entry: null,
            total: full.total - visible.total,
            totalImages: full.totalImages - visible.totalImages,
            unsetBatches: full.unsetBatches - visible.unsetBatches,
            rows: full.rows - visible.rows });
    }
    return finish(sceneSchedulePlan(units, false));
}

const SCENE_QUEUE_CONTROL_DEFAULTS = Object.freeze({
    order_mode: "input_order",
    alternate_block_size: 1,
    input_repeats_json: "{}",
    downstream_count_mode: "multiply",
});
const SCENE_QUEUE_CONTROL_NAMES = ["order_mode", "alternate_block_size", "downstream_count_mode"];

function sceneQueueBoundaryInPreset(presetId, upstream, stack = new Set(), preferredPreset = null, switchValues) {
    const id = String(presetId || "");
    const preset = preferredPreset || scenePresetDisplayGraphs.get(id);
    const nodes = scenePresetGraphNodes(preset);
    if (!nodes || stack.has(id)) return null;
    const output = Object.values(nodes).find((entry) => entry?.class_type === "ScenePresetOutput");
    const root = apiLink(apiInput(output, "scene_prompt"));
    const nextStack = new Set(stack);
    nextStack.add(id);
    const visiting = new Set();
    const completed = new Map();
    const switches = createScenePresetSwitchContext(nodes, switchValues);
    const visit = (nodeId) => {
        if (!nodeId || visiting.has(nodeId)) return false;
        if (completed.has(nodeId)) return completed.get(nodeId);
        visiting.add(nodeId);
        const finish = (value) => { visiting.delete(nodeId); completed.set(nodeId, value); return value; };
        const entry = nodes[String(nodeId)];
        if (!entry) return finish(false);
        if (entry.class_type === "ScenePrompterQueue") return finish(true);
        if (entry.class_type === "ScenePresetInput") return finish(upstream);
        if (isSceneSwitch(entry)) {
            try { return finish(visit(apiLink(apiInput(entry, switches.selection(entry))))); }
            catch { return finish(false); } // The plan supplies the unresolved-control error.
        }
        if (entry.class_type === "ScenePromptGate") {
            try { return finish(switches.scalar(entry, "enabled", "boolean", true) && visit(apiLink(apiInput(entry, "scene_prompt")))); }
            catch { return finish(false); }
        }
        if (entry.class_type === "ScenePresetReference") {
            try {
                const nested = sceneQueueBoundaryInPreset(apiInput(entry, "preset_id"),
                    visit(apiLink(apiInput(entry, "scene_prompt"))), nextStack,
                    preset?.scenePresetChildren?.get(String(nodeId)) || null, switches.childValues(entry, preset?.scenePresetChildren?.get(String(nodeId)) || scenePresetDisplayGraphs.get(String(apiInput(entry, "preset_id") || ""))));
                if (nested !== null) return finish(nested);
            } catch { return finish(false); }
        }
        return finish(Object.entries(entry.inputs || {}).some(([name, value]) =>
            /^scene_prompt(?:\d+)?$/u.test(name) && visit(apiLink(value))));
    };
    return visit(root);
}

function sceneQueueBoundaryInNode(node, visiting = new Set(), completed = new Map()) {
    if (!node || visiting.has(node) || isSceneNodeMuted(node)) return false;
    if (completed.has(node)) return completed.get(node);
    visiting.add(node);
    const finish = (value) => { visiting.delete(node); completed.set(node, value); return value; };
    if (isSceneNodeBypassed(node)) return finish(sceneQueueBoundaryInNode(sceneBypassInputSource(node), visiting, completed));
    if (isScenePromptQueueNode(node)) return finish(true);
    if (isPromptMatrixNode(node) && matrixLinesForNode(node).some(row => row.row_kind === "preset"))
        return finish(sceneScheduleForNode(node).boundary);
    if (isScenePromptRandomRouteOutputNode(node)) return finish(connectedScenePromptSourcesForQueue(node)
        .some(({ source }) => sceneQueueBoundaryInNode(source, visiting, completed)));
    if (isScenePresetReferenceNode(node)) {
        const inherited = sceneQueueBoundaryInNode(scenePromptInputSource(node), visiting, completed);
        const inPreset = sceneQueueBoundaryInPreset(findWidget(node, "preset_id")?.value,
            inherited, new Set(), node.scenePresetGraph || null, scenePromptSettingsError(node) ? undefined : sceneLiveReferenceSwitchValues(node, node.scenePresetGraph || scenePresetDisplayGraphs.get(String(findWidget(node, "preset_id")?.value || ""))));
        return finish(inPreset === null ? inherited : inPreset);
    }
    if (isScenePromptMergeNode(node)) return finish(connectedScenePromptSourcesForMerge(node)
        .some(({ source }) => sceneQueueBoundaryInNode(source, visiting, completed)));
    return finish(sceneQueueBoundaryInNode(scenePromptInputSource(node), visiting, completed));
}

function sceneRandomRouteInNode(node, visiting = new Set(), completed = new Map()) {
    if (!node || visiting.has(node) || isSceneNodeMuted(node)) return false;
    if (completed.has(node)) return completed.get(node);
    visiting.add(node);
    const finish = (value) => { visiting.delete(node); completed.set(node, value); return value; };
    if (isSceneNodeBypassed(node)) return finish(sceneRandomRouteInNode(sceneBypassInputSource(node), visiting, completed));
    if (isScenePromptRandomRouteNode(node)) return finish(true);
    if (isScenePromptJoinNode(node)) return finish(connectedScenePromptSourcesForQueue(node)
        .some(({ source }) => sceneRandomRouteInNode(source, visiting, completed)));
    if (isScenePresetReferenceNode(node)) {
        const plan = sceneScheduleForNode(node);
        const containsChoice = (unit) => unit?.kind === "random_choice"
            || (unit?.unit && containsChoice(unit.unit))
            || (unit?.plan?.units || []).some(containsChoice)
            || (unit?.plans || []).some((nested) => nested.units.some(containsChoice));
        if (plan.stats.error || plan.randomGuards?.length || plan.units.some(containsChoice)) return finish(true);
    }
    if (isScenePromptMergeNode(node)) return finish(connectedScenePromptSourcesForMerge(node)
        .some(({ source }) => sceneRandomRouteInNode(source, visiting, completed)));
    return finish(sceneRandomRouteInNode(scenePromptInputSource(node), visiting, completed));
}

function sceneQueuePendingInNode(node, visiting = new Set(), completed = new Map()) {
    if (!node || visiting.has(node) || isSceneNodeMuted(node)) return false;
    if (completed.has(node)) return completed.get(node);
    visiting.add(node);
    const finish = (value) => { visiting.delete(node); completed.set(node, value); return value; };
    if (isSceneNodeBypassed(node)) return finish(sceneQueuePendingInNode(sceneBypassInputSource(node), visiting, completed));
    if (isScenePresetReferenceNode(node)) {
        const id = String(findWidget(node, "preset_id")?.value || "");
        if (id && !scenePresetGraphNodes(node.scenePresetGraph || scenePresetDisplayGraphs.get(id))) return finish(true);
    }
    if (isScenePromptMergeNode(node)) return finish(connectedScenePromptSourcesForMerge(node)
        .some(({ source }) => sceneQueuePendingInNode(source, visiting, completed)));
    if (isScenePromptJoinNode(node)) return finish(connectedScenePromptSourcesForQueue(node)
        .some(({ source }) => sceneQueuePendingInNode(source, visiting, completed)));
    return finish(sceneQueuePendingInNode(scenePromptInputSource(node), visiting, completed));
}

function sceneQueueLockState(node) {
    if (!sceneComputedQueryKeys) return withSceneComputedQuery(() => sceneQueueLockState(node));
    const sources = connectedScenePromptSourcesForQueue(node);
    const plans = sources.map(({ input }) => sceneScheduleForLinkedInput(node, input.name));
    if (plans.length && sceneRandomJoinReady(plans.filter((plan) => !sceneRandomZeroArm(plan)))) return "random";
    if (sources.some(({ source }) => sceneQueueBoundaryInNode(source))) return "upstream";
    if (sources.some(({ source }) => sceneQueuePendingInNode(source))) return "loading";
    return "";
}

function syncSceneQueueControls(node, allowDuringLoad = false) {
    if (sceneWorkflowLoadDepth > 0 && !allowDuringLoad) {
        sceneWorkflowLoadSources.add(node);
        return node.sceneQueueControlLock || "";
    }
    const lock = sceneQueueLockState(node);
    node.sceneQueueControlLock = lock;
    for (const name of SCENE_QUEUE_CONTROL_NAMES) {
        const widget = findWidget(node, name);
        if (!widget) continue;
        widget.options = widget.options || {};
        widget.sceneRole = name;
        const disabled = !!lock;
        widget.disabled = disabled;
        widget.options.disabled = disabled;
        widget.label = lock ? `${SCENE_WIDGET_LABELS[name] || name}（${lock === "upstream" ? "上流Queueあり" : lock === "random" ? "ランダム分岐の合流" : "Preset読み込み中"}）`
            : SCENE_WIDGET_LABELS[name] || name;
    }
    const json = findWidget(node, "input_repeats_json");
    if (json) {
        hideWidget(json);
        if (json.value !== "{}") setWidgetValue(node, "input_repeats_json", "{}", { silent: true });
    }
    return lock;
}

function connectedScenePromptSourcesForMerge(node) {
    const graph = node?.graph || app.graph;
    return ["scene_prompt1", "scene_prompt2"].map((name) => {
        const input = linkedInput(node, name);
        const source = resolveLinkedSourceFromInput(graph, input).source;
        return {
            name,
            input,
            source: source && isScenePromptSourceNode(source) ? source : null,
        };
    });
}

function mergeScenePromptRows(firstRow, secondRow) {
    const left = firstRow || emptyMatrixRow();
    const right = secondRow || emptyMatrixRow();
    const merged = mergePositiveNegativeParts(
        left.positive_parts || [],
        left.negative_parts || [],
        right.positive_parts || [],
        right.negative_parts || [],
    );
    const row = {
        ...left,
        labels: [...new Set([...(left.labels || []), ...(right.labels || [])])],
        positive_parts: merged.positiveParts,
        negative_parts: merged.negativeParts,
        path_parts: [...(left.path_parts || []), ...(right.path_parts || [])],
        display_labels: [...(left.display_labels || []), ...(right.display_labels || [])],
        display_label_groups: [...(left.display_label_groups || []), ...(right.display_label_groups || [])],
        set_refs: [...(left.set_refs || []), ...(right.set_refs || [])],
    };
    if (right.latent || left.latent) {
        row.latent = right.latent || left.latent;
    }
    return row;
}

function multiplyScenePromptEntryCount(entry, factor) {
    return {
        ...entry,
        count: sceneStatNumber(entry?.count) * sceneStatNumber(factor),
    };
}

function scenePromptEntryBatchSize(entry) {
    const batchSize = Number(entry?.row?.latent?.batch_size);
    return Number.isSafeInteger(batchSize) && batchSize >= 1 ? batchSize : 1;
}

function scenePromptEntryImageCount(entry) {
    return sceneStatNumber(entry?.count) * scenePromptEntryBatchSize(entry);
}

function mergeScenePromptEntryPair(firstEntry, secondEntry) {
    const primary = firstEntry || secondEntry || {};
    if (!firstEntry) {
        return secondEntry;
    }
    if (!secondEntry) {
        return firstEntry;
    }
    return {
        ...primary,
        parts: [...new Set([...(firstEntry.parts || []), ...(secondEntry.parts || [])])],
        count: sceneStatNumber(firstEntry.count) * sceneStatNumber(secondEntry.count),
        row: mergeScenePromptRows(firstEntry.row, secondEntry.row),
    };
}

function mergeScenePromptEntryLists(firstEntries, secondEntries, limit = Infinity) {
    const first = Array.isArray(firstEntries) ? firstEntries : [];
    const second = Array.isArray(secondEntries) ? secondEntries : [];
    if (!first.length || !second.length) {
        return [];
    }
    const rows = [];
    const maxRows = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : Infinity;
    for (const firstEntry of first) {
        for (const secondEntry of second) {
            rows.push(mergeScenePromptEntryPair(firstEntry, secondEntry));
            if (rows.length >= maxRows) {
                return rows;
            }
        }
    }
    return rows;
}

function sceneBypassInputName(node) {
    if (isSceneSwitch(node)) {
        const input = (node.inputs || []).find(entry => entry.link != null && ["on_true", "on_false"].includes(entry.name));
        return input?.name;
    }
    if (isScenePromptMergeNode(node)) {
        return connectedScenePromptSourcesForMerge(node).find(({ source }) => source)?.input.name;
    }
    if (isScenePromptJoinNode(node)) {
        return scenePromptQueueInputIndexes(node)[0]?.input.name;
    }
    return "scene_prompt";
}

function sceneBypassInputSource(node) {
    const source = linkedSourceNode(node, sceneBypassInputName(node));
    return source && isScenePromptSourceNode(source) ? source : null;
}

function scenePrimitiveInputValue(node, inputName, kind) {
    if (kind === "boolean" || kind === "string") return sceneLiveSwitchValue(node, inputName, kind);
    const input = linkedInput(node, inputName);
    if (input?.link == null) return undefined;
    const graph = node.graph || app.graph;
    let resolved = resolveLinkedSourceFromInput(graph, input);
    const seen = new Set();
    while (resolved.source && !seen.has(resolved.source)) {
        const source = resolved.source;
        seen.add(source);
        if (isSceneNodeMuted(source)) return null;
        if (isSceneNodeBypassed(source)) {
            const type = source.outputs?.[resolved.slot]?.type || input.type;
            const bypass = (source.inputs || []).find((entry) => entry.link != null && entry.type === type);
            resolved = resolveLinkedSourceFromInput(graph, bypass);
            continue;
        }
        const type = nodeClassName(source);
        const supported = kind === "boolean" ? ["PrimitiveBoolean", "PrimitiveNode"]
            : ["PrimitiveInt", "PrimitiveFloat", "PrimitiveNode"];
        if (resolved.slot !== 0 || !supported.includes(type) || linkedInput(source, "value")?.link != null) return null;
        const value = findWidget(source, "value")?.value;
        if (kind === "boolean") {
            if (typeof value === "boolean") return value;
            if (value === "true" || value === "false") return value === "true";
            return null;
        }
        return typeof value === "number" && Number.isFinite(value) ? value : null;
    }
    return null;
}

function scenePromptCounterCount(node) {
    const value = scenePrimitiveInputValue(node, "count", "number");
    return value === null ? null : clampSceneCount(value ?? findWidget(node, "count")?.value, 1);
}

function scenePromptCounterDownstreamEnabled(node) {
    const value = scenePrimitiveInputValue(node, "enable_downstream_count", "boolean");
    return value === undefined ? findWidget(node, "enable_downstream_count")?.value !== false : value;
}

function sceneEmptyLatentConfig(node) {
    const value = (name, fallback) => {
        const linked = scenePrimitiveInputValue(node, name, "number");
        return linked === undefined ? findWidget(node, name)?.value ?? fallback : linked;
    };
    const dimension = (name) => {
        const raw = value(name, 512);
        return raw === null ? null : Math.max(16, Number.parseInt(String(raw), 10) || 512);
    };
    const batch = value("batch_size", 1);
    return { width: dimension("width"), height: dimension("height"),
        batch_size: batch === null ? null : clampSceneCount(batch, 1) || 1 };
}

function scenePromptSettingsError(node) {
    try {
        if (isSceneSwitch(node)) sceneLiveSwitchSelection(node);
        if (isScenePresetReferenceNode(node)) sceneLiveReferenceSwitchValues(node, node.scenePresetGraph || scenePresetDisplayGraphs.get(String(findWidget(node, "preset_id")?.value || "")));
    } catch (error) { return error.message; }
    if (isScenePromptGateNode(node) && scenePromptGateEnabled(node) === null)
        return "Gateの接続されたBooleanを確定できません。PrimitiveBooleanまたはPresetのスイッチを接続してください。";
    if (isScenePromptCounterNode(node) && (scenePromptCounterCount(node) === null
        || scenePromptCounterDownstreamEnabled(node) === null)) {
        return "Countの接続された値を確定できません。標準のPrimitiveを接続してください。";
    }
    if (isSceneEmptyLatentNode(node) && Object.values(sceneEmptyLatentConfig(node)).some((value) => value === null)) {
        return "Empty Latentの接続された値を確定できません。標準のPrimitiveを接続してください。";
    }
    if (isScenePromptQueueNode(node) && SCENE_QUEUE_CONTROL_NAMES.some((name) =>
        scenePrimitiveInputValue(node, name, name === "alternate_block_size" ? "number" : "string") === null)) {
        return "Queueの接続された値を確定できません。標準のPrimitiveを接続してください。";
    }
    return "";
}

function scenePromptInputSource(node) {
    if (isScenePromptGateNode(node) && !isSceneNodeBypassed(node) && !scenePromptGateEnabled(node)) return null;
    let name = "scene_prompt";
    if (isSceneSwitch(node)) {
        try { name = sceneLiveSwitchSelection(node); } catch { return null; }
    }
    const source = linkedSourceNode(node, name);
    return source && isScenePromptSourceNode(source) ? source : null;
}

function scenePromptLineageKey(node) {
    if (!node) return "";
    // Each actual node is described once. Edges retain shared branches and input/output slots.
    const indexes = new Map([[node, 0]]);
    const nodes = [node];
    const descriptors = [];
    const owners = [];
    const signature = [];
    for (let index = 0; index < nodes.length; index += 1) {
        const current = nodes[index];
        const graph = current.graph || app.graph;
        const gate = isScenePromptGateNode(current);
        const skipGateScene = gate && !isSceneNodeBypassed(current) && !scenePromptGateEnabled(current);
        const scalarNames = isScenePromptCounterNode(current) ? ["count", "enable_downstream_count"]
            : isSceneEmptyLatentNode(current) ? ["width", "height", "batch_size"]
                : isScenePromptQueueNode(current) ? SCENE_QUEUE_CONTROL_NAMES
                    : isScenePathNode(current) ? ["path_mode", "folder_name_mode"]
                    : gate ? ["enabled"] : isSceneSwitch(current) ? ["switch"] : isScenePresetReferenceNode(current) || isPromptMatrixNode(current) ? ["switches"]
                        : ["ScenePromptSetter", "ScenePromptGetter"].includes(nodeClassName(current)) ? ["name"] : [];
        let selectedBranch = "";
        if (isSceneSwitch(current)) { try { selectedBranch = sceneLiveSwitchSelection(current); } catch { /* The control edge carries the unresolved provider. */ } }
        const edges = [];
        for (const [slot, input] of (current.inputs || []).entries()) {
            if (skipGateScene && input.name === "scene_prompt") continue;
            if (!/^scene_prompt\d*$/u.test(input.name || "") && input.name !== selectedBranch && !scalarNames.includes(input.name)
                && !isRerouteNode(current) && !isSceneNodeBypassed(current)
                && input.name !== "value" && !(isScenePromptCallbackNode(current) && input.name === "callback")
                && !(nodeClassName(current) === "ScenePromptSetter" && input.name === "input_scene_prompt")) continue;
            const link = graphLink(graph, input.link);
            const source = link ? graph?.getNodeById?.(link.origin_id) : null;
            if (source && !indexes.has(source)) {
                indexes.set(source, nodes.length);
                nodes.push(source);
            }
            edges.push([input.name, slot, input.type, input.link ?? null,
                link?.origin_id ?? null, link?.origin_slot ?? null, link?.target_id ?? null,
                link?.target_slot ?? null, source ? indexes.get(source) : null]);
        }
        const localKey = scenePromptSourceLocalCacheKey(current);
        descriptors.push([localKey, edges]);
        owners.push(current, graph);
        signature.push(localKey, edges.length);
        for (const edge of edges) signature.push(...edge);
    }
    const cache = node.scenePromptLineageKeyCache;
    const sameOwners = cache?.owners.length === owners.length && owners.every((owner, index) => owner === cache.owners[index]);
    if (sameOwners && cache.signature.length === signature.length
        && signature.every((value, index) => value === cache.signature[index])) return cache.key;
    let key = JSON.stringify(descriptors);
    if (cache && !sameOwners && key === cache.key) {
        // Identical IDs/values on replacement objects must not reuse plans from the old graph.
        clearSceneComputedCaches(node);
        descriptors[0][0] = signature[0] = scenePromptSourceLocalCacheKey(node);
        key = JSON.stringify(descriptors);
    }
    node.scenePromptLineageKeyCache = { owners, signature, key };
    return key;
}

function sceneQueueDisplayPartsForEntry(entry) {
    return (entry?.parts || [])
        .slice(-2)
        .reverse();
}

function scenePromptPreviewEntries(node, limit = MATRIX_SECTION_VISIBLE_ROWS, seen = new Set(), memo = new Map()) {
    const maxEntries = Math.max(0, Math.floor(Number(limit || 0)));
    if (!node || seen.has(node.id) || maxEntries <= 0) {
        return [];
    }
    const cacheKey = `${scenePromptSourceCacheKey(node)}::preview:${maxEntries}`;
    if (cacheKey && node.scenePromptPreviewCache?.cacheKey === cacheKey) {
        return node.scenePromptPreviewCache.entries;
    }
    if (cacheKey && memo.has(cacheKey)) {
        return memo.get(cacheKey);
    }

    seen.add(node.id);
    const finish = (entries) => {
        const preview = (entries || []).slice(0, maxEntries);
        if (cacheKey) {
            memo.set(cacheKey, preview);
            node.scenePromptPreviewCache = { cacheKey, entries: preview };
        }
        return preview;
    };

    if (isSceneNodeMuted(node)) {
        return finish([]);
    }
    if (isSceneNodeBypassed(node)) {
        const bypassSource = sceneBypassInputSource(node);
        return finish(bypassSource ? scenePromptPreviewEntries(bypassSource, maxEntries, new Set(seen), memo) : []);
    }

    const stats = scenePromptStats(node);
    if (stats.error) return finish([]);
    if (stats.hasCountHold) return finish(sceneSchedulePrefix(sceneScheduleForNode(node), maxEntries));

    if (isScenePresetReferenceNode(node) || (isPromptMatrixNode(node) && matrixLinesForNode(node).some(row => row.row_kind === "preset"))) {
        return finish(sceneSchedulePrefix(sceneScheduleForNode(node), maxEntries));
    }
    if (isSceneSwitch(node) || isScenePromptGateNode(node) || nodeClassName(node) === "ScenePromptSetter" || nodeClassName(node) === "ScenePromptGetter") {
        const source = scenePromptInputSource(node);
        return finish(source ? scenePromptPreviewEntries(source, maxEntries, new Set(seen), memo) : []);
    }
    if (isScenePresetInputNode(node)) {
        const source = scenePromptInputSource(node);
        return finish(source ? scenePromptPreviewEntries(source, maxEntries, new Set(seen), memo)
            : [{ parts: [], count: 1, row: emptyMatrixRow() }]);
    }

    if (isScenePromptRandomRouteNode(node) || sceneRandomRouteInNode(scenePromptInputSource(node))) {
        return finish(sceneSchedulePrefix(sceneScheduleForNode(node), maxEntries));
    }

    if (isScenePromptNode(node)) {
        const title = scenePromptTitle(node);
        const upstream = scenePromptInputSource(node);
        const upstreamEntries = upstream
            ? scenePromptPreviewEntries(upstream, maxEntries, new Set(seen), memo)
            : [{
                parts: [],
                count: 1,
                row: emptyMatrixRow(),
            }];
        return finish(upstreamEntries.map((entry) => {
            const row = entry.row || emptyMatrixRow();
            return {
                ...entry,
                parts: [...(entry.parts || []), title],
                row: {
                    ...row,
                    labels: [...(row.labels || []), title],
                    path_parts: [...(row.path_parts || [])],
                },
            };
        }));
    }

    if (isScenePromptCallbackNode(node)) {
        const upstream = scenePromptInputSource(node);
        return finish(upstream
            ? scenePromptPreviewEntries(upstream, maxEntries, new Set(seen), memo)
            : [{ parts: [], count: 1, row: emptyMatrixRow() }]);
    }

    if (isSceneApplyModelNode(node) || isSceneApplyLoraNode(node) || nodeClassName(node) === "ScenePromptLLM") {
        const upstream = scenePromptInputSource(node);
        return finish(upstream
            ? scenePromptPreviewEntries(upstream, maxEntries, new Set(seen), memo)
            : [{ parts: [], count: 1, row: emptyMatrixRow() }]);
    }

    if (isPromptMatrixNode(node)) {
        const upstream = scenePromptInputSource(node);
        const matrixRows = matrixLinesForNode(node);
        if (!matrixRows.length) {
            return finish(matrixConfiguredLineCount(node) > 0
                ? []
                : (upstream ? scenePromptPreviewEntries(upstream, maxEntries, new Set(seen), memo)
                    : [{ parts: [], count: 1, row: emptyMatrixRow() }]));
        }
        const baseEntries = upstream
            ? scenePromptPreviewEntries(upstream, maxEntries, new Set(seen), memo)
            : [{
                parts: [],
                count: 1,
                row: emptyMatrixRow(),
            }];
        if (upstream && !baseEntries.length) {
            return finish([]);
        }
        const entries = [];
        for (const entry of baseEntries) {
            for (const matrixRow of matrixRows) {
                const label = matrixLineLabel(matrixRow);
                const row = entry.row || emptyMatrixRow();
                entries.push({
                    ...entry,
                    parts: [...(entry.parts || []), label],
                    row: {
                        ...row,
                        labels: [...(row.labels || []), label],
                        path_parts: [...(row.path_parts || [])],
                    },
                });
                if (entries.length >= maxEntries) {
                    return finish(entries);
                }
            }
        }
        return finish(entries);
    }

    if (isScenePathNode(node)) {
        const title = scenePathLabel(node);
        const pathMode = normalizePathMode(scenePrimitiveInputValue(node, "path_mode", "string") ?? findWidget(node, "path_mode")?.value);
        const upstream = scenePromptInputSource(node);
        const entries = upstream ? scenePromptPreviewEntries(upstream, maxEntries, new Set(seen), memo)
            : [{ parts: [], count: 1, row: emptyMatrixRow() }];
        return finish(entries.map((entry) => {
            const row = entry.row || emptyMatrixRow();
            return {
                ...entry,
                row: {
                    ...row,
                    path_parts: appendScenePathPart(row.path_parts || [], title, pathMode),
                },
            };
        }));
    }

    if (isScenePromptMergeNode(node)) {
        const sources = connectedScenePromptSourcesForMerge(node).map((entry) => entry.source);
        const firstSource = sources[0] || null;
        const secondSource = sources[1] || null;
        if (!firstSource) {
            return finish(secondSource ? scenePromptPreviewEntries(secondSource, maxEntries, new Set(seen), memo)
                : [{ parts: [], count: 1, row: emptyMatrixRow() }]);
        }
        if (!secondSource) {
            return finish(scenePromptPreviewEntries(firstSource, maxEntries, new Set(seen), memo));
        }
        const firstEntries = scenePromptPreviewEntries(firstSource, maxEntries, new Set(seen), memo);
        const secondEntries = scenePromptPreviewEntries(secondSource, maxEntries, new Set(seen), memo);
        return finish(mergeScenePromptEntryLists(firstEntries, secondEntries, maxEntries));
    }

    if (isScenePromptReverseNode(node) || isScenePromptDeleteNode(node)) {
        const upstream = scenePromptInputSource(node);
        return finish(upstream
            ? scenePromptPreviewEntries(upstream, maxEntries, new Set(seen), memo)
            : (isScenePromptDeleteNode(node) ? [{ parts: [], count: 1, row: emptyMatrixRow() }] : []));
    }

    if (isScenePromptCounterNode(node)) {
        const count = scenePromptCounterCount(node);
        const upstream = scenePromptInputSource(node);
        if (!upstream) {
            return finish([{ parts: [], count, row: emptyMatrixRow() }]);
        }
        if (sceneQueueBoundaryInNode(upstream)) {
            return finish(sceneSchedulePrefix(sceneScheduleForNode(node), maxEntries));
        }
        return finish(scenePromptPreviewEntries(upstream, maxEntries, new Set(seen), memo).map((entry) => ({
            ...multiplyScenePromptEntryCount(entry, count),
        })));
    }

    if (isSceneEmptyLatentNode(node)) {
        const upstream = scenePromptInputSource(node);
        const entries = upstream ? scenePromptPreviewEntries(upstream, maxEntries, new Set(seen), memo)
            : [{ parts: [], count: 1, row: emptyMatrixRow() }];
        const latent = sceneEmptyLatentConfig(node);
        return finish(entries.map((entry) => ({
            ...entry,
            row: { ...(entry.row || emptyMatrixRow()), latent },
        })));
    }

    if (isScenePromptJoinNode(node)) {
        return finish(sceneSchedulePrefix(sceneScheduleForNode(node), maxEntries));
    }

    return finish([]);
}

function sceneNodeRevision(node) {
    return Number(node?.scenePromptRevision || 0);
}

function scenePromptQueueRowsCacheKey(node) {
    return `${scenePromptSourceCacheKey(node)}::queue_rows`;
}

function scenePromptQueueDisplayCacheKey(node, width = null, rowKey = scenePromptQueueRowsCacheKey(node)) {
    const drawWidth = width || node.size?.[0] || 360;
    const cached = node.scenePromptQueueDisplayCache;
    if (cached?.rowKey === rowKey && Math.ceil(cached.width) === Math.ceil(drawWidth)) return cached.cacheKey;
    return JSON.stringify({
        width: Math.ceil(drawWidth),
        rows: rowKey,
    });
}

function computeScenePromptQueueDisplayCache(node, width = null, cacheKey = null, rowKey = scenePromptQueueRowsCacheKey(node)) {
    const drawWidth = width || node.size?.[0] || 360;
    const finalKey = cacheKey || scenePromptQueueDisplayCacheKey(node, drawWidth, rowKey);
    if (node.scenePromptQueueDisplayCache?.cacheKey === finalKey) {
        return node.scenePromptQueueDisplayCache;
    }
    const stats = scenePromptStats(node);
    const entries = sceneQueueDisplayEntriesFromRows(sceneQueuePreviewRows(node));
    const cache = {
        cacheKey: finalKey,
        rowKey,
        width: drawWidth,
        title: "生成キュー",
        emptyText: "scene_promptを接続してください",
        noRowsText: "生成対象がありません",
        hasMatrix: connectedScenePromptSourcesForQueue(node).length > 0,
        rowCount: stats.rows,
        enabledCount: stats.rows,
        totalBatches: stats.total,
        totalImages: stats.totalImages,
        error: stats.error || "",
        entries,
        naturalHeight: sceneQueueDisplayNaturalHeight(entries, drawWidth),
    };
    node.scenePromptQueueDisplayCache = cache;
    node.scenePromptQueueRenderCache = null;
    return cache;
}

function scenePromptQueueDisplayCache(node, width = null) {
    const drawWidth = width || node.size?.[0] || 360;
    const cached = node.scenePromptQueueDisplayCache;
    const rowKey = scenePromptQueueRowsCacheKey(node);
    const cacheKey = scenePromptQueueDisplayCacheKey(node, drawWidth, rowKey);
    if (cached && Math.ceil(cached.width || 0) === Math.ceil(drawWidth) && cached.cacheKey === cacheKey) {
        return cached;
    }
    return computeScenePromptQueueDisplayCache(node, drawWidth, cacheKey, rowKey);
}

function scenePromptQueueListHeight(node) {
    return SCENE_COMPACT_WIDGET_HEIGHT;
}

function drawScenePromptQueueList(ctx, node, width, y, height) {
    const drawWidth = sceneWidgetDrawWidth(node, width, 360);
    if (!sceneShouldDrawDetails()) {
        drawSceneCompactWidget(ctx, node, drawWidth, y, height, "scene_prompt");
        return;
    }
    const cache = scenePromptQueueDisplayCache(node, drawWidth);
    const drawHeight = sceneWidgetDrawHeight(
        node,
        "scene_prompt_queue_list",
        y,
        height,
        cache.naturalHeight,
        56,
    );
    const canvas = cachedSceneWidgetCanvas(
        node,
        "scenePromptQueueRenderCache",
        drawWidth,
        drawHeight,
        (renderCtx, renderWidth, renderHeight) => drawSceneQueueListContent(renderCtx, cache, renderWidth, 0, renderHeight),
    );
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, y, drawWidth, drawHeight);
    ctx.clip();
    if (canvas) {
        ctx.drawImage(canvas, 0, y, drawWidth, drawHeight);
    } else {
        drawSceneQueueListContent(ctx, cache, drawWidth, y, drawHeight);
    }
    ctx.restore();
}

function addScenePromptQueueListWidget(node) {
    const existing = findSceneWidget(node, "scene_prompt_queue_list");
    if (existing) {
        return existing;
    }
    const widget = {
        type: "scene_prompt_queue_list",
        name: "生成キュー",
        value: "",
        serialize: false,
        options: { serialize: false },
        sceneRole: "scene_prompt_queue_list",
        computeSize(width) {
            return [sceneWidgetDrawWidth(node, width, 360), scenePromptQueueListHeight(node)];
        },
        draw(ctx, drawNode, width, y, height) {
            drawScenePromptQueueList(ctx, drawNode, width, y, height);
        },
    };
    return addSceneCustomWidget(node, widget);
}

function sceneExpandCounts(node) {
    const run = sceneBatchRunForNode(node);
    if (run?.snapshotReady) {
        const totalBatches = Number(run.total);
        const totalImages = Number(run.totalImages);
        if (Number.isSafeInteger(totalBatches) && totalBatches >= 0 && Number.isSafeInteger(totalImages) && totalImages >= 0) {
            return { totalBatches, totalImages };
        }
    }
    if (isSceneNodeMuted(node) || isSceneNodeBypassed(node)) {
        return { totalBatches: 0, totalImages: 0 };
    }
    const scenePromptSource = sceneExpandScenePromptSourceNode(node);
    if (isScenePromptSourceNode(scenePromptSource)) {
        const stats = sceneRandomRouteInNode(scenePromptSource)
            ? sceneScheduleForLinkedInput(node, "scene_prompt")?.stats || emptyScenePromptStats()
            : scenePromptStatsForLinkedSource(node, "scene_prompt", scenePromptSource);
        if (stats.error && stats.error === SCENE_VARIABLE_COUNT_DEFERRED) return { totalBatches: null, totalImages: null, deferred: true };
        return stats.error
            ? { totalBatches: null, totalImages: null, error: stats.error }
            : { totalBatches: stats.total, totalImages: null };
    }
    return { totalBatches: 0, totalImages: null };
}

function sceneExpandCountLabel(node, counts = sceneExpandCounts(node)) {
    const { totalBatches, totalImages, error } = counts;
    if (error) {
        return error;
    }
    const totalLabel = counts.deferred ? SCENE_VARIABLE_COUNT_DEFERRED
        : totalImages === null ? `${totalBatches}回` : formatSceneExpandCounts(totalBatches, totalImages);
    const run = sceneBatchRunForNode(node);
    const status = sceneBatchRunStatus(run);
    if (status === "idle") {
        return totalLabel;
    }
    if (status === "pending" || run.preparing || !run.snapshotReady) {
        return totalImages === null ? "準備中" : `準備中 ${totalImages}枚`;
    }
    if (status === "active" || status === "stopping" || status === "blocked" || status === "finalizing") {
        const finalizing = run.finalizing || status === "finalizing";
        const paused = run.pauseRequested && !run.waiting && !run.queueing;
        const generating = status === "active" && !paused && !finalizing;
        const showCurrent = status === "active" && (!paused || finalizing) || status === "finalizing";
        const current = Math.min(Math.max(0, Number(run.nextIndex) + (showCurrent ? 1 : 0)), totalBatches);
        return generating ? `生成中 ${current}/${totalBatches}` : `${current} / ${totalBatches}`;
    }
    return totalLabel;
}

function sceneBatchRunId(date = new Date()) {
    const pad = (value, length = 2) => String(value).padStart(length, "0");
    return [
        date.getFullYear(),
        "_",
        pad(date.getMonth() + 1),
        pad(date.getDate()),
        "_",
        pad(date.getHours()),
        pad(date.getMinutes()),
        pad(date.getSeconds()),
    ].join("");
}

function sceneBatchSeedBase() {
    if (globalThis.crypto?.getRandomValues) {
        const values = new Uint32Array(2);
        globalThis.crypto.getRandomValues(values);
        const seed = ((values[0] & 0x1fffff) * 0x100000000) + values[1];
        return Math.max(1, seed);
    }
    return Math.max(1, Math.floor((Date.now() * 1000) + (Math.random() * 1000)));
}

function sceneBatchPlanId() {
    const cryptoApi = globalThis.crypto;
    if (typeof cryptoApi?.randomUUID === "function") {
        return cryptoApi.randomUUID().replaceAll("-", "");
    }
    if (typeof cryptoApi?.getRandomValues === "function") {
        const values = new Uint32Array(4);
        cryptoApi.getRandomValues(values);
        return Array.from(values, (value) => value.toString(16).padStart(8, "0")).join("");
    }
    return "";
}

function sceneBatchNodeRunId(node) {
    return String(findWidget(node, "run_id")?.value || "").trim();
}

function sceneWorkflowManager() {
    return app.extensionManager?.workflow || app.workflowManager || null;
}

function sceneActiveWorkflow() {
    return sceneWorkflowManager()?.activeWorkflow || null;
}

function sceneWorkflowsMatch(left, right) {
    if (!left || !right) {
        return !left && !right;
    }
    if (left === right) {
        return true;
    }
    const leftPath = String(left.path || "");
    const rightPath = String(right.path || "");
    return !!leftPath && !!rightPath && leftPath === rightPath;
}

function sceneWorkflowFromPrompt(prompt) {
    const workflowId = String(
        prompt?.workflow?.id
        || prompt?.extra_data?.extra_pnginfo?.workflow?.id
        || prompt?.extra_data?.workflow?.id
        || "",
    );
    const manager = sceneWorkflowManager();
    if (workflowId && Array.isArray(manager?.openWorkflows)) {
        const matches = manager.openWorkflows.filter((workflow) => (
            String(workflow?.activeState?.id || "") === workflowId
            || String(workflow?.initialState?.id || "") === workflowId
        ));
        if (matches.length === 1) {
            return matches[0];
        }
    }
    return sceneActiveWorkflow();
}

function sceneBatchRunFromPrompt(prompt) {
    for (const promptNode of Object.values(prompt?.output || {})) {
        if (promptNode?.class_type !== "ScenePrompterExpand") {
            continue;
        }
        const runId = String(promptNode.inputs?.run_id || "");
        const run = sceneBatchRunsById.get(runId) || sceneBatchDetachedRuns.get(runId);
        if (run && (prompt === run.firstPromptSnapshot || prompt === run.cachedPrompt)) {
            return run;
        }
    }
    return null;
}

function sceneBatchRunForNode(node) {
    const runId = sceneBatchNodeRunId(node);
    let run = sceneBatchRunsById.get(runId) || sceneBatchDetachedRuns.get(runId) || null;
    if (!run && !runId) {
        run = [...sceneBatchDetachedRuns.values()].find((candidate) => (
            String(candidate?.nodeId) === String(node?.id)
            && (candidate.node === node || candidate.graph === node?.graph)
        )) || null;
    }
    if (!run) {
        return null;
    }
    const activeWorkflow = typeof sceneActiveWorkflow === "function" ? sceneActiveWorkflow() : null;
    if (run.workflow && activeWorkflow && typeof sceneWorkflowsMatch === "function"
        && !sceneWorkflowsMatch(run.workflow, activeWorkflow)) {
        return null;
    }
    return run;
}

function sceneBatchRunStatus(run) {
    if (!run) {
        return "idle";
    }
    if (sceneBatchRun === run) {
        return "active";
    }
    if (run.releaseBlocked) {
        return "blocked";
    }
    if (sceneBatchDetachedRuns.get(run.runId) === run) {
        return "stopping";
    }
    if (sceneBatchPendingRuns.includes(run)) {
        return "pending";
    }
    if (sceneBatchFinalizingRuns.has(run)) {
        return "finalizing";
    }
    return "idle";
}

function sceneNodeForRun(run) {
    const node = run?.node || null;
    const activeWorkflow = typeof sceneActiveWorkflow === "function" ? sceneActiveWorkflow() : null;
    if (run?.workflow && activeWorkflow && typeof sceneWorkflowsMatch === "function"
        && sceneWorkflowsMatch(run.workflow, activeWorkflow)) {
        const current = app.graph?.getNodeById?.(Number(run.nodeId)) || app.graph?.getNodeById?.(run.nodeId) || null;
        const currentRunId = current ? sceneBatchNodeRunId(current) : "";
        if (current && (currentRunId === run.runId
            || (!currentRunId && sceneBatchDetachedRuns.get(run.runId) === run))) {
            run.node = current;
            run.graph = current.graph || app.graph;
            return current;
        }
    }
    if (node && node.graph === run.graph && String(node.id) === String(run.nodeId)) {
        const nodeRunId = sceneBatchNodeRunId(node);
        return nodeRunId === run.runId
            || (!nodeRunId && sceneBatchDetachedRuns.get(run.runId) === run)
            ? node
            : null;
    }
    return null;
}

function rebindSceneBatchRunNode(node) {
    const runId = sceneBatchNodeRunId(node);
    const run = sceneBatchRunsById.get(runId) || sceneBatchDetachedRuns.get(runId) || null;
    if (!run) {
        return null;
    }
    const activeWorkflow = sceneActiveWorkflow();
    if (run.workflow && activeWorkflow && !sceneWorkflowsMatch(run.workflow, activeWorkflow)) {
        return null;
    }
    run.workflow ||= activeWorkflow;
    run.node = node;
    run.nodeId = node.id;
    run.graph = node.graph || app.graph;
    return run;
}

function markSceneNodeChanged(node, options = {}) {
    const background = options.background !== false;
    node?.setDirtyCanvas?.(true, background);
    app.graph?.setDirtyCanvas?.(true, background);
    app.canvas?.setDirty?.(true, background);
    if (options.graphChange !== false) {
        app.graph?.change?.();
    }
}

function updateSceneExpandButton(node, options = {}) {
    const generate = findSceneWidget(node, "expand_llm_generate");
    if (generate) generate.disabled = sceneLLMController.busy.has(node) || !sceneLLMController.canGenerate(node);
    const button = findSceneWidget(node, "expand_run_all");
    if (!button) {
        return;
    }

    const pause = findSceneWidget(node, "expand_pause");
    const previousState = [button.name, button.disabled, pause?.name, pause?.disabled];
    const run = sceneBatchRunForNode(node);
    const status = sceneBatchRunStatus(run);
    button.disabled = !!node.sceneBatchStarting;
    if (node.sceneBatchStarting) {
        button.name = "生成準備中";
    } else if (status === "active") {
        if (run.finalizing) {
            button.name = "完了通知中";
        } else if (run.preparing) {
            button.name = "生成準備中";
        } else {
            button.name = "停止";
        }
    } else if (status === "pending") {
        const position = Math.max(1, sceneBatchPendingRuns.indexOf(run) + 1);
        button.name = `待機 ${position}/${sceneBatchPendingRuns.length}`;
    } else if (status === "stopping" || status === "finalizing") {
        button.name = "停止処理中";
    } else if (status === "blocked") {
        button.name = "停止確認待ち";
    } else {
        button.name = "連続生成";
    }
    if (pause) {
        const canPause = status === "active" && !node.sceneBatchStarting
            && !run.preparing && !run.finalizing && !run.cancelled && !run.releaseBlocked;
        const draining = run?.waiting || run?.queueing || run?.pauseReleasePromise
            || (run?.pauseRequested && run.nextIndex >= run.total);
        pause.name = canPause && run.pauseRequested ? (draining ? "停止中..." : "再開") : "一時停止";
        pause.disabled = !canPause || !!(run.pauseRequested && draining);
    }
    if ([button.name, button.disabled, pause?.name, pause?.disabled].some((value, index) => value !== previousState[index])) {
        markSceneNodeChanged(node, options);
    }
}

async function toggleSceneBatchPause(node) {
    const run = sceneBatchRunForNode(node);
    if (!run || sceneBatchRun !== run || !sceneNodeHasCurrentOwner(node)
        || node.sceneBatchStarting || run.preparing || run.finalizing || run.cancelled || run.releaseBlocked) {
        return;
    }
    if (run.pauseRequested && (run.waiting || run.queueing || run.pauseReleasePromise)) {
        return;
    }
    if (run.pauseRequested && !run.pauseGPUReleased) {
        await settleSceneBatchPause(run);
        if (sceneBatchRun !== run || !run.pauseGPUReleased) return;
    }
    run.pauseRequested = !run.pauseRequested;
    run.pauseGPUReleased = false;
    if (run.nextTimer) {
        clearTimeout(run.nextTimer);
        run.nextTimer = null;
    }
    refreshSceneBatchRunNode(run, { graphChange: false, background: false });
    if (run.pauseRequested) {
        scheduleActiveSceneBatchReconcile(run);
        settleSceneBatchPause(run);
    } else {
        if (run.activeReconcileTimer) {
            clearTimeout(run.activeReconcileTimer);
            run.activeReconcileTimer = null;
        }
        scheduleNextSceneBatchItem(run);
    }
}

function settleSceneBatchPause(run, finishing = false) {
    if (run.pauseGPUReleased || (!finishing && (sceneBatchRun !== run || !run.pauseRequested
        || run.waiting || run.queueing || run.finalizing || run.nextIndex >= run.total))) {
        return Promise.resolve();
    }
    if (run.pauseReleasePromise) return run.pauseReleasePromise;
    run.pauseReleasePromise = sceneGPUController.freeComfy().then(() => {
        run.pauseGPUReleased = true;
    }).catch((error) => {
        if (sceneBatchRun === run) {
            showSceneBatchError("GPUメモリを解放できませんでした。「再開」で再試行します。", error);
        } else {
            console.warn("[Scene Prompt] 一時停止時のGPUメモリ解放に失敗しました。", error);
        }
    }).finally(() => {
        run.pauseReleasePromise = null;
        if (sceneBatchRun === run) {
            refreshSceneBatchRunNode(run, { graphChange: false, background: false });
        } else if (!run.finalizing && !run.finalized && sceneBatchFinalizingRuns.delete(run)) {
            activateNextSceneBatchRun();
        }
    });
    refreshSceneBatchRunNode(run, { graphChange: false, background: false });
    return run.pauseReleasePromise;
}

function updateSceneExpandCountWidget(node) {
    const widget = findSceneWidget(node, "expand_total_count");
    if (!widget) {
        return;
    }
    const counts = sceneExpandCounts(node);
    const { totalBatches, totalImages } = counts;
    widget.value = sceneExpandCountLabel(node, counts);
    widget.sceneTotalCount = totalBatches;
    widget.sceneTotalImages = totalImages;
}

function drawSceneExpandCount(ctx, node, width, y, height) {
    const drawWidth = sceneWidgetDrawWidth(node, width, 220);
    const widget = findSceneWidget(node, "expand_total_count");
    const counts = sceneExpandCounts(node);
    const { totalBatches, totalImages } = counts;
    if (widget) {
        widget.sceneTotalCount = totalBatches;
        widget.sceneTotalImages = totalImages;
        widget.value = sceneExpandCountLabel(node, counts);
    }
    const label = widget?.value || "0回";
    const text = label.startsWith("生成中 ") ? label : label.startsWith("準備中") ? `生成${label}` : `生成 ${label}`;
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, y, drawWidth, height);
    ctx.clip();
    ctx.font = "bold 12px sans-serif";
    ctx.textBaseline = "middle";
    ctx.fillStyle = totalBatches > 0 ? "#ffe36d" : "#aab3c4";
    ctx.fillText(fitCanvasText(ctx, text, Math.max(40, drawWidth - 20)), 10, y + Math.max(10, height / 2));
    ctx.restore();
}

function addSceneExpandCountWidget(node) {
    const existing = findSceneWidget(node, "expand_total_count");
    if (existing) {
        return existing;
    }
    const widget = {
        type: "scene_expand_total_count",
        name: "生成枚数",
        value: "",
        serialize: false,
        options: { serialize: false },
        sceneRole: "expand_total_count",
        computeSize(width) {
            return [sceneWidgetDrawWidth(node, width, 220), 22];
        },
        draw(ctx, drawNode, width, y, height) {
            drawSceneExpandCount(ctx, drawNode, width, y, height);
        },
    };
    return addSceneCustomWidget(node, widget);
}

function showSceneBatchError(message, error = null) {
    const detail = error?.message ? `${message}\n${error.message}` : message;
    console.error("[Scene Prompt]", detail, error || "");
    if (app.ui?.dialog?.show) {
        const dialogBody = document.createElement("div");
        dialogBody.textContent = detail;
        dialogBody.style.whiteSpace = "pre-wrap";
        app.ui.dialog.show(dialogBody);
    } else if (typeof window !== "undefined") {
        window.alert(detail);
    }
}

function sceneErrorNodeLabel(node, classType = nodeClassName(node), inputs = {}) {
    const display = SCENE_NODE_DISPLAY_NAMES[classType] || classType || "Sceneノード";
    const stringValue = value => typeof value === "string" ? value.trim() : "";
    const title = stringValue(node?.title);
    const name = [inputs.source_node_name, inputs.prompt_name, inputs.path_name,
        title !== classType && title !== display ? title : "", findWidget(node, "prompt_name")?.value, findWidget(node, "path_name")?.value]
        .map(stringValue).find(Boolean) || display;
    if (["ScenePresetReference", "ScenePresetOutput"].includes(classType)) {
        const presetId = stringValue(inputs.preset_id) || stringValue(findWidget(node, "preset_id")?.value);
        const presetName = stringValue(inputs.preset_name) || stringValue(findWidget(node, "preset_name")?.value)
            || stringValue(scenePresetList?.find(preset => preset.preset_id === presetId)?.name) || presetId;
        return presetName ? `Preset「${presetName}」${name !== display ? ` / ノード「${name}」` : ""}` : `Presetノード「${name}」`;
    }
    return `ノード「${name}」${name !== display ? ` (${display})` : ""}`;
}

function sceneNodeDisplayNameFromValidation(nodeId, nodeError, prompt = null, submittedNodes = null) {
    const classType = String(nodeError?.class_type || "").trim();
    const submitted = prompt?.output?.[String(nodeId)];
    const candidate = prompt ? submittedNodes?.get(String(nodeId)) || { type: submitted?.class_type, title: submitted?._meta?.title } : sceneNodeById(nodeId);
    const matches = candidate && [classType, SCENE_NODE_DISPLAY_NAMES[classType]].includes(nodeClassName(candidate));
    return sceneErrorNodeLabel(matches ? candidate : null, classType, submitted?.class_type === classType ? submitted.inputs || {} : {});
}

function sceneValidationInputName(reason) {
    return String(reason?.extra_info?.input_name || reason?.details || "").trim();
}

function isScenePromptInputName(name) {
    return /^scene_prompt(?:\d+)?$/.test(String(name || "").trim());
}

function sceneValidationInputLabel(name) {
    if (isScenePromptInputName(name)) return `シーンプロンプト${name.slice("scene_prompt".length) ? ` ${name.slice("scene_prompt".length)}` : ""}`;
    return ({ width: "画像の幅", height: "画像の高さ", batch_size: "バッチ枚数", matrix: "Matrix", model: "モデル", clip: "CLIP", vae: "VAE", positive_json: "ポジティブ候補", negative_json: "ネガティブ候補", matrix_json: "Matrixの行データ" })[name]
        || SCENE_WIDGET_LABELS[name] || name || "入力";
}

function sceneValidationReasonMessage(reason) {
    const input = sceneValidationInputLabel(sceneValidationInputName(reason));
    const info = reason?.extra_info || {};
    const received = info.received_value !== undefined ? ` 現在の値: ${JSON.stringify(info.received_value)}。` : "";
    switch (reason?.type) {
        case "required_input_missing":
            return `必須入力「${input}」がありません。ノードの設定を入力するか、対応する出力を接続してください。`;
        case "value_not_in_list":
            return `「${input}」の選択値が現在の候補にありません。${received}「${input}」を開き、利用できる候補から選び直してください。`;
        case "invalid_input_type": {
            const expected = info.input_type || info.input_config?.[0];
            return `「${input}」のデータ形式が一致しません。${expected && typeof expected === "string" ? `必要な形式: ${expected}。` : ""}対応する種類の出力をつなぎ直すか、設定値を確認してください。`;
        }
        case "value_smaller_than_min":
        case "value_bigger_than_max": {
            const minimum = reason.type === "value_smaller_than_min";
            const bound = info[minimum ? "min" : "max"] ?? info.input_config?.[1]?.[minimum ? "min" : "max"];
            return `「${input}」が${minimum ? "最小値より小さい" : "最大値より大きい"}ため使用できません。${received}${bound !== undefined ? `${bound}${minimum ? "以上" : "以下"}の値に変更してください。` : "ノードに表示される範囲内の値に変更してください。"}`;
        }
        default:
            return [reason?.message || reason?.type || "入力を検証できませんでした。", reason?.details].filter(Boolean).join(" / ");
    }
}

function scenePromptValidationEntries(payload) {
    const nodeErrors = payload?.node_errors && typeof payload.node_errors === "object"
        ? payload.node_errors
        : {};
    const entries = [];
    for (const [nodeId, nodeError] of Object.entries(nodeErrors)) {
        const classType = String(nodeError?.class_type || "").trim();
        if (!SCENE_NODE_DISPLAY_NAMES[classType]) {
            continue;
        }
        const reasons = Array.isArray(nodeError?.errors) ? nodeError.errors : [];
        if (!reasons.length) {
            continue;
        }
        entries.push({ nodeId, nodeError, reasons });
    }
    return entries;
}

function formatPromptValidationMessage(payload, prompt = null) {
    const entries = scenePromptValidationEntries(payload);
    const submittedNodes = prompt?.workflow?.nodes ? new Map(prompt.workflow.nodes.map(node => [String(node.id), node])) : null;
    const lines = [
        "Sceneノードの入力を確認してください。生成を開始できませんでした。",
        "",
    ];

    for (const { nodeId, nodeError, reasons } of entries) {
        const nodeName = sceneNodeDisplayNameFromValidation(nodeId, nodeError, prompt, submittedNodes);
        lines.push(`・${nodeName}`);
        for (const reason of reasons) {
            lines.push(`  - ${sceneValidationReasonMessage(reason)}`);
        }
    }
    for (const nodeError of Object.values(payload?.node_errors || {})) {
        if (SCENE_NODE_DISPLAY_NAMES[nodeError?.class_type]) continue;
        lines.push(`・${nodeError?.class_type || "その他のノード"}`);
        for (const reason of nodeError?.errors || []) lines.push(`  - ${[reason?.message, reason?.details].filter(Boolean).join(" / ")}`);
    }

    return lines.join("\n").trim();
}

function maybeShowPromptValidationError(payload, prompt = null) {
    const entries = scenePromptValidationEntries(payload);
    if (!entries.length) {
        return false;
    }

    const message = formatPromptValidationMessage(payload, prompt);
    const key = JSON.stringify({
        message,
        nodes: entries.map(({ nodeId, nodeError, reasons }) => ({
            nodeId,
            class_type: nodeError?.class_type || "",
            reasons: reasons.map((reason) => ({
                type: reason?.type || "",
                input: sceneValidationInputName(reason),
            })),
            outputs: nodeError?.dependent_outputs || [],
        })),
    });
    const now = Date.now();
    if (key === sceneLastPromptValidationErrorKey && now - sceneLastPromptValidationErrorAt < 1500) {
        return true;
    }
    sceneLastPromptValidationErrorKey = key;
    sceneLastPromptValidationErrorAt = now;
    showSceneBatchError(message);
    return true;
}

function showPromptValidationErrorFromThrown(error, prompt = null) {
    const candidates = [
        error?.response,
        error?.responseJson,
        error?.data,
        error,
    ];
    for (const candidate of candidates) {
        if (candidate && typeof candidate === "object" && maybeShowPromptValidationError(candidate, prompt)) {
            return true;
        }
    }
    return false;
}

function cloneScenePromptPayload(value) {
    if (typeof structuredClone === "function") {
        return structuredClone(value);
    }
    return JSON.parse(JSON.stringify(value));
}

async function createSceneBatchPromptSnapshot(expandNodeId) {
    const graphToPrompt = typeof app.graphToPrompt === "function" ? app.graphToPrompt.bind(app) : null;
    if (!graphToPrompt) {
        throw new Error("このComfyUIでは開始時点のプロンプトを安全に固定できません。");
    }
    commitActiveMatrixLineDraft();
    const prompt = await graphToPrompt();
    applySceneSourceNodeNames(prompt);
    const snapshot = sliceSceneBatchPrompt(cloneScenePromptPayload(prompt || {}), expandNodeId);
    const expandPrompt = snapshot?.output?.[String(expandNodeId)];
    if (!snapshot?.output || !expandPrompt?.inputs) {
        throw new Error("Scene Prompt Expand のプロンプトを取得できませんでした。");
    }
    // Run preparation validates Random probabilities and connections against
    // this snapshot; the active tab may already contain a different workflow.
    return snapshot;
}

function applySceneSourceNodeNames(apiGraph, options = {}) {
    const savedNodes = apiGraph?.workflow?.nodes;
    const nodes = savedNodes ? new Map(savedNodes.map((node) => [String(node.id), node])) : null;
    for (const [nodeId, promptNode] of Object.entries(apiGraph?.output || {})) {
        if (!SCENE_SOURCE_NODE_CLASS_TYPES.has(promptNode?.class_type)) {
            continue;
        }
        if (options.onlyMissing && String(promptNode?.inputs?.source_node_name || "").trim()) {
            continue;
        }
        const node = nodes ? nodes.get(nodeId) : sceneNodeById(nodeId);
        if (!node || !isScenePromptSourceNode(node)) {
            continue;
        }
        promptNode.inputs = promptNode.inputs || {};
        promptNode.inputs.source_node_name = sceneSourceNodeName(node);
    }
    return apiGraph;
}

function applyScenePresetSwitchBindings(apiGraph, graph) {
    const savedNodes = apiGraph?.workflow?.nodes;
    const nodes = savedNodes ? new Map(savedNodes.map((node) => [String(node.id), node])) : null;
    for (const [nodeId, promptNode] of Object.entries(apiGraph?.output || {})) {
        const properties = (nodes ? nodes.get(nodeId) : graph?.getNodeById?.(nodeId))?.properties;
        const values = properties?.scene_switch_values;
        if (promptNode?.class_type === "ScenePresetInput" && values !== undefined) {
            promptNode.inputs ||= {};
            promptNode.inputs.switch_values = sceneSwitchBundle(values);
        }
        if (promptNode?.class_type === "ScenePrompterMerge" && properties?.scene_matrix_scope_only_right === true) {
            promptNode.inputs ||= {};
            promptNode.inputs.scene_scope_only_right = true;
        }
        if (promptNode?.class_type === "ScenePromptCounter" && properties?.scene_prompt_trace_kind === "whole") {
            promptNode.inputs ||= {};
            promptNode.inputs.prompt_trace_kind = "whole";
            if (properties.scene_filename_part) promptNode.inputs.filename_part = properties.scene_filename_part;
        }
        const randomSeed = properties?.scene_random_seed;
        if (promptNode?.class_type === "ScenePromptRandomRoute" && String(randomSeed?.node_id) === nodeId) {
            promptNode.inputs ||= {};
            promptNode.inputs.seed_source_id = randomSeed.seed_source_id;
        }
    }
    return apiGraph;
}

function installScenePresetSwitchBindings() {
    if (typeof app.graphToPrompt !== "function" || app.graphToPrompt.scenePresetSwitchBindings) return;
    const original = app.graphToPrompt;
    app.graphToPrompt = async function (...args) {
        flushSceneWeightDraft();
        commitActiveMatrixLineDraft();
        const bindings = new Map((this.graph?._nodes || [])
            .filter((node) => ["ScenePresetInput", "ScenePromptCounter", "ScenePromptRandomRoute"].includes(nodeClassName(node))
                || node.properties?.scene_matrix_scope_only_right === true)
            .map((node) => [String(node.id), { properties: {
                scene_switch_values: node.properties?.scene_switch_values === undefined ? undefined : sceneSwitchBundle(node.properties.scene_switch_values),
                scene_prompt_trace_kind: node.properties?.scene_prompt_trace_kind,
                scene_filename_part: node.properties?.scene_filename_part,
                scene_random_seed: node.properties?.scene_random_seed ? { ...node.properties.scene_random_seed } : undefined,
                scene_matrix_scope_only_right: node.properties?.scene_matrix_scope_only_right,
            } }]));
        return applyScenePresetSwitchBindings(await original.apply(this, args), { getNodeById: (id) => bindings.get(String(id)) });
    };
    app.graphToPrompt.scenePresetSwitchBindings = true;
}

function sceneRunTargetNodes(apiGraph) {
    return Object.values(apiGraph?.output || {}).filter((node) => (
        node?.class_type === "ScenePrompter"
        || node?.class_type === "SceneMatrix"
        || node?.class_type === "SceneExpandedMatrix"
        || node?.class_type === "ScenePath"
        || node?.class_type === "ScenePresetReference"
        || node?.class_type === "ScenePrompterExpand"
        || node?.class_type === "ScenePromptToText"
    ));
}

function applySceneRunHandle(apiGraph, runHandle) {
    const targetNodes = Object.values(apiGraph?.output || {}).filter((node) => (
        node?.class_type === "ScenePrompter"
        || node?.class_type === "SceneMatrix"
        || node?.class_type === "SceneExpandedMatrix"
        || node?.class_type === "ScenePath"
        || node?.class_type === "ScenePresetReference"
        || node?.class_type === "ScenePrompterExpand"
        || node?.class_type === "ScenePromptToText"
    ));
    for (const node of targetNodes) {
        node.inputs = node.inputs || {};
        node.inputs.run_handle = runHandle;
        delete node.inputs.user_id;
    }
    return apiGraph;
}

async function prepareSceneRunContext(apiGraph, expandNodeId = null, workflow = null, pathTimestamp = sceneBatchRunId()) {
    if (!sceneRunTargetNodes(apiGraph).length) {
        return null;
    }
    workflow ??= apiGraph?.workflow || null;
    const response = await api.fetchApi("/scene_prompt/runs/prepare", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ api_graph: apiGraph, expand_node_id: expandNodeId, workflow, client_id: api.clientId || "", path_timestamp: pathTimestamp }),
    });
    const data = await readApiJson(response, "Scene Promptの実行準備に失敗しました");
    if (!response.ok || !data?.run_handle) {
        const error = new Error(data?.error || "Scene Promptの実行準備に失敗しました");
        error.scenePresetReferenceId = data?.node_id ? String(data.node_id) : "";
        throw error;
    }
    applySceneRunHandle(apiGraph, String(data.run_handle));
    return data;
}

function promptDescendantIds(nodes, sourceId) {
    const targets = new Map();
    for (const [nodeId, node] of Object.entries(nodes || {})) {
        for (const input of Object.values(node?.inputs || {})) {
            const linkedId = apiLink(input);
            if (!linkedId) {
                continue;
            }
            const entries = targets.get(linkedId) || [];
            entries.push(String(nodeId));
            targets.set(linkedId, entries);
        }
    }
    const descendants = new Set();
    const pending = [String(sourceId)];
    while (pending.length) {
        const nodeId = pending.pop();
        if (descendants.has(nodeId) || !nodes?.[nodeId]) {
            continue;
        }
        descendants.add(nodeId);
        pending.push(...(targets.get(nodeId) || []));
    }
    return descendants;
}

function promptAncestorIds(nodes, nodeIds) {
    const ancestors = new Set();
    const pending = [...nodeIds];
    while (pending.length) {
        const nodeId = String(pending.pop());
        if (ancestors.has(nodeId) || !nodes?.[nodeId]) {
            continue;
        }
        ancestors.add(nodeId);
        for (const input of Object.values(nodes[nodeId]?.inputs || {})) {
            const linkedId = apiLink(input);
            if (linkedId) {
                pending.push(linkedId);
            }
        }
    }
    return ancestors;
}

function sliceSceneBatchPrompt(prompt, expandNodeId) {
    const nodes = prompt?.output;
    const expandId = String(expandNodeId);
    if (!nodes?.[expandId]) {
        throw new Error("Scene Prompt Expand のプロンプトを取得できませんでした。");
    }
    const branch = promptDescendantIds(nodes, expandId);
    const keep = promptAncestorIds(nodes, branch);
    for (const nodeId of keep) {
        if (nodeId !== expandId && nodes[nodeId]?.class_type === "ScenePrompterExpand") {
            throw new Error("この出力は複数の Scene Prompt Expand に接続されているため実行できません。");
        }
    }
    const snapshot = { ...prompt, output: {} };
    for (const nodeId of keep) {
        snapshot.output[nodeId] = nodes[nodeId];
    }
    return snapshot;
}

function showSceneNotification(message) {
    console.info("[Scene Prompt]", message);
    if (typeof document === "undefined") {
        return;
    }
    let notice = document.getElementById("scene-prompt-notification");
    if (!notice) {
        notice = document.createElement("div");
        notice.id = "scene-prompt-notification";
        notice.className = "pc-scene-notification";
        document.body.appendChild(notice);
    }
    notice.textContent = message;
    notice.hidden = false;
    if (scenePresetNotificationTimer) {
        clearTimeout(scenePresetNotificationTimer);
    }
    scenePresetNotificationTimer = setTimeout(() => {
        notice.hidden = true;
        scenePresetNotificationTimer = null;
    }, 3200);
}

async function resolveScenePresetsForRun(run, snapshot, expandNodeId) {
    if (run.cancelled) {
        return null;
    }
    const referenceIds = scenePresetReferenceIdsForExpand(snapshot, expandNodeId);
    const targets = { graph: run.graph, nodes: run.presetErrorNodes || [], nodeIds: referenceIds };
    clearScenePresetReferenceErrors(targets);
    const data = await prepareSceneRunContext(snapshot, expandNodeId, null, run.pathTimestamp);
    if (run.cancelled) {
        releaseSceneRunHandle(data?.run_handle);
        return null;
    }
    clearScenePresetReferenceErrors(targets);
    run.runHandle = String(data.run_handle);
    return data;
}

function releaseCancelledSceneBatchRun(run) {
    if (!run || run.snapshotReleased) {
        return;
    }
    run.snapshotReleased = true;
    releaseSceneRunHandle(run.runHandle);
    releaseSceneBatchGPU(run).catch(sceneGPUController.onCleanupError);
}

async function prepareSceneBatchGPU(run) {
    if (run.gpuPolicyId) return run.gpuPolicyId;
    if (!run.gpuPolicyPromise) {
        run.gpuPolicyPromise = sceneGPUController.prepareImage(run.gpuSettings, {
            runHandle: run.runHandle, continuous: true,
        });
    }
    try {
        const policyId = await run.gpuPolicyPromise;
        if (run.gpuReleaseRequested) {
            await sceneGPUController.releaseImage(policyId);
            throw new Error("連続生成を停止したため画像生成を中止しました。");
        }
        run.gpuPolicyId = policyId;
        return policyId;
    } finally { run.gpuPolicyPromise = null; }
}

async function releaseSceneBatchGPU(run) {
    if (!run || run.gpuReleaseRequested) return;
    run.gpuReleaseRequested = true;
    // A still-pending preparation releases its own late response.
    const policyId = run.gpuPolicyId;
    run.gpuPolicyId = "";
    if (policyId) await sceneGPUController.releaseImage(policyId);
}

function cancelSceneBatchRunPreparation(run) {
    if (!run || run.cancelled) {
        return;
    }
    run.cancelled = true;
    releaseCancelledSceneBatchRun(run);
}

function scenePresetReferenceIdsForExpand(apiGraph, expandNodeId) {
    const nodes = apiGraph?.output;
    const expand = nodes?.[String(expandNodeId)];
    const source = apiLink(apiInput(expand, "scene_prompt"));
    if (!source || !nodes) {
        return [];
    }
    const ids = new Set();
    const visited = new Set();
    const visit = (nodeId) => {
        const normalizedId = String(nodeId);
        if (visited.has(normalizedId)) {
            return;
        }
        visited.add(normalizedId);
        const node = nodes[normalizedId];
        if (!node) {
            return;
        }
        if (node.class_type === "ScenePresetReference") {
            ids.add(normalizedId);
        }
        for (const value of Object.values(node.inputs || {})) {
            const linkedId = apiLink(value);
            if (linkedId) {
                visit(linkedId);
            }
        }
    };
    visit(source);
    return [...ids];
}

function markScenePresetReferenceErrors(message, options = {}) {
    const graph = options.graph || app.graph;
    const targetIds = new Set();
    if (options.nodeId) {
        targetIds.add(String(options.nodeId));
    } else {
        for (const nodeId of options.relatedNodeIds || []) {
            targetIds.add(String(nodeId));
        }
    }
    if (!targetIds.size) {
        return;
    }
    for (const node of options.nodes || graph?._nodes || []) {
        if (graph?.getNodeById(node.id) !== node || !isScenePresetReferenceNode(node) || !targetIds.has(String(node.id))) {
            continue;
        }
        if (!node.scenePresetOriginalColors) {
            node.scenePresetOriginalColors = { color: node.color, bgcolor: node.bgcolor };
        }
        node.color = "#7f1d1d";
        node.bgcolor = "#3b1010";
        node.scenePresetError = message;
        node.setDirtyCanvas?.(true, true);
    }
}

function clearScenePresetReferenceErrors(options = {}) {
    const graph = options.graph || app.graph;
    const targetIds = new Set((options.nodeIds || []).map((nodeId) => String(nodeId)));
    if (!targetIds.size) {
        return;
    }
    for (const node of options.nodes || graph?._nodes || []) {
        if (graph?.getNodeById(node.id) !== node || !isScenePresetReferenceNode(node) || !node.scenePresetOriginalColors || !targetIds.has(String(node.id))) {
            continue;
        }
        node.color = node.scenePresetOriginalColors.color;
        node.bgcolor = node.scenePresetOriginalColors.bgcolor;
        node.scenePresetOriginalColors = null;
        node.scenePresetError = "";
        node.setDirtyCanvas?.(true, true);
    }
}

async function queueSingleScenePrompt() {
    const run = sceneBatchRun;
    if (run && run.nextIndex > 0 && !run.cachedPrompt) {
        throw new Error("連続生成用プロンプトを作成できませんでした。最初から実行し直してください。");
    }
    if (run?.cachedPrompt) {
        const expandPrompt = run.cachedPrompt.output?.[String(run.nodeId)];
        if (!expandPrompt?.inputs) {
            throw new Error("連続生成用プロンプトを更新できませんでした。");
        }
        expandPrompt.inputs.current_index = run.nextIndex;
        expandPrompt.inputs.run_id = run.runId;
        expandPrompt.inputs.seed_base = run.currentSeed;
        expandPrompt.inputs.seed_base_literal = false;
        syncSceneToTextInputs(run.cachedPrompt, run.nextIndex, run.currentSeed);
        const result = await api.queuePrompt(0, run.cachedPrompt);
        acceptSceneBatchPrompt(run, result);
        return result;
    }

    if (run?.firstPromptSnapshot) {
        syncSceneToTextInputs(run.firstPromptSnapshot, 0, run.currentSeed);
        const result = await api.queuePrompt(0, run.firstPromptSnapshot);
        acceptSceneBatchPrompt(run, result);
        return result;
    }

    const queuePrompt = typeof app.queuePrompt === "function" ? app.queuePrompt.bind(app) : null;
    if (!queuePrompt) {
        throw new Error("ComfyUIのQueue関数が見つかりません。");
    }

    sceneQueuePromptSyncPaused += 1;
    try {
        return await queuePrompt(0, 1);
    } finally {
        sceneQueuePromptSyncPaused = Math.max(0, sceneQueuePromptSyncPaused - 1);
    }
}

function scenePromptInputSourceId(value) {
    if (!Array.isArray(value) || value.length !== 2
        || !((typeof value[0] === "string" && value[0] !== "") || (Number.isInteger(value[0]) && value[0] >= 0))
        || !Number.isInteger(value[1]) || value[1] < 0) {
        return "";
    }
    return String(value[0]);
}

function scenePromptInputSources(promptNode) {
    const sources = [];
    for (const value of Object.values(promptNode?.inputs || {})) {
        const sourceId = scenePromptInputSourceId(value);
        if (sourceId) {
            sources.push(sourceId);
        }
    }
    return sources;
}

function buildSceneBatchCachedPrompt(prompt, expandNodeId) {
    const cached = cloneScenePromptPayload(prompt);
    const output = cached?.output;
    const expandPrompt = output?.[String(expandNodeId)];
    const sourceId = scenePromptInputSourceId(expandPrompt?.inputs?.scene_prompt);
    if (!output || !expandPrompt?.inputs || !sourceId) {
        return null;
    }

    // Mark Switches reached through Scene sockets before cutting the cached plan.
    // A separate image/model/Boolean Switch keeps its native dependencies.
    const sceneSwitchIds = new Set(), seen = new Set();
    const scenePending = [sourceId, ...Object.values(output).filter(node => node?.class_type === "ScenePromptToText")
        .map(node => scenePromptInputSourceId(node.inputs?.scene_prompt))];
    while (scenePending.length) {
        const id = scenePending.pop(), node = output[id];
        if (!node || seen.has(id)) continue;
        seen.add(id);
        if (node.class_type === "ComfySwitchNode") sceneSwitchIds.add(id);
        for (const [name, value] of Object.entries(node.inputs || {})) {
            if (/^scene_prompt\d*$/u.test(name) || (node.class_type === "ComfySwitchNode" && ["on_true", "on_false"].includes(name))
                || (node.class_type === "ScenePromptSetter" && name === "input_scene_prompt") || name === "scene_variables"
                || (node.class_type === "SceneExpandedMatrix" && (name === "rows" || name === "matrix_seed")))
                scenePending.push(scenePromptInputSourceId(value));
        }
    }
    const canPrune = (id, node) => SCENE_PLAN_NODE_CLASS_TYPES.has(node?.class_type) || sceneSwitchIds.has(id);
    delete expandPrompt.inputs.scene_prompt;
    for (const node of Object.values(output)) {
        if (node?.class_type === "ScenePromptToText" && node.inputs) delete node.inputs.scene_prompt;
    }
    const referenceCounts = new Map();
    for (const promptNode of Object.values(output)) {
        for (const inputSourceId of scenePromptInputSources(promptNode)) {
            referenceCounts.set(inputSourceId, (referenceCounts.get(inputSourceId) || 0) + 1);
        }
    }

    const pending = Object.entries(output)
        .filter(([nodeId, promptNode]) => (
            canPrune(nodeId, promptNode)
            && (referenceCounts.get(nodeId) || 0) === 0
        ))
        .map(([nodeId]) => nodeId);
    while (pending.length) {
        const currentId = pending.pop();
        const promptNode = output[currentId];
        if (!promptNode || (referenceCounts.get(currentId) || 0) > 0) {
            continue;
        }
        if (!canPrune(currentId, promptNode)) {
            continue;
        }
        delete output[currentId];
        for (const inputSourceId of scenePromptInputSources(promptNode)) {
            const nextCount = Math.max(0, (referenceCounts.get(inputSourceId) || 0) - 1);
            referenceCounts.set(inputSourceId, nextCount);
            if (nextCount === 0) {
                pending.push(inputSourceId);
            }
        }
    }
    return cached;
}

function syncSceneToTextInputs(prompt, currentIndex, seedBase) {
    for (const node of Object.values(prompt?.output || {})) {
        if (node?.class_type !== "ScenePromptToText") continue;
        node.inputs = node.inputs || {};
        Object.assign(node.inputs, { current_index: currentIndex, seed_base: seedBase, seed_base_literal: false });
    }
}

function randomizeStandardSceneSeeds(prompt) {
    const nodes = Object.values(prompt?.output || {});
    const continuous = nodes.some((node) => node?.class_type === "ScenePrompterExpand" && String(node.inputs?.run_id || ""));
    const targets = nodes.filter((node) => (
        (node?.class_type === "ScenePrompterExpand" && !String(node.inputs?.run_id || ""))
        || (node?.class_type === "ScenePromptToText" && !continuous)
    ));
    if (!targets.length) return;
    const seed = sceneBatchSeedBase();
    for (const node of targets) {
        node.inputs = node.inputs || {};
        node.inputs.seed_base = seed;
        node.inputs.seed_base_literal = false;
    }
}

function samplerSeedControlWidget(node, inputName) {
    const names = inputName === "noise_seed"
        ? ["control_after_generate_noise_seed", "control_after_generate_noise", "control_after_generate"]
        : ["control_after_generate_seed", "control_after_generate"];
    return names.map((name) => findWidget(node, name)).find(Boolean) || null;
}

function captureRandomizedSamplerSeedTargets(graph) {
    const targets = [];
    for (const node of graph?._nodes || []) {
        for (const inputName of ["seed", "noise_seed"]) {
            const input = (node.inputs || []).find((candidate) => candidate?.name === inputName);
            if (!input || input.link != null) {
                continue;
            }
            const widget = findWidget(node, inputName);
            const control = samplerSeedControlWidget(node, inputName);
            const widgetIndex = node.widgets?.indexOf(widget) ?? -1;
            if (!widget || !control || widgetIndex < 0 || control.value !== "randomize") {
                continue;
            }
            targets.push({
                nodeId: String(node.id),
                inputName,
                widgetIndex,
                min: Number(widget.options?.min ?? 0),
                max: Number(widget.options?.max ?? Number.MAX_SAFE_INTEGER),
            });
        }
    }
    return targets;
}

function scenePromptWorkflowNodes(prompt) {
    return prompt?.workflow?.nodes || prompt?.extra_data?.workflow?.nodes || [];
}

function samplerSeedControlValue(workflowNode, target) {
    const named = workflowNode?.widgets_values_named;
    if (named && Object.hasOwn(named, "control_after_generate")) {
        return named.control_after_generate;
    }
    if (named && Object.hasOwn(named, `control_after_generate_${target.inputName}`)) {
        return named[`control_after_generate_${target.inputName}`];
    }
    const values = workflowNode?.widgets_values;
    return Array.isArray(values) ? values[target.widgetIndex + 1] : undefined;
}

function randomSamplerSeed(target, previousValue) {
    const min = Math.max(0, Math.ceil(Number.isFinite(target.min) ? target.min : 0));
    const max = Math.min(Number.MAX_SAFE_INTEGER, Math.floor(Number.isFinite(target.max) ? target.max : Number.MAX_SAFE_INTEGER));
    if (max < min) {
        return null;
    }
    const span = max - min + 1;
    let seed = sceneBatchSeedBase();
    if (seed < min || seed > max) {
        seed = min + (seed % span);
    }
    const previous = Number(previousValue);
    if (seed === previous && span > 1) {
        seed = seed < max ? seed + 1 : min;
    }
    return seed;
}

function applyRandomizedSamplerSeeds(prompt, targets) {
    const output = prompt?.output;
    if (!output || !targets?.length) {
        return;
    }
    const workflowNodes = new Map(scenePromptWorkflowNodes(prompt).map((node) => [String(node?.id), node]));
    for (const target of targets) {
        const promptNode = output[String(target.nodeId)];
        const input = promptNode?.inputs?.[target.inputName];
        if (typeof input !== "number") {
            continue;
        }
        const workflowNode = workflowNodes.get(String(target.nodeId));
        const control = samplerSeedControlValue(workflowNode, target);
        if (control !== undefined && control !== "randomize") {
            continue;
        }
        const seed = randomSamplerSeed(target, input);
        if (seed === null) {
            continue;
        }
        promptNode.inputs[target.inputName] = seed;
        if (Array.isArray(workflowNode?.widgets_values)) {
            workflowNode.widgets_values[target.widgetIndex] = seed;
        }
        if (workflowNode?.widgets_values_named && Object.hasOwn(workflowNode.widgets_values_named, target.inputName)) {
            workflowNode.widgets_values_named[target.inputName] = seed;
        }
    }
}

function scenePromptSamplerSeedTargets(prompt) {
    let hasExpand = false;
    for (const node of Object.values(prompt?.output || {})) {
        if (node?.class_type !== "ScenePrompterExpand") {
            continue;
        }
        hasExpand = true;
        const runId = String(node.inputs?.run_id || "");
        const run = sceneBatchRun?.runId === runId ? sceneBatchRun : sceneBatchDetachedRuns.get(runId);
        if (run) {
            return run.samplerSeedTargets;
        }
    }
    return hasExpand ? captureRandomizedSamplerSeedTargets(app.graph) : [];
}

function syncSceneMatrixPromptInputs(prompt) {
    // Native graphToPrompt already captured these widgets after committing drafts.
    if (prompt?.workflow) return prompt;
    commitActiveMatrixLineDraft();
    for (const [nodeId, promptNode] of Object.entries(prompt?.output || {})) {
        if (promptNode?.class_type !== "SceneMatrix") {
            continue;
        }
        const node = sceneNodeById(nodeId);
        if (!node || (node.type !== "SceneMatrix" && node.type !== "Scene Matrix")) {
            continue;
        }
        promptNode.inputs = promptNode.inputs || {};
        promptNode.inputs.matrix_json = serializeMatrixState(readMatrixState(node));
    }
    return prompt;
}

function installSceneBatchPromptCapture() {
    if (api.__ScenePromptBatchCaptureInstalled || typeof api.queuePrompt !== "function") {
        return;
    }
    const originalQueuePrompt = api.queuePrompt;

    function resetQueuedSceneCursorWidgets(values, cursorKey, runKey) {
        if (!values) return values;
        const hasCursor = Object.hasOwn(values, cursorKey) && values[cursorKey] !== 0;
        const hasRun = runKey != null && Object.hasOwn(values, runKey) && values[runKey] !== "";
        if (!hasCursor && !hasRun) return values;
        const updated = Array.isArray(values) ? values.slice() : { ...values };
        if (hasCursor) updated[cursorKey] = 0;
        if (hasRun) updated[runKey] = "";
        return updated;
    }

    function syncOrdinarySceneSubmission(prompt, resetCursor) {
        let hasCursor = false;
        for (const node of Object.values(prompt?.output || {})) {
            if (!node?.inputs) continue;
            const expand = node.class_type === "ScenePrompterExpand";
            if (expand) node.inputs.run_id = "";
            if (resetCursor && (expand || node.class_type === "ScenePromptToText")) {
                node.inputs.current_index = 0;
                hasCursor = true;
            }
        }

        const workflow = prompt?.workflow;
        if (!hasCursor || !Array.isArray(workflow?.nodes)) return;
        // History uses the same captured workflow as the execution payload. Never
        // look up an ID in the live graph, which may have switched tabs.
        let nodes;
        for (const [index, node] of workflow.nodes.entries()) {
            const kind = prompt.output[String(node?.id)]?.class_type;
            if (kind !== node?.type) continue;
            const expand = kind === "ScenePrompterExpand";
            if (!expand && kind !== "ScenePromptToText") continue;
            const widgets = resetQueuedSceneCursorWidgets(node.widgets_values, expand ? 0 : 1, expand ? 1 : null);
            const named = resetQueuedSceneCursorWidgets(node.widgets_values_named, "current_index", expand ? "run_id" : null);
            if (widgets === node.widgets_values && named === node.widgets_values_named) continue;
            nodes ??= workflow.nodes.slice();
            nodes[index] = { ...node };
            if (widgets !== node.widgets_values) nodes[index].widgets_values = widgets;
            if (named !== node.widgets_values_named) nodes[index].widgets_values_named = named;
        }
        if (nodes) prompt.workflow = { ...workflow, nodes };
    }

    api.queuePrompt = async function (number, prompt, options) {
        const submissionRun = typeof sceneBatchRunFromPrompt === "function" ? sceneBatchRunFromPrompt(prompt) : null;
        const gpuSettings = submissionRun?.gpuSettings || sceneGPUController.snapshot();
        const submissionWorkflow = submissionRun?.workflow
            || (typeof sceneWorkflowFromPrompt === "function" ? sceneWorkflowFromPrompt(prompt) : null);
        if (!submissionRun) {
            syncSceneMatrixPromptInputs(prompt);
            // ComfyUI's Run button supplies previewMethod, even when unset.
            // Explicit API replay calls can request a particular Scene row.
            syncOrdinarySceneSubmission(prompt, options != null && Object.hasOwn(options, "previewMethod"));
        }
        const samplerSeedTargets = scenePromptSamplerSeedTargets(prompt);
        applySceneSourceNodeNames(prompt, { onlyMissing: true });
        randomizeStandardSceneSeeds(prompt);
        let preparedRunHandle = "";
        if (!submissionRun?.runHandle && sceneRunTargetNodes(prompt).length) {
            const prepared = await prepareSceneRunContext(prompt);
            preparedRunHandle = String(prepared?.run_handle || "");
        }
        const run = submissionRun;
        const expandPrompt = prompt?.output?.[String(run?.nodeId)];
        const matchesFirstBatchPrompt = !!run?.firstApiPending
            && run.nextIndex === 0
            && expandPrompt?.class_type === "ScenePrompterExpand"
            && String(expandPrompt.inputs?.run_id || "") === run.runId
            && Number(expandPrompt.inputs?.current_index || 0) === 0;
        applyRandomizedSamplerSeeds(prompt, samplerSeedTargets);
        let result;
        let policyId = "";
        try {
            policyId = submissionRun
                ? await prepareSceneBatchGPU(submissionRun)
                : await sceneGPUController.prepareImage(gpuSettings, { runHandle: preparedRunHandle });
            sceneGPUController.applyImagePolicy(prompt, policyId);
            const queueClient = sceneGPUController.queueClient(originalQueuePrompt, policyId);
            if (matchesFirstBatchPrompt) {
                run.firstApiPending = false;
                run.cachedPrompt = buildSceneBatchCachedPrompt(prompt, run.nodeId);
            }
            result = await originalQueuePrompt.apply(queueClient, arguments);
        } catch (error) {
            releaseSceneRunHandle(preparedRunHandle);
            if (submissionRun) releaseSceneBatchGPU(submissionRun).catch(sceneGPUController.onCleanupError);
            else sceneGPUController.releaseImage(policyId).catch(sceneGPUController.onCleanupError);
            showPromptValidationErrorFromThrown(error, prompt);
            throw error;
        }
        const promptId = scenePromptIdFromValue(result);
        if (!promptId) {
            if (submissionRun) releaseSceneBatchGPU(submissionRun).catch(sceneGPUController.onCleanupError);
            else sceneGPUController.releaseImage(policyId).catch(sceneGPUController.onCleanupError);
        } else if (!submissionRun) {
            sceneGPUController.acceptImage(policyId);
        } else if (sceneBatchRun !== submissionRun) {
            releaseSceneBatchGPU(submissionRun).catch(sceneGPUController.onCleanupError);
        }
        if (promptId && typeof scenePromptSubmissionsById !== "undefined" && !sceneBatchTerminalEvents.has(promptId)) {
            scenePromptSubmissionsById.set(promptId, {
                workflow: submissionWorkflow,
                runId: submissionRun?.runId || "",
            });
        }
        if (preparedRunHandle && promptId) {
            registerQueuedSceneRunHandle(promptId, preparedRunHandle);
        } else if (preparedRunHandle) {
            releaseSceneRunHandle(preparedRunHandle);
        }
        if (matchesFirstBatchPrompt) {
            acceptSceneBatchPrompt(run, result);
        }
        return result;
    };
    api.__ScenePromptBatchCaptureInstalled = true;
}

function acceptSceneBatchPrompt(run, result) {
    const promptId = scenePromptIdFromValue(result);
    if (!run?.waiting || !promptId) {
        return "";
    }
    run.promptAccepted = true;
    run.currentPromptId = promptId;
    run.pendingPromptIds.add(promptId);
    scheduleActiveSceneBatchReconcile(run);
    refreshSceneBatchRunNode(run, { graphChange: false, background: false });
    if (run.runHandle && !run.runClaimed) {
        run.runClaimed = true;
        run.claimedPromptId ||= promptId;
        run.runClaimPromise = claimSceneRunHandle(run.runHandle, promptId).catch((error) => {
            run.runClaimed = false;
            markSceneBatchReleaseBlocked(run, "連続生成の実行状態を開始できませんでした。もう一度実行してください。");
            console.warn("[Scene Prompt] 実行コンテキストの開始に失敗しました。", error);
        });
    }
    pruneSceneBatchTerminalEvents();
    const terminal = sceneBatchTerminalEvents.get(promptId);
    if (terminal) {
        sceneBatchTerminalEvents.delete(promptId);
    }
    if (sceneBatchRun !== run) {
        if (terminal) {
            clearDetachedSceneBatchRun(run);
            releaseSceneBatchPlan(run.runId);
            sceneBatchRunsById.delete(run.runId);
            activateNextSceneBatchRun();
        } else {
            rememberPendingSceneBatchRelease(promptId, run.runId);
            refreshSceneBatchRunNode(run, { graphChange: false, background: false });
        }
    } else if (terminal) {
        queueMicrotask(() => {
            if (terminal.type === "success") {
                continueSceneBatchRun(terminal.detail);
            } else {
                failSceneBatchRun(terminal.detail);
            }
        });
    }
    return promptId;
}

function rememberSceneBatchTerminalEvent(type, detail) {
    const promptId = scenePromptIdFromValue(detail);
    if (!promptId) {
        return;
    }
    pruneSceneBatchTerminalEvents();
    sceneBatchTerminalEvents.set(promptId, { type, detail, completedAt: Date.now() });
}

function pruneSceneBatchTerminalEvents(now = Date.now()) {
    for (const [promptId, event] of sceneBatchTerminalEvents) {
        if (now - event.completedAt >= SCENE_RUN_TERMINAL_RETENTION_MS) sceneBatchTerminalEvents.delete(promptId);
    }
}

function releaseSceneBatchPlan(runId) {
    const key = String(runId || "");
    const run = sceneBatchRunsById.get(key) || sceneBatchDetachedRuns.get(key);
    if (!run || run.releaseRequested) {
        return run?.releasePromise || Promise.resolve(false);
    }
    run.releaseRequested = true;
    const release = () => Promise.all([
        releaseSceneRunHandle(run.runHandle),
        releaseSceneBatchGPU(run).catch(sceneGPUController.onCleanupError),
    ]);
    run.releasePromise = run.runClaimPromise
        ? Promise.resolve(run.runClaimPromise).then(release, release)
        : release();
    return run.releasePromise;
}

function pruneSceneRunTerminalPromptIds(now = Date.now()) {
    for (const [promptId, completedAt] of sceneRunTerminalPromptIds.entries()) {
        if (now - completedAt >= SCENE_RUN_TERMINAL_RETENTION_MS) {
            sceneRunTerminalPromptIds.delete(promptId);
        }
    }
}

function rememberSceneRunTerminalPromptId(promptId, now = Date.now()) {
    const key = String(promptId || "");
    if (!key) {
        return;
    }
    sceneRunTerminalPromptIds.delete(key);
    sceneRunTerminalPromptIds.set(key, now);
    pruneSceneRunTerminalPromptIds(now);
}

function consumeSceneRunTerminalPromptId(promptId, now = Date.now()) {
    pruneSceneRunTerminalPromptIds(now);
    const key = String(promptId || "");
    const found = sceneRunTerminalPromptIds.has(key);
    sceneRunTerminalPromptIds.delete(key);
    return found;
}

function releaseCompletedSceneRun(detail) {
    const promptId = scenePromptIdFromValue(detail);
    const runHandle = promptId ? sceneRunHandlesByPromptId.get(promptId) : "";
    if (!runHandle) {
        rememberSceneRunTerminalPromptId(promptId);
        return;
    }
    sceneRunHandlesByPromptId.delete(promptId);
    sceneRunTerminalPromptIds.delete(promptId);
    releaseSceneRunHandle(runHandle);
}

async function claimSceneRunHandle(runHandle, promptId) {
    const response = await api.fetchApi("/scene_prompt/runs/claim", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ run_handle: runHandle, prompt_id: promptId }),
    });
    const data = await readApiJson(response, "Scene Promptの実行開始に失敗しました");
    if (!response.ok || !data?.claimed) {
        throw new Error(data?.error || "Scene Promptの実行開始に失敗しました");
    }
}

function registerQueuedSceneRunHandle(promptId, runHandle) {
    const key = String(promptId || "");
    if (!key || !runHandle) {
        return;
    }
    claimSceneRunHandle(runHandle, key).then(() => {
        if (consumeSceneRunTerminalPromptId(key)) {
            releaseSceneRunHandle(runHandle);
            return;
        }
        sceneRunHandlesByPromptId.set(key, runHandle);
    }).catch((error) => {
        releaseSceneRunHandle(runHandle);
        console.warn("[Scene Prompt] 実行コンテキストの開始に失敗しました。", error);
    });
}

function releaseSceneRunHandle(runHandle, options = {}) {
    const key = String(runHandle || "");
    if (!key) {
        return Promise.resolve(false);
    }
    const keepalive = !!options.keepalive;
    const state = sceneRunReleaseStates.get(key) || {};
    const lane = keepalive ? "keepalive" : "normal";
    if (state[lane]) {
        return state[lane];
    }
    const release = (async () => {
        let lastError = null;
        const attempts = keepalive ? 1 : 3;
        for (let attempt = 1; attempt <= attempts; attempt += 1) {
            try {
                const response = await api.fetchApi("/scene_prompt/runs/release", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ run_handle: key }),
                    keepalive,
                });
                const data = await readApiJson(response, "生成計画の解放に失敗しました");
                if (!response.ok) {
                    throw new Error(data.error || "生成計画の解放に失敗しました");
                }
                return !!data.released;
            } catch (error) {
                lastError = error;
                if (attempt < attempts && !keepalive) {
                    await new Promise((resolve) => setTimeout(resolve, 250 * attempt));
                }
            }
        }
        console.warn("[Scene Prompt] 生成計画の解放に失敗しました。", lastError);
        return false;
    })();
    state[lane] = release;
    sceneRunReleaseStates.set(key, state);
    release.finally(() => {
        if (state[lane] === release) {
            state[lane] = null;
        }
        if (!state.normal && !state.keepalive) {
            sceneRunReleaseStates.delete(key);
        }
    });
    return release;
}

function releaseSceneRunsOnPageHide(event) {
    if (event?.persisted) {
        return;
    }
    const handles = new Set(sceneRunReleaseStates.keys());
    for (const run of sceneBatchRunsById.values()) {
        if (run?.runHandle
            && !run.waiting
            && !run.queueing
            && !run.currentPromptId
            && !run.pendingPromptIds?.size) {
            handles.add(run.runHandle);
        }
    }
    for (const run of sceneBatchDetachedRuns.values()) {
        if (run?.runHandle
            && !run.waiting
            && !run.queueing
            && !run.currentPromptId
            && !run.pendingPromptIds?.size) {
            handles.add(run.runHandle);
        }
    }
    for (const handle of handles) {
        releaseSceneRunHandle(handle, { keepalive: true });
    }
}

function clearPendingSceneBatchReleasesForRun(runId) {
    if (!runId) {
        return;
    }
    for (const [promptId, entry] of sceneBatchPendingReleases.entries()) {
        if (entry?.runId !== runId) {
            continue;
        }
        sceneBatchPendingReleases.delete(promptId);
        if (entry.timer) {
            clearTimeout(entry.timer);
        }
    }
}

function markSceneBatchReleaseBlocked(run, message) {
    if (!run || run.releaseBlocked) {
        return;
    }
    run.releaseBlocked = true;
    refreshSceneBatchRunNode(run, { graphChange: false, background: false });
    showSceneBatchError(message);
}

function sceneQueueContainsPrompt(value, promptId) {
    if (value == null) {
        return false;
    }
    if (typeof value === "string" || typeof value === "number") {
        return String(value) === String(promptId);
    }
    if (Array.isArray(value)) {
        return value.some((item) => sceneQueueContainsPrompt(item, promptId));
    }
    if (typeof value === "object") {
        return Object.entries(value).some(([key, item]) => (
            String(key) === String(promptId) || sceneQueueContainsPrompt(item, promptId)
        ));
    }
    return false;
}

function releaseDetachedSceneBatchRun(run, promptId) {
    if (!run || run.detachedReleased) {
        return;
    }
    run.detachedReleased = true;
    if (promptId && sceneBatchPendingReleases.has(promptId)) {
        releasePendingSceneBatchPlan({ prompt_id: promptId });
        return;
    }
    clearDetachedSceneBatchRun(run);
    clearPendingSceneBatchReleasesForRun(run.runId);
    sceneBatchRunsById.set(run.runId, run);
    releaseSceneBatchPlan(run.runId);
    sceneBatchRunsById.delete(run.runId);
    activateNextSceneBatchRun();
}

function scheduleDetachedSceneBatchReconcile(run, delay = SCENE_DETACHED_RETRY_MS) {
    if (!run?.runId || run.detachedReleased || run.detachedTimer) {
        return;
    }
    run.detachedTimer = setTimeout(() => {
        run.detachedTimer = null;
        if (sceneBatchDetachedRuns.get(run.runId) === run) {
            reconcileDetachedSceneBatchRun(run);
        }
    }, delay);
}

async function reconcileDetachedSceneBatchRun(run) {
    if (!run?.runId || run.reconciling) {
        return false;
    }
    const promptId = String(run.currentPromptId || "");
    if (!promptId) {
        return false;
    }
    run.reconciling = true;
    let released = false;
    try {
        const historyResponse = await api.fetchApi(`/history/${encodeURIComponent(promptId)}`);
        const history = await readApiJson(historyResponse, "連続生成の状態を確認できませんでした");
        if (!historyResponse.ok) {
            throw new Error(history.error || "連続生成の状態を確認できませんでした");
        }
        const hasHistory = sceneQueueContainsPrompt(history, promptId);
        if (hasHistory) {
            releaseDetachedSceneBatchRun(run, promptId);
            released = true;
            return true;
        }
        const queueResponse = await api.fetchApi("/queue");
        const queue = await readApiJson(queueResponse, "連続生成の状態を確認できませんでした");
        if (!queueResponse.ok) {
            throw new Error(queue.error || "連続生成の状態を確認できませんでした");
        }
        if (!sceneQueueContainsPrompt(queue, promptId)) {
            releaseDetachedSceneBatchRun(run, promptId);
            released = true;
            return true;
        }
        markSceneBatchReleaseBlocked(run, "前の連続生成はまだ実行待ちです。終了後にもう一度確認してください。");
        return false;
    } catch (error) {
        markSceneBatchReleaseBlocked(run, "前の連続生成の状態を確認できません。接続を確認して、もう一度押してください。");
        console.warn("[Scene Prompt] 連続生成の状態確認に失敗しました。", error);
        return false;
    } finally {
        run.reconciling = false;
        if (!released && sceneBatchDetachedRuns.get(run.runId) === run) {
            scheduleDetachedSceneBatchReconcile(run);
        }
    }
}

function rememberPendingSceneBatchRelease(promptId, runId) {
    if (!promptId || !runId) {
        return;
    }
    const previous = sceneBatchPendingReleases.get(promptId);
    if (previous?.timer) {
        clearTimeout(previous.timer);
    }
    const entry = { runId, timer: null };
    entry.timer = setTimeout(() => {
        if (sceneBatchPendingReleases.get(promptId) === entry) {
            const run = sceneBatchDetachedRuns.get(runId) || sceneBatchRunsById.get(runId);
            reconcileDetachedSceneBatchRun(run);
        }
    }, 5 * 60 * 1000);
    sceneBatchPendingReleases.set(promptId, entry);
}

function scheduleActiveSceneBatchReconcile(run) {
    if ((!run?.currentPromptId && !(run?.pauseRequested && run.claimedPromptId)) || run.activeReconcileTimer) {
        return;
    }
    run.activeReconcileTimer = setTimeout(() => {
        run.activeReconcileTimer = null;
        reconcileActiveSceneBatchRun(run);
    }, 90 * 1000);
}

async function reconcileActiveSceneBatchRun(run) {
    if (sceneBatchRun !== run || (!run?.waiting && !run?.pauseRequested) || run.reconciling) {
        return;
    }
    const promptId = String(run.currentPromptId || "");
    if (run.waiting && !promptId) {
        return;
    }
    run.reconciling = true;
    try {
        if (run.pauseRequested) {
            try {
                await run.runClaimPromise;
                if (sceneBatchRun !== run || !run.pauseRequested) return;
                await claimSceneRunHandle(run.runHandle, run.claimedPromptId);
            } catch (error) {
                console.warn("[Scene Prompt] 一時停止中の実行状態の更新に失敗しました。", error);
            }
            if (!run.waiting) return;
        }
        const historyResponse = await api.fetchApi(`/history/${encodeURIComponent(promptId)}`);
        const history = await readApiJson(historyResponse, "連続生成の状態を確認できませんでした");
        if (!historyResponse.ok) {
            throw new Error(history.error || "連続生成の状態を確認できませんでした");
        }
        const historyStatus = sceneHistoryStatus(history, promptId);
        if (historyStatus === "success") {
            continueSceneBatchRun({ prompt_id: promptId });
            return;
        }
        if (historyStatus === "error") {
            failSceneBatchRun({ prompt_id: promptId });
            return;
        }
        const queueResponse = await api.fetchApi("/queue");
        const queue = await readApiJson(queueResponse, "連続生成の状態を確認できませんでした");
        if (!queueResponse.ok) {
            throw new Error(queue.error || "連続生成の状態を確認できませんでした");
        }
        if (!sceneQueueContainsPrompt(queue, promptId)) {
            failSceneBatchRun({ prompt_id: promptId });
            return;
        }
    } catch (error) {
        console.warn("[Scene Prompt] 連続生成の再照合に失敗しました。", error);
    } finally {
        run.reconciling = false;
        if (sceneBatchRun === run && (run.waiting || run.pauseRequested)) {
            scheduleActiveSceneBatchReconcile(run);
        }
    }
}

function sceneHistoryStatus(history, promptId) {
    const entry = history?.[String(promptId)];
    const status = String(entry?.status?.status_str || "").toLowerCase();
    if (status === "success" || entry?.status?.completed === true) {
        return "success";
    }
    if (status === "error" || entry?.status?.completed === false) {
        return "error";
    }
    return "";
}

function rememberDetachedSceneBatchRun(run) {
    if (!run?.runId) {
        return;
    }
    if (run.detachedTimer) {
        clearTimeout(run.detachedTimer);
    }
    sceneBatchDetachedRuns.set(run.runId, run);
    scheduleDetachedSceneBatchReconcile(run);
}

function clearDetachedSceneBatchRun(run) {
    if (!run) {
        return;
    }
    const node = sceneNodeForRun(run);
    sceneBatchDetachedRuns.delete(run.runId);
    if (run.detachedTimer) {
        clearTimeout(run.detachedTimer);
        run.detachedTimer = null;
    }
    if (run.controlsResetPending) {
        if (node && String(findSceneWidget(node, "run_id")?.value || "") === run.runId) {
            resetSceneExpandRunControls(node, { mark: false });
        }
        run.controlsResetPending = false;
    }
    if (node) {
        updateSceneExpandButton(node);
        updateSceneExpandCountWidget(node);
    }
}

function releasePendingSceneBatchPlan(detail) {
    const promptId = scenePromptIdFromValue(detail);
    const entry = promptId ? sceneBatchPendingReleases.get(promptId) : null;
    if (!entry) {
        return;
    }
    sceneBatchPendingReleases.delete(promptId);
    clearTimeout(entry.timer);
    sceneBatchTerminalEvents.delete(promptId);
    const run = sceneBatchDetachedRuns.get(entry.runId) || sceneBatchRunsById.get(entry.runId);
    clearDetachedSceneBatchRun(run);
    clearPendingSceneBatchReleasesForRun(entry.runId);
    releaseSceneBatchPlan(entry.runId);
    sceneBatchRunsById.delete(entry.runId);
    activateNextSceneBatchRun();
}

function scenePromptIdFromValue(value) {
    const pending = [value];
    const seen = new Set();
    while (pending.length) {
        const current = pending.pop();
        if (current == null) continue;
        if (typeof current === "string" || typeof current === "number") {
            return String(current);
        }
        if (typeof current !== "object" || seen.has(current)) continue;
        seen.add(current);
        for (const key of ["prompt_id", "promptId"]) {
            if (current[key] != null) return String(current[key]);
        }
        if (Array.isArray(current)) {
            for (let index = current.length - 1; index >= 0; index -= 1) pending.push(current[index]);
            continue;
        }
        for (const key of ["response", "prompt", "data"]) pending.push(current[key]);
    }
    return "";
}

function sceneBatchEventMatchesRun(run, detail) {
    if (!run.promptAccepted) {
        return false;
    }
    const promptId = scenePromptIdFromValue(detail);
    if (!promptId) {
        return false;
    }
    if (run.currentPromptId && promptId !== run.currentPromptId) {
        return false;
    }
    if (run.pendingPromptIds?.size && !run.pendingPromptIds.has(promptId)) {
        return false;
    }
    return true;
}

function stopSceneBatchRun(options = {}) {
    const run = sceneBatchRun;
    const finalizing = !!run && (run.finalizing || sceneBatchFinalizingRuns.has(run));
    if (run?.nextTimer) {
        clearTimeout(run.nextTimer);
        run.nextTimer = null;
    }
    if (run?.activeReconcileTimer) {
        clearTimeout(run.activeReconcileTimer);
        run.activeReconcileTimer = null;
    }
    const previousNode = sceneNodeForRun(run);
    if (run?.preparing) {
        cancelSceneBatchRunPreparation(run);
    }
    if (run?.pauseRequested && !run.waiting && !run.queueing) settleSceneBatchPause(run, true);
    if (run?.pauseReleasePromise) sceneBatchFinalizingRuns.add(run);
    sceneBatchRun = null;
    if (finalizing) {
        if (previousNode) {
            updateSceneExpandButton(previousNode);
        }
        return;
    }
    const deferRelease = options.forceRelease !== true && !!run?.waiting;
    if (run && !run.queueing) releaseSceneBatchGPU(run).catch(sceneGPUController.onCleanupError);
    if (deferRelease) {
        run.controlsResetPending = !previousNode;
        rememberDetachedSceneBatchRun(run);
    }
    if (deferRelease && run.currentPromptId) {
        rememberPendingSceneBatchRelease(run.currentPromptId, run.runId);
    } else if (!deferRelease) {
        clearPendingSceneBatchReleasesForRun(run?.runId);
        if (!run?.snapshotReleased) {
            releaseSceneBatchPlan(run?.runId);
        }
        sceneBatchRunsById.delete(run?.runId);
    }
    if (previousNode) {
        resetSceneExpandRunControls(previousNode, { mark: false });
        updateSceneExpandButton(previousNode);
    }
    if (!deferRelease) {
        activateNextSceneBatchRun();
    }
}

function cancelSceneBatchRunForNode(node) {
    const run = sceneBatchRunForNode(node);
    if (!run) {
        return;
    }
    run.nodeRemoved = true;
    if (sceneBatchRun === run) {
        stopSceneBatchRun();
        return;
    }
    if (sceneBatchPendingRuns.includes(run)) {
        cancelPendingSceneBatchRun(run);
        return;
    }
    if (sceneBatchDetachedRuns.get(run.runId) === run) {
        if (run.detachedTimer) {
            clearTimeout(run.detachedTimer);
            run.detachedTimer = null;
        }
        if (run.currentPromptId) {
            reconcileDetachedSceneBatchRun(run);
        } else {
            releaseDetachedSceneBatchRun(run, "");
        }
    }
}

function syncAllScenePromptNames() {
    for (const node of [...sceneTitleSyncNodes]) {
        if (!node || node.graph !== app.graph) {
            sceneTitleSyncNodes.delete(node);
            continue;
        }
        if (isScenePromptNode(node)) {
            syncScenePromptNameFromTitle(node);
        }
        if (isScenePathNode(node)) {
            syncScenePathNameFromTitle(node);
        }
    }
}

function installScenePromptQueueSync() {
    if (app.__ScenePromptQueueSyncInstalled || typeof app.queuePrompt !== "function") {
        return;
    }
    const originalQueuePrompt = app.queuePrompt.bind(app);
    app.queuePrompt = function () {
        if (!sceneBatchRun && sceneQueuePromptSyncPaused <= 0) {
            syncSceneNodeModes();
            syncAllScenePromptNames();
        }
        return originalQueuePrompt(...arguments);
    };
    app.__ScenePromptQueueSyncInstalled = true;
}

async function sceneCompressedPngWorkflow(file) {
    const png = new Uint8Array(await file.arrayBuffer());
    if (png.length < 8 || new DataView(png.buffer, png.byteOffset, png.byteLength).getUint32(0) !== 0x89504e47) {
        return "";
    }
    const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
    let offset = 8;
    while (offset + 12 <= png.length) {
        const length = view.getUint32(offset);
        const dataStart = offset + 8;
        const dataEnd = dataStart + length;
        if (dataEnd + 4 > png.length) {
            return "";
        }
        const type = String.fromCharCode(...png.subarray(offset + 4, offset + 8));
        if (type === "zTXt") {
            const keywordEnd = png.indexOf(0, dataStart);
            if (keywordEnd >= dataStart && keywordEnd < dataEnd) {
                const keyword = new TextDecoder("latin1").decode(png.subarray(dataStart, keywordEnd));
                const compressionMethod = png[keywordEnd + 1];
                if (keyword === "workflow" && compressionMethod === 0) {
                    const compressed = png.subarray(keywordEnd + 2, dataEnd);
                    const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream("deflate"));
                    const inflated = await new Response(stream).arrayBuffer();
                    return new TextDecoder("utf-8").decode(inflated);
                }
            }
        }
        offset = dataEnd + 4;
    }
    return "";
}

function installSceneCompressedPngWorkflowLoader() {
    if (app.__SceneCompressedPngWorkflowLoaderInstalled || typeof app.handleFile !== "function") {
        return;
    }
    const originalHandleFile = app.handleFile.bind(app);
    app.handleFile = async function (file, openSource, options) {
        const isPng = file?.type === "image/png" || /\.png$/i.test(String(file?.name || ""));
        if (isPng) {
            try {
                const savedWorkflow = await sceneCompressedPngWorkflow(file);
                if (savedWorkflow) {
                    const workflow = JSON.parse(savedWorkflow);
                    if (workflow && typeof workflow === "object" && !Array.isArray(workflow)) {
                        const fileName = String(file.name || "workflow").replace(/\.\w+$/, "");
                        return app.loadGraphData(workflow, true, true, fileName, {
                            openSource,
                            deferWarnings: options?.deferWarnings,
                        });
                    }
                }
            } catch (error) {
                console.warn("[Scene Prompt] 圧縮PNGメタデータを読み込めませんでした。", error);
            }
        }
        return originalHandleFile(...arguments);
    };
    app.__SceneCompressedPngWorkflowLoaderInstalled = true;
}

function scheduleScenePromptQueueSyncInstall() {
    installScenePromptQueueSync();
    installSceneBatchPromptCapture();
}

function sceneHistoryEqual(left, right) {
    if (Object.is(left, right)) return true;
    if (!left || !right || typeof left !== "object" || typeof right !== "object"
        || Array.isArray(left) !== Array.isArray(right)) return false;
    const keys = Object.keys(left);
    return keys.length === Object.keys(right).length
        && keys.every((key) => Object.hasOwn(right, key) && sceneHistoryEqual(left[key], right[key]));
}

function sceneSelectionHistoryPlan(graph, before, target) {
    if (!Array.isArray(before?.nodes) || !Array.isArray(target?.nodes)
        || before.nodes.length !== target.nodes.length
        || before.definitions?.subgraphs?.length || target.definitions?.subgraphs?.length
        || !sceneHistoryEqual(before, { ...target, nodes: before.nodes })) return null;
    const plan = [];
    for (let index = 0; index < before.nodes.length; index++) {
        const previous = before.nodes[index], next = target.nodes[index];
        if (sceneHistoryEqual(previous, next)) continue;
        const names = previous.type === "ScenePrompter" ? SCENE_PROMPT_SERIALIZED_WIDGET_NAMES
            : previous.type === "SceneApplyLora" ? SCENE_LORA_STORED_WIDGET_NAMES
                : previous.type === "SceneMatrix" ? ["matrix_json", "run_handle"] : null;
        if (!names || previous.id !== next.id || previous.type !== next.type
            || previous.widgets_values?.length !== names.length || next.widgets_values?.length !== names.length
            || !previous.widgets_values_named || !next.widgets_values_named) return null;
        const node = graph.getNodeById(previous.id);
        if (!node || node.graph !== graph || nodeClassName(node) !== previous.type) return null;
        const values = [...next.widgets_values], named = { ...next.widgets_values_named }, edits = [];
        for (const name of previous.type === "SceneMatrix" ? ["matrix_json"] : ["positive_json", "negative_json"]) {
            const slot = names.indexOf(name);
            const oldValue = previous.widgets_values[slot], value = next.widgets_values[slot];
            if (typeof oldValue !== "string" || typeof value !== "string"
                || previous.widgets_values_named[name] !== oldValue || next.widgets_values_named[name] !== value) return null;
            if (oldValue === value) continue;
            const widget = findWidget(node, name);
            if (!widget || widget.value !== oldValue || node.inputs?.some((input) => input.name === name && input.link != null)) return null;
            // Validate the same serialized schema the normal node refresh consumes.
            if (name === "matrix_json") parseMatrixState(value);
            else parseSelectionState(value);
            edits.push({ widget, value, liveSlot: node.widgets.indexOf(widget) });
            values[slot] = oldValue;
            named[name] = oldValue;
        }
        if (!edits.length || !Array.isArray(next.size) || next.size.length !== 2) return null;
        let properties = next.properties;
        if (previous.type === "SceneMatrix") {
            if (previous.properties?.scene_matrix_json !== previous.widgets_values[0]
                || next.properties?.scene_matrix_json !== next.widgets_values[0]) return null;
            properties = { ...next.properties, scene_matrix_json: previous.properties.scene_matrix_json };
        }
        if (!sceneHistoryEqual(previous, { ...next, widgets_values: values, widgets_values_named: named,
            properties, size: previous.size })) return null;
        plan.push({ node, edits, size: next.size, matrix: previous.type === "SceneMatrix" });
    }
    return plan.length ? plan : null;
}

function restoreSceneSelectionHistory(args) {
    const [target, clean, restoreView, workflow, options] = args;
    const current = sceneActiveWorkflow(), tracker = current?.changeTracker, graph = app.rootGraph;
    if (args.length !== 5 || !current || workflow?.changeTracker !== tracker || !sceneWorkflowsMatch(workflow, current) || !sceneWorkflowsMatch(tracker?.workflow, current)
        || tracker._restoringState !== true || clean !== false || restoreView !== false
        || !graph || app.graph !== graph || app.canvas?.graph !== graph || graph.subgraphs?.size
        || !sceneHistoryEqual(options, { checkForRerouteMigration: false, silentAssetErrors: true })) return false;
    // Native ChangeTracker snapshots use JSON serialization (undefined fields disappear).
    const live = JSON.parse(JSON.stringify(graph.serialize()));
    if (!sceneHistoryEqual(live, tracker.activeState)) return false;
    const plan = sceneSelectionHistoryPlan(graph, live, target);
    if (!plan || plan.some(({ node }) => popupContextReferencesNode(activePopupContext, node))) return false;
    const targets = new Set(), seen = new Set();
    for (const { node, edits, size, matrix } of plan) {
        for (const { widget, value, liveSlot } of edits) {
            widget.value = value;
            if (Array.isArray(node.widgets_values)) node.widgets_values[liveSlot] = value;
        }
        if (matrix) node.properties.scene_matrix_json = edits[0].value;
        node.size[0] = size[0]; node.size[1] = size[1];
        targets.add(node);
        collectDownstreamSceneNodes(node, targets, seen);
    }
    for (const node of targets) {
        clearSceneFitHeightTimer(node);
        clearTimeout(node.sceneRefreshTimer);
        node.sceneRefreshTimer = null;
        node.scenePendingRefreshOptions = null;
        clearSceneComputedCaches(node);
    }
    for (const node of targets) {
        if (isScenePromptQueueNode(node)) syncSceneQueueControls(node);
        refreshNode(node, { fitHeight: false });
    }
    if (!sceneHistoryEqual(JSON.parse(JSON.stringify(graph.serialize())), target)) return false;
    tracker.activeState = target;
    return true;
}

function installSceneWorkflowLoadGuard() {
    if (app.__ScenePromptWorkflowLoadGuardInstalled || typeof app.loadGraphData !== "function") {
        return;
    }
    const originalLoadGraphData = app.loadGraphData.bind(app);
    app.loadGraphData = async function (...args) {
        try {
            if (restoreSceneSelectionHistory(args)) return true;
        } catch (_error) {
            // The original loader also repairs any partially applied restore.
        }
        sceneWorkflowLoadDepth += 1;
        let loaded = false;
        try {
            const result = await originalLoadGraphData(...args);
            loaded = result !== false;
            return result;
        } finally {
            sceneWorkflowLoadDepth = Math.max(0, sceneWorkflowLoadDepth - 1);
            if (sceneWorkflowLoadDepth === 0 && !loaded) sceneWorkflowLoadSources.clear();
            if (sceneWorkflowLoadDepth === 0 && typeof clearForeignSceneProgressState === "function") {
                clearForeignSceneProgressState();
            }
        }
    };
    app.__ScenePromptWorkflowLoadGuardInstalled = true;
}

function resetSceneExpandRunControls(node, options = {}) {
    let changed = false;
    changed = setWidgetValue(node, "current_index", 0, { silent: true }) || changed;
    changed = setWidgetValue(node, "run_id", "", { silent: true }) || changed;
    changed = setWidgetValue(node, "seed_base", 0, { silent: true }) || changed;
    changed = setWidgetValue(node, "seed_base_literal", false, { silent: true }) || changed;
    updateSceneExpandCountWidget(node);
    if (changed && options.mark !== false) {
        markSceneNodeChanged(node, options);
    }
    return changed;
}

function refreshSceneBatchRunNode(run, options = {}) {
    const node = sceneNodeForRun(run);
    if (node) {
        updateSceneExpandButton(node, options);
        updateSceneExpandCountWidget(node);
    }
}

function cancelPendingSceneBatchRun(run) {
    cancelSceneBatchRunPreparation(run);
    const index = sceneBatchPendingRuns.indexOf(run);
    if (index >= 0) {
        sceneBatchPendingRuns.splice(index, 1);
    }
    sceneBatchRunsById.delete(run.runId);
    const node = sceneNodeForRun(run);
    if (node) {
        resetSceneExpandRunControls(node, { mark: false });
        updateSceneExpandButton(node);
    }
    for (const pending of sceneBatchPendingRuns) {
        refreshSceneBatchRunNode(pending, { graphChange: false, background: false });
    }
}

function activateNextSceneBatchRun() {
    if (sceneBatchRun || sceneBatchDetachedRuns.size || sceneBatchFinalizingRuns.size) {
        return;
    }
    let nextRun = sceneBatchPendingRuns.shift();
    while (nextRun && (!sceneBatchRunsById.has(nextRun.runId) || nextRun.cancelled)) {
        nextRun = sceneBatchPendingRuns.shift();
    }
    if (!nextRun) {
        return;
    }
    sceneBatchRun = nextRun;
    clearSceneSavePreviews(nextRun.workflow);
    refreshSceneBatchRunNode(nextRun, { graphChange: false, background: false });
    for (const pending of sceneBatchPendingRuns) {
        refreshSceneBatchRunNode(pending, { graphChange: false, background: false });
    }
    prepareSceneBatchRunSnapshot(nextRun, sceneNodeForRun(nextRun));
    queueNextSceneBatchItem();
}

function createSceneBatchRun(node, total, requestedTimestamp = sceneBatchRunId()) {
    const planId = sceneBatchPlanId();
    if (!planId) {
        throw new Error("安全な実行IDを作成できませんでした。");
    }
    const run = {
        nodeId: node.id,
        node,
        graph: node.graph || app.graph,
        presetErrorNodes: ((node.graph || app.graph)?._nodes || []).filter(isScenePresetReferenceNode),
        workflow: typeof sceneActiveWorkflow === "function" ? sceneActiveWorkflow() : null,
        samplerSeedTargets: captureRandomizedSamplerSeedTargets(node.graph || app.graph),
        total,
        totalImages: null,
        nextIndex: 0,
        runId: `${requestedTimestamp}__${planId}`,
        pathTimestamp: requestedTimestamp,
        runHandle: "",
        gpuSettings: sceneGPUController.snapshot(),
        gpuPolicyId: "",
        gpuPolicyPromise: null,
        gpuReleaseRequested: false,
        waiting: false,
        queueing: false,
        pauseRequested: false,
        pauseReleasePromise: null,
        pauseGPUReleased: false,
        currentPromptId: "",
        pendingPromptIds: new Set(),
        currentSeed: sceneBatchSeedBase(),
        firstPromptSnapshot: null,
        promptCapturePromise: null,
        promptCaptureError: null,
        snapshotPromise: null,
        snapshotReady: false,
        snapshotError: null,
        cachedPrompt: null,
        cancelled: false,
        snapshotReleased: false,
    };
    setWidgetValue(node, "current_index", 0, { silent: true });
    setWidgetValue(node, "run_id", run.runId, { silent: true });
    setWidgetValue(node, "seed_base", run.currentSeed, { silent: true });
    setWidgetValue(node, "seed_base_literal", false, { silent: true });
    run.promptCapturePromise = createSceneBatchPromptSnapshot(node.id).catch((error) => {
        run.promptCaptureError = error;
        return null;
    });
    sceneBatchRunsById.set(run.runId, run);
    updateSceneExpandButton(node);
    return run;
}

function prepareSceneBatchRunSnapshot(run, node) {
    if (!run || run.snapshotPromise) {
        return run?.snapshotPromise || Promise.resolve(null);
    }
    run.snapshotPromise = (async () => {
        try {
            run.firstPromptSnapshot = await run.promptCapturePromise;
            if (run.promptCaptureError) {
                throw run.promptCaptureError;
            }
            if (!run.firstPromptSnapshot) {
                throw new Error("Scene Prompt Expand のプロンプトを取得できませんでした。");
            }
            if (run.cancelled) {
                return null;
            }
            syncSceneToTextInputs(run.firstPromptSnapshot, 0, run.currentSeed);
            const resolved = await resolveScenePresetsForRun(run, run.firstPromptSnapshot, node.id);
            if (run.cancelled || !resolved) {
                releaseCancelledSceneBatchRun(run);
                return null;
            }
            const totalBatches = Number(resolved.total_batches);
            const totalImages = Number(resolved.total_images);
            if (!Number.isSafeInteger(totalBatches) || totalBatches < 0 || !Number.isSafeInteger(totalImages) || totalImages < 0) {
                throw new Error("生成計画の回数または画像枚数が不正です。");
            }
            run.total = totalBatches;
            run.totalImages = totalImages;
            if (run.total <= 0) {
                throw new Error("生成対象がありません。Scene PresetとSceneノードの接続を確認してください。");
            }
            run.snapshotReady = true;
            run.snapshotError = null;
            updateSceneExpandCountWidget(node);
        } catch (error) {
            if (run.cancelled) {
                releaseCancelledSceneBatchRun(run);
                return null;
            }
            run.snapshotError = error;
            markScenePresetReferenceErrors(error?.message || "Presetの検証に失敗しました。", {
                graph: run.graph,
                nodes: run.presetErrorNodes || [],
                nodeId: error?.scenePresetReferenceId,
                relatedNodeIds: scenePresetReferenceIdsForExpand(run.firstPromptSnapshot, node.id),
            });
            const status = sceneBatchRunStatus(run);
            if (status === "pending") {
                cancelPendingSceneBatchRun(run);
                showSceneBatchError("待機中の連続生成を準備できませんでした。", error);
            }
        } finally {
            run.presetErrorNodes = null;
            refreshSceneBatchRunNode(run, { graphChange: false, background: false });
        }
        return run.firstPromptSnapshot;
    })();
    return run.snapshotPromise;
}

async function queueNextSceneBatchItem() {
    const run = sceneBatchRun;
    if (!run || run.queueing || run.waiting || run.pauseRequested) {
        return;
    }
    if (run.releaseBlocked) {
        stopSceneBatchRun({ forceRelease: true });
        return;
    }

    run.queueing = true;
    try {
        if (run.snapshotPromise && !run.snapshotReady && !run.cachedPrompt) {
            await run.snapshotPromise;
        }
        if (sceneBatchRun !== run || run.cancelled || run.pauseRequested) {
            return;
        }
        if (run.snapshotError) {
            throw run.snapshotError;
        }
        run.preparing = false;
        if (run.nextIndex >= run.total) {
            stopSceneBatchRun();
            return;
        }
        const isFirstSnapshotQueue = run.nextIndex === 0 && !!run.firstPromptSnapshot && !run.cachedPrompt;
        if (!isFirstSnapshotQueue) {
            run.currentSeed = sceneBatchSeedBase();
        }
        const node = sceneNodeForRun(run);
        if (node) {
            const changedIndex = setWidgetValue(node, "current_index", run.nextIndex, { silent: true });
            const changedRun = setWidgetValue(node, "run_id", run.runId, { silent: true });
            const changedSeed = setWidgetValue(node, "seed_base", run.currentSeed, { silent: true });
            const changedSeedLiteral = setWidgetValue(node, "seed_base_literal", false, { silent: true });
            const lightweightDirty = { graphChange: false, background: false };
            refreshSceneBatchRunNode(run, lightweightDirty);
            if (changedIndex || changedRun || changedSeed || changedSeedLiteral) {
                markSceneNodeChanged(node, lightweightDirty);
            }
        }

        run.waiting = true;
        run.promptAccepted = false;
        run.firstApiPending = run.nextIndex === 0 && !run.cachedPrompt;
        const queueResult = await queueSingleScenePrompt();
        acceptSceneBatchPrompt(run, queueResult);
    } catch (error) {
        if (sceneBatchRun === run) {
            stopSceneBatchRun({ forceRelease: true });
            showSceneBatchError("連続生成を開始できませんでした。", error);
        } else {
            clearDetachedSceneBatchRun(run);
            releaseSceneBatchPlan(run.runId);
            sceneBatchRunsById.delete(run.runId);
            activateNextSceneBatchRun();
        }
    } finally {
        run.queueing = false;
        if (sceneBatchRun === run) refreshSceneBatchRunNode(run, { graphChange: false, background: false });
        if (sceneBatchRun === run && run.pauseRequested) settleSceneBatchPause(run);
        if (run.completedWhileQueueing && sceneBatchRun === run) {
            run.completedWhileQueueing = false;
            scheduleNextSceneBatchItem(run);
        }
    }
}

async function requestSceneBatchRun(node) {
    const requestedTimestamp = sceneBatchRunId();
    if (node.sceneBatchStarting) return;
    if (sceneBatchRunForNode(node) || sceneBatchNodeRunId(node)) {
        startSceneBatchRun(node, requestedTimestamp);
        return;
    }
    const graph = node.graph;
    const button = findSceneWidget(node, "expand_run_all");
    const previousName = button?.name;
    const ownsGraph = () => node.graph === graph && app.graph === graph && sceneNodeHasCurrentOwner(node);
    node.sceneBatchStarting = true;
    try {
        updateSceneExpandButton(node, { graphChange: false });
        await waitForModalPaint();
        if (ownsGraph()) startSceneBatchRun(node, requestedTimestamp);
    } catch (error) {
        showSceneBatchError("連続生成を開始できませんでした。", error);
    } finally {
        delete node.sceneBatchStarting;
        if (ownsGraph()) updateSceneExpandButton(node, { graphChange: false });
        else if (button) {
            button.disabled = false;
            button.name = previousName;
        }
    }
}

function startSceneBatchRun(node, requestedTimestamp = sceneBatchRunId()) {
    const existingRun = sceneBatchRunForNode(node);
    const existingStatus = sceneBatchRunStatus(existingRun);
    if (existingStatus === "active") {
        if (existingRun.finalizing) {
            showSceneBatchError("完了時Callbackの実行を待っています。");
            return;
        }
        stopSceneBatchRun();
        return;
    }
    if (existingStatus === "pending") {
        cancelPendingSceneBatchRun(existingRun);
        return;
    }
    if (existingStatus === "blocked") {
        reconcileDetachedSceneBatchRun(existingRun);
        return;
    }
    if (existingStatus === "stopping") {
        showSceneBatchError("この連続生成は停止処理中です。完了後に再実行してください。");
        return;
    }
    if (existingStatus === "finalizing") {
        showSceneBatchError("完了時Callbackの実行を待っています。");
        return;
    }
    if (typeof sceneBatchNodeRunId === "function" && sceneBatchNodeRunId(node)) {
        resetSceneExpandRunControls(node, { mark: false });
        updateSceneExpandButton(node);
        return;
    }

    syncSceneNodeModes();
    syncAllScenePromptNames();
    let run;
    try {
        const counts = sceneExpandCounts(node);
        if (counts.error) {
            throw new Error(counts.error);
        }
        run = createSceneBatchRun(node, counts.totalBatches, requestedTimestamp);
        run.preparing = true;
    } catch (error) {
        resetSceneExpandRunControls(node, { mark: false });
        updateSceneExpandButton(node);
        showSceneBatchError("連続生成を開始できませんでした。", error);
        return;
    }

    if (sceneBatchRun || sceneBatchDetachedRuns.size || sceneBatchFinalizingRuns.size) {
        sceneBatchPendingRuns.push(run);
        refreshSceneBatchRunNode(run);
        for (const pending of sceneBatchPendingRuns) {
            refreshSceneBatchRunNode(pending, { graphChange: false, background: false });
        }
        // Capture and resolve Presets now. A FIFO wait must not pick up edits
        // made after this generation was requested.
        prepareSceneBatchRunSnapshot(run, node);
        return;
    }

    sceneBatchRun = run;
    clearSceneSavePreviews(run.workflow);
    refreshSceneBatchRunNode(run);
    prepareSceneBatchRunSnapshot(run, node);
    queueNextSceneBatchItem();
}

function sceneExpandHasLastCallback(run) {
    const expand = run?.firstPromptSnapshot?.output?.[String(run.nodeId)]
        || run?.cachedPrompt?.output?.[String(run.nodeId)];
    return !!scenePromptInputSourceId(expand?.inputs?.callback_last);
}

async function completeFinalSceneBatchRun(run, options = {}) {
    if (!run || run.finalized) {
        return;
    }
    run.finalized = true;
    if (run.nextTimer) {
        clearTimeout(run.nextTimer);
        run.nextTimer = null;
    }
    if (run.activeReconcileTimer) {
        clearTimeout(run.activeReconcileTimer);
        run.activeReconcileTimer = null;
    }
    if (sceneBatchRun === run) {
        sceneBatchRun = null;
    }
    sceneBatchFinalizingRuns.add(run);
    refreshSceneBatchRunNode(run, { graphChange: false, background: false });
    clearDetachedSceneBatchRun(run);
    clearPendingSceneBatchReleasesForRun(run.runId);
    if (run.pauseRequested) {
        await settleSceneBatchPause(run, true);
        if (!run.pauseGPUReleased) {
            showSceneBatchError("GPUメモリを解放できなかったため、後続の連続生成は開始しません。");
        }
    }
    await releaseSceneBatchPlan(run.runId);
    sceneBatchRunsById.delete(run.runId);
    sceneBatchFinalizingRuns.delete(run);
    const node = sceneNodeForRun(run);
    if (node) {
        resetSceneExpandRunControls(node, { mark: false });
        updateSceneExpandButton(node);
    }
    if (options.activateNext !== false && (!run.pauseRequested || run.pauseGPUReleased)) {
        activateNextSceneBatchRun();
    }
}

async function finalizeSceneBatchRun(run, promptId) {
    if (!run || run.finalizing || run.finalized || !promptId) {
        return;
    }
    run.finalizing = true;
    sceneBatchFinalizingRuns.add(run);
    refreshSceneBatchRunNode(run, { graphChange: false, background: false });
    try {
        const request = {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                run_handle: run.runHandle,
                expand_node_id: String(run.nodeId),
                prompt_id: String(promptId),
            }),
        };
        while (true) {
            const response = await api.fetchApi("/scene_prompt/runs/finalize", request);
            const data = await readApiJson(response, "完了時Callbackの実行に失敗しました");
            if (!response.ok) {
                throw new Error(data?.error || "完了時Callbackの実行に失敗しました");
            }
            const state = String(data?.state || "");
            if (response.status === 202 || state === "pending" || state === "in_progress") {
                await new Promise((resolve) => setTimeout(resolve, SCENE_CALLBACK_FINALIZE_POLL_MS));
                continue;
            }
            if (state === "error") {
                throw new Error(data?.error || "完了時Callbackの実行に失敗しました");
            }
            const warnings = Array.isArray(data?.warnings)
                ? data.warnings
                : data?.warning ? [data.warning] : [];
            for (const warning of warnings) {
                console.warn("[Scene Prompt] 完了時Callback:", warning);
            }
            await completeFinalSceneBatchRun(run);
            return;
        }
    } catch (error) {
        await completeFinalSceneBatchRun(run, { activateNext: false });
        showSceneBatchError("完了時Callbackに失敗したため、後続の連続生成は開始しません。", error);
    } finally {
        run.finalizing = false;
    }
}

function continueSceneBatchRun(detail = null) {
    const run = sceneBatchRun;
    if (!run || !run.waiting || run.finalizing) {
        return;
    }
    if (!sceneBatchEventMatchesRun(run, detail)) {
        return;
    }
    if (run.releaseBlocked) {
        failSceneBatchRun(detail);
        return;
    }
    const promptId = scenePromptIdFromValue(detail);
    if (run.activeReconcileTimer) {
        clearTimeout(run.activeReconcileTimer);
        run.activeReconcileTimer = null;
    }
    if (promptId) {
        run.pendingPromptIds.delete(promptId);
        sceneBatchTerminalEvents.delete(promptId);
    }
    if (run.nextIndex + 1 >= run.total && sceneExpandHasLastCallback(run)) {
        run.finalizePromise = finalizeSceneBatchRun(run, promptId);
        return;
    }
    run.currentPromptId = "";
    run.promptAccepted = false;
    const node = sceneNodeForRun(run);
    run.waiting = false;
    run.nextIndex += 1;
    if (node) {
        refreshSceneBatchRunNode(run, { graphChange: false, background: false });
    }
    scheduleNextSceneBatchItem(run);
}

function scheduleNextSceneBatchItem(run) {
    if (run.nextIndex >= run.total) {
        if (run.pauseRequested && run.queueing) {
            run.completedWhileQueueing = true;
            return;
        }
        if (run.pauseRequested) {
            run.finalizePromise = completeFinalSceneBatchRun(run);
            return;
        }
        stopSceneBatchRun({ forceRelease: true });
        return;
    }
    if (run.pauseRequested) {
        refreshSceneBatchRunNode(run, { graphChange: false, background: false });
        scheduleActiveSceneBatchReconcile(run);
        settleSceneBatchPause(run);
        return;
    }
    if (run.queueing) {
        run.completedWhileQueueing = true;
        return;
    }
    if (run.nextTimer) {
        clearTimeout(run.nextTimer);
    }
    run.nextTimer = setTimeout(() => {
        run.nextTimer = null;
        queueNextSceneBatchItem();
    }, 120);
}

function failSceneBatchRun(detail = null) {
    if (sceneBatchRun && !sceneBatchEventMatchesRun(sceneBatchRun, detail)) {
        return;
    }
    if (sceneBatchRun) {
        const promptId = scenePromptIdFromValue(detail);
        if (promptId) {
            sceneBatchTerminalEvents.delete(promptId);
        }
        stopSceneBatchRun({ forceRelease: true });
    }
}

function refreshScenePromptNode(node, options = {}) {
    const drawDetails = sceneShouldDrawDetails();
    const measureDetails = drawDetails || !!options.fitHeight || !!options.expand;
    const positiveButton = findSceneWidget(node, "positive_open");
    if (positiveButton) {
        positiveButton.name = "ポジティブ候補";
    }
    const negativeButton = findSceneWidget(node, "negative_open");
    if (negativeButton) {
        negativeButton.name = "ネガティブ候補";
    }
    for (const widget of node.widgets || []) {
        if (!widget?.sceneRole || !widget.stateWidgetName || !widget.sceneRole.endsWith("_selected_list")) {
            continue;
        }
        if (measureDetails) {
            const state = readStateFromWidget(node, widget.stateWidgetName);
            widget.value = summarizeSelection(state);
            widget.computedHeight = selectedListHeight(node, node.size?.[0] || 420, {
                stateWidgetName: widget.stateWidgetName,
            });
        } else {
            widget.value = "";
            widget.computedHeight = SCENE_COMPACT_WIDGET_HEIGHT;
        }
    }
    if (measureDetails && (options.expand || options.fitHeight) && node.size) {
        const desiredWidth = node.size[0] || 430;
        const desiredHeight = visibleWidgetTotalHeight(node, {
            reserveSelectedListLine: !!options.reserveSelectedListLine,
        }) + 4;
        if (options.fitHeight || (node.size[1] || 0) < desiredHeight) {
            setNodeSize(node, desiredWidth, sceneAutoFitHeight(desiredHeight), { minWidth: 1 });
        }
    }
    triggerSceneWidgetDraws(node);
    node.setDirtyCanvas?.(true, true);
    app.graph?.setDirtyCanvas?.(true, true);
    app.canvas?.setDirty?.(true, true);
}

function refreshPromptMatrixNode(node, options = {}) {
    const drawDetails = sceneShouldDrawDetails();
    const measureDetails = drawDetails || !!options.fitHeight || !!options.expand;
    const cache = measureDetails ? matrixDisplayCache(node) : null;
    const positiveButton = findSceneWidget(node, "positive_open");
    if (positiveButton) {
        positiveButton.name = "ポジティブ候補";
    }
    const negativeButton = findSceneWidget(node, "negative_open");
    if (negativeButton) {
        negativeButton.name = "ネガティブ候補";
    }
    for (const widget of node.widgets || []) {
        if (!widget?.sceneRole || !widget.stateWidgetName) {
            continue;
        }
        if (widget.sceneRole.endsWith("_selected_list")) {
            if (measureDetails) {
                const state = readStateFromWidget(node, widget.stateWidgetName);
                widget.value = summarizeSelection(state);
                widget.computedHeight = selectedListHeight(node, node.size?.[0] || MATRIX_NODE_DEFAULT_WIDTH, {
                    stateWidgetName: widget.stateWidgetName,
                });
            } else {
                widget.value = "";
                widget.computedHeight = SCENE_COMPACT_WIDGET_HEIGHT;
            }
        }
    }
    const list = findSceneWidget(node, "matrix_connected_list");
    if (list) {
        list.value = "";
        list.computedHeight = resizableSceneWidgetHeight(
            node,
            "matrix_connected_list",
            measureDetails ? cache.naturalHeight : 0,
            0,
        );
    }
    if (measureDetails && (options.expand || options.fitHeight) && node.size) {
        const desiredWidth = node.size[0] || MATRIX_NODE_DEFAULT_WIDTH;
        node.sceneForceNaturalWidgetHeight = true;
        try {
            const desiredHeight = visibleWidgetTotalHeight(node, {}) + 4;
            if (options.fitHeight || (node.size[1] || 0) < desiredHeight) {
                setNodeSize(node, desiredWidth, sceneAutoFitHeight(desiredHeight), { minWidth: MATRIX_NODE_MIN_WIDTH });
            }
        } finally {
            node.sceneForceNaturalWidgetHeight = false;
        }
    }
    triggerSceneWidgetDraws(node);
    node.setDirtyCanvas?.(true, true);
    app.graph?.setDirtyCanvas?.(true, true);
    app.canvas?.setDirty?.(true, true);
}

function sceneQueueDisplayNaturalHeight(entries, width, ctx = null) {
    return Math.max(56, 28 + Math.max(sceneQueueEntriesHeight(entries, width, ctx), 20));
}

function drawSceneQueueListContent(ctx, cache, width, y, maxHeight = Infinity) {
    ctx.font = "12px sans-serif";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "#dfe8f5";
    ctx.fillText(
        cache.error
            ? `${cache.title || "生成キュー"}: ${cache.error}`
            : `${cache.title || "生成キュー"}: ${cache.enabledCount}/${cache.rowCount}行 / ${formatSceneExpandCounts(cache.totalBatches, cache.totalImages)}`,
        10,
        y + 12,
    );
    if (cache.error) {
        return;
    }
    if (!cache.hasMatrix) {
        ctx.fillStyle = "#aab3c4";
        ctx.fillText(cache.emptyText || "matrixを接続してください", 10, y + 32);
        return;
    }
    if (!cache.rowCount || !cache.enabledCount) {
        ctx.fillStyle = "#aab3c4";
        ctx.fillText(cache.noRowsText || (cache.rowCount ? "生成対象がありません" : "生成行がありません"), 10, y + 32);
        return;
    }

    const maxTextWidth = Math.max(80, width - 36);
    let cursorY = 30;
    for (const entry of cache.entries) {
        if (cursorY > maxHeight + 24) {
            break;
        }
        const top = y + cursorY;
        if (entry.type === "group") {
            ctx.font = "bold 11px sans-serif";
            ctx.fillStyle = SCENE_QUEUE_GROUP_COLORS[Math.min(entry.level || 0, SCENE_QUEUE_GROUP_COLORS.length - 1)];
            const left = 18 + Math.max(0, entry.level || 0) * 12;
            ctx.fillText(fitCanvasText(ctx, entry.label, Math.max(80, width - left - 10)), left, top);
            cursorY += 20;
            continue;
        }

        if (entry.type === "chips") {
            ctx.font = "11px sans-serif";
            const left = 24 + Math.max(0, entry.level || 0) * 12;
            let chipX = left;
            let chipY = y + cursorY - 9;
            const chipMaxWidth = Math.max(80, width - left - 10);
            for (const item of entry.items || []) {
                const chipLabel = `${item.label} x${item.count}`;
                const chipWidth = sceneQueueChipWidth(chipLabel, chipMaxWidth, ctx);
                if (chipX > left && chipX - left + chipWidth > chipMaxWidth) {
                    chipX = left;
                    chipY += CHIP_HEIGHT + CHIP_LINE_GAP;
                    cursorY += CHIP_HEIGHT + CHIP_LINE_GAP;
                }
                ctx.fillStyle = "#30343b";
                ctx.strokeStyle = "#59616e";
                ctx.beginPath();
                roundedRect(ctx, chipX, chipY, chipWidth, CHIP_HEIGHT, 5);
                ctx.fill();
                ctx.stroke();
                ctx.fillStyle = "#e3e8ef";
                ctx.fillText(
                    fitCanvasText(ctx, chipLabel, Math.max(20, chipWidth - CHIP_TEXT_PAD_X * 2)),
                    chipX + CHIP_TEXT_PAD_X,
                    chipY + 10,
                );
                chipX += chipWidth + CHIP_GAP;
            }
            cursorY += CHIP_HEIGHT + CHIP_LINE_GAP;
            continue;
        }
    }
}

function refreshScenePromptQueueNode(node, options = {}) {
    const drawDetails = sceneShouldDrawDetails();
    const measureDetails = drawDetails || !!options.fitHeight || !!options.expand;
    const stats = measureDetails ? scenePromptStats(node) : null;
    const list = findSceneWidget(node, "scene_prompt_queue_list");
    if (list) {
        list.value = measureDetails
            ? (stats.error || `${stats.rows}行 / ${formatSceneExpandCounts(stats.total, stats.totalImages)}`)
            : "";
        list.computedHeight = SCENE_COMPACT_WIDGET_HEIGHT;
    }
    node.setDirtyCanvas?.(true, true);
    app.graph?.setDirtyCanvas?.(true, true);
    app.canvas?.setDirty?.(true, true);
}

function refreshScenePromptCounterNode(node) {
    node.setDirtyCanvas?.(true, true);
    app.graph?.setDirtyCanvas?.(true, true);
    app.canvas?.setDirty?.(true, true);
}

function refreshSceneExpandNode(node, options = {}) {
    updateSceneExpandButton(node);
    updateSceneExpandCountWidget(node);
    if (options.fitHeight && node.size) {
        const desiredWidth = node.size[0] || 220;
        const desiredHeight = visibleWidgetTotalHeight(node, {}) + 4;
        setNodeSize(node, desiredWidth, sceneAutoFitHeight(desiredHeight), { minWidth: 1 });
    }
    node.setDirtyCanvas?.(true, true);
    app.graph?.setDirtyCanvas?.(true, true);
    app.canvas?.setDirty?.(true, true);
}

function refreshNode(node, options = {}) {
    if (isSceneLLMNode(node)) {
        const generate = findSceneWidget(node, "llm_generate");
        if (generate) generate.disabled = sceneLLMController.busy.has(node) || !String(sceneLLMValue(node, "description")).trim();
        node.setDirtyCanvas?.(true, true);
        return;
    }
    if (isScenePromptRandomRouteNode(node)) {
        syncSceneRandomRoute(node);
        node.setDirtyCanvas?.(true, true);
        return;
    }
    if (isScenePromptNode(node) || isSceneApplyLoraNode(node)) {
        refreshScenePromptNode(node, options);
        return;
    }
    if (isScenePromptCounterNode(node)) {
        refreshScenePromptCounterNode(node);
        return;
    }
    if (isPromptMatrixNode(node)) {
        refreshPromptMatrixNode(node, options);
        return;
    }
    if (isScenePromptQueueNode(node)) {
        refreshScenePromptQueueNode(node, options);
        return;
    }
    if (isSceneExpandNode(node)) {
        refreshSceneExpandNode(node, options);
        return;
    }

    node.setDirtyCanvas?.(true, true);
    app.graph?.setDirtyCanvas?.(true, true);
    app.canvas?.setDirty?.(true, true);
}

function openPromptSelectionPicker(node, stateWidgetName) {
    setActiveStateWidget(node, stateWidgetName);
    openCategoryLevelPicker(node, [], { stateWidgetName });
}

function ensurePromptSelectionControls(node) {
    addSceneButton(node, "positive_open", "ポジティブ候補", () => openPromptSelectionPicker(node, "positive_json"));
    addSelectedListWidget(node, {
        role: "positive_selected_list",
        name: "ポジティブ選択済み",
        stateWidgetName: "positive_json",
    });
    addSceneButton(node, "negative_open", "ネガティブ候補", () => openPromptSelectionPicker(node, "negative_json"));
    addSelectedListWidget(node, {
        role: "negative_selected_list",
        name: "ネガティブ選択済み",
        stateWidgetName: "negative_json",
    });
}

function matrixLineDraftLabel(draft) {
    return String(draft?.name || "").trim();
}

function matrixLineDraftSummary(draft, side) {
    const baseKey = side === "negative" ? "negative_base" : "positive_base";
    const base = String(draft?.[baseKey] || "").trim();
    const state = matrixLineDraftSelectionState(draft, side);
    const labels = selectedItems(state)
        .map((item) => itemBaseLabel(item))
        .filter(Boolean);
    return [base, ...labels].filter(Boolean).join(" / ");
}

function createMatrixLineDraft(value, index) {
    const draft = value == null ? createMatrixLine(`行 ${index + 1}`) : normalizeMatrixLine(value);
    draft.name = matrixLineDraftLabel(draft);
    draft.path_label = draft.name;
    draft.positive_json = serializedSelectionStateObject(selectionStateObjectFromValue(draft.positive_json));
    draft.negative_json = serializedSelectionStateObject(selectionStateObjectFromValue(draft.negative_json));
    refreshMatrixLineDraftComputedFields(draft);
    return draft;
}

function matrixLineDraftsForNode(node) {
    return (readMatrixState(node).sets || []).map((line, index) => createMatrixLineDraft(line, index));
}

function matrixLineDraftState(drafts) {
    const sets = drafts.map((draft, index) => {
        const name = String(draft?.name || "").trim();
        const fallbackName = `行 ${index + 1}`;
        const namedDraft = {
            ...draft,
            name: name || fallbackName,
        };
        namedDraft.path_label = namedDraft.name;
        refreshMatrixLineDraftComputedFields(namedDraft);
        return normalizeMatrixLine(namedDraft);
    });
    return { version: 1, sets };
}

function commitMatrixLineDrafts(node, drafts) {
    if (!sceneNodeHasCurrentOwner(node)) return false;
    const nextState = matrixLineDraftState(drafts);
    if (serializeMatrixState(readMatrixState(node)) === serializeMatrixState(nextState)) {
        return false;
    }
    return withSceneUserChange(node, () => {
        writeMatrixState(node, nextState, { fitHeight: true });
        return true;
    });
}

function ensureSceneFilenameToggle(node) {
    const source = findWidget(node, "filename_enabled");
    if (!source) {
        return;
    }
    source.sceneRole = "filename_enabled";
    showWidget(source);
    const index = node.widgets.indexOf(source);
    if (index > 0) {
        node.widgets.splice(index, 1);
        node.widgets.unshift(source);
        if (Array.isArray(node.widgets_values) && index < node.widgets_values.length) {
            const [storedValue] = node.widgets_values.splice(index, 1);
            node.widgets_values.unshift(storedValue);
        }
    }
}

function scenePromptSerializedWidgetValues(node) {
    return SCENE_PROMPT_SERIALIZED_WIDGET_NAMES.map((name) => findWidget(node, name)?.value);
}

function scenePromptStoredWidgetValues(config) {
    const values = config?.widgets_values;
    const named = config?.widgets_values_named;
    if (named && typeof named === "object") {
        return SCENE_PROMPT_SERIALIZED_WIDGET_NAMES.map((name, index) => named[name] ?? values?.[index]
            ?? (name === "model_mode" ? "全モデル" : name === "filename_enabled" ? false : undefined));
    }
    if (!Array.isArray(values)) return null;
    if (values.length === SCENE_PROMPT_V030_WIDGET_VALUE_COUNT) return [...values, false, "全モデル"];
    if (values.length === SCENE_PROMPT_V030_WIDGET_VALUE_COUNT + 1) return [...values, "全モデル"];
    return values.length === SCENE_PROMPT_SERIALIZED_WIDGET_NAMES.length ? values : null;
}

function scenePromptConfigureValues(config, node) {
    const stored = scenePromptStoredWidgetValues(config);
    if (!stored) {
        return config;
    }
    const named = Object.fromEntries(SCENE_PROMPT_SERIALIZED_WIDGET_NAMES.map((name, index) => [name, stored[index]]));
    // Native configure consumes UI-only widget slots as well as scalar fields.
    const values = node.widgets.map(widget => Object.hasOwn(named, widget.name) ? named[widget.name] : widget.value);
    return { ...config, widgets_values: values };
}

function openMatrixLineSelectionPopup(node, drafts, index, side, renderRows, commitDrafts) {
    const draft = drafts[index];
    if (!draft) {
        return;
    }
    const stateWidgetName = setMatrixLineDraftContext(node, index, draft, side, renderRows, commitDrafts);
    openCategoryLevelPicker(node, [], { stateWidgetName });
}

function loadMatrixTextAreaAutocomplete() {
    if (!matrixTextAreaAutocompleteModulePromise) {
        const route = "/extensions/ComfyUI-Custom-Scripts/js/common/autocomplete.js";
        const url = typeof api.fileURL === "function" ? api.fileURL(route) : route;
        matrixTextAreaAutocompleteModulePromise = import(url)
            .then(({ TextAreaAutoComplete }) => (
                typeof TextAreaAutoComplete === "function" ? TextAreaAutoComplete : null
            ))
            .catch(() => null);
    }
    return matrixTextAreaAutocompleteModulePromise;
}

function disposeMatrixTextAreaAutocomplete(input) {
    const instance = matrixTextAreaAutocompleteInstances.get(input);
    instance?.dropdown?.remove?.();
    input?.blur?.();
    matrixTextAreaAutocompleteInstances.delete(input);
}

function disposeMatrixTextAreaAutocompleteIn(container) {
    for (const input of container?.querySelectorAll?.("textarea[data-scene-prompt-matrix-autocomplete]") || []) {
        disposeMatrixTextAreaAutocomplete(input);
    }
}

function attachMatrixTextAreaAutocomplete(input) {
    if (!input || matrixTextAreaAutocompleteInstances.has(input) || input.dataset.scenePromptMatrixAutocomplete) {
        return;
    }
    input.dataset.scenePromptMatrixAutocomplete = "loading";
    void loadMatrixTextAreaAutocomplete().then((TextAreaAutoComplete) => {
        if (!input.isConnected || input.dataset.scenePromptMatrixAutocomplete !== "loading") {
            return;
        }
        if (!TextAreaAutoComplete) {
            input.dataset.scenePromptMatrixAutocomplete = "unavailable";
            return;
        }
        try {
            const instance = new TextAreaAutoComplete(input);
            if (instance?.helper && typeof instance.helper === "object") {
                instance.helper.getScale = () => 1;
            }
            instance?.dropdown?.classList?.add("pc-matrix-autocomplete");
            matrixTextAreaAutocompleteInstances.set(input, instance);
            input.dataset.scenePromptMatrixAutocomplete = "ready";
        } catch {
            input.dataset.scenePromptMatrixAutocomplete = "unavailable";
        }
    });
}

function createMatrixLineBaseInput(draft, side) {
    const key = side === "negative" ? "negative_base" : "positive_base";
    const input = document.createElement("textarea");
    input.className = "pc-searchbox";
    input.placeholder = side === "negative" ? "ネガティブ基本文" : "ポジティブ基本文";
    input.value = String(draft?.[key] || "");
    input.rows = 2;
    input.style.resize = "vertical";
    input.style.minHeight = "42px";
    input.style.boxSizing = "border-box";
    input.addEventListener("input", () => {
        draft[key] = input.value;
        refreshMatrixLineDraftComputedFields(draft);
    });
    attachMatrixTextAreaAutocomplete(input);
    return input;
}

function openSceneMatrixLinesPopup(node) {
    closeAllPopups();
    let drafts;
    try {
        drafts = matrixLineDraftsForNode(node);
    } catch (error) {
        showSceneBatchError(`${sceneErrorNodeLabel(node)}のMatrix行を読み込めませんでした。`, error);
        return;
    }
    const commitDrafts = () => commitMatrixLineDrafts(node, drafts);
    const popup = openPopupShell(node, "Matrix 行を編集", {
        hideReload: true,
        hideClear: true,
        onClose: commitDrafts,
    });
    const commitStructuralChange = () => {
        if (activePopupContext?.node === node && activePopupContext.secondary) {
            closePopup();
        }
        commitDrafts();
        drafts = matrixLineDraftsForNode(node);
    };
    if (activePopupContext?.popup === popup) {
        activePopupContext.reopen = () => openSceneMatrixLinesPopup(node);
    }

    const toolbar = document.createElement("div");
    toolbar.className = "pc-toolbar";
    popup.appendChild(toolbar);

    const list = document.createElement("div");
    list.className = "pc-popup-list";
    popup.appendChild(list);

    const add = createButton("通常行を追加");
    add.addEventListener("click", () => {
        drafts.push(createMatrixLineDraft(null, drafts.length));
        commitStructuralChange();
        renderRows();
    });
    toolbar.appendChild(add);
    const addPreset = createButton("Preset行を追加");
    addPreset.addEventListener("click", () => {
        const draft = createMatrixLineDraft(null, drafts.length);
        Object.assign(draft, { row_kind: "preset", preset_id: "", switch_settings_json: "[]" });
        drafts.push(draft);
        commitStructuralChange(); renderRows();
    });
    toolbar.appendChild(addPreset);

    const renderRows = () => {
        flushSceneWeightDraft(list);
        list.textContent = "";
        drafts.forEach((draft, index) => {
            const row = document.createElement("div");
            row.className = "pc-candidate";
            row.style.display = "flex";
            row.style.flexDirection = "column";
            row.style.alignItems = "stretch";
            row.style.gap = "7px";
            row.style.opacity = draft.enabled === false ? "0.48" : "1";

            const name = document.createElement("input");
            name.className = "pc-searchbox";
            name.placeholder = "名前";
            name.value = matrixLineDraftLabel(draft);
            name.addEventListener("input", () => {
                const nextName = name.value.trim();
                draft.name = nextName;
                draft.path_label = nextName;
                refreshMatrixLineDraftComputedFields(draft);
            });
            row.appendChild(name);

            const actions = document.createElement("div");
            actions.className = "pc-toolbar";
            const toggle = createButton(draft.enabled === false ? "無効" : "有効", draft.enabled === false ? "" : "pc-on");
            toggle.title = draft.enabled === false ? "この行は生成されません" : "この行は生成対象です";
            toggle.addEventListener("click", () => {
                draft.enabled = draft.enabled === false;
                commitStructuralChange();
                renderRows();
            });
            actions.appendChild(toggle);

            const moveUp = createButton("↑");
            moveUp.title = "上へ移動";
            moveUp.disabled = index === 0;
            moveUp.addEventListener("click", () => {
                if (index <= 0) {
                    return;
                }
                const [moved] = drafts.splice(index, 1);
                drafts.splice(index - 1, 0, moved);
                commitStructuralChange();
                renderRows();
            });
            actions.appendChild(moveUp);

            if (draft.row_kind === "preset") {
                const preset = scenePresetList?.find(entry => entry.preset_id === draft.preset_id);
                const choose = createButton(preset ? `Preset: ${preset.name || preset.preset_id}` : "Presetを選択");
                choose.addEventListener("click", () => openScenePresetPicker(node, { secondary: true, presetId: draft.preset_id,
                    onSelect: (selected) => {
                        draft.preset_id = selected.preset_id;
                        if (!draft.preset_id || /^行 \d+$/.test(draft.name)) draft.name = draft.path_label = selected.name || selected.preset_id;
                        commitDrafts(); renderRows();
                    } }));
                actions.appendChild(choose);
                const settings = createButton("スイッチ設定"); settings.disabled = !draft.preset_id;
                settings.addEventListener("click", () => openScenePresetSwitchSettings(node, { secondary: true,
                    presetId: draft.preset_id, settings: draft.switch_settings_json,
                    onChange: (index, value) => {
                        const values = sceneSwitchSettings(draft.switch_settings_json); values[index] = value;
                        draft.switch_settings_json = JSON.stringify(values); commitDrafts();
                    } }));
                actions.appendChild(settings);
            }
            const positive = createButton("ポジティブ候補");
            positive.addEventListener("click", () => openMatrixLineSelectionPopup(node, drafts, index, "positive", renderRows, commitDrafts));
            actions.appendChild(positive);

            const negative = createButton("ネガティブ候補");
            negative.addEventListener("click", () => openMatrixLineSelectionPopup(node, drafts, index, "negative", renderRows, commitDrafts));
            actions.appendChild(negative);

            const filename = createButton(draft.filename_enabled === true ? "ファイル名付与: ON" : "ファイル名付与: OFF", draft.filename_enabled === true ? "pc-on" : "");
            filename.addEventListener("click", () => {
                draft.filename_enabled = draft.filename_enabled !== true;
                commitStructuralChange();
                renderRows();
            });
            actions.appendChild(filename);

            const duplicate = createButton("複製");
            duplicate.addEventListener("click", () => {
                const copiedDraft = JSON.parse(JSON.stringify(draft));
                copiedDraft.row_id = createMatrixLine(`行 ${index + 2}`).row_id;
                drafts.splice(index + 1, 0, copiedDraft);
                commitStructuralChange();
                renderRows();
            });
            actions.appendChild(duplicate);

            const remove = createButton("削除", "pc-danger");
            remove.addEventListener("click", () => {
                drafts.splice(index, 1);
                commitStructuralChange();
                renderRows();
            });
            actions.appendChild(remove);
            row.appendChild(actions);

            const positiveSummary = matrixLineDraftSummary(draft, "positive");
            if (positiveSummary) {
                const summary = document.createElement("div");
                summary.className = "pc-candidate-desc";
                summary.style.color = "#8ee59f";
                summary.textContent = positiveSummary;
                row.appendChild(summary);
            }

            const negativeSummary = matrixLineDraftSummary(draft, "negative");
            if (negativeSummary) {
                const summary = document.createElement("div");
                summary.className = "pc-candidate-desc";
                summary.style.color = "#ff9b9b";
                summary.textContent = negativeSummary;
                row.appendChild(summary);
            }

            list.appendChild(row);
        });
    };

    renderRows();
}

function ensurePromptMatrixControls(node) {
    addSceneButton(node, "matrix_rows", "行を編集", () => openSceneMatrixLinesPopup(node));
    addMatrixListWidget(node);
}

function ensureSceneExpandControls(node) {
    const info = addSceneButton(node, "expand_resources", "生成情報", () => openSceneExpandResources(node));
    const run = addSceneButton(node, "expand_run_all", "連続生成", () => requestSceneBatchRun(node));
    const generate = addSceneButton(node, "expand_llm_generate", "プロンプト生成", () => sceneLLMController.generate(node));
    node.widgets.splice(node.widgets.indexOf(generate), 1);
    node.widgets.splice(node.widgets.indexOf(run), 0, generate);
    generate.disabled = sceneLLMController.busy.has(node) || !sceneLLMController.canGenerate(node);
    const infoIndex = node.widgets.indexOf(info);
    const runIndex = node.widgets.indexOf(run);
    if (infoIndex > runIndex) {
        node.widgets.splice(infoIndex, 1);
        node.widgets.splice(node.widgets.indexOf(run), 0, info);
    }
    addSceneExpandCountWidget(node);
    const pause = addSceneButton(node, "expand_pause", "一時停止", () => toggleSceneBatchPause(node));
    node.widgets.splice(node.widgets.indexOf(pause), 1);
    node.widgets.splice(node.widgets.indexOf(run) + 1, 0, pause);
    updateSceneExpandButton(node);
    updateSceneExpandCountWidget(node);
}

function closeSceneExpandResources(node) {
    node.sceneExpandResourcesCleanup?.();
}

async function openSceneExpandResources(node) {
    closeSceneExpandResources(node);
    if (node.sceneExpandResourcesCleanup) return;
    injectStyle();
    const modal = openModal("生成情報", () => {
        if (node.sceneExpandResourcesCleanup === cleanup) node.sceneExpandResourcesCleanup = null;
    });
    modal.dialog.classList.remove("pc-civitai-dialog"); modal.dialog.classList.add("pc-resource-dialog");
    const cleanup = modal.dismiss;
    node.sceneExpandResourcesCleanup = cleanup;
    const content = document.createElement("div");
    content.className = "pc-lora-content";
    content.textContent = "読み込み中…";
    content.setAttribute("role", "status");
    modal.dialog.append(content);

    const addText = (parent, value, className = "") => {
        const line = document.createElement("div");
        line.className = className;
        line.textContent = value;
        parent.append(line);
        return line;
    };
    const addSection = (label) => {
        const section = document.createElement("section");
        section.className = "pc-resource-section";
        const heading = document.createElement("strong");
        heading.textContent = label;
        section.append(heading);
        content.append(section);
        return section;
    };
    const addLookup = (card, lookup) => {
        const result = document.createElement("div");
        const button = document.createElement("button");
        button.type = "button";
        button.className = "pc-button";
        button.textContent = "Civitaiを確認";
        button.onclick = async () => {
            button.disabled = true;
            result.textContent = "照合しています…";
            try {
                const version = await lookup();
                if (node.sceneExpandResourcesCleanup !== cleanup || !modal.overlay.isConnected) return;
                result.replaceChildren();
                if (modal.overlay.inert) return;
                const modelID = Number(version?.modelId), versionID = Number(version?.versionId ?? version?.id);
                if (Number.isSafeInteger(modelID) && modelID > 0 && Number.isSafeInteger(versionID) && versionID > 0) {
                    if (version.title) addText(result, version.title);
                    openCivitaiDetail({ api, modelID, versionID, parent: modal, focus: button,
                        isCurrent: () => node.sceneExpandResourcesCleanup === cleanup });
                } else result.textContent = "Civitaiに該当する情報がありません。";
            } catch (error) {
                if (node.sceneExpandResourcesCleanup === cleanup) result.textContent = error.message || "Civitaiを確認できませんでした。";
            } finally {
                if (node.sceneExpandResourcesCleanup === cleanup) button.disabled = false;
            }
        };
        card.append(button, result);
    };

    try {
        await waitForModalPaint();
        if (node.sceneExpandResourcesCleanup !== cleanup) return;
        if (typeof app.graphToPrompt !== "function") throw new Error("現在の接続情報を取得できません。");
        const apiGraph = await app.graphToPrompt();
        if (node.sceneExpandResourcesCleanup !== cleanup) return;
        const response = await api.fetchApi("/scene_prompt/expand/resources", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ api_graph: apiGraph, expand_node_id: String(node.id) }),
        });
        const data = await readApiJson(response, "生成情報を取得できませんでした");
        if (!response.ok) throw new Error(data.error || "生成情報を取得できませんでした。");
        if (node.sceneExpandResourcesCleanup !== cleanup) return;
        content.replaceChildren();
        addText(content, `Expand のモデル: ${data.model_mode ?? "取得不可"}`, "pc-resource-mode");
        const modelSection = addSection("モデル・CLIP・VAE");
        const modelLabels = { checkpoint: "Checkpoint", diffusion_model: "拡散モデル", clip: "CLIP", vae: "VAE", unresolved: "読み込み元" };
        for (const model of data.models || []) {
            const card = document.createElement("div");
            card.className = "pc-resource-card";
            addText(card, `${modelLabels[model.kind] || model.kind}: ${model.name || "未指定"}`, "pc-resource-name");
            if (model.roles?.length) addText(card, `出力: ${model.roles.join(" / ")}`, "pc-resource-detail");
            if (model.unresolved || model.kind === "unresolved") addText(card, `${model.source_class || "読み込み元"} のファイル名は取得できません。`, "pc-resource-detail");
            if (!model.unresolved && (model.kind === "checkpoint" || model.kind === "diffusion_model")) {
                addLookup(card, async () => {
                    const hashResponse = await api.fetchApi(`/scene_prompt/models/hash?kind=${encodeURIComponent(model.kind)}&name=${encodeURIComponent(model.name)}`);
                    const hashData = await readApiJson(hashResponse, "モデルを照合できませんでした");
                    if (!hashResponse.ok) throw new Error(hashData.error || "モデルを照合できませんでした。");
                    const version = await lookupCivitaiByHash(api, hashData.sha256);
                    return version ? { ...version, title: version.model?.name } : null;
                });
            }
            modelSection.append(card);
        }
        if (!data.models?.length) addText(modelSection, "接続されたモデルはありません。");
        const loraSection = addSection("LoRA");
        const variantRank = (variant) => variant.applies === true ? 0 : variant.applies === false ? 2 : 1;
        const loraRank = (lora) => lora.variants?.some((variant) => variant.applies === true) ? 0
            : lora.variants?.length && lora.variants.every((variant) => variant.applies === false) ? 2 : 1;
        for (const lora of [...(data.loras || [])].sort((a, b) => loraRank(a) - loraRank(b))) {
            const card = document.createElement("div");
            card.className = "pc-resource-card";
            if (lora.variants?.length && lora.variants.every((variant) => variant.applies === false)) card.classList.add("pc-resource-unapplied");
            addText(card, lora.name, "pc-resource-name");
            for (const variant of [...(lora.variants || [])].sort((a, b) => variantRank(a) - variantRank(b))) {
                const roles = variant.roles || ["model", "clip"];
                const strengths = [
                    roles.includes("model") ? `モデル強度 ${variant.strength_model ?? "取得不可"}` : "",
                    roles.includes("clip") ? `CLIP強度 ${variant.strength_clip ?? "取得不可"}` : "",
                ].filter(Boolean);
                const mode = variant.model_mode ?? (variant.applies === true ? "標準LoRA" : "モデル種別 取得不可");
                const applicability = variant.applies == null ? "適用可否を取得不可" : variant.applies ? "適用対象" : "モデル種別が異なるため適用外";
                const names = variant.node_names?.join("、");
                addText(card, [...(names ? [names] : []), mode, ...strengths, applicability].join(" / "), `pc-resource-detail${variant.applies === false ? " pc-resource-unapplied" : ""}`);
            }
            if (!lora.unresolved) addLookup(card, async () => resolveSceneLora(sceneLoraCatalogItem(lora.name)));
            loraSection.append(card);
        }
        if (!data.loras?.length) addText(loraSection, "接続されたLoRAはありません。");
    } catch (error) {
        if (node.sceneExpandResourcesCleanup === cleanup) content.textContent = error.message || "生成情報を取得できませんでした。";
    }
}

async function loadScenePresetList(force = false) {
    if (!force && scenePresetListCacheCurrent && Array.isArray(scenePresetList)) {
        return scenePresetList;
    }
    if (!force && scenePresetListPromise) {
        return scenePresetListPromise;
    }
    const generation = ++scenePresetListRequestGeneration;
    scenePresetListCacheCurrent = false;
    const request = (async () => {
        try {
            const response = await api.fetchApi("/scene_presets/list");
            if (generation !== scenePresetListRequestGeneration) {
                return scenePresetListLatestPromise;
            }
            const data = await readApiJson(response, "Preset一覧を取得できませんでした");
            if (generation !== scenePresetListRequestGeneration) {
                return scenePresetListLatestPromise;
            }
            if (!response.ok) {
                throw new Error(data.error || "Preset一覧を取得できませんでした");
            }
            const entries = Array.isArray(data.presets) ? data.presets : [];
            scenePresetDisplayGraphs = new Map(entries.map((entry) => [
                String(entry?.metadata?.preset_id || ""),
                entry,
            ]).filter(([presetId]) => presetId));
            scenePresetList = entries.map((entry) => entry.metadata).filter(Boolean);
            scenePresetListErrors = Array.isArray(data.errors) ? data.errors : [];
            scenePresetListCacheCurrent = true;
            refreshAllScenePresetReferences(scenePresetList);
            return scenePresetList;
        } catch (error) {
            if (generation !== scenePresetListRequestGeneration) {
                return scenePresetListLatestPromise;
            }
            throw error;
        }
    })();
    scenePresetListPromise = request;
    scenePresetListLatestPromise = request;
    try {
        return await request;
    } finally {
        if (scenePresetListPromise === request) {
            scenePresetListPromise = null;
        }
    }
}

function selectedScenePreset(node, presets = scenePresetList || []) {
    const presetId = String(findWidget(node, "preset_id")?.value || "").trim();
    return presets.find((preset) => String(preset?.preset_id || "") === presetId) || null;
}

function presetEditorWorkflow(preset) {
    const workflow = JSON.parse(JSON.stringify(preset.workflow));
    workflow.id = crypto.randomUUID();
    if (workflow.extra && typeof workflow.extra === "object") {
        delete workflow.extra.scene_preset_editor;
    }
    return workflow;
}

function refreshScenePresetReference(node, presets = scenePresetList || [], changedSources = null) {
    const button = findSceneWidget(node, "scene_preset_select");
    if (!button) {
        return;
    }
    const preset = selectedScenePreset(node, presets);
    const prepared = preparePresetReference(node, scenePresetDisplayGraphs);
    const nextGraph = prepared.root || (preset ? scenePresetDisplayGraphs.get(String(preset.preset_id)) || null : null);
    node.scenePresetRevision = prepared.revision;
    if (node.scenePresetGraph !== nextGraph) {
        node.scenePresetGraph = nextGraph;
        clearSceneComputedCaches(node);
        if (changedSources) changedSources.add(node);
        else refreshDownstreamSceneNodes(node);
    }
    button.name = preset ? `Preset: ${preset.name || preset.preset_id}` : "Presetを選択";
    node.setDirtyCanvas?.(true, true);
}

function refreshAllScenePresetReferences(presets = scenePresetList || []) {
    const changedSources = new Set();
    const expands = [];
    for (const node of sceneGraphNodes()) {
        if (isScenePresetReferenceNode(node)) {
            refreshScenePresetReference(node, presets, changedSources);
        } else if (isPromptMatrixNode(node) && matrixLinesForNode(node).some(row => row.row_kind === "preset")) {
            clearSceneComputedCaches(node);
            changedSources.add(node);
        }
        if (isSceneExpandNode(node)) expands.push(node);
    }
    refreshDownstreamSceneSources(changedSources);
    for (const expand of expands) updateSceneExpandCountWidget(expand);
}

async function refreshScenePresetReferenceList(node, force = false) {
    const definitions = scenePresetDisplayGraphs;
    const presets = await loadScenePresetList(force);
    // A fresh response prepared every current reference together before resolving.
    // Cached lists still need to prepare references added or selected afterward.
    if (definitions === scenePresetDisplayGraphs && node.graph === app.graph && node.graph?.getNodeById?.(node.id) === node) {
        refreshScenePresetReference(node, presets);
    }
    return presets;
}

function sortedScenePresetCandidates(presets) {
    const displayName = (preset) => String(preset?.name || preset?.preset_id || "");
    const presetId = (preset) => String(preset?.preset_id || "");
    return [...(Array.isArray(presets) ? presets : [])].sort((left, right) => (
        displayName(left).localeCompare(displayName(right), "ja", { numeric: true, sensitivity: "base" })
        || presetId(left).localeCompare(presetId(right), "ja", { numeric: true, sensitivity: "base" })
    ));
}

async function openScenePresetPicker(node, options = {}) {
    const popup = openPopupShell(node, "Scene Presetを選択", { hideReload: true, hideClear: true, secondary: options.secondary });
    const status = document.createElement("div");
    status.className = "pc-empty";
    status.setAttribute("role", "status");
    status.textContent = "読み込み中…";
    popup.append(status);
    await waitForModalPaint();
    if (activePopup !== popup || activePopupContext?.node !== node) return;
    const presets = await loadPopupRequest(
        node,
        () => refreshScenePresetReferenceList(node, false),
        "Preset一覧を取得できませんでした。",
    );
    if (activePopup !== popup || activePopupContext?.node !== node) return;
    if (!presets) { status.textContent = "Preset一覧を取得できませんでした。"; return; }
    status.remove();
    const toolbar = document.createElement("div");
    toolbar.className = "pc-toolbar";
    const reload = createButton("再読み込み");
    reload.addEventListener("click", async () => {
        const refreshed = await loadPopupRequest(
            node,
            () => refreshScenePresetReferenceList(node, true),
            "Preset一覧を再取得できませんでした。",
        );
        if (!refreshed) return;
        openScenePresetPicker(node, options);
    });
    toolbar.appendChild(reload);
    popup.appendChild(toolbar);
    const list = document.createElement("div");
    list.className = "pc-popup-list pc-popup-category-list";
    if (!presets.length) {
        const empty = document.createElement("div");
        empty.className = "pc-empty";
        empty.textContent = "保存済みPresetはありません。";
        list.appendChild(empty);
    }
    if (scenePresetListErrors.length) {
        const warning = document.createElement("div");
        warning.className = "pc-candidate-desc";
        warning.textContent = `Presetを${scenePresetListErrors.length}件読み込めませんでした。表示された原因を確認し、一覧を再読み込みするか、保存済みPresetを復元してください。\n${scenePresetListErrors.map(item => `Preset「${item.name || item.preset_id}」: ${item.error || "読み込みに失敗しました。"}`).join("\n")}`;
        list.appendChild(warning);
    }
    for (const preset of sortedScenePresetCandidates(presets)) {
        const button = createButton(preset.name || preset.preset_id);
        button.title = `Preset ID: ${preset.preset_id}`;
        if ((options.presetId ?? selectedScenePreset(node, presets)?.preset_id) === preset.preset_id) {
            button.classList.add("pc-on");
        }
        button.addEventListener("click", () => {
            if (options.onSelect) { options.onSelect(preset); closePopup(); return; }
            if (findWidget(node, "preset_id")?.value !== preset.preset_id) {
                withSceneUserChange(node, () => {
                    setWidgetValue(node, "preset_id", preset.preset_id);
                    clearScenePresetReferenceErrors({ nodeIds: [node.id] });
                    refreshScenePresetReference(node, presets);
                    node.graph.change?.();
                });
            }
            closePopup();
            node.setDirtyCanvas?.(true, true);
            app.graph?.setDirtyCanvas?.(true, true);
        });
        list.appendChild(button);
    }
    popup.appendChild(list);
    fitPopupToContent(popup);
}

async function loadFullSceneLLMPreset(presetId) {
    const response = await api.fetchApi(`/scene_presets/load?preset_id=${encodeURIComponent(presetId)}&include_api_graph=1`);
    const preset = await readApiJson(response, "Presetを読み込めませんでした");
    if (!response.ok) throw new Error(preset.error || "Presetを読み込めませんでした");
    return preset;
}

async function prepareSceneLLMPresetSources(root) {
    const graph = root.graph || app.graph, sources = scenePresetDisplayGraphs;
    const operation = createPresetOperation(sources, () => scenePresetDisplayGraphs);
    const seen = new Set(), references = [];
    function visit(node) {
        if (!node || seen.has(node) || Number(node.mode) === 2) return;
        seen.add(node);
        for (const input of node.inputs || []) {
            if (!(input.type === "SCENE_PROMPT" || /^scene_prompt\d*$/u.test(input.name || "") || nodeClassName(node) === "Reroute"
                || (isSceneSwitch(node) && ["on_true", "on_false"].includes(input.name)))) continue;
            const link = graph.links?.[input.link];
            if (link) visit(graph.getNodeById(link.origin_id));
        }
        if (isScenePresetReferenceNode(node) && Number(node.mode) !== 4 && presetReferenceHasLLM(node)) references.push(node);
    }
    visit(root);
    try {
        for (const reference of references) await hydratePresetReference(reference, operation, loadFullSceneLLMPreset);
        return operation;
    } catch (error) {
        operation.dispose();
        throw error;
    }
}

async function openScenePresetEditor(node) {
    const presetId = String(findWidget(node, "preset_id")?.value || "").trim();
    if (!presetId) {
        showSceneBatchError("編集するPresetを選択してください。");
        return;
    }
    if (node.scenePresetEditorLoading) {
        return;
    }
    node.scenePresetEditorLoading = true;
    const button = findSceneWidget(node, "scene_preset_edit");
    if (button) button.disabled = true;
    let operation;
    const initialState = String(findWidget(node, "llm_presets_json")?.value || "");
    const ownerGraph = node.graph;
    const editorCurrent = () => app.graph === ownerGraph && ownerGraph?.getNodeById(node.id) === node
        && String(findWidget(node, "preset_id")?.value || "").trim() === presetId
        && String(findWidget(node, "llm_presets_json")?.value || "") === initialState;
    try {
        if (typeof app.loadGraphData !== "function") {
            throw new Error("Preset編集に必要なComfyUI APIが見つかりません。");
        }
        await loadScenePresetList(false);
        if (!editorCurrent()) throw new Error("読み込み中にPresetの選択が変わりました。編集したいPresetを選び直し、もう一度開いてください。");
        operation = createPresetOperation(scenePresetDisplayGraphs, () => scenePresetDisplayGraphs);
        const preset = await loadFullSceneLLMPreset(presetId);
        if (!preset?.metadata?.preset_id || !preset?.workflow) {
            throw new Error("Presetの応答に識別名またはワークフローがありません。Preset一覧を再読み込みしてから、もう一度開いてください。");
        }
        if (!editorCurrent()) throw new Error("読み込み中にPresetの選択が変わりました。編集したいPresetを選び直し、もう一度開いてください。");
        operation.definitions.set(presetId, preset);
        await hydratePresetReference(node, operation, loadFullSceneLLMPreset);
        if (!editorCurrent()) throw new Error("読み込み中にPresetの選択が変わりました。編集したいPresetを選び直し、もう一度開いてください。");
        const localPreset = presetEditorDefinition(node, operation.definitions);
        const workflow = presetEditorWorkflow(localPreset || preset);
        operation.dispose();
        await app.loadGraphData(workflow, true, true, `Preset - ${preset.metadata.name || preset.metadata.preset_id}`);
    } catch (error) {
        showSceneBatchError(`${sceneErrorNodeLabel(node)}を編集用ワークフローとして開けませんでした。`, error);
    } finally {
        operation?.dispose();
        node.scenePresetEditorLoading = false;
        if (button) button.disabled = false;
        node.setDirtyCanvas?.(true, true);
    }
}

async function saveScenePreset(node) {
    // Preset graphs currently use root-graph node IDs. Do not save a graph we
    // cannot later resolve correctly from a ComfyUI subgraph.
    if (node?.graph !== app.graph) {
        showSceneBatchError("Scene Presetはサブグラフ内では保存できません。ルートのワークフローで保存してください。");
        return;
    }
    const presetId = String(sceneLLMValue(node, "preset_id")).trim();
    const name = String(sceneLLMValue(node, "preset_name")).trim() || presetId;
    if (!presetId) {
        showSceneBatchError(`${sceneErrorNodeLabel(node)}のPreset IDを入力してから保存してください。`);
        return;
    }
    let failedReferenceNodeId = "";
    const ownerGraph = node.graph;
    const ownerNodes = (ownerGraph._nodes || []).filter(isScenePresetReferenceNode);
    try {
        const graphToPrompt = app.graphToPrompt?.bind(app);
        if (!graphToPrompt || !app.graph?.serialize) {
            throw new Error("Preset保存に必要なComfyUI APIが見つかりません。");
        }
        syncAllScenePromptNames();
        commitActiveMatrixLineDraft();
        const ownerWorkflow = app.graph.serialize();
        const apiGraph = await graphToPrompt();
        const workflow = apiGraph.workflow || ownerWorkflow;
        apiGraph.workflow = workflow;
        applySceneSourceNodeNames(apiGraph);
        if (workflow.extra && typeof workflow.extra === "object") {
            delete workflow.extra.scene_preset_editor;
        }
        const payload = {
            preset_id: presetId,
            name,
            output_node_id: String(node.id),
            api_graph: apiGraph,
            workflow,
        };
        const response = await api.fetchApi("/scene_presets/save", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
        });
        const data = await readApiJson(response, "Presetの保存に失敗しました");
        if (!response.ok) {
            failedReferenceNodeId = String(data.node_id || "").trim();
            throw new Error(data.error || "Presetの保存に失敗しました");
        }
        const metadata = data.metadata || {};
        scenePresetList = null;
        try {
            await loadScenePresetList(true);
        } catch (listError) {
            console.warn("[Scene Prompt]", listError);
            showSceneBatchError(`Preset「${name}」は保存しましたが、一覧を更新できませんでした。一覧を再読み込みしてください。`, listError);
            return;
        }
        showSceneNotification(`Preset「${metadata.name || name}」を保存しました。`);
    } catch (error) {
        if (failedReferenceNodeId) {
            markScenePresetReferenceErrors(error?.message || "Presetの検証に失敗しました。", {
                graph: ownerGraph,
                nodes: ownerNodes,
                nodeId: failedReferenceNodeId,
            });
        }
        showSceneBatchError(`Preset「${name}」を保存できませんでした。以下の原因を確認してから、もう一度保存してください。`, error);
    }
}

function attachScenePresetOutput(node) {
    injectStyle();
    applySceneWidgetLabels(node);
    node.resizable = true;
    addSceneButton(node, "scene_preset_save", "保存", () => saveScenePreset(node));
    node.setDirtyCanvas?.(true, true);
    app.graph?.setDirtyCanvas?.(true, true);
}

function refreshScenePresetSwitchLabels(node) {
    const names = sceneSwitchNames(findWidget(node, "switch_names_json")?.value);
    for (let index = 0; index < 10; index += 1) {
        const output = node.outputs?.[index + 1];
        if (output?.name === `switch_${index + 1}`) output.label = names[index];
    }
    if (node.outputs?.[11]?.name === "switches") node.outputs[11].label = "スイッチ一式";
    node.setDirtyCanvas?.(true, true);
}

function layoutScenePresetSwitchOutputs(node) {
    // Visual rows differ from the API slots; saved switch links keep their IDs.
    const height = globalThis.LiteGraph.NODE_SLOT_HEIGHT;
    for (const [slot, output] of (node.outputs || []).entries()) {
        const row = slot === 11 ? 1 : slot > 0 ? slot + 1 : 0;
        output.pos = [node.size[0] + 1 - height * 0.5,
            (row + 0.7) * height + (node.constructor.slot_start_y || 0)];
    }
}

function commitScenePresetSwitchValue(node, name, index, value) {
    const isName = name === "switch_names_json", isID = name === "switch_ids_json";
    const parse = isName ? sceneSwitchNames : isID ? raw => sceneSwitchIds(raw, false) : name === "switch_values_json" ? sceneMakeSwitchValues : sceneSwitchSettings;
    const values = parse(findWidget(node, name)?.value);
    if (isName) value = value.trim() || `スイッチ${index + 1}`;
    if (isID) value = value.trim();
    if (values[index] === value) return false;
    values[index] = value;
    const saved = isName ? values.map((entry, i) => entry === `スイッチ${i + 1}` ? "" : entry) : values;
    return withSceneUserChange(node, () => {
        setWidgetValue(node, name, JSON.stringify(saved));
        if (isScenePresetInputNode(node)) refreshScenePresetSwitchLabels(node);
        if (!isName) {
            clearSceneComputedCaches(node);
            refreshDownstreamSceneNodes(node);
        }
        node.graph.change?.();
        node.setDirtyCanvas?.(true, true);
        return true;
    });
}

function bindSceneSwitchNameInput(input, node, index, name = "switch_names_json") {
    const graph = node.graph;
    const commit = () => { if (input.isConnected && node.graph === graph) commitScenePresetSwitchValue(node, name, index, input.value); };
    input.addEventListener("input", (event) => { input.setCustomValidity(""); if (!event.isComposing) commit(); });
    input.addEventListener("compositionend", commit);
    if (name === "switch_ids_json") input.addEventListener("blur", () => {
        if (!input.isConnected || node.graph !== graph) return;
        try { sceneSwitchIds(findWidget(node, name)?.value); input.setCustomValidity(""); }
        catch (error) { input.setCustomValidity(error.message); input.reportValidity(); }
    });
}

function createSceneSwitchIdentityInputs(node, index, name, make = false) {
    const fields = document.createElement("div"); fields.className = "pc-switch-identity";
    const ids = sceneSwitchIds(findWidget(node, "switch_ids_json")?.value, false);
    for (const [field, caption, value] of [["switch_ids_json", "ID", ids[index]], ["switch_names_json", "表示名", name]]) {
        const label = document.createElement("label"), text = document.createElement("span"); text.textContent = `${index + 1} ${caption}:`; label.append(text);
        const input = document.createElement("input"); input.className = "pc-searchbox";
        input.id = `scene-switch-${node.id}-${field}-${index}-${popupRequestIntent}`; input.name = `${field}_${index + 1}`; label.htmlFor = input.id;
        input.value = field === "switch_names_json" && value === `スイッチ${index + 1}` ? "" : value;
        if (field === "switch_ids_json") {
            input.dataset.sceneSwitchId = String(index + 1); input.spellcheck = false; input.autocapitalize = "none";
            input.placeholder = "空欄は引継ぎなし";
        } else {
            if (make) input.dataset.sceneSwitchName = String(index + 1); else input.dataset.sceneSwitchIndex = String(index + 1);
            input.placeholder = `スイッチ${index + 1}`;
        }
        bindSceneSwitchNameInput(input, node, index, field); label.append(input); fields.append(label);
    }
    return fields;
}

function openScenePresetSwitchNames(node) {
    const popup = openPopupShell(node, "スイッチ名設定", { hideReload: true, hideClear: true });
    popup.dataset.scenePresetSwitchModal = "names";
    const note=document.createElement("p");note.textContent="IDは名前とは独立した照合用の値です。空欄は引継ぎなし。";popup.append(note);
    const names = sceneSwitchNames(findWidget(node, "switch_names_json")?.value);
    const list = document.createElement("div");
    list.className = "pc-popup-list";
    names.forEach((name, index) => { list.append(createSceneSwitchIdentityInputs(node, index, name)); });
    popup.appendChild(list);
}

function scenePresetSwitchMappingLabels(node, selectedId = undefined) {
    const presetId = String(selectedId ?? findWidget(node, "preset_id")?.value ?? "");
    const preset = node.scenePresetGraph || scenePresetDisplayGraphs.get(presetId);
    const target = Object.values(scenePresetGraphNodes(preset) || {}).find((entry) => entry.class_type === "ScenePresetInput");
    return {
        target: sceneSwitchNames(apiInput(target, "switch_names_json")),
        ids: sceneSwitchIds(apiInput(target, "switch_ids_json"), false),
        connected: linkedInput(node, "switches")?.link != null,
    };
}

function openScenePresetSwitchSettings(node, options = {}) {
    const popup = openPopupShell(node, "スイッチ設定", { hideReload: true, hideClear: true, secondary: options.secondary });
    popup.dataset.scenePresetSwitchModal = "settings";
    const labels = scenePresetSwitchMappingLabels(node, options.presetId);
    const settings = sceneSwitchSettings(options.settings ?? findWidget(node, "switch_settings_json")?.value);
    const list = document.createElement("div");
    list.className = "pc-popup-list";
    const note = document.createElement("p");
    note.className = "pc-candidate-desc";
    note.textContent = labels.connected ? "同じIDの値を引き継ぎます。IDがないスイッチや一致しないIDはOFFです。"
        : "switches入力は未接続です。IDで引き継ぐ設定はOFFとして扱います。";
    list.appendChild(note);
    settings.forEach((setting, index) => {
        const row = document.createElement("label"); row.className = "pc-toolbar";
        row.textContent = `設定先 ${index + 1}: ${labels.target[index]} / ID: ${labels.ids[index] || "未設定"}`;
        const select = document.createElement("select"); select.className = "pc-searchbox";
        select.dataset.sceneSwitchIndex = String(index + 1);
        for (const [value, text] of [["null", "IDで引き継ぐ"], ["true", "ON"], ["false", "OFF"]]) {
            const option = document.createElement("option"); option.value = value; option.textContent = text; select.appendChild(option);
        }
        select.value = String(setting);
        select.addEventListener("change", () => (options.onChange || ((index, value) => commitScenePresetSwitchValue(node, "switch_settings_json", index, value)))(index,
            select.value === "true" ? true : select.value === "false" ? false : null));
        row.appendChild(select); list.appendChild(row);
    });
    popup.appendChild(list);
}

function openSceneMakeSwitchSettings(node) {
    const popup = openPopupShell(node, "スイッチ設定", { hideReload: true, hideClear: true });
    popup.dataset.scenePresetSwitchModal = "make";
    const note=document.createElement("p");note.textContent="IDは名前とは独立した照合用の値です。空欄は引継ぎなし。";popup.append(note);
    const names = sceneSwitchNames(findWidget(node, "switch_names_json")?.value);
    const values = sceneMakeSwitchValues(findWidget(node, "switch_values_json")?.value);
    const list = document.createElement("div"); list.className = "pc-popup-list";
    names.forEach((name, index) => {
        const row = document.createElement("div"); row.className = "pc-switch-row";
        const label = createSceneSwitchIdentityInputs(node, index, name, true);
        const toggle = createButton("", "pc-switch-toggle");
        toggle.type = "button"; toggle.setAttribute("role", "switch");
        toggle.setAttribute("aria-label", `スイッチ${index + 1}`);
        toggle.dataset.sceneSwitchEnabled = String(index + 1);
        const track = document.createElement("span"); track.className = "pc-switch-track";
        track.setAttribute("aria-hidden", "true");
        const state = document.createElement("span"); state.className = "pc-switch-state";
        const render = (enabled) => {
            toggle.setAttribute("aria-checked", String(enabled)); state.textContent = enabled ? "ON" : "OFF";
        };
        render(values[index]);
        toggle.append(track, state);
        toggle.addEventListener("click", () => {
            const enabled = !sceneMakeSwitchValues(findWidget(node, "switch_values_json")?.value)[index];
            if (commitScenePresetSwitchValue(node, "switch_values_json", index, enabled)) render(enabled);
        });
        row.append(label, toggle); list.appendChild(row);
    });
    popup.appendChild(list);
}

function attachSceneMakeSwitch(node) {
    injectStyle();
    removeInternalInputSockets(node, { visibleNames: new Set(), removeAllExceptVisible: true });
    hideWidget(findWidget(node, "switch_ids_json"));
    hideWidget(findWidget(node, "switch_names_json"));
    hideWidget(findWidget(node, "switch_values_json"));
    if (node.outputs?.[0]) node.outputs[0].label = "スイッチ一式";
    addSceneButton(node, "make_switch_settings", "スイッチ設定", () => openSceneMakeSwitchSettings(node));
    installSceneConnectionWatcher(node);
    scheduleHideInternalDomWidgets();
}

function attachScenePresetInput(node) {
    injectStyle(); applySceneWidgetLabels(node);
    layoutScenePresetSwitchOutputs(node);
    if (!node.sceneSwitchLayoutInstalled) {
        const onResize = node.onResize;
        node.onResize = function (...args) {
            const result = onResize?.apply(this, args);
            layoutScenePresetSwitchOutputs(this);
            return result;
        };
        node.sceneSwitchLayoutInstalled = true;
    }
    const visibleNames = new Set(["scene_variables", "scene_prompt"].filter(name => linkedInput(node, name)?.link != null));
    removeInternalInputSockets(node, { visibleNames, removeAllExceptVisible: true });
    syncInputLinkTargetSlots(node);
    hideWidget(findWidget(node, "switch_ids_json"));
    hideWidget(findWidget(node, "switch_names_json"));
    hideWidget(findWidget(node, "switch_values"));
    addSceneButton(node, "preset_switch_names", "スイッチ名設定", () => openScenePresetSwitchNames(node));
    const namesWidget = findWidget(node, "switch_names_json");
    if (namesWidget && !namesWidget.sceneSwitchNamesSync) {
        const callback = namesWidget.callback;
        namesWidget.callback = function (...args) {
            const result = callback?.apply(this, args); refreshScenePresetSwitchLabels(node); return result;
        };
        namesWidget.sceneSwitchNamesSync = true;
    }
    installSceneConnectionWatcher(node);
    refreshScenePresetSwitchLabels(node);
    scheduleHideInternalDomWidgets();
}

function attachScenePresetReference(node) {
    injectStyle();
    applySceneWidgetLabels(node);
    node.resizable = true;
    installSceneConnectionWatcher(node);
    removeInternalInputSockets(node, { visibleNames: new Set(["scene_prompt", "switches", "filename_enabled"]), removeAllExceptVisible: true });
    ensureSceneFilenameToggle(node);
    const switchesInput = linkedInput(node, "switches");
    if (switchesInput) switchesInput.label = "スイッチ一式";
    hideWidget(findWidget(node, "preset_id"));
    const localState = findWidget(node, "llm_presets_json");
    hideWidget(localState);
    hideWidget(findWidget(node, "switch_settings_json"));
    if (localState && !localState.scenePresetLocalSync) {
        const previous = localState.callback;
        localState.callback = function (...args) {
            const result = previous?.apply(this, args);
            refreshScenePresetReference(node, scenePresetList || []);
            return result;
        };
        localState.scenePresetLocalSync = true;
    }
    addSceneButton(node, "scene_preset_select", "Presetを選択", () => openScenePresetPicker(node));
    addSceneButton(node, "preset_switch_settings", "スイッチ設定", () => openScenePresetSwitchSettings(node));
    addSceneButton(node, "scene_preset_edit", "Preset編集", () => openScenePresetEditor(node));
    // Reattaching legacy nodes must keep settings above their existing editor button.
    const settingsButton = findSceneWidget(node, "preset_switch_settings"), editButton = findSceneWidget(node, "scene_preset_edit");
    if (node.widgets.indexOf(settingsButton) > node.widgets.indexOf(editButton)) {
        node.widgets.splice(node.widgets.indexOf(settingsButton), 1);
        node.widgets.splice(node.widgets.indexOf(editButton), 0, settingsButton);
    }
    if (!node.scenePresetSelectionRefreshInstalled) {
        const previousOnSelected = node.onSelected;
        node.onSelected = function (...args) {
            const result = previousOnSelected?.apply(this, args);
            refreshScenePresetReference(node, scenePresetList || []);
            return result;
        };
        node.scenePresetSelectionRefreshInstalled = true;
    }
    refreshScenePresetReferenceList(node, false).catch((error) => console.warn("[Scene Prompt]", error));
    scheduleHideInternalDomWidgets();
    node.setDirtyCanvas?.(true, true);
    app.graph?.setDirtyCanvas?.(true, true);
}

function installSceneResizeHandler(node, mode) {
    clearSceneFitHeightTimer(node);
    node.sceneResizeMode = mode;
}

function attachScenePrompt(node) {
    injectStyle();
    applySceneWidgetLabels(node);
    sceneTitleSyncNodes.add(node);

    node.properties = node.properties || {};
    node.resizable = true;
    installSceneConnectionWatcher(node);

    removeInternalInputSockets(node, {
        visibleNames: new Set(["scene_prompt", "model_mode", "positive_base", "negative_base", "filename_enabled"]),
        removeAllExceptVisible: true,
    });
    ensureSceneFilenameToggle(node);
    const model = findWidget(node, "model_mode");
    if (model && node.widgets.indexOf(model) > 1) {
        const index = node.widgets.indexOf(model);
        node.widgets.splice(index, 1);
        node.widgets.splice(1, 0, model);
        if (Array.isArray(node.widgets_values) && index < node.widgets_values.length) {
            const [value] = node.widgets_values.splice(index, 1);
            node.widgets_values.splice(1, 0, value);
        }
    }
    ensurePromptSelectionControls(node);
    installScenePromptWidgetSyncHandlers(node);
    hideScenePromptWidgets(node);
    scheduleHideInternalDomWidgets();

    installSceneResizeHandler(node, "fit_width");

    syncScenePromptNameFromTitle(node);
    node.setDirtyCanvas?.(true, true);
}

function attachSceneMatrix(node) {
    injectStyle();
    applySceneWidgetLabels(node);

    node.properties = node.properties || {};
    node.resizable = true;
    node.sceneDefaultStateWidgetName = "positive_json";
    setActiveStateWidget(node, "positive_json");
    installSceneConnectionWatcher(node);

    normalizeSceneMatrixSockets(node);
    ensureMatrixJsonWidget(node);
    ensurePromptMatrixControls(node);
    hidePromptMatrixWidgets(node);
    scheduleHideInternalDomWidgets();
    if (matrixLinesForNode(node).some(row => row.row_kind === "preset")) {
        const definitions = scenePresetDisplayGraphs;
        loadScenePresetList(false).then(() => {
            if (definitions === scenePresetDisplayGraphs && node.graph === app.graph && sceneNodeHasCurrentOwner(node)) {
                clearSceneComputedCaches(node); refreshDownstreamSceneNodes(node);
            }
        }).catch(error => console.warn("[Scene Prompt]", error));
    }

    installSceneResizeHandler(node, "simple");

    node.setDirtyCanvas?.(true, true);
}

function attachScenePromptCounter(node) {
    injectStyle();
    applySceneWidgetLabels(node);

    node.properties = node.properties || {};
    node.resizable = true;
    installSceneConnectionWatcher(node);

    removeInternalInputSockets(node, {
        visibleNames: new Set(["scene_prompt"]),
    });
    installScenePromptCounterWidgetSyncHandlers(node);
    hideScenePromptCounterWidgets(node);
    scheduleHideInternalDomWidgets();

    installSceneResizeHandler(node, "simple");

    node.setDirtyCanvas?.(true, true);
    app.graph?.setDirtyCanvas?.(true, true);
    app.canvas?.setDirty?.(true, true);
}

function attachScenePromptMerge(node) {
    injectStyle();
    applySceneWidgetLabels(node);

    node.properties = node.properties || {};
    node.resizable = true;
    installSceneConnectionWatcher(node);

    normalizeScenePromptMergeSockets(node);
    addScenePromptMergeListWidget(node);
    hideNonSceneRoleWidgets(node);
    scheduleHideInternalDomWidgets();

    installSceneResizeHandler(node, "simple");

    node.setDirtyCanvas?.(true, true);
    app.graph?.setDirtyCanvas?.(true, true);
    app.canvas?.setDirty?.(true, true);
}

function attachScenePath(node) {
    injectStyle();
    applySceneWidgetLabels(node);
    sceneTitleSyncNodes.add(node);

    node.properties = node.properties || {};
    node.resizable = true;
    installSceneConnectionWatcher(node);

    removeInternalInputSockets(node, {
        visibleNames: new Set(["scene_prompt", "path_mode", "folder_name_mode"]),
        removeAllExceptVisible: true,
    });
    installScenePathWidgetSyncHandlers(node);
    hideScenePathWidgets(node);
    scheduleHideInternalDomWidgets();
    syncScenePathNameFromTitle(node);

    installSceneResizeHandler(node, "simple");

    node.setDirtyCanvas?.(true, true);
    app.graph?.setDirtyCanvas?.(true, true);
    app.canvas?.setDirty?.(true, true);
}

function attachScenePromptQueue(node) {
    injectStyle();
    if (!node.sceneQueueControlsInitialized) applySceneWidgetLabels(node);

    node.properties = node.properties || {};
    node.resizable = true;
    installSceneConnectionWatcher(node);

    normalizeScenePromptQueueInputs(node);
    for (const name of ["order_mode", "alternate_block_size", "downstream_count_mode"]) {
        const widget = findWidget(node, name);
        if (!widget) continue;
        widget.sceneRole = name;
        if (name === "order_mode") widget.options.getOptionLabel = (value) =>
            value === "alternate" ? "交互" : "入力順";
        if (name === "downstream_count_mode") widget.options.getOptionLabel = (value) =>
            value === "fixed" ? "固定" : "乗算";
        if (!widget.sceneQueueControlWrapped) {
            const originalCallback = widget.callback;
            widget.callback = function (...args) {
                if (syncSceneQueueControls(node)) return;
                const result = originalCallback?.apply(this, args);
                clearSceneComputedCaches(node);
                refreshDownstreamSceneNodes(node);
                node.setDirtyCanvas?.(true, true);
                return result;
            };
            widget.sceneQueueControlWrapped = true;
        }
    }
    if (sceneWorkflowLoadDepth === 0 && !node.sceneQueueControlsInitialized) {
        syncSceneQueueControls(node);
        node.sceneQueueControlsInitialized = true;
    }
    addScenePromptQueueListWidget(node);
    hideNonSceneRoleWidgets(node);
    scheduleHideInternalDomWidgets();

    installSceneResizeHandler(node, "simple");

    node.setDirtyCanvas?.(true, true);
    app.graph?.setDirtyCanvas?.(true, true);
    app.canvas?.setDirty?.(true, true);
}

const SCENE_RANDOM_DEFAULT_WEIGHTS = [10000, 0, 0, 0, 0, 0, 0, 0, 0, 0];

function sceneRandomWeights(node) {
    try {
        const weights = JSON.parse(String(findWidget(node, "weights_json")?.value || ""));
        if (Array.isArray(weights) && weights.length === 10 && weights.every((value) => Number.isInteger(value))) {
            return weights;
        }
    } catch { /* An invalid saved value is reported by the backend at run time. */ }
    return [...SCENE_RANDOM_DEFAULT_WEIGHTS];
}

function sceneRandomWeightsValid(node) {
    try {
        const weights = JSON.parse(String(findWidget(node, "weights_json")?.value || ""));
        return Array.isArray(weights) && weights.length === 10
            && weights.every((weight) => Number.isInteger(weight) && weight >= 0 && weight <= 10000)
            && weights.reduce((sum, weight) => sum + weight, 0) === 10000;
    } catch { return false; }
}

function syncSceneRandomRoute(node) {
    const weights = sceneRandomWeights(node);
    const invalid = !sceneRandomWeightsValid(node);
    let disconnected = false;
    for (let index = 0; index < 10; index += 1) {
        const output = node.outputs?.[index];
        if (!output) continue;
        const missing = weights[index] > 0 && !output.links?.length;
        disconnected ||= missing;
        output.label = `${index + 1}: ${(weights[index] / 100).toFixed(2)}%`;
        output.color_on = output.color_off = missing || invalid ? "#e24c4c" : weights[index] ? "#6ec998" : "#69717d";
    }
    if (node.sceneRandomOriginalBoxColor === undefined) node.sceneRandomOriginalBoxColor = node.boxcolor || null;
    node.boxcolor = invalid || disconnected ? "#e24c4c" : node.sceneRandomOriginalBoxColor;
    node.sceneRandomError = invalid ? "確率の合計を100%にしてください。"
        : disconnected ? "確率が0%を超える出力をすべて接続してください。" : "";
    node.setDirtyCanvas?.(true, true);
}

function closeSceneRandomSettings(node) {
    node.sceneRandomSettingsCleanup?.();
    node.sceneRandomSettingsCleanup = null;
}

function sceneRandomPercentToBasisPoints(value) {
    const match = String(value).trim().match(/^(\d+)(?:\.(\d{1,2}))?$/u);
    if (!match) return null;
    const basisPoints = Number(match[1]) * 100 + Number((match[2] || "").padEnd(2, "0"));
    return Number.isSafeInteger(basisPoints) && basisPoints >= 0 && basisPoints <= 10000 ? basisPoints : null;
}

function openSceneRandomSettings(node) {
    closeSceneRandomSettings(node);
    injectStyle();
    const overlay = document.createElement("div");
    overlay.className = "pc-lora-overlay";
    const dialog = document.createElement("div");
    dialog.className = "pc-lora-dialog pc-random-dialog";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-label", "Scene Prompt Random Route Input 設定");
    const head = document.createElement("div");
    head.className = "pc-lora-head";
    const heading = document.createElement("strong");
    heading.textContent = "Scene Prompt Random Route Input 設定";
    const close = document.createElement("button");
    close.type = "button";
    close.className = "pc-button";
    close.textContent = "閉じる";
    head.append(heading, close);
    const fields = document.createElement("div");
    fields.className = "pc-random-fields";
    const total = document.createElement("div");
    total.className = "pc-random-total";
    const weights = sceneRandomWeights(node);
    const inputs = weights.map((weight, index) => {
        const row = document.createElement("label");
        row.className = "pc-random-row";
        const label = document.createElement("span");
        label.textContent = `scene_prompt${index + 1}`;
        const input = document.createElement("input");
        input.type = "number";
        input.min = "0";
        input.max = "100";
        input.step = "0.01";
        input.value = (weight / 100).toFixed(2);
        input.setAttribute("aria-label", `scene_prompt${index + 1} の確率（%）`);
        row.append(label, input, document.createTextNode("%"));
        fields.append(row);
        return input;
    });
    let validFields = true;
    const update = () => {
        const next = inputs.map((input) => sceneRandomPercentToBasisPoints(input.value));
        const valid = next.every((value) => value !== null);
        validFields = valid;
        const sum = next.reduce((value, weight) => value + weight, 0);
        total.textContent = `合計 ${(sum / 100).toFixed(2)}% / 100.00%${valid && sum === 10000 ? "" : " — 合計を100%にしてください"}`;
        total.classList.toggle("pc-random-invalid", !valid || sum !== 10000);
        inputs.forEach((input, index) => input.classList.toggle("pc-random-invalid", next[index] === null));
    };
    for (const input of inputs) input.addEventListener("input", update);
    dialog.append(head, fields, total);
    overlay.append(dialog);
    document.body.append(overlay);
    const applyAndClose = () => {
        if (validFields) {
            const next = JSON.stringify(inputs.map((input) => sceneRandomPercentToBasisPoints(input.value)));
            if (findWidget(node, "weights_json")?.value !== next) {
                withSceneUserChange(node, () => {
                    setWidgetValue(node, "weights_json", next);
                    syncSceneRandomRoute(node);
                    clearSceneComputedCaches(node);
                    refreshDownstreamSceneNodes(node);
                    markSceneNodeChanged(node);
                });
            }
        }
        closeSceneRandomSettings(node);
    };
    const onKey = (event) => { if (event.key === "Escape") applyAndClose(); };
    const cleanup = () => { document.removeEventListener("keydown", onKey); overlay.remove(); };
    node.sceneRandomSettingsCleanup = cleanup;
    close.onclick = applyAndClose;
    overlay.onclick = (event) => { if (event.target === overlay) applyAndClose(); };
    document.addEventListener("keydown", onKey);
    update();
    inputs[0].focus();
}

function attachScenePromptRandomRoute(node) {
    injectStyle();
    applySceneWidgetLabels(node);
    node.resizable = true;
    installSceneConnectionWatcher(node);
    hideWidget(findWidget(node, "weights_json"));
    hideWidget(findWidget(node, "preserve_join"));
    addSceneButton(node, "random_settings", "確率を設定", () => openSceneRandomSettings(node));
    syncSceneRandomRoute(node);
    scheduleHideInternalDomWidgets();
    installSceneResizeHandler(node, "simple");
}

function attachScenePromptCallback(node) {
    injectStyle();
    applySceneWidgetLabels(node);
    node.resizable = true;
    installSceneConnectionWatcher(node);
    hideSceneCallbackWidgets(node);
    scheduleHideInternalDomWidgets();
    installSceneResizeHandler(node, "simple");
    node.setDirtyCanvas?.(true, true);
    app.graph?.setDirtyCanvas?.(true, true);
}

function sceneDesktopNotificationStatus() {
    if (typeof Notification === "undefined") {
        return { state: "unsupported", label: "通知：非対応" };
    }
    if (typeof window !== "undefined" && window.isSecureContext === false) {
        return { state: "unsupported", label: "通知：HTTPSまたはlocalhostが必要" };
    }
    if (Notification.permission === "granted") {
        return { state: "granted", label: "通知：許可済み" };
    }
    if (Notification.permission === "denied") {
        return { state: "denied", label: "通知：ブラウザ設定で許可" };
    }
    return { state: "default", label: "デスクトップ通知を許可" };
}

function refreshSceneDesktopNotificationPermission(node) {
    const status = sceneDesktopNotificationStatus();
    const button = addSceneButton(node, "scene_desktop_notification_permission", status.label, async () => {
        if (sceneDesktopNotificationStatus().state !== "default") {
            refreshSceneDesktopNotificationPermission(node);
            return;
        }
        try {
            await Notification.requestPermission();
        } catch (error) {
            console.warn("[Scene Prompt] デスクトップ通知の許可を取得できませんでした", error);
        }
        refreshSceneDesktopNotificationPermission(node);
    });
    button.sceneDesktopNotificationState = status.state;
    node.setDirtyCanvas?.(true, true);
    app.graph?.setDirtyCanvas?.(true, true);
}

function attachScenePromptCallbackProducer(node, nodeName) {
    injectStyle();
    applySceneWidgetLabels(node);
    node.resizable = true;
    if (SCENE_PROMPT_CALLBACK_DESKTOP_NODE_NAMES.has(nodeName)) {
        refreshSceneDesktopNotificationPermission(node);
    }
    const method = findWidget(node, "method");
    if (method && !method.sceneCallbackRequestSyncWrapped) {
        const originalCallback = method.callback;
        method.callback = function () {
            const result = originalCallback?.apply(this, arguments);
            hideSceneCallbackProducerWidgets(node, nodeName);
            node.setDirtyCanvas?.(true, true);
            app.graph?.setDirtyCanvas?.(true, true);
            return result;
        };
        method.sceneCallbackRequestSyncWrapped = true;
    }
    hideSceneCallbackProducerWidgets(node, nodeName);
    scheduleHideInternalDomWidgets();
    installSceneResizeHandler(node, "simple");
    node.setDirtyCanvas?.(true, true);
    app.graph?.setDirtyCanvas?.(true, true);
}

function attachSceneUtilityNode(node, nodeName) {
    injectStyle();
    applySceneWidgetLabels(node);
    installSceneConnectionWatcher(node);
    const firstLoraControls = SCENE_APPLY_LORA_NODE_NAMES.has(nodeName) && !findSceneWidget(node, "lora_select");
    if (SCENE_PROMPT_TO_TEXT_NODE_NAMES.has(nodeName)) {
        removeLegacyToTextModelInput(node);
    }
    if (isSceneExpandNodeName(nodeName)) {
        const timeoutInput = node.inputs?.findIndex((input) => input.name === "callback_timeout_seconds");
        if (timeoutInput >= 0) {
            node.removeInput(timeoutInput);
        }
        removeInternalInputSockets(node);
        syncInputLinkTargetSlots(node);
        const run = rebindSceneBatchRunNode(node);
        if (!run) {
            setWidgetValue(node, "run_id", "", { silent: true });
        }
        ensureSceneExpandControls(node);
    }
    if (SCENE_APPLY_MODEL_NODE_NAMES.has(nodeName)) {
        moveScenePromptInputFirst(node);
    }
    if (SCENE_APPLY_LORA_NODE_NAMES.has(nodeName)) {
        ensureSceneLoraControls(node);
        installScenePromptWidgetSyncHandlers(node);
    }
    if (SCENE_EMPTY_LATENT_NODE_NAMES.has(nodeName)) {
        installSceneEmptyLatentWidgetSyncHandlers(node);
    }
    if (SCENE_PROMPT_REVERSE_NODE_NAMES.has(nodeName)) {
        installScenePromptReverseWidgetSyncHandlers(node);
    }
    if (SCENE_PROMPT_DELETE_NODE_NAMES.has(nodeName)) {
        installScenePromptDeleteWidgetSyncHandlers(node);
    }
    hideSceneUtilityWidgets(node, nodeName);
    scheduleHideInternalDomWidgets();
    if (SCENE_APPLY_LORA_NODE_NAMES.has(nodeName)) {
        installSceneResizeHandler(node, "fit_width");
        refreshScenePromptNode(node, { fitHeight: firstLoraControls });
        return;
    }
    if (isSceneExpandNodeName(nodeName)) {
        refreshSceneExpandNode(node, { fitHeight: true });
    } else {
        node.setDirtyCanvas?.(true, true);
        app.graph?.setDirtyCanvas?.(true, true);
        app.canvas?.setDirty?.(true, true);
    }
}

function popupContextReferencesNode(context, node) {
    for (let current = context; current; current = current.parent?.context || null) {
        if (current.node === node) {
            return true;
        }
    }
    return false;
}

function installSceneNodeRemovalCleanup(node, nodeName) {
    if (node.scenePromptRemovalInstalled) {
        return;
    }
    const previousOnRemoved = node.onRemoved;
    node.onRemoved = function (...args) {
        const isWorkflowLoad = sceneWorkflowLoadDepth > 0;
        if (this.scenePromptAttachScheduled != null) {
            cancelAnimationFrame(this.scenePromptAttachScheduled);
            this.scenePromptAttachScheduled = null;
        }
        sceneTitleSyncNodes.delete(this);
        sceneLoadedRefreshNodes.delete(this);
        sceneDownstreamRefreshSources.delete(this);
        clearSceneFitHeightTimer(this);
        clearTimeout(this.sceneRefreshTimer);
        this.sceneRefreshTimer = null;
        this.scenePendingRefreshOptions = null;
        clearSceneComputedCaches(this);
        invalidatePopupRequests(this);
        closeSceneLoraDetails(this);
        this.sceneCivitaiSearchCleanup?.();
        closeSceneExpandResources(this);
        if (typeof closeSceneLoraPicker === "function") closeSceneLoraPicker(this);
        if (this.sceneRandomSettingsCleanup) this.sceneRandomSettingsCleanup();
        if (popupContextReferencesNode(activePopupContext, this)) {
            closeAllPopups();
        }
        if (isSceneExpandNodeName(nodeName) && !isWorkflowLoad) {
            cancelSceneBatchRunForNode(this);
        }
        return previousOnRemoved?.apply(this, args);
    };
    node.scenePromptRemovalInstalled = true;
}

function attachSceneNode(node, nodeName) {
    if (node.scenePresetDetachedSnapshot) return;
    installSceneNodeRemovalCleanup(node, nodeName);
    if (["PrimitiveBoolean", "PrimitiveInt", "PrimitiveFloat", "PrimitiveString", "PrimitiveStringMultiline"].includes(nodeClassName(node))) {
        const widget = findWidget(node, "value");
        if (widget && !widget.scenePrimitiveSync) {
            const callback = widget.callback;
            widget.callback = function (...args) {
                const result = callback?.apply(this, args);
                refreshDownstreamSceneNodes(node);
                return result;
            };
            widget.scenePrimitiveSync = true;
        }
        return;
    }
    if (isSceneSwitch(node) || isScenePromptGateNode(node)) {
        // Keep native MatchType sockets and every non-Scene Switch behavior intact.
        installSceneConnectionWatcher(node);
        const widget = findWidget(node, isSceneSwitch(node) ? "switch" : "enabled");
        if (widget && !widget.sceneSwitchSync) {
            const callback = widget.callback;
            widget.callback = function (...args) {
                const result = callback?.apply(this, args);
                clearSceneComputedCaches(node); refreshDownstreamSceneNodes(node); return result;
            };
            widget.sceneSwitchSync = true;
        }
        return;
    }
    if (isScenePromptSourceNode(node) && !isScenePromptCallbackNode(node)) {
        sceneTitleSyncNodes.add(node);
    }
    if (isSceneLLMNode(node) || nodeName === LLM_TYPE) {
        attachSceneLLM(node);
    } else if (isScenePresetOutputNode(node) || SCENE_PRESET_OUTPUT_NODE_NAMES.has(nodeName)) {
        attachScenePresetOutput(node);
    } else if (isScenePresetReferenceNode(node) || SCENE_PRESET_REFERENCE_NODE_NAMES.has(nodeName)) {
        attachScenePresetReference(node);
    } else if (isScenePresetInputNode(node) || SCENE_PRESET_INPUT_NODE_NAMES.has(nodeName)) {
        attachScenePresetInput(node);
    } else if (nodeName === "ScenePromptMakeSwitch") {
        attachSceneMakeSwitch(node);
    } else if (isPromptMatrixNode(node) || PROMPT_MATRIX_NODE_NAMES.has(nodeName)) {
        attachSceneMatrix(node);
    } else if (isScenePathNode(node) || SCENE_PATH_NODE_NAMES.has(nodeName)) {
        attachScenePath(node);
    } else if (isScenePromptMergeNode(node) || SCENE_PROMPT_MERGE_NODE_NAMES.has(nodeName)) {
        attachScenePromptMerge(node);
    } else if (isScenePromptCounterNode(node) || SCENE_PROMPT_COUNTER_NODE_NAMES.has(nodeName)) {
        attachScenePromptCounter(node);
    } else if (isScenePromptQueueNode(node) || SCENE_PROMPT_QUEUE_NODE_NAMES.has(nodeName)) {
        attachScenePromptQueue(node);
    } else if (isScenePromptRandomRouteOutputNode(node) || SCENE_PROMPT_RANDOM_ROUTE_OUTPUT_NODE_NAMES.has(nodeName)) {
        attachSceneUtilityNode(node, nodeName);
    } else if (isScenePromptRandomRouteNode(node) || SCENE_PROMPT_RANDOM_ROUTE_NODE_NAMES.has(nodeName)) {
        attachScenePromptRandomRoute(node);
    } else if (isScenePromptCallbackNode(node) || SCENE_PROMPT_CALLBACK_NODE_NAMES.has(nodeName)) {
        attachScenePromptCallback(node);
    } else if (isScenePromptCallbackProducerNode(node)) {
        attachScenePromptCallbackProducer(node, nodeName);
    } else if (
        SCENE_PROMPT_EXPAND_NODE_NAMES.has(nodeName)
        || SCENE_EMPTY_LATENT_NODE_NAMES.has(nodeName)
        || SCENE_PROMPT_REVERSE_NODE_NAMES.has(nodeName)
        || SCENE_PROMPT_DELETE_NODE_NAMES.has(nodeName)
        || SCENE_PROMPT_TO_TEXT_NODE_NAMES.has(nodeName)
        || nodeName === "ScenePromptSetter" || nodeName === "ScenePromptGetter"
        || SCENE_APPLY_MODEL_NODE_NAMES.has(nodeName)
        || SCENE_APPLY_LORA_NODE_NAMES.has(nodeName)
        || SCENE_SAVE_IMAGE_NODE_NAMES.has(nodeName)
    ) {
        attachSceneUtilityNode(node, nodeName);
    } else {
        attachScenePrompt(node);
    }
}

function scheduleAttachSceneNode(node, nodeName) {
    if (!node || node.scenePromptAttachScheduled != null) {
        return;
    }
    node.scenePromptAttachScheduled = requestAnimationFrame(() => {
        node.scenePromptAttachScheduled = null;
        if (node.scenePresetDetachedSnapshot) return;
        try {
            attachSceneNode(node, nodeName);
        } catch (error) {
            console.error("[Scene Prompt] ノードの初期化に失敗しました", error);
            showSceneBatchError(`${sceneErrorNodeLabel(node, nodeName)}を初期化できませんでした。以下の設定を確認してから、ノードを開き直してください。`, error);
        }
    });
}

function previewUrl(imageRef) {
    const params = new URLSearchParams();
    params.set("filename", imageRef.filename || "");
    params.set("type", imageRef.type || "output");
    params.set("subfolder", imageRef.subfolder || "");
    return `./view?${params.toString()}&t=${Date.now()}${app.getPreviewFormatParam?.() || ""}`;
}

function sceneEventRootNodeId(detail) {
    return String(detail?.display_node || detail?.node || "").split(":")[0];
}

function sceneEventSubmission(detail) {
    const promptId = scenePromptIdFromValue(detail);
    return promptId ? scenePromptSubmissionsById.get(promptId) || null : null;
}

function sceneEventTargetsActiveWorkflow(detail) {
    const submission = sceneEventSubmission(detail);
    const activeWorkflow = sceneActiveWorkflow();
    return !submission?.workflow || !activeWorkflow || sceneWorkflowsMatch(submission.workflow, activeWorkflow);
}

function sceneNodeFromEvent(detail) {
    if (typeof sceneEventTargetsActiveWorkflow === "function" && !sceneEventTargetsActiveWorkflow(detail)) {
        return null;
    }
    const rawId = sceneEventRootNodeId(detail);
    if (!rawId) {
        return null;
    }
    return app.graph?.getNodeById?.(Number(rawId)) || app.graph?.getNodeById?.(rawId) || null;
}

function imageRefKey(imageRef) {
    return JSON.stringify({
        filename: imageRef?.filename || "",
        subfolder: imageRef?.subfolder || "",
        type: imageRef?.type || "output",
    });
}

function appendSceneSavePreview(detail) {
    if (typeof sceneEventTargetsActiveWorkflow === "function" && !sceneEventTargetsActiveWorkflow(detail)) {
        if (typeof removeForeignSceneEventImages === "function") {
            removeForeignSceneEventImages(detail);
        }
        return;
    }
    const node = sceneNodeFromEvent(detail);
    const images = detail?.output?.images || [];
    if (!node || !SCENE_SAVE_IMAGE_NODE_NAMES.has(node.type) || !images.length) {
        return;
    }

    node.scenePreviewKeys = node.scenePreviewKeys || new Set();
    node.scenePreviewImages = node.scenePreviewImages || new Map();
    node.imgs = Array.isArray(node.imgs) ? node.imgs : [];

    const needed = [];
    const seenKeys = new Set();
    for (const imageRef of [...images].reverse()) {
        const key = imageRefKey(imageRef);
        if (seenKeys.has(key)) {
            continue;
        }
        seenKeys.add(key);
        needed.push(imageRef);
        if (needed.length >= SCENE_SAVE_PREVIEW_LIMIT) {
            break;
        }
    }

    // Native ComfyUI can replace imgs with its own Image objects. Retain only
    // the selected previews, independently of that array's ownership.
    for (const [key, image] of node.scenePreviewImages) {
        if (!seenKeys.has(key)) {
            image.onload = null;
            node.scenePreviewImages.delete(key);
            node.scenePreviewKeys.delete(key);
        }
    }

    for (const imageRef of needed.reverse()) {
        const key = imageRefKey(imageRef);
        if (node.scenePreviewKeys.has(key) && node.scenePreviewImages.has(key)) {
            const existingImage = node.scenePreviewImages.get(key);
            const existingIndex = node.imgs.indexOf(existingImage);
            if (existingIndex >= 0) {
                node.imageIndex = existingIndex;
            }
            continue;
        }
        node.scenePreviewKeys.add(key);
        const image = new Image();
        image.scenePreviewKey = key;
        image.onload = () => {
            if (node.size) {
                node.size[1] = Math.max(220, node.size[1] || 0);
            }
            node.setDirtyCanvas?.(true, true);
            app.graph?.setDirtyCanvas?.(true, true);
            app.canvas?.setDirty?.(true, true);
        };
        image.src = previewUrl(imageRef);
        node.scenePreviewImages.set(key, image);
        node.imgs.push(image);
        node.imageIndex = node.imgs.length - 1;
    }

    trimSceneSavePreviews(node);
    if (node.size) {
        node.size[1] = Math.max(220, node.size[1] || 0);
    }
    node.setDirtyCanvas?.(true, true);
    app.graph?.setDirtyCanvas?.(true, true);
    app.canvas?.setDirty?.(true, true);
}

function sceneImageMatchesRef(image, imageRef) {
    const source = String(image?.src || "");
    if (!source || !imageRef?.filename) {
        return false;
    }
    try {
        const url = new URL(source, globalThis.location?.href || "http://localhost/");
        return url.searchParams.get("filename") === String(imageRef.filename)
            && url.searchParams.get("subfolder") === String(imageRef.subfolder || "")
            && url.searchParams.get("type") === String(imageRef.type || "output");
    } catch {
        return source.includes(encodeURIComponent(String(imageRef.filename)));
    }
}

function removeForeignSceneEventImages(detail) {
    const rawId = sceneEventRootNodeId(detail);
    const node = rawId
        ? app.graph?.getNodeById?.(Number(rawId)) || app.graph?.getNodeById?.(rawId) || null
        : null;
    const images = detail?.output?.images || [];
    if (!node || !NODE_NAMES.has(node.type) || !Array.isArray(node.imgs) || !images.length) {
        return;
    }
    const kept = node.imgs.filter((image) => !images.some((imageRef) => sceneImageMatchesRef(image, imageRef)));
    if (kept.length === node.imgs.length) {
        return;
    }
    node.imgs = kept;
    node.imageIndex = Math.max(0, kept.length - 1);
    node.setDirtyCanvas?.(true, true);
    app.graph?.setDirtyCanvas?.(true, true);
    app.canvas?.setDirty?.(true, true);
}

function trimSceneSavePreviews(node) {
    if (!Array.isArray(node?.imgs) || node.imgs.length <= SCENE_SAVE_PREVIEW_LIMIT) {
        return;
    }
    const removeCount = Math.max(0, node.imgs.length - SCENE_SAVE_PREVIEW_LIMIT);
    const removed = node.imgs.splice(0, removeCount);
    for (const image of removed) {
        const key = image?.scenePreviewKey;
        if (key) {
            node.scenePreviewKeys?.delete(key);
            node.scenePreviewImages?.delete(key);
        }
    }
    node.imageIndex = Math.max(0, node.imgs.length - 1);
}

function clearSceneSavePreviews(workflow = null) {
    const activeWorkflow = typeof sceneActiveWorkflow === "function" ? sceneActiveWorkflow() : null;
    if (workflow && activeWorkflow && typeof sceneWorkflowsMatch === "function"
        && !sceneWorkflowsMatch(workflow, activeWorkflow)) {
        return;
    }
    for (const node of app.graph?._nodes || []) {
        if (!SCENE_SAVE_IMAGE_NODE_NAMES.has(node?.type)) {
            continue;
        }
        node.scenePreviewKeys = new Set();
        node.scenePreviewImages = new Map();
        node.imgs = [];
        node.imageIndex = 0;
        node.setDirtyCanvas?.(true, true);
    }
}

function sceneProgressNodeIds(detail) {
    const ids = new Set();
    for (const [nodeId, state] of Object.entries(detail?.nodes || {})) {
        const rawId = String(state?.display_node_id || state?.node_id || nodeId).split(":")[0];
        if (rawId) {
            ids.add(rawId);
        }
    }
    return ids;
}

function clearForeignSceneProgressState(detail = null) {
    const promptId = scenePromptIdFromValue(detail) || sceneExecutingPromptId;
    const submission = scenePromptSubmissionsById.get(promptId);
    const activeWorkflow = sceneActiveWorkflow();
    if (!submission?.workflow || !activeWorkflow || sceneWorkflowsMatch(submission.workflow, activeWorkflow)) {
        return;
    }
    const ids = detail ? sceneProgressNodeIds(detail) : sceneProgressNodeIdsByPromptId.get(promptId) || new Set();
    const nodes = ids.size
        ? [...ids].map((nodeId) => app.graph?.getNodeById?.(Number(nodeId)) || app.graph?.getNodeById?.(nodeId) || null)
        : app.graph?._nodes || [];
    for (const node of nodes) {
        if (node) {
            node.progress = undefined;
            node.execute_triggered = 0;
            node.setDirtyCanvas?.(true, true);
        }
    }
    app.graph?.setDirtyCanvas?.(true, true);
    app.canvas?.setDirty?.(true, true);
}

function receiveSceneProgressState(detail) {
    const promptId = scenePromptIdFromValue(detail);
    if (promptId) {
        sceneExecutingPromptId = promptId;
        sceneProgressNodeIdsByPromptId.set(promptId, sceneProgressNodeIds(detail));
    }
    clearForeignSceneProgressState(detail);
}

function forgetScenePromptSubmission(detail) {
    const promptId = scenePromptIdFromValue(detail);
    if (!promptId) {
        return;
    }
    if (sceneExecutingPromptId === promptId) {
        sceneExecutingPromptId = "";
    }
    sceneProgressNodeIdsByPromptId.delete(promptId);
    setTimeout(() => scenePromptSubmissionsById.delete(promptId), 0);
}

function receiveScenePromptTerminal(type, detail) {
    rememberSceneBatchTerminalEvent(type, detail);
    if (type === "success") continueSceneBatchRun(detail);
    else failSceneBatchRun(detail);
    releasePendingSceneBatchPlan(detail);
    releaseCompletedSceneRun(detail);
    forgetScenePromptSubmission(detail);
}

function acknowledgeSceneDesktopNotification(requestId, success, error = "") {
    return api.fetchApi("/scene_prompt/callbacks/desktop/ack", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ request_id: requestId, success, error }),
    }).catch((ackError) => {
        console.warn("[Scene Prompt] デスクトップ通知の応答を送信できませんでした", ackError);
    });
}

function settleSceneDesktopNotification(requestId, success, error = "") {
    const pending = sceneDesktopNotificationRequests.get(requestId);
    if (!pending) {
        return;
    }
    sceneDesktopNotificationRequests.delete(requestId);
    clearTimeout(pending.timer);
    pending.notification.onshow = null;
    pending.notification.onerror = null;
    void acknowledgeSceneDesktopNotification(requestId, success, error);
}

function receiveSceneDesktopNotification(detail) {
    const requestId = String(detail?.request_id || "");
    if (!requestId || sceneDesktopNotificationRequests.has(requestId)) {
        return;
    }
    const status = sceneDesktopNotificationStatus();
    if (status.state === "unsupported") {
        void acknowledgeSceneDesktopNotification(requestId, false, "unavailable");
        return;
    }
    if (status.state !== "granted") {
        void acknowledgeSceneDesktopNotification(requestId, false, "permission_denied");
        return;
    }
    const timeoutSeconds = Number(detail?.timeout_seconds);
    const timeoutMs = Number.isFinite(timeoutSeconds) && timeoutSeconds > 0
        ? Math.max(1, timeoutSeconds * 1000)
        : 10_000;
    let notification;
    try {
        notification = new Notification(String(detail?.title || ""), { body: String(detail?.text || "") });
    } catch (error) {
        void acknowledgeSceneDesktopNotification(requestId, false, "display_failed");
        return;
    }
    const pending = {
        notification,
        timer: setTimeout(() => settleSceneDesktopNotification(requestId, false, "timeout"), timeoutMs),
    };
    sceneDesktopNotificationRequests.set(requestId, pending);
    notification.onshow = () => settleSceneDesktopNotification(requestId, true);
    notification.onerror = () => settleSceneDesktopNotification(requestId, false, "display_failed");
}

app.registerExtension({
    name: "ScenePrompt.UI",

    afterConfigureGraph() {
        const sources = new Set([...sceneWorkflowLoadSources]
            .filter((node) => app.graph?.getNodeById?.(node.id) === node));
        sceneWorkflowLoadSources.clear();
        for (const node of sceneGraphNodes()) {
            if (!isScenePromptQueueNode(node)) continue;
            const before = SCENE_QUEUE_CONTROL_NAMES.map((name) => findWidget(node, name)?.value);
            syncSceneQueueControls(node, true);
            node.sceneQueueControlsInitialized = true;
            if (SCENE_QUEUE_CONTROL_NAMES.some((name, index) => findWidget(node, name)?.value !== before[index])) {
                clearSceneComputedCaches(node);
                sources.add(node);
            }
        }
        const targets = new Set(sources);
        const seen = new Set();
        for (const source of sources) collectDownstreamSceneNodes(source, targets, seen);
        for (const target of targets) {
            clearSceneComputedCaches(target);
            scheduleSceneNodeRefresh(target, { fitHeight: false }, 40, true);
        }
    },

    settings: [
        ...GPU_HANDOFF_SETTINGS,
        {
            id: "ScenePrompt.UndoHistoryLimit",
            category: ["Scene Prompt Tools", "Undo", "Undo履歴数"],
            name: "Scene Prompt Tools: Undo履歴数",
            type: "number",
            defaultValue: SCENE_UNDO_HISTORY_LIMIT_DEFAULT,
            tooltip: "全ワークフロー共通です。増やすほど Ctrl+Z で戻せる回数は増えますが、ブラウザのメモリ使用量も増えます。",
            attrs: {
                min: SCENE_UNDO_HISTORY_LIMIT_MIN,
                max: SCENE_UNDO_HISTORY_LIMIT_MAX,
                step: 50,
            },
            onChange: (value) => setSceneUndoHistoryLimit(value),
        },
    ],

    setup() {
        if (window.__ScenePromptUISetupInstalled) {
            return;
        }
        window.__ScenePromptUISetupInstalled = true;
        installScenePresetSwitchBindings();
        scheduleScenePromptQueueSyncInstall();
        installSceneCompressedPngWorkflowLoader();
        installSceneWorkflowLoadGuard();
        window.addEventListener("pagehide", releaseSceneRunsOnPageHide);
        window.addEventListener("pagehide", sceneGPUController.releaseOnPageHide);
        api.addEventListener("scene_prompt_desktop_notification", ({ detail }) => receiveSceneDesktopNotification(detail));
        api.addEventListener("execution_start", ({ detail }) => {
            const promptId = scenePromptIdFromValue(detail);
            if (promptId) {
                sceneExecutingPromptId = promptId;
            }
            const submission = sceneEventSubmission(detail);
            if (!submission?.runId && !sceneBatchRun) {
                clearSceneSavePreviews(submission?.workflow || sceneActiveWorkflow());
            }
            clearForeignSceneProgressState(detail);
        });
        api.addEventListener("progress_state", ({ detail }) => receiveSceneProgressState(detail));
        api.addEventListener("executed", ({ detail }) => appendSceneSavePreview(detail));
        api.addEventListener("execution_success", ({ detail }) => receiveScenePromptTerminal("success", detail));
        api.addEventListener("execution_error", ({ detail }) => receiveScenePromptTerminal("error", detail));
        api.addEventListener("execution_interrupted", ({ detail }) => receiveScenePromptTerminal("interrupted", detail));
        api.addEventListener("scene_prompt_queue_removed", ({ detail }) => receiveScenePromptTerminal("interrupted", detail));
    },

    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (!NODE_NAMES.has(nodeData.name) && !["ComfySwitchNode", "PrimitiveBoolean", "PrimitiveInt", "PrimitiveFloat", "PrimitiveString", "PrimitiveStringMultiline"].includes(nodeData.name)) {
            return;
        }
        const wrapMarker = `__ScenePromptWrapped_${nodeData.name}`;
        if (nodeType.prototype[wrapMarker]) {
            return;
        }
        nodeType.prototype[wrapMarker] = true;

        const onNodeCreated = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function () {
            const result = onNodeCreated?.apply(this, arguments);
            attachSceneNode(this, nodeData.name);
            return result;
        };

        if (["ScenePresetInput", "ScenePresetReference", "ScenePromptMakeSwitch"].includes(nodeData.name)) {
            const configure = nodeType.prototype.configure, serialize = nodeType.prototype.serialize;
            const names = nodeData.name === "ScenePresetInput" ? ["switch_names_json", "switch_ids_json"]
                : nodeData.name === "ScenePromptMakeSwitch" ? ["switch_names_json", "switch_values_json", "switch_ids_json"]
                : ["preset_id", "run_handle", "llm_presets_json", "switch_settings_json", "filename_enabled"];
            nodeType.prototype.configure = function (config, ...args) {
                if (nodeData.name === "ScenePresetInput") {
                    const outputs = Array.from({ length: 12 }, (_, slot) => ({ ...config?.outputs?.[slot],
                        name: slot === 0 ? "scene_prompt" : slot === 11 ? "switches" : `switch_${slot}`,
                        type: slot === 0 ? "SCENE_PROMPT" : slot === 11 ? "SCENE_SWITCHES" : "BOOLEAN",
                        links: config?.outputs?.[slot]?.links || [] }));
                    config = { ...config, outputs };
                }
                const named = { ...Object.fromEntries(names.map((name, index) => [name, config?.widgets_values?.[index]])), ...config?.widgets_values_named };
                if (nodeData.name === "ScenePresetReference") named.filename_enabled ??= false;
                const jsonName = nodeData.name === "ScenePresetReference" ? "switch_settings_json" : names.at(-1);
                if (!Object.hasOwn(config?.widgets_values_named || {}, jsonName)
                    && (typeof named[jsonName] !== "string" || !named[jsonName].trim().startsWith("["))) named[jsonName] = "[]";
                const values = (this.widgets || []).map((widget) => named[widget.name] ?? widget.value);
                const result = configure?.call(this, { ...config, widgets_values: values }, ...args);
                for (const name of names) if (named[name] !== undefined) setWidgetValue(this, name, named[name], { silent: true });
                if (nodeData.name === "ScenePresetInput") {
                    refreshScenePresetSwitchLabels(this);
                    layoutScenePresetSwitchOutputs(this);
                }
                clearSceneComputedCaches(this);
                return result;
            };
            nodeType.prototype.serialize = function (...args) {
                const result = serialize?.apply(this, args);
                if (!result) return result;
                const named = Object.fromEntries(names.map((name) => [name, findWidget(this, name)?.value ?? (name.endsWith("_json") && name !== "llm_presets_json" ? "[]" : "")]));
                return { ...result, widgets_values: names.map((name) => named[name]), widgets_values_named: named };
            };
        }

        if (nodeData.name === "ScenePrompter") {
            const configure = nodeType.prototype.configure;
            const serialize = nodeType.prototype.serialize;
            nodeType.prototype.configure = function (...args) {
                const stored = scenePromptStoredWidgetValues(args[0]);
                args[0] = scenePromptConfigureValues(args[0], this);
                const result = configure?.apply(this, args);
                if (stored) {
                    for (const [index, name] of SCENE_PROMPT_SERIALIZED_WIDGET_NAMES.entries()) {
                        setWidgetValue(this, name, stored[index], { silent: true });
                    }
                }
                return result;
            };
            nodeType.prototype.serialize = function (...args) {
                const serialized = serialize?.apply(this, args);
                return serialized ? { ...serialized, widgets_values: scenePromptSerializedWidgetValues(this) } : serialized;
            };
        }

        if (nodeData.name === "ScenePromptLLM") {
            const names = ["model_mode", "description", "positive", "negative", "generation_state_json"];
            const configure = nodeType.prototype.configure;
            const serialize = nodeType.prototype.serialize;
            nodeType.prototype.configure = function (...args) {
                const config = args[0];
                const named = { ...Object.fromEntries(names.slice(0, config?.widgets_values?.length || 0).map((name, index) => [name, config.widgets_values[index]])), ...config?.widgets_values_named };
                const result = configure?.apply(this, args);
                for (const name of names) if (Object.hasOwn(named, name)) setWidgetValue(this, name, named[name], { silent: true });
                return result;
            };
            nodeType.prototype.serialize = function (...args) {
                const result = serialize?.apply(this, args);
                if (!result) return result;
                const named = Object.fromEntries(names.map((name) => [name, findWidget(this, name)?.value ?? (name === "generation_state_json" ? "{}" : "")]));
                return { ...result, widgets_values: names.map((name) => named[name]), widgets_values_named: named };
            };
        }

        if (nodeData.name === "ScenePromptCounter") {
            const configure = nodeType.prototype.configure;
            const serialize = nodeType.prototype.serialize;
            nodeType.prototype.configure = function (...args) {
                const named = sceneCounterConfiguredValues(args[0]);
                this.sceneCounterSourceValues = Object.fromEntries(["source_node_id", "source_node_name"]
                    .filter((name) => Object.hasOwn(named, name)).map((name) => [name, named[name]]));
                args[0] = sceneCounterConfigureValues(this, args[0], named);
                const result = configure?.apply(this, args);
                for (const name of Object.keys(named)) setWidgetValue(this, name, named[name], { silent: true });
                clearSceneComputedCaches(this);
                return result;
            };
            nodeType.prototype.serialize = function (...args) {
                const result = serialize?.apply(this, args);
                if (!result) return result;
                const named = Object.fromEntries((this.widgets || []).filter((widget) => widget.serialize !== false)
                    .map((widget) => [widget.name, widget.value]));
                return { ...result, widgets_values_named: { ...result.widgets_values_named, ...this.sceneCounterSourceValues, ...named,
                    enable_downstream_count: scenePromptCounterDownstreamEnabled(this) } };
            };
        }

        if (nodeData.name === "ScenePrompterExpand") {
            const configure = nodeType.prototype.configure;
            nodeType.prototype.configure = function (...args) {
                args[0] = sceneExpandConfigureValues(args[0]);
                return configure?.apply(this, args);
            };
        }

        if (SCENE_PROMPT_RANDOM_ROUTE_NODE_NAMES.has(nodeData.name)) {
            const configure = nodeType.prototype.configure;
            nodeType.prototype.configure = function (...args) {
                const config = args[0];
                const names = ["weights_json", "preserve_join"];
                const named = { ...Object.fromEntries(names.slice(0, config?.widgets_values?.length || 0)
                    .map((name, index) => [name, config.widgets_values[index]])), ...config?.widgets_values_named };
                const result = configure?.apply(this, args);
                for (const name of names) if (Object.hasOwn(named, name)) setWidgetValue(this, name, named[name], { silent: true });
                if (!Object.hasOwn(named, "preserve_join")) setWidgetValue(this, "preserve_join", false, { silent: true });
                clearSceneComputedCaches(this);
                return result;
            };
        }

        if (SCENE_PROMPT_TO_TEXT_NODE_NAMES.has(nodeData.name)) {
            const configure = nodeType.prototype.configure;
            nodeType.prototype.configure = function (...args) {
                const config = args[0];
                if (Array.isArray(config?.widgets_values) && config.widgets_values.length > 4) {
                    args[0] = { ...config, widgets_values: config.widgets_values.slice(0, 4) };
                }
                const result = configure?.apply(this, args);
                removeLegacyToTextModelInput(this);
                return result;
            };
        }

        if (nodeData.name === "SceneApplyLora") {
            const configure = nodeType.prototype.configure;
            const serialize = nodeType.prototype.serialize;
            nodeType.prototype.configure = function (...args) {
                const named = sceneLoraConfiguredValues(args[0]);
                args[0] = sceneLoraConfigureValues(this, args[0], named);
                const result = configure?.apply(this, args);
                for (const name of SCENE_LORA_STORED_WIDGET_NAMES) {
                    if (Object.hasOwn(named, name)) setWidgetValue(this, name, named[name], { silent: true });
                }
                syncSceneLoraSelectLabel(this);
                return result;
            };
            nodeType.prototype.serialize = function (...args) {
                const serialized = serialize?.apply(this, args);
                if (!serialized) return serialized;
                const values = sceneLoraStoredValues(this);
                return { ...serialized, widgets_values: values,
                    widgets_values_named: Object.fromEntries(SCENE_LORA_STORED_WIDGET_NAMES.map((name, index) => [name, values[index]])) };
            };
        }

        const onConfigure = nodeType.prototype.onConfigure;
        nodeType.prototype.onConfigure = function () {
            const result = onConfigure?.apply(this, arguments);
            scheduleAttachSceneNode(this, nodeData.name);
            return result;
        };
    },

    loadedGraphNode(node) {
        if (isPromptMatrixNode(node) || isScenePromptSourceNode(node)) {
            scheduleLoadedSceneNodeRefresh(node);
        }
    },
});
