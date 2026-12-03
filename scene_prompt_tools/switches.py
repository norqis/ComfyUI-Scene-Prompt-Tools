"""Fixed Preset switch values and safe, side-effect-free control resolution."""

import json


SCENE_SWITCHES_TYPE = "SCENE_SWITCHES"
SWITCH_COUNT = 10
FALSE_SWITCHES = (False,) * SWITCH_COUNT
IDENTITY_SETTINGS = (None,) * SWITCH_COUNT


def switch_values(value=None):
    if value is None:
        return FALSE_SWITCHES
    if not isinstance(value, (list, tuple)) or len(value) != SWITCH_COUNT or any(type(item) is not bool for item in value):
        raise ValueError("switches は10個のBoolean値が必要です。")
    return tuple(value)


def switch_binding(value=None):
    if isinstance(value, dict) and "values" not in value:
        raise ValueError("switches は10個のBoolean値が必要です。")
    values = switch_values(value.get("values") if isinstance(value, dict) else value)
    named = value.get("by_id", {}) if isinstance(value, dict) else {}
    if not isinstance(named, dict) or any(not isinstance(key, str) or type(item) is not bool for key, item in named.items()):
        raise ValueError("スイッチIDの値はBooleanが必要です。")
    return {"values": list(values), "by_id": {key.strip(): item for key, item in named.items() if key.strip()}}


def switch_key(value):
    bundle = switch_binding(value)
    return tuple(bundle["values"]), tuple(sorted(bundle["by_id"].items()))


def switch_ids(raw="[]"):
    ids = list(raw) if isinstance(raw, (list, tuple)) else _array(raw, "switch_ids_json")
    if len(ids) > SWITCH_COUNT or any(not isinstance(item, str) for item in ids):
        raise ValueError("スイッチIDは10個以内の文字列が必要です。")
    ids = [item.strip() for item in ids] + [""] * (SWITCH_COUNT - len(ids))
    named = [item for item in ids if item]
    if len(named) != len(set(named)):
        raise ValueError("スイッチIDが重複しています。")
    return tuple(ids)


def preset_switch_ids(nodes):
    entry = next((node for node in nodes.values() if node.get("class_type") == "ScenePresetInput"), {})
    return switch_ids(entry.get("inputs", {}).get("switch_ids_json", "[]"))


def _array(raw, field):
    try:
        value = json.loads(raw)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"{field} のJSONが不正です。") from exc
    if not isinstance(value, list):
        raise ValueError(f"{field} は配列が必要です。")
    return value


def switch_names(raw="[]"):
    names = _array(raw, "switch_names_json")
    if len(names) > SWITCH_COUNT or any(not isinstance(name, str) for name in names):
        raise ValueError("スイッチ名は10個以内の文字列が必要です。")
    return tuple((names[index].strip() if index < len(names) else "") or f"スイッチ{index + 1}" for index in range(SWITCH_COUNT))


def make_switch_values(raw="[]", ids_json="[]"):
    values = _array(raw, "switch_values_json")
    values = switch_values(values if values else None)
    ids = switch_ids(ids_json)
    return {"values": list(values), "by_id": {name: values[index] for index, name in enumerate(ids) if name}}


class ScenePromptMakeSwitch:
    DESCRIPTION = "10個のスイッチのON/OFFと名前を設定し、スイッチ一式としてScene Preset Referenceへ渡します。"
    CATEGORY = "Scene/control"
    RETURN_TYPES = (SCENE_SWITCHES_TYPE,)
    RETURN_NAMES = ("switches",)
    FUNCTION = "build"

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {}, "optional": {
            "switch_names_json": ("STRING", {"default": "[]", "hidden": True}),
            "switch_values_json": ("STRING", {"default": "[]", "hidden": True}),
            "switch_ids_json": ("STRING", {"default": "[]", "hidden": True}),
        }}

    def build(self, switch_names_json="[]", switch_values_json="[]", switch_ids_json="[]"):
        switch_names(switch_names_json)
        return (make_switch_values(switch_values_json, switch_ids_json),)


def switch_settings(raw="[]"):
    settings = _array(raw, "switch_settings_json")
    if not settings:
        return IDENTITY_SETTINGS
    if len(settings) != SWITCH_COUNT or any(item is not None and type(item) is not bool and (type(item) is not int or not 1 <= item <= SWITCH_COUNT) for item in settings):
        raise ValueError("スイッチ設定は10個のID引継ぎまたはON/OFFが必要です。")
    return tuple(item if type(item) is bool else None for item in settings)


def resolve_switches(incoming=None, settings_json="[]", target_ids="[]"):
    bundle = switch_binding(incoming)
    ids = switch_ids(target_ids)
    named = bundle["by_id"].copy()
    values = []
    for name, setting in zip(ids, switch_settings(settings_json)):
        if type(setting) is bool:
            values.append(setting)
            if name:
                named[name] = setting
        else:
            values.append(named.get(name, False) if name else False)
    return {"values": values, "by_id": named}


def safe_control(nodes, raw, bindings=None):
    """Read known Boolean/bundle sources, never execute arbitrary providers."""
    bindings = bindings or {}
    seen = set()
    while isinstance(raw, (list, tuple)) and len(raw) == 2 and isinstance(raw[0], str) and type(raw[1]) is int:
        node_id, slot = raw
        if (node_id, slot) in seen:
            raise ValueError(f"スイッチ入力が循環しています: #{node_id}")
        seen.add((node_id, slot))
        node = nodes.get(node_id, {})
        inputs = node.get("inputs", {})
        kind = node.get("class_type")
        if kind == "ScenePromptMakeSwitch" and slot == 0:
            return make_switch_values(inputs.get("switch_values_json", "[]"), inputs.get("switch_ids_json", "[]"))
        if kind == "ScenePresetInput" and 1 <= slot <= 11:
            vector = switch_binding(bindings.get(node_id, inputs.get("switch_values")))
            return vector if slot == 11 else vector["values"][slot - 1]
        if kind == "PrimitiveBoolean" and slot == 0:
            raw = inputs.get("value")
            if isinstance(raw, str) and raw.lower() in {"true", "false"}:
                raw = raw.lower() == "true"
            break
        raise ValueError(f"スイッチ入力 #{node_id}:{slot} の値を安全に取得できません。")
    if type(raw) is bool:
        return raw
    if isinstance(raw, (list, tuple, dict)):
        return switch_binding(raw)
    raise ValueError("スイッチ入力にはBoolean値が必要です。")


def selected_switch_input(nodes, node, bindings=None):
    inputs = node.get("inputs", {})
    control = safe_control(nodes, inputs.get("switch"), bindings)
    if type(control) is not bool:
        raise ValueError("Switch の switch にはBoolean値が必要です。")
    return "on_true" if control else "on_false"
