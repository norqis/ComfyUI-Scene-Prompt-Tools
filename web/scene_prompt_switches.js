// Local sockets carry Boolean values; explicit IDs carry inherited values across Presets.
const switchCount = 10;
const className = (node) => node?.comfyClass || node?.class_type || node?.type || "";
const field = (node, name) => (node?.widgets || []).find((widget) => widget.name === name)?.value;
const parseArray = (raw) => {
    const value = typeof raw === "string" ? JSON.parse(raw || "[]") : raw ?? [];
    if (!Array.isArray(value)) throw new Error("スイッチ設定は配列で指定してください。");
    return value;
};

export function sceneSwitchValues(raw) {
    if (raw == null) return Array(switchCount).fill(false);
    if (!Array.isArray(raw) || raw.length !== switchCount || raw.some((value) => typeof value !== "boolean"))
        throw new Error("スイッチの入力値は10個のBooleanで指定してください。");
    return raw;
}

export function sceneSwitchBundle(raw) {
    if (raw != null && !Array.isArray(raw) && (typeof raw !== "object" || !Object.hasOwn(raw, "values")))
        throw new Error("スイッチの入力値は10個のBooleanで指定してください。");
    const values = sceneSwitchValues(raw && !Array.isArray(raw) ? raw.values : raw).slice();
    const source = raw && !Array.isArray(raw) ? raw.by_id ?? {} : {};
    if (!source || typeof source !== "object" || Array.isArray(source)
        || Object.entries(source).some(([id, value]) => typeof value !== "boolean"))
        throw new Error("スイッチIDの値はBooleanで指定してください。");
    const by_id = Object.create(null);
    for (const [id, value] of Object.entries(source)) if (id.trim()) by_id[id.trim()] = value;
    return { values, by_id };
}

export function sceneSwitchIds(raw, validate = true) {
    const ids = parseArray(raw);
    if (ids.length > switchCount || ids.some(id => typeof id !== "string")) throw new Error("スイッチIDは10個までの文字列で指定してください。");
    const result = Array.from({ length: switchCount }, (_, index) => ids[index]?.trim() || "");
    const named = result.filter(Boolean);
    if (validate && new Set(named).size !== named.length) throw new Error("スイッチIDが重複しています。");
    return result;
}

export function scenePresetSwitchIds(preset, validate = true) {
    const nodes = preset?.api_graph?.output || preset?.output || {};
    const input = preset?.scenePresetSwitchInput || Object.values(nodes).find(node => node?.class_type === "ScenePresetInput");
    return sceneSwitchIds(input?.inputs?.switch_ids_json, validate);
}

export function sceneMakeSwitchBundle(values, ids) {
    const bundle = sceneSwitchBundle(sceneMakeSwitchValues(values));
    sceneSwitchIds(ids).forEach((id, index) => { if (id) bundle.by_id[id] = bundle.values[index]; });
    return bundle;
}

export function sceneSwitchNames(raw) {
    const names = parseArray(raw);
    if (names.length > switchCount || names.some((name) => typeof name !== "string"))
        throw new Error("スイッチ名は10個までの文字列で指定してください。");
    return Array.from({ length: switchCount }, (_, index) => names[index]?.trim() || `スイッチ${index + 1}`);
}

export function sceneMakeSwitchValues(raw) {
    const values = parseArray(raw);
    return sceneSwitchValues(values.length ? values : undefined);
}

export function sceneSwitchSettings(raw) {
    const settings = parseArray(raw);
    if (!settings.length) return Array(switchCount).fill(null);
    if (settings.length !== switchCount || settings.some((value) => value !== null && typeof value !== "boolean"
        && !(Number.isInteger(value) && value >= 1 && value <= switchCount)))
        throw new Error("スイッチ設定はID引継ぎまたはON/OFFで指定してください。");
    return settings.map(value => typeof value === "boolean" ? value : null);
}

export function resolveSceneSwitchSettings(incoming, raw, targetIds) {
    const bundle = sceneSwitchBundle(incoming), ids = sceneSwitchIds(targetIds);
    bundle.values = sceneSwitchSettings(raw).map((setting, index) => {
        const id = ids[index];
        if (typeof setting === "boolean") { if (id) bundle.by_id[id] = setting; return setting; }
        return !!id && Object.hasOwn(bundle.by_id, id) ? bundle.by_id[id] : false;
    });
    return bundle;
}

export function isSceneSwitch(node) {
    return className(node) === "ComfySwitchNode";
}

export function isScenePromptGateNode(node) {
    return className(node) === "ScenePromptGate";
}

export function sceneLiveSwitchSource(node, inputName) {
    const graph = node?.graph;
    const input = (node?.inputs || []).find((entry) => entry.name === inputName);
    let link = graph?.links?.[input?.link];
    const seen = new Set();
    while (link) {
        const source = graph.getNodeById(link.origin_id);
        if (!source || seen.has(source) || Number(source.mode) === 2) return null;
        seen.add(source);
        const slot = Number(link.origin_slot) || 0;
        if (className(source) === "Reroute" || Number(source.mode) === 4) {
            const type = source.outputs?.[slot]?.type;
            const upstream = (source.inputs || []).find((entry) => entry.link != null
                && (className(source) === "Reroute" || entry.type === type));
            link = graph.links?.[upstream?.link];
        } else return { source, slot };
    }
    return null;
}

