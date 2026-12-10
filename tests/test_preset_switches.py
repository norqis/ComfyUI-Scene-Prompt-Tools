import copy
import importlib
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from test_scene_presets import load_presets_module, basic_nodes
from test_preset_metadata import workflow_node, outer_workflow


TEST_IDS = [f"id{index}" for index in range(1, 11)]


def bundle(values, ids=TEST_IDS):
    return {"values": list(values), "by_id": {name: values[index] for index, name in enumerate(ids) if name}}


def node(kind, **inputs):
    return {"class_type": kind, "inputs": inputs}


def switched_nodes(control=None):
    nodes = basic_nodes("false branch")
    nodes["1"]["inputs"]["switch_names_json"] = '["選択"]'
    nodes["1"]["inputs"]["switch_ids_json"] = json.dumps(TEST_IDS)
    nodes["4"] = copy.deepcopy(nodes["2"])
    nodes["4"]["inputs"]["positive_base"] = "true branch"
    nodes["5"] = node("ScenePromptCounter", scene_prompt=["2", 0], count=3)
    nodes["6"] = node("ScenePromptCounter", scene_prompt=["4", 0], count=7)
    nodes["7"] = node("ComfySwitchNode", switch=control if control is not None else ["1", 1],
                      on_false=["5", 0], on_true=["6", 0])
    nodes["3"]["inputs"]["scene_prompt"] = ["7", 0]
    return nodes


class PresetSwitchTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.module = load_presets_module(Path(self.temp.name))
        self.switches = importlib.import_module(f"{self.module.__package__}.switches")
        self.metadata = importlib.import_module(f"{self.module.__package__}.preset_metadata")
        self.info = importlib.import_module(f"{self.module.__package__}.resource_info")

    def tearDown(self):
        self.temp.cleanup()

    def preset(self, preset_id, nodes):
        workflow_nodes = []
        links = []
        for node_id, value in nodes.items():
            inputs = tuple(name for name, raw in value["inputs"].items() if isinstance(raw, list) and len(raw) == 2 and isinstance(raw[0], str))
            template = workflow_node(node_id, value["class_type"], [0, 0], inputs,
                                     outputs=12 if value["class_type"] == "ScenePresetInput" else 1)
            if value["class_type"] == "ScenePresetInput":
                template["widgets_values"] = [value["inputs"].get("switch_names_json", "[]"), value["inputs"].get("switch_ids_json", "[]")]
            for slot, name in enumerate(inputs):
                source, source_slot = value["inputs"][name]
                link_type = "BOOLEAN" if name in {"switch", "enabled"} else "SCENE_SWITCHES" if name == "switches" else "SCENE_PROMPT"
                links.append([len(links) + 1, int(source), source_slot, int(node_id), slot, link_type])
                if name == "enabled":
                    template["inputs"][slot]["type"] = link_type
            workflow_nodes.append(template)
        return {"schema_version": 1, "metadata": {"preset_id": preset_id, "name": preset_id, "sha256": "hash"},
                "api_graph": {"output": nodes}, "workflow": {"nodes": workflow_nodes, "links": links}}

    def evaluate(self, preset, vector=None, resolved=None, memo=None):
        return self.module._evaluate_preset_scene(preset, resolved or {}, None, switches=vector, preset_value_memo=memo)

    def test_gate_counts_only_enabled_queue_branches_and_preserves_prompt_trace(self):
        nodes = importlib.import_module(f"{self.module.__package__}.nodes")
        gate = nodes.ScenePromptGate()
        prompt = {**basic_nodes("A")["2"]["inputs"], "scene_prompt": None, "negative_base": "avoid"}
        original_plan = self.module.ScenePrompt().build(**prompt, unique_id="prompt")[0]
        enabled_plan = gate.gate(original_plan, unique_id="gate", source_node_name="Gate A")[0]
        before = nodes.item_for_normalized_plan(original_plan, 0)["row"]
        after = nodes.item_for_normalized_plan(enabled_plan, 0)["row"]
        self.assertEqual(after["prompt_trace"], before["prompt_trace"])
        self.assertIn("gate", after["source_node_ids"])
        self.assertEqual(nodes.ScenePromptToText().to_text(scene_prompt=enabled_plan, scope=nodes.TEXT_SCOPE_PREVIOUS), ("A", "avoid"))
        reversed_rows = [nodes.item_for_normalized_plan(
            nodes.ScenePromptReverse().reverse(plan, reverse_scope=nodes.REVERSE_SCOPE_PREVIOUS)[0], 0)["row"]
            for plan in (original_plan, enabled_plan)]
        for row in reversed_rows:
            self.assertEqual((row["positive_parts"], row["negative_parts"]), (["avoid"], ["A"]))
        self.assertEqual(reversed_rows[0]["prompt_trace"], reversed_rows[1]["prompt_trace"])
        disabled_plan = gate.gate(original_plan, enabled=False, unique_id="gate")[0]
        self.assertEqual(disabled_plan["stats"]["total_batches"], 0)
        self.assertEqual(disabled_plan["sources"], [])
        self.assertEqual(gate.check_lazy_status(enabled=False), [])
        self.assertEqual(gate.check_lazy_status(enabled=True), ["scene_prompt"])
        with self.assertRaisesRegex(ValueError, "scene_prompt"):
            gate.gate()

        graph = basic_nodes("A")
        graph["4"] = copy.deepcopy(graph["2"])
        graph["4"]["inputs"]["positive_base"] = "B"
        graph["5"] = node("ScenePromptGate", scene_prompt=["2", 0], enabled=True)
        graph["6"] = node("ScenePromptGate", scene_prompt=["4", 0], enabled=["10", 0])
        graph["7"] = node("ScenePrompterQueue", scene_prompt1=["5", 0], scene_prompt2=["6", 0], order_mode="alternate")
        graph["8"] = node("ScenePromptCounter", scene_prompt=["7", 0], count=3)
        graph["10"] = node("PrimitiveBoolean", value=True)
        for active_a, active_b, expected in (
            (True, True, ["A", "B"] * 3), (False, True, ["B"] * 3),
            (True, False, ["A"] * 3), (False, False, []),
        ):
            with self.subTest(a=active_a, b=active_b):
                graph["5"]["inputs"]["enabled"] = active_a
                graph["10"]["inputs"]["value"] = active_b
                visited = []
                original = self.module.ScenePrompt.build

                def record(instance, **kwargs):
                    visited.append(kwargs["positive_base"])
                    return original(instance, **kwargs)

                with mock.patch.object(self.module.ScenePrompt, "build", record):
                    plan = self.module._scene_node_value(graph, "8", {}, set())
                self.assertEqual(set(visited), set(expected))
                self.assertEqual(plan["stats"]["total_batches"], len(expected))
                self.assertEqual(plan["stats"]["total_images"], len(expected))
                self.assertEqual([nodes.ScenePromptExpand().expand(scene_prompt=plan, current_index=i)[0]
                                  for i in range(len(expected))], expected)

    def test_saved_nested_gate_resolves_switch_ids_and_keeps_gates_on_expansion(self):
        graph = basic_nodes("A")
        graph["1"]["inputs"]["switch_ids_json"] = '["a", "b"]'
        graph["4"] = copy.deepcopy(graph["2"])
        graph["4"]["inputs"]["positive_base"] = "B"
        graph["5"] = node("ScenePromptGate", scene_prompt=["2", 0], enabled=["1", 1])
        graph["6"] = node("ScenePromptGate", scene_prompt=["4", 0], enabled=["1", 2])
        graph["7"] = node("ScenePrompterQueue", scene_prompt1=["5", 0], scene_prompt2=["6", 0])
        graph["3"]["inputs"]["scene_prompt"] = ["7", 0]
        parent = {"1": node("ScenePresetInput", switch_ids_json='["b", "a"]'),
                  "2": node("ScenePresetReference", preset_id="gates", scene_prompt=["1", 0], switches=["1", 11]),
                  "3": node("ScenePresetOutput", scene_prompt=["2", 0])}
        for key, entry in (("gates", graph), ("parent", parent)):
            fixture = self.preset(key, entry)
            self.module.save_preset({"preset_id": key, "output_node_id": "3", "api_graph": fixture["api_graph"],
                                     "workflow": fixture["workflow"]})
        parent_preset, gate_preset = self.module.load_preset("parent"), self.module.load_preset("gates")
        snapshots = {"parent": parent_preset, "gates": gate_preset}
        self.assertEqual(gate_preset["api_graph"]["output"]["5"]["inputs"]["enabled"], ["1", 1])
        prompt = {"10": node("ScenePresetReference", preset_id="parent", switch_settings_json=json.dumps([False, True] + [None] * 8)),
                  "20": node("ScenePrompterExpand", scene_prompt=["10", 0]),
                  "30": node("SceneSaveImage", scene_info=["20", 2])}
        actual = self.module._scene_node_value(prompt, "10", snapshots, set())
        nodes = importlib.import_module(f"{self.module.__package__}.nodes")
        runs = importlib.import_module(f"{self.module.__package__}.runs")
        handle = runs.create_run_context("default")
        self.addCleanup(runs.release_run_context, handle, "default")
        self.addCleanup(self.module.release_scene_preset_snapshot, handle, "default")
        workflow = self.preset("fixture", prompt)["workflow"]
        prepared = self.module.snapshot_presets_for_run(handle, {"output": prompt}, "20", workflow=workflow)
        self.assertEqual((prepared["total_batches"], prepared["total_images"]), (1, 1))
        positive, _negative, scene_info, *_ = nodes.ScenePromptExpand().expand(scene_prompt=actual, unique_id="20")
        self.assertEqual(positive, "A")
        scene_info["run_handle"] = handle
        for mode, slots in ((nodes.SAVE_METADATA_WORKFLOW, {1, 2}), (nodes.SAVE_METADATA_EXECUTION_PATH, {1})):
            with self.subTest(mode=mode):
                expanded, metadata = nodes._metadata_for_save_mode(prompt, {"workflow": workflow}, "30", mode, scene_info, True)
                gates = [item for item in expanded.values() if item["class_type"] == "ScenePromptGate"]
                self.assertEqual(len(gates), len(slots))
                self.assertEqual({entry["inputs"]["enabled"][1] for entry in gates}, slots)
                self.assertEqual(sum(item["type"] == "ScenePromptGate" for item in metadata["workflow"]["nodes"]), len(slots))
                replay = self.module._scene_node_value(expanded, expanded["20"]["inputs"]["scene_prompt"][0], {}, set())
                self.assertEqual(replay["stats"]["total_batches"], 1)
                self.assertEqual(nodes.ScenePromptExpand().expand(scene_prompt=replay, current_index=0)[0], "A")

    def test_fixed_ports_strict_vectors_names_and_id_resolution(self):
        result = self.module.ScenePresetInput().build()
        self.assertEqual(len(result), 12)
        self.assertEqual(result[1:11], (False,) * 10)
        self.assertEqual(result[11], bundle([False] * 10, []))
        self.assertEqual(self.module.ScenePresetInput.RETURN_NAMES[1:11], tuple(f"switch_{n}" for n in range(1, 11)))
        vector = tuple(n % 2 == 0 for n in range(10))
        settings = [2, 1, 1, True, False, 10, 9, 8, 7, 6]
        resolved = self.switches.resolve_switches(bundle(vector), json.dumps(settings), TEST_IDS)
        self.assertEqual(resolved["values"], [vector[0], vector[1], vector[2], True, False, *vector[5:]])
        self.assertEqual(self.switches.resolve_switches(vector)["values"], [False] * 10)
        self.assertEqual(self.switches.resolve_switches()["values"], [False] * 10)
        self.assertEqual(self.switches.switch_settings(json.dumps(settings)), (None, None, None, True, False, None, None, None, None, None))
        self.assertEqual(self.switches.switch_names('["日本語","","日本語"]')[:4], ("日本語", "スイッチ2", "日本語", "スイッチ4"))
        for invalid in ([True] * 9, [1] * 10, "false", [False] * 11):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                self.switches.switch_values(invalid)
        for invalid in ([0] * 10, [11] * 10, [1.0] * 10, ["ON"] * 10, [True] * 9, {}):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                self.switches.switch_settings(json.dumps(invalid))

    def test_ids_reorder_false_unknown_transit_and_manual_values(self):
        incoming = {"values": [True] * 10, "by_id": {"衣装": False, "background": True, "__proto__": True}}
        ids = ["background", "", "", "", "", "", "", "衣装", "", ""]
        reordered = self.switches.resolve_switches(incoming, "[]", ids)
        self.assertEqual(reordered["values"], [True] + [False] * 9)
        self.assertEqual(reordered["by_id"], incoming["by_id"])
        transit = self.switches.resolve_switches(incoming, "[]", ["unknown"])
        self.assertEqual(transit["values"], [False] * 10)
        self.assertNotIn("unknown", transit["by_id"])
        self.assertEqual(self.switches.resolve_switches(transit, "[]", ["衣装", "__proto__"])["values"][:2], [False, True])
        manual = self.switches.resolve_switches(incoming, json.dumps([True, False] + [None] * 8), ["衣装", ""])
        self.assertTrue(manual["by_id"]["衣装"])
        self.assertEqual(manual["values"][:2], [True, False])
        self.assertFalse(incoming["by_id"]["衣装"], "resolution never mutates the source bundle")
        for legacy in ([True] * 10, {"values": [True] * 10}):
            self.assertEqual(self.switches.resolve_switches(legacy, json.dumps(list(range(1, 11))), TEST_IDS), bundle([False] * 10, []))
        self.assertEqual(self.switches.resolve_switches(incoming)["values"], [False] * 10, "blank destination IDs never fall back to positions")
        passthrough = self.module.ScenePresetInput().build(switch_values=incoming, switch_ids_json='["different"]')
        self.assertEqual(passthrough[1:11], (True,) * 10)
        self.assertEqual(passthrough[11], incoming, "Preset Input must not resolve its own IDs again")

    def test_id_validation_trim_case_special_keys_and_duplicate_error(self):
        self.assertEqual(self.switches.switch_ids('[" Japanese ","japanese","日本語"]')[:3], ("Japanese", "japanese", "日本語"))
        for raw in ('["x"," x "]', '[1]', '{}'):
            with self.subTest(raw=raw), self.assertRaises(ValueError):
                self.switches.switch_ids(raw)
        with self.assertRaisesRegex(ValueError, "重複"):
            self.module.ScenePresetInput().build(switch_ids_json='["x","x"]')
        with self.assertRaisesRegex(ValueError, "重複"):
            self.switches.ScenePromptMakeSwitch().build(switch_ids_json='["x","x"]')
        for invalid in ({}, {"values": [False] * 10, "by_id": {"x": 1}}):
            with self.assertRaises(ValueError):
                self.switches.switch_binding(invalid)
        result = self.switches.ScenePromptMakeSwitch().build(switch_values_json=json.dumps([False, True] + [False]*8), switch_ids_json='["__proto__","constructor"]')[0]
        self.assertEqual(result["by_id"], {"__proto__": False, "constructor": True})
        self.assertEqual(list(self.module.ScenePresetInput.INPUT_TYPES()["optional"]), ["switch_names_json", "switch_values", "switch_ids_json", "scene_variables"])
        self.assertEqual(list(self.switches.ScenePromptMakeSwitch.INPUT_TYPES()["optional"]), ["switch_names_json", "switch_values_json", "switch_ids_json"])

    def test_unknown_id_survives_snapshot_png_and_target_slot_eight(self):
        leaf_nodes = switched_nodes(["1", 8])
        leaf_nodes["1"]["inputs"]["switch_ids_json"] = json.dumps([""] * 7 + ["choice"])
        leaf = self.preset("leaf", leaf_nodes)
        middle = self.preset("middle", {"1": node("ScenePresetInput"), "2": node("ScenePresetReference", preset_id="leaf", switches=["1",11]), "3": node("ScenePresetOutput", scene_prompt=["2",0])})
        graph = {"10": node("ScenePromptMakeSwitch", switch_ids_json='["","choice"]', switch_values_json=json.dumps([False, True] + [False]*8)),
                 "20": node("ScenePresetReference", preset_id="middle", switches=["10",0]), "30": node("ScenePrompterExpand", scene_prompt=["20",0])}
        with mock.patch.object(self.module, "prepare_preset_occurrences", return_value={"20": middle, "20/2": leaf}):
            snapshot = self.module.snapshot_presets_for_run("named", {"output":graph}, "30")
        self.assertEqual(snapshot["total_images"], 7)
        frozen = self.module.snapshot_presets_for_metadata("named")["__switch_values__"]
        self.assertEqual(frozen["20"], {"values":[False]*10,"by_id":{"choice":True}})
        self.assertTrue(frozen["20/2"]["values"][7])
        expanded, workflow, aliases = self.metadata.expand_preset_references(graph, outer_workflow(graph), {"middle":middle,"leaf":leaf,"__switch_values__":frozen})
        bindings = [item["inputs"]["switch_values"] for item in expanded.values() if item["class_type"]=="ScenePresetInput"]
        self.assertTrue(all(item["by_id"]=={"choice":True} for item in bindings))
        self.assertEqual({json.dumps(item["properties"]["scene_switch_values"],sort_keys=True) for item in workflow["nodes"] if item["type"]=="ScenePresetInput"}, {json.dumps(item,sort_keys=True) for item in bindings})
        graph["10"]["inputs"]["switch_values_json"]="[]"
        self.assertEqual(self.module.expand_preset_reference("middle",run_handle="named",source_node_id="20")["stats"]["total_images"],7)
        self.module.release_scene_preset_snapshot("named")

    def test_matrix_rows_resolve_destination_ids_and_resources_use_the_same_bundle(self):
        child_nodes = switched_nodes(["1", 8])
        child_nodes["1"]["inputs"]["switch_ids_json"] = json.dumps([""] * 7 + ["choice"])
        child = self.preset("choice", child_nodes)
        rows = {"version":1,"sets":[{"row_id":"auto","name":"auto","path_label":"auto","row_kind":"preset","preset_id":"choice"},
                {"row_id":"forced","name":"forced","path_label":"forced","row_kind":"preset","preset_id":"choice","switch_settings_json":json.dumps([None]*7+[True,None,None])}]}
        nodes = {"maker":node("ScenePromptMakeSwitch", switch_ids_json='["","choice"]',switch_values_json='[]'),
                 "matrix":node("SceneMatrix",matrix_json=json.dumps(rows),switches=["maker",0])}
        with mock.patch.object(self.module,"prepare_preset_occurrences",return_value={"matrix/rows/auto":child,"matrix/rows/forced":child}):
            result=self.module.matrix_preset_plan(json.dumps(rows),None,"","matrix","",switches={"values":[False]*10,"by_id":{"choice":False}})
        self.assertEqual(result["stats"]["total_batches"],10,"automatic false and row-local ON remain independent")
        resource_child=self.preset("resources",{
            "1":node("ScenePresetInput",switch_ids_json=json.dumps([""]*7+["choice"])),
            "2":node("SceneApplyLora",scene_prompt=["1",0],lora_name="off.safetensors"),
            "3":node("SceneApplyLora",scene_prompt=["1",0],lora_name="on.safetensors"),
            "4":node("ComfySwitchNode",switch=["1",8],on_false=["2",0],on_true=["3",0]),
            "5":node("ScenePresetOutput",scene_prompt=["4",0])})
        graph={"maker":node("ScenePromptMakeSwitch",switch_ids_json='["","choice"]',switch_values_json=json.dumps([False,True]+[False]*8)),
               "ref":node("ScenePresetReference",preset_id="resources",switches=["maker",0]),
               "expand":node("ScenePrompterExpand",scene_prompt=["ref",0])}
        with mock.patch.object(self.info,"prepare_preset_occurrences",return_value={"ref":resource_child}), mock.patch.object(self.module.SceneApplyLora,"apply_lora",side_effect=AssertionError("resource scan loaded a LoRA")):
            self.assertEqual([item["name"] for item in self.info.connected_resources({"output":graph},"expand")["loras"]],["on.safetensors"])

    def test_named_map_and_target_ids_participate_in_memo_identity(self):
        preset = self.preset("choice", switched_nodes())
        memo = {}
        first = self.evaluate(preset, {"values":[False]*10,"by_id":{"deeper":False}}, memo=memo)
        second = self.evaluate(preset, {"values":[False]*10,"by_id":{"deeper":True}}, memo=memo)
        self.assertIsNot(first, second)
        preset["api_graph"]["output"]["1"]["inputs"]["switch_ids_json"]='["changed"]'
        third = self.evaluate(preset, {"values":[False]*10,"by_id":{"deeper":True}}, memo=memo)
        self.assertIsNot(second, third)

    def test_make_switch_single_bundle_and_safe_control(self):
        cls = self.switches.ScenePromptMakeSwitch
        self.assertEqual(cls.RETURN_TYPES, (self.switches.SCENE_SWITCHES_TYPE,))
        self.assertEqual(cls.RETURN_NAMES, ("switches",))
        self.assertEqual(cls().build(), (bundle([False] * 10, []),))
        vector = [index in (0, 2, 9) for index in range(10)]
        inputs = dict(switch_names_json='["背景", "人物"]', switch_values_json=json.dumps(vector), switch_ids_json=json.dumps(TEST_IDS))
        self.assertEqual(cls().build(**inputs), (bundle(vector),))
        nodes = {"10": node("ScenePromptMakeSwitch", **inputs)}
        self.assertEqual(self.switches.safe_control(nodes, ["10", 0]), bundle(vector))
        self.assertEqual(self.module._scene_node_value(nodes, "10", {}, set()), bundle(vector))
        for invalid in ("{", "{}", "[true]", json.dumps([False] * 11), json.dumps([1] * 10)):
            nodes["10"]["inputs"]["switch_values_json"] = invalid
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                self.module._validate_preset_input_values(nodes)

    def test_make_switch_nested_save_compact_and_expansion(self):
        child = self.preset("choice", switched_nodes())
        self.module.save_preset({"preset_id": "choice", "output_node_id": "3",
                                "api_graph": child["api_graph"], "workflow": child["workflow"]})
        for enabled, total in ((False, 3), (True, 7)):
            values = json.dumps([enabled] + [False] * 9)
            nodes = basic_nodes()
            nodes["8"] = node("ScenePromptMakeSwitch", switch_names_json='["背景"]', switch_values_json=values, switch_ids_json=json.dumps(TEST_IDS))
            nodes["9"] = node("ScenePresetReference", preset_id="choice", scene_prompt=["2", 0], switches=["8", 0])
            nodes["3"]["inputs"]["scene_prompt"] = ["9", 0]
            parent = self.preset("parent", nodes)
            visual = next(item for item in parent["workflow"]["nodes"] if item["id"] == 8)
            visual["outputs"][0].update(name="switches", type="SCENE_SWITCHES")
            visual["widgets_values"] = ['["背景"]', values, json.dumps(TEST_IDS)]
            self.module.save_preset({"preset_id": "parent", "output_node_id": "3",
                                    "api_graph": parent["api_graph"], "workflow": parent["workflow"]})
            loaded = self.module.load_preset("parent")
            self.assertEqual(self.evaluate(loaded, resolved={"choice": child})["stats"]["total_images"], total)
            compact = self.module._compact_preset_list_graph(loaded["api_graph"])
            self.assertEqual(compact["output"]["8"]["inputs"]["switch_values_json"], values)
            self.assertEqual(compact["output"]["8"]["inputs"]["switch_names_json"], '["背景"]')
            with mock.patch.object(self.module, "prepare_preset_occurrences", return_value={"ref": loaded, "ref/9": child}):
                expanded = self.module.expand_preset_reference("parent", source_node_id="ref")
            self.assertEqual(expanded["stats"]["total_images"], total)
            self.assertIn("ref/2", expanded["rows"][0]["row"]["source_node_ids"])

    def test_make_switch_reference_mapping_and_run_snapshot(self):
        choice = self.preset("choice", switched_nodes())
        vector = [False, False, True] + [False] * 7
        nodes = {"10": node("ScenePromptMakeSwitch", switch_values_json=json.dumps(vector), switch_ids_json=json.dumps(["other-a", "other-b", "id1"])),
                 "20": node("ScenePresetReference", preset_id="choice", switches=["10", 0],
                            switch_settings_json=json.dumps([3] + [False] * 9)),
                 "21": node("ScenePrompterExpand", scene_prompt=["20", 0])}
        with mock.patch.object(self.module, "prepare_preset_occurrences", return_value={"20": choice}):
            response = self.module.snapshot_presets_for_run("maker-frozen", {"output": nodes}, "21")
        self.assertEqual(response["total_images"], 7)
        nodes["10"]["inputs"]["switch_values_json"] = "[]"
        self.assertEqual(self.module._scene_node_value(nodes, "20", {"choice": choice}, set())["stats"]["total_images"], 3)
        expanded = self.module.expand_preset_reference("choice", run_handle="maker-frozen", source_node_id="20", switches=[False] * 10)
        self.assertEqual(expanded["stats"]["total_images"], 7)
        self.module.release_scene_preset_snapshot("maker-frozen")

    def test_all_ten_input_slots_choose_only_one_branch_and_memo_distinguishes_vectors(self):
        memo = {}
        for slot in range(1, 11):
            preset = self.preset("choice", switched_nodes(["1", slot]))
            for enabled, total in ((False, 3), (True, 7)):
                vector = tuple(enabled if index == slot - 1 else False for index in range(10))
                plan = self.evaluate(preset, vector, memo=memo)
                self.assertEqual(plan["stats"]["total_images"], total)
                sources = self.module._scene_node_value(preset["api_graph"]["output"], "7", {}, set(),
                    input_values={"1": (self.module.seed_plan(), *vector, vector)})
                self.assertEqual(sources["stats"]["total_images"], total)
            memo.clear()

    def test_unselected_branch_is_never_evaluated_and_unknown_boolean_fails_before_branches(self):
        nodes = switched_nodes(False)
        nodes["6"] = node("UnknownModelProvider", model="must never run")
        plan = self.module._scene_node_value(nodes, "7", {}, set())
        self.assertEqual(plan["stats"]["total_images"], 3)
        nodes["7"]["inputs"]["switch"] = ["8", 0]
        nodes["8"] = node("UnknownBooleanProvider")
        with mock.patch.object(self.module.ScenePrompt, "build", side_effect=AssertionError("branch was evaluated")):
            with self.assertRaisesRegex(self.module.ScenePresetError, "安全"):
                self.module._scene_node_value(nodes, "7", {}, set())

    def test_primitive_boolean_literal_and_long_iterative_chain(self):
        nodes = switched_nodes(["8", 0])
        nodes["8"] = node("PrimitiveBoolean", value=True)
        self.module._validate_preset_runtime(nodes)
        for index in range(1000, 2200):
            nodes[str(index)] = node("ComfySwitchNode", switch=True, on_true=["7" if index == 1000 else str(index - 1), 0], on_false=["6", 0])
        self.assertEqual(self.module._scene_node_value(nodes, "2199", {}, set())["stats"]["total_images"], 7)
        nodes["8"]["inputs"]["value"] = "true"
        with self.assertRaises(self.module.ScenePresetError):
            self.module._validate_preset_runtime(nodes)

    def test_selected_switch_literals_preserve_values_and_missing_branch_errors(self):
        for selected in (True, False):
            branch, other = ("on_true", "on_false") if selected else ("on_false", "on_true")
            for literal in ("tag", "", 0, False):
                with self.subTest(selected=selected, literal=literal):
                    nodes = {"1": node("ComfySwitchNode", switch=selected,
                                       **{branch: literal, other: ["2", 0]}),
                             "2": node("UnknownModelProvider")}
                    result = self.module._scene_node_value(nodes, "1", {}, set())
                    self.assertEqual(result, literal)
                    self.assertIs(type(result), type(literal))
            del nodes["1"]["inputs"][branch]
            with self.assertRaisesRegex(self.module.ScenePresetError, f"{branch} が未接続"):
                self.module._scene_node_value(nodes, "1", {}, set())

    def test_bundle_only_three_levels_and_siblings_do_not_implicitly_inherit(self):
        child = self.preset("child", switched_nodes())
        middle_nodes = {"1": node("ScenePresetInput"), "2": node("ScenePresetReference", preset_id="child", switches=["1", 11]),
                        "3": node("ScenePresetOutput", scene_prompt=["2", 0])}
        middle = self.preset("middle", middle_nodes)
        parent_nodes = {"1": node("ScenePresetInput"), "2": node("ScenePresetReference", preset_id="middle", switches=["1", 11]),
                        "4": node("ScenePresetReference", preset_id="child"),
                        "5": node("ScenePrompterQueue", scene_prompt1=["2", 0], scene_prompt2=["4", 0]),
                        "3": node("ScenePresetOutput", scene_prompt=["5", 0])}
        parent = self.preset("parent", parent_nodes)
        resolved = {"child": child, "middle": middle, "__switch_values__": {}}
        self.assertEqual(self.evaluate(parent, bundle([True] * 10), resolved)["stats"]["total_images"], 10)
        self.assertEqual(resolved["__switch_values__"]["2/2"], bundle([True] * 10))
        self.assertEqual(resolved["__switch_values__"]["4"], bundle([False] * 10, []))

    def test_two_references_same_preset_map_independently_and_compact_keeps_only_controls(self):
        choice = self.preset("choice", switched_nodes())
        nodes = {"1": node("ScenePresetInput", switch_values=bundle([True] * 10)),
                 "2": node("ScenePresetReference", preset_id="choice", switches=["1", 11]),
                 "4": node("ScenePresetReference", preset_id="choice", switches=["1", 11], switch_settings_json=json.dumps([False] * 10)),
                 "5": node("ScenePrompterQueue", scene_prompt1=["2", 0], scene_prompt2=["4", 0])}
        plan = self.module._scene_node_value(nodes, "5", {"choice": choice}, set(), preset_value_memo={})
        self.assertEqual(plan["stats"]["total_images"], 10)
        compact = self.module._compact_preset_list_graph(choice["api_graph"])["output"]
        self.assertEqual(compact["1"]["inputs"]["switch_names_json"], '["選択"]')
        self.assertEqual(compact["7"]["inputs"]["switch"], ["1", 1])
        self.assertNotIn("positive_base", compact["2"]["inputs"])

    def test_reference_plan_preserves_upstream_and_evaluates_only_selected_switch_branch(self):
        choice = self.preset("choice", switched_nodes())
        with mock.patch.object(self.module, "prepare_preset_occurrences", return_value={"ref": choice}):
            upstream = self.module.ScenePromptCounter().count(count=2)[0]
            expanded = self.module.expand_preset_reference("choice", upstream, source_node_id="ref", switches=bundle([True] * 10))
        self.assertEqual(expanded["stats"]["total_images"], 14)
        ids = expanded["rows"][0]["row"]["source_node_ids"]
        self.assertIn("ref/4", ids)
        self.assertNotIn("ref/2", ids)

    def test_snapshot_freezes_effective_vector_and_release_removes_it(self):
        choice = self.preset("choice", switched_nodes())
        nodes = {"20": node("ScenePresetReference", preset_id="choice", switch_settings_json=json.dumps([True] * 10)),
                 "21": node("ScenePrompterExpand", scene_prompt=["20", 0])}
        with mock.patch.object(self.module, "prepare_preset_occurrences", return_value={"20": choice}):
            response = self.module.snapshot_presets_for_run("frozen", {"output": nodes}, "21")
        self.assertEqual(response["total_images"], 7)
        expanded = self.module.expand_preset_reference("choice", run_handle="frozen", source_node_id="20",
                                                       switch_settings_json=json.dumps([False] * 10))
        self.assertEqual(expanded["stats"]["total_images"], 7)
        self.module.release_scene_preset_snapshot("frozen")
        self.assertFalse(self.module._RUN_SNAPSHOTS)

    def test_resources_select_branch_without_evaluating_models_or_loras(self):
        nodes = {"1": node("ScenePresetInput", switch_values={"values": [True] * 10}),
                 "2": node("SceneApplyLora", scene_prompt=["1", 0], lora_name="false.safetensors"),
                 "3": node("SceneApplyLora", scene_prompt=["1", 0], lora_name="true.safetensors"),
                 "4": node("ComfySwitchNode", switch=["1", 1], on_false=["2", 0], on_true=["3", 0]),
                 "5": node("ScenePrompterExpand", scene_prompt=["4", 0])}
        with mock.patch.object(self.module.SceneApplyLora, "apply_lora", side_effect=AssertionError("resource traversal evaluated LoRA")):
            result = self.info.connected_resources({"output": nodes}, "5")
        self.assertEqual([item["name"] for item in result["loras"]], ["true.safetensors"])

    def test_png_expansion_keeps_bool_ports_names_and_both_branches_with_scene_upstream(self):
        choice = self.preset("choice", switched_nodes())
        prompt = {"10": node("ScenePrompter"), "20": node("ScenePresetReference", preset_id="choice", scene_prompt=["10", 0], switch_settings_json=json.dumps([True] * 10)),
                  "30": node("ScenePrompterExpand", scene_prompt=["20", 0])}
        expanded, workflow, aliases = self.metadata.expand_preset_references(prompt, outer_workflow(prompt), {"choice": choice})
        input_id = next(key for key, item in expanded.items() if item["class_type"] == "ScenePresetInput")
        standard = next(item for item in expanded.values() if item["class_type"] == "ComfySwitchNode")
        self.assertEqual(standard["inputs"]["switch"], [input_id, 1])
        self.assertEqual(expanded[input_id]["inputs"]["switch_values"], bundle([True] * 10))
        self.assertEqual(expanded[input_id]["inputs"]["switch_names_json"], '["選択"]')
        self.assertEqual(len([item for item in expanded.values() if item["class_type"] == "ScenePrompter"]), 3)
        copied_input = next(item for item in workflow["nodes"] if str(item["id"]) == input_id)
        self.assertEqual(copied_input["properties"]["scene_switch_values"], bundle([True] * 10))
        self.assertTrue(any(str(edge[1]) == input_id and edge[2] == 1 and edge[5] == "BOOLEAN" for edge in workflow["links"]))

    def test_png_keeps_input_boolean_wired_only_to_bypassed_switch(self):
        nodes = basic_nodes()
        choice = self.preset("bypassed", nodes)
        switch = workflow_node("8", "ComfySwitchNode", [100, 0], ("switch", "on_false", "on_true"))
        switch["mode"] = 4
        choice["workflow"]["nodes"].append(switch)
        choice["workflow"]["links"].extend([[50, 1, 4, 8, 0, "BOOLEAN"], [51, 2, 0, 8, 1, "SCENE_PROMPT"], [52, 2, 0, 8, 2, "SCENE_PROMPT"]])
        prompt = {"10": node("ScenePrompter"), "20": node("ScenePresetReference", preset_id="bypassed", scene_prompt=["10", 0])}
        expanded, workflow, aliases = self.metadata.expand_preset_references(prompt, outer_workflow(prompt), {"bypassed": choice})
        input_id = next(key for key, item in expanded.items() if item["class_type"] == "ScenePresetInput")
        copied_switch = next(item for item in workflow["nodes"] if item["type"] == "ComfySwitchNode")
        self.assertEqual(copied_switch["mode"], 4)
        self.assertTrue(any(str(edge[1]) == input_id and edge[2] == 4 and edge[3] == copied_switch["id"] for edge in workflow["links"]))

    def test_execution_path_png_contracts_scene_switch_and_long_chain_visits_each_once(self):
        module_nodes = sys.modules[f"{self.module.__package__}.nodes"]
        graph = {"1": node("ScenePrompter"), "2": node("ScenePrompter"),
                 "3": node("ComfySwitchNode", switch=True, on_true=["1", 0], on_false=["2", 0]),
                 "4": node("ScenePrompterExpand", scene_prompt=["3", 0])}
        contracted, selected, replacements = module_nodes._contract_superseded_model_sources(graph, ["1", "4"])
        self.assertEqual(contracted["4"]["inputs"]["scene_prompt"], ["1", 0])
        retained = module_nodes._selected_ancestor_ids(contracted, "4", {}, selected)
        sliced = module_nodes._slice_prompt_to_ids(contracted, retained)
        self.assertEqual(set(sliced), {"1", "4"})
        # Reverse insertion forces the first traversal to encounter the whole
        # chain; operation-local memo must share that work with every suffix.
        chain = {str(index): node("ComfySwitchNode", switch=True,
                                on_true=["1" if index == 1000 else str(index - 1), 0], on_false=["2", 0])
                 for index in range(2199, 999, -1)}
        chain.update({"1": graph["1"], "2": graph["2"], "4": node("ScenePrompterExpand", scene_prompt=["2199", 0])})
        with mock.patch.object(module_nodes, "selected_switch_input", wraps=module_nodes.selected_switch_input) as choose:
            _, _, replacements = module_nodes._contract_superseded_model_sources(chain, ["1", "4"])
        self.assertEqual(choose.call_count, 1200)
        self.assertEqual(len(replacements), 1200)
        self.assertTrue(all(value == ["1", 0] for value in replacements.values()))

    def test_validation_preserves_callback_and_boolean_count_links_and_outer_boolean_strings(self):
        nodes = switched_nodes()
        nodes["8"] = node("PrimitiveBoolean", value=False)
        nodes["5"]["inputs"]["enable_downstream_count"] = ["8", 0]
        nodes["9"] = node("ScenePromptCallbackDesktop", title="selected", text="message")
        nodes["10"] = node("ScenePromptCallback", scene_prompt=["7", 0], callback=["9", 0])
        nodes["3"]["inputs"]["scene_prompt"] = ["10", 0]
        self.module._validate_preset_runtime(nodes)
        plan = self.evaluate(self.preset("callback", nodes))
        self.assertEqual(plan["stats"]["total_images"], 3)
        outer = {"8": node("PrimitiveBoolean", value="true"), "1": node("ScenePromptCounter", count=1), "2": node("ScenePromptCounter", count=1),
                 "7": node("ComfySwitchNode", switch=["8", 0], on_true=["1", 0], on_false=["2", 0])}
        self.assertEqual(self.module._scene_node_value(outer, "7", {}, set())["stats"]["total_images"], 1)
        self.assertTrue(self.module._scene_node_value(outer, "8", {}, set()))
        nodes["7"]["inputs"]["switch"] = ["1", 0]
        with self.assertRaisesRegex(self.module.ScenePresetError, "接続型"):
            self.module._validate_preset_graph(nodes)
        nodes["7"]["inputs"]["switch"] = ["1", 1]
        nodes["1"]["inputs"]["switch_names_json"] = ["8", 0]
        with self.assertRaisesRegex(self.module.ScenePresetError, "入力を接続"):
            self.module._validate_preset_graph(nodes)

    def test_compact_primitive_controls_settings_bundle_slots_and_million_count_stay_small(self):
        nodes = switched_nodes(["8", 0])
        nodes["2"] = node("SceneEmptyLatent", scene_prompt=["1", 0])
        nodes["4"] = node("SceneEmptyLatent", scene_prompt=["1", 0])
        nodes["8"] = node("PrimitiveBoolean", value=True)
        nodes["9"] = node("ScenePromptCounter", scene_prompt=["7", 0], count=1000000)
        nodes["3"]["inputs"]["scene_prompt"] = ["9", 0]
        full = self.preset("large", nodes)
        compact = self.module._compact_preset_list_graph(full["api_graph"])
        full_plan = self.evaluate(full)
        compact_plan = self.evaluate({**full, "api_graph": compact})
        self.assertEqual(full_plan["stats"]["total_images"], 7000000)
        self.assertEqual(full_plan["stats"], compact_plan["stats"])
        self.assertIs(compact["output"]["8"]["inputs"]["value"], True)
        self.assertLess(len(json.dumps(compact)), 3000)

    def test_nested_png_bundle_ports_and_sibling_vectors_stay_separate(self):
        child = self.preset("child", switched_nodes())
        parent_nodes = {"1": node("ScenePresetInput", switch_ids_json=json.dumps(TEST_IDS)),
                        "2": node("ScenePresetReference", preset_id="child", switches=["1", 11]),
                        "4": node("ScenePresetReference", preset_id="child", switches=["1", 11], switch_settings_json=json.dumps([False] * 10)),
                        "5": node("ScenePrompterQueue", scene_prompt1=["2", 0], scene_prompt2=["4", 0]),
                        "3": node("ScenePresetOutput", scene_prompt=["5", 0])}
        parent = self.preset("parent", parent_nodes)
        prompt = {"20": node("ScenePresetReference", preset_id="parent", switch_settings_json=json.dumps([True] * 10))}
        expanded, workflow, aliases = self.metadata.expand_preset_references(prompt, outer_workflow(prompt), {"parent": parent, "child": child})
        vectors = {aliases[key]: item["inputs"]["switch_values"]["values"] for key, item in expanded.items() if item["class_type"] == "ScenePresetInput"}
        self.assertEqual(vectors["20/1"], [True] * 10)
        self.assertEqual(vectors["20/2/1"], [True] * 10)
        self.assertEqual(vectors["20/4/1"], [False] * 10)
        for item in expanded.values():
            for value in item["inputs"].values():
                if isinstance(value, list) and len(value) == 2 and isinstance(value[0], str):
                    self.assertIn(value[0], expanded)

    def test_empty_input_scene_identity_png_is_replayable_without_contracting_other_switches(self):
        module_nodes = sys.modules[f"{self.module.__package__}.nodes"]
        graph = {"1": node("ScenePresetInput", switch_values={"values": [False] * 10}),
                 "2": basic_nodes()["2"],
                 "3": node("ComfySwitchNode", switch=["1", 1], on_false=["1", 0], on_true=["2", 0]),
                 "4": node("ScenePrompterExpand", scene_prompt=["3", 0]),
                 "8": node("ComfySwitchNode", switch=["1", 1], on_false=["1", 2], on_true=["1", 3]),
                 "9": node("ComfySwitchNode", switch=False, on_false=["1", 0], on_true=["2", 0])}
        contracted, selected, replacements = module_nodes._contract_superseded_model_sources(graph, ["4"])
        self.assertEqual(replacements, {"3": ["1", 0]})
        self.assertEqual(contracted["4"]["inputs"]["scene_prompt"], ["1", 0])
        included = module_nodes._selected_ancestor_ids(contracted, "4", {}, selected)
        replay = module_nodes._slice_prompt_to_ids(contracted, included)
        self.assertEqual(set(replay), {"1", "4"})
        self.assertEqual(self.module._scene_node_value(replay, "1", {}, set())[0]["stats"]["total_images"], 1)

    def test_saved_input_binding_never_overrides_new_reference_mapping(self):
        choice = self.preset("replayed", switched_nodes())
        choice["api_graph"]["output"]["1"]["inputs"]["switch_values"] = {"values": [True] * 10}
        self.assertEqual(self.evaluate(choice)["stats"]["total_images"], 3)
        self.assertEqual(self.evaluate(choice, (True,) * 10)["stats"]["total_images"], 7)
        with mock.patch.object(self.module, "prepare_preset_occurrences", return_value={"ref": choice}):
            plan = self.module.expand_preset_reference("replayed", source_node_id="ref", switch_settings_json=json.dumps([False] * 10))
        self.assertEqual(plan["stats"]["total_images"], 3)

    def test_workflow_only_bundle_resolves_known_reroute_and_bypassed_nodes(self):
        choice = self.preset("choice", switched_nodes())
        for kind, mode in (("Reroute", 0), ("ComfySwitchNode", 4)):
            with self.subTest(kind=kind):
                source = workflow_node("10", "ScenePresetInput", [0, 0], outputs=12)
                source["properties"] = {"scene_switch_values": bundle([True] * 10)}
                reference = workflow_node("20", "ScenePresetReference", [200, 0], ("scene_prompt", "switches"))
                reference["widgets_values"] = ["choice", "", "{}", "[]"]
                relay = workflow_node("30", kind, [100, 0], ("bundle",))
                relay["mode"] = mode
                relay["inputs"][0]["type"] = "SCENE_SWITCHES"
                workflow = {"nodes": [source, reference, relay],
                            "links": [[1, 10, 11, 30, 0, "SCENE_SWITCHES"], [2, 30, 0, 20, 1, "SCENE_SWITCHES"]]}
                _, expanded, aliases = self.metadata.expand_preset_references({"10": node("ScenePresetInput")}, workflow, {"choice": choice}, True)
                copies = [item for item in expanded["nodes"] if item["type"] == "ScenePresetInput" and item["id"] != 10]
                self.assertEqual(copies[0]["properties"]["scene_switch_values"], bundle([True] * 10))
                self.assertFalse(any(item["type"] == "ScenePresetReference" for item in expanded["nodes"]))

    def test_selected_queue_png_keeps_only_selected_scene_image_and_model_branches(self):
        module_nodes = sys.modules[f"{self.module.__package__}.nodes"]
        graph = {"1": node("ScenePromptCounter", count=2), "2": node("ScenePromptCounter", count=3),
                 "3": node("ScenePromptCounter", count=4), "4": node("ScenePromptCounter", count=5),
                 "6": node("ComfySwitchNode", switch=False, on_false=["1", 0], on_true=["2", 0]),
                 "7": node("ComfySwitchNode", switch=True, on_false=["3", 0], on_true=["4", 0]),
                 "8": node("ScenePrompterQueue", scene_prompt1=["6", 0], scene_prompt2=["7", 0]),
                 "9": node("ScenePrompterExpand", scene_prompt=["8", 0]),
                 "10": node("SceneSaveImage", images=["20", 0], scene_info=["9", 2]),
                 "20": node("ComfySwitchNode", switch=True, on_false=["21", 0], on_true=["22", 0]),
                 "21": node("ImageFixture", model=["30", 0]), "22": node("ImageFixture", model=["30", 0]),
                 "30": node("ComfySwitchNode", switch=False, on_false=["31", 0], on_true=["32", 0]),
                 "31": node("ModelFixture"), "32": node("ModelFixture")}
        contracted, selected, replacements = module_nodes._contract_superseded_model_sources(graph, ["1", "8", "9"], output_node_id="10")
        self.assertEqual(replacements, {"6": ["1", 0], "20": ["22", 0], "30": ["31", 0]})
        replay = module_nodes._slice_prompt_to_ids(contracted, module_nodes._selected_ancestor_ids(contracted, "10", {}, selected))
        self.assertEqual(replay["8"]["inputs"], {"scene_prompt1": ["1", 0]})
        self.assertNotIn("7", replay)
        self.assertEqual(replay["10"]["inputs"]["images"], ["22", 0])
        self.assertEqual(replay["22"]["inputs"]["model"], ["31", 0])
        self.assertTrue({"20", "21", "30", "32"}.isdisjoint(replay))
        self.assertEqual(self.module._scene_node_value(replay, "8", {}, set())["stats"]["total_images"], 2)

    def test_independent_to_text_scene_consumer_keeps_its_selected_switch_path(self):
        module_nodes = sys.modules[f"{self.module.__package__}.nodes"]
        graph = {"1": node("ScenePromptCounter", count=2), "2": node("ScenePromptCounter", count=3),
                 "3": node("ScenePromptCounter", count=4),
                 "4": node("ComfySwitchNode", switch=True, on_false=["2", 0], on_true=["3", 0]),
                 "5": node("ScenePromptToText", scene_prompt=["4", 0]),
                 "6": node("ScenePrompterExpand", scene_prompt=["1", 0]),
                 "7": node("ImageFixture", text=["5", 0]),
                 "8": node("SceneSaveImage", images=["7", 0], scene_info=["6", 2])}
        contracted, selected, replacements = module_nodes._contract_superseded_model_sources(graph, ["1", "6"], ["3"], ["5"])
        self.assertEqual(replacements, {"4": ["3", 0]})
        replay = module_nodes._slice_prompt_to_ids(contracted, module_nodes._selected_ancestor_ids(contracted, "8", {}, selected))
        self.assertEqual(replay["5"]["inputs"]["scene_prompt"], ["3", 0])
        self.assertIn("3", replay)

    def test_saving_expanded_png_removes_replay_binding_and_preserves_names_and_original_png(self):
        choice = self.preset("choice", switched_nodes())
        prompt = {"20": node("ScenePresetReference", preset_id="choice", switch_settings_json=json.dumps([True] * 10)),
                  "30": node("ScenePresetOutput", preset_id="saved", preset_name="Saved", scene_prompt=["20", 0])}
        expanded, workflow, _ = self.metadata.expand_preset_references(prompt, outer_workflow(prompt), {"choice": choice})
        input_id = next(key for key, item in expanded.items() if item["class_type"] == "ScenePresetInput")
        original_input = next(item for item in workflow["nodes"] if str(item["id"]) == input_id)
        original_input["properties"]["kept"] = "ordinary metadata"
        output_link = expanded["30"]["inputs"]["scene_prompt"]
        self.assertEqual(self.module._scene_node_value(expanded, output_link[0], {}, set())["stats"]["total_images"], 7)
        payload = {"preset_id": "saved", "name": "Saved", "output_node_id": "30",
                   "api_graph": {"output": expanded}, "workflow": workflow}
        self.module.save_preset(payload)
        saved = self.module.load_preset("saved")
        editor_nodes = saved["api_graph"]["output"]
        self.assertNotIn("switch_values", editor_nodes[input_id]["inputs"])
        saved_input = next(item for item in saved["workflow"]["nodes"] if str(item["id"]) == input_id)
        self.assertNotIn("scene_switch_values", saved_input["properties"])
        self.assertEqual(saved_input["properties"]["kept"], "ordinary metadata")
        self.assertEqual(editor_nodes[input_id]["inputs"]["switch_names_json"], '["選択"]')
        self.assertEqual(saved_input["widgets_values"], ['["選択"]', json.dumps(TEST_IDS)])
        self.module._validate_preset_runtime(editor_nodes)
        editor_plan = self.module._scene_node_value(editor_nodes, output_link[0], {}, set())
        reference_plan = self.evaluate(saved)
        self.assertEqual(editor_plan["stats"]["total_images"], 3)
        self.assertEqual(editor_plan["stats"], reference_plan["stats"])
        self.assertEqual(expanded[input_id]["inputs"]["switch_values"], bundle([True] * 10))
        self.assertEqual(original_input["properties"]["scene_switch_values"], bundle([True] * 10))

    def test_saved_png_runtime_validation_uses_normalized_off_branch(self):
        nodes = switched_nodes()
        nodes["1"]["inputs"]["switch_values"] = {"values": [True] * 10}
        # Missing required prompt data fails only when the OFF branch executes.
        nodes["2"]["inputs"].pop("positive_base")
        choice = self.preset("invalid-off", nodes)
        self.module._validate_preset_runtime(nodes)
        payload = {"preset_id": "invalid-off", "name": "Invalid OFF", "output_node_id": "3",
                   "api_graph": choice["api_graph"], "workflow": choice["workflow"]}
        with self.assertRaisesRegex(self.module.ScenePresetResolutionError, "positive_base"):
            self.module.save_preset(payload)
        self.assertFalse(self.module._preset_path("invalid-off").exists())
        self.assertEqual(nodes["1"]["inputs"]["switch_values"], {"values": [True] * 10})

    def test_save_load_retains_bypassed_and_muted_switch_with_physical_boolean_control(self):
        for mode, total in ((4, 2), (2, 1)):
            with self.subTest(mode=mode):
                nodes = basic_nodes()
                nodes["4"] = node("ScenePrompterQueue", scene_prompt1=["2", 0])
                if mode == 4:
                    nodes["4"]["inputs"]["scene_prompt2"] = ["1", 0]
                nodes["3"]["inputs"]["scene_prompt"] = ["4", 0]
                choice = self.preset(f"physical-{mode}", nodes)
                visual = choice["workflow"]
                queue = next(item for item in visual["nodes"] if item["id"] == 4)
                if len(queue["inputs"]) == 1:
                    queue["inputs"].append({"name": "scene_prompt2", "type": "SCENE_PROMPT", "link": None})
                switch = workflow_node("8", "ComfySwitchNode", [100, 0], ("switch", "on_false", "on_true"))
                switch["mode"] = mode
                switch["inputs"][0]["type"] = "BOOLEAN"
                boolean = workflow_node("9", "PrimitiveBoolean", [0, 0])
                boolean["widgets_values"] = [True]
                boolean["outputs"][0]["type"] = "BOOLEAN"
                visual["nodes"].extend([switch, boolean])
                visual["links"] = [link for link in visual["links"] if not (link[3] == 4 and link[4] == 1)]
                visual["links"].extend([[10, 9, 0, 8, 0, "BOOLEAN"], [11, 1, 0, 8, 1, "SCENE_PROMPT"],
                                        [12, 1, 0, 8, 2, "SCENE_PROMPT"], [13, 8, 0, 4, 1, "SCENE_PROMPT"]])
                self.module.save_preset({"preset_id": f"physical-{mode}", "output_node_id": "3",
                                        "api_graph": choice["api_graph"], "workflow": visual})
                saved = self.module.load_preset(f"physical-{mode}")
                physical = {item["id"]: item for item in saved["workflow"]["nodes"]}
                self.assertEqual(physical[8]["mode"], mode)
                self.assertEqual(physical[9]["widgets_values"], [True])
                self.assertIn([10, 9, 0, 8, 0, "BOOLEAN"], saved["workflow"]["links"])
                self.assertIn([13, 8, 0, 4, 1, "SCENE_PROMPT"], saved["workflow"]["links"])
                self.assertNotIn("8", saved["api_graph"]["output"])
                self.assertNotIn("9", saved["api_graph"]["output"])
                self.assertEqual(self.evaluate(saved)["stats"]["total_images"], total)


if __name__ == "__main__":
    unittest.main()