export function sceneLiveSwitchValue(node, inputName, kind) {
    const input = (node?.inputs || []).find((entry) => entry.name === inputName);
    if (input?.link == null) return undefined;
    const resolved = sceneLiveSwitchSource(node, inputName);
    if (!resolved) return null;
    const { source, slot } = resolved, type = className(source);
    if (type === "ScenePromptMakeSwitch" && kind === "bundle" && slot === 0)
        return sceneMakeSwitchBundle(field(source, "switch_values_json"), field(source, "switch_ids_json"));
    if (["ScenePresetInput", "Scene Preset Input"].includes(type)) {
        sceneSwitchIds(field(source, "switch_ids_json"));
        const binding = field(source, "switch_values");
        const values = sceneSwitchBundle(binding ?? source.properties?.scene_switch_values);
        if (kind === "bundle" && slot === 11) return values;
        if (kind === "boolean" && slot >= 1 && slot <= switchCount) return values.values[slot - 1];
        return null;
    }
    const supported = kind === "boolean" ? ["PrimitiveBoolean", "PrimitiveNode"]
        : kind === "string" ? ["PrimitiveString", "PrimitiveStringMultiline", "PrimitiveNode"]
            : ["PrimitiveInt", "PrimitiveFloat", "PrimitiveNode"];
    if (slot !== 0 || !supported.includes(type) || (source.inputs || []).some((entry) => entry.name === "value" && entry.link != null)) return null;
    const value = field(source, "value");
    if (kind === "boolean") return typeof value === "boolean" ? value : null;
    if (kind === "string") return typeof value === "string" ? value : null;
    return kind === "number" && typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function sceneLiveSwitchSelection(node) {
    const linked = sceneLiveSwitchValue(node, "switch", "boolean");
    const value = linked === undefined ? field(node, "switch") : linked;
    if (typeof value !== "boolean") throw new Error("スイッチの接続されたBooleanを確定できません。PrimitiveBooleanまたはPresetのスイッチを接続してください。");
    return value ? "on_true" : "on_false";
}

export function scenePromptGateEnabled(node) {
    const linked = sceneLiveSwitchValue(node, "enabled", "boolean");
    const value = linked === undefined ? field(node, "enabled") ?? true : linked;
    return typeof value === "boolean" ? value : null;
}

export function sceneLiveReferenceSwitchValues(node, preset = node?.scenePresetGraph) {
    const incoming = sceneLiveSwitchValue(node, "switches", "bundle");
    if (incoming === null) throw new Error("接続されたスイッチ入力を確定できません。Preset InputまたはMake Switchのスイッチ一式を接続してください。");
    return resolveSceneSwitchSettings(incoming, field(node, "switch_settings_json"), scenePresetSwitchIds(preset));
}

export function createScenePresetSwitchContext(nodes, incoming) {
    const values = sceneSwitchBundle(incoming), memo = new Map(), visiting = new Set();
    const linked = (raw) => Array.isArray(raw) && raw.length === 2 && typeof raw[1] === "number";
    function value(raw, kind) {
        if (!linked(raw)) return raw;
        const [id, slot] = raw, key = `${id}:${slot}:${kind}`;
        if (memo.has(key)) return memo.get(key);
        if (visiting.has(key)) throw new Error("スイッチ入力が循環しています。");
        visiting.add(key);
        const node = nodes[String(id)];
        let result;
        if (node?.class_type === "ScenePromptMakeSwitch" && kind === "bundle" && slot === 0) {
            result = sceneMakeSwitchBundle(node.inputs?.switch_values_json, node.inputs?.switch_ids_json);
        } else if (node?.class_type === "ScenePresetInput") {
            sceneSwitchIds(node.inputs?.switch_ids_json);
            const binding = node.inputs?.switch_values;
            const bound = incoming === undefined && binding != null ? sceneSwitchBundle(binding) : values;
            if (kind === "bundle" && slot === 11) result = bound;
            else if (kind === "boolean" && slot >= 1 && slot <= switchCount) result = bound.values[slot - 1];
        } else if (slot === 0 && (kind === "boolean" ? ["PrimitiveBoolean", "PrimitiveNode"]
            : kind === "string" ? ["PrimitiveString", "PrimitiveStringMultiline", "PrimitiveNode"]
                : ["PrimitiveInt", "PrimitiveFloat", "PrimitiveNode"]).includes(node?.class_type)) {
            result = node.inputs?.value;
        }
        visiting.delete(key);
        if (result === undefined || linked(result)) throw new Error("接続されたスイッチ・Primitiveの値を確定できません。");
        memo.set(key, result);
        return result;
    }
    function scalar(node, name, kind, fallback) {
        const result = value(node.inputs?.[name] ?? fallback, kind);
        if (kind === "number" ? typeof result !== "number" || !Number.isFinite(result) : typeof result !== kind)
            throw new Error(`接続された${name}の値を確定できません。`);
        return result;
    }
    return {
        selection: (node) => scalar(node, "switch", "boolean", false) ? "on_true" : "on_false",
        scalar,
        childValues(node, preset) {
            const raw = node.inputs?.switches;
            const bundle = raw == null ? undefined : value(raw, "bundle");
            return node.class_type === "ScenePresetReference"
                ? resolveSceneSwitchSettings(bundle, node.inputs?.switch_settings_json, scenePresetSwitchIds(preset)) : sceneSwitchBundle(bundle);
        },
    };
}
