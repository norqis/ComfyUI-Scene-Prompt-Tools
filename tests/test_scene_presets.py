import importlib
import json
import copy
import os
import sys
import tempfile
import threading
import types
import unittest
from pathlib import Path
from unittest import mock

from comfy_stubs import install_comfy_execution_stub, install_torch_stub


install_torch_stub()

ROOT = Path(__file__).resolve().parents[1]
PACKAGE_ROOT = ROOT / "scene_prompt_tools"
COMFY_ROOT = ROOT.parents[1]


def install_stubs(user_directory):
    install_comfy_execution_stub()
    folder_paths = types.ModuleType("folder_paths")
    folder_paths.get_user_directory = lambda: str(user_directory)
    folder_paths.get_public_user_directory = lambda user_id: str(user_directory / user_id)
    folder_paths.get_system_user_directory = lambda name: str(user_directory / "__system__" / name)
    folder_paths.get_output_directory = lambda: str(user_directory / "output")
    folder_paths.get_filename_list = lambda category: ["style/example.safetensors"] if category == "loras" else []
    sys.modules["folder_paths"] = folder_paths

    comfy = types.ModuleType("comfy")
    model_management = types.ModuleType("comfy.model_management")
    model_management.intermediate_device = lambda: "cpu"
    model_management.intermediate_dtype = lambda: __import__("torch").float32
    cli_args = types.ModuleType("comfy.cli_args")
    cli_args.args = types.SimpleNamespace(disable_metadata=False)
    comfy.model_management = model_management
    sys.modules["comfy"] = comfy
    sys.modules["comfy.model_management"] = model_management
    sys.modules["comfy.cli_args"] = cli_args


def load_presets_module(user_directory):
    install_stubs(user_directory)
    if str(COMFY_ROOT) not in sys.path:
        sys.path.insert(0, str(COMFY_ROOT))
    package_name = "scene_preset_test"
    for module_name in list(sys.modules):
        if module_name == package_name or module_name.startswith(f"{package_name}."):
            del sys.modules[module_name]
    package = types.ModuleType(package_name)
    package.__path__ = [str(PACKAGE_ROOT)]
    sys.modules[package_name] = package
    return importlib.import_module(f"{package_name}.presets")


def graph(nodes):
    return {"output": nodes}


def basic_nodes(positive="first"):
    return {
        "1": {"class_type": "ScenePresetInput", "inputs": {}},
        "2": {
            "class_type": "ScenePrompter",
            "inputs": {
                "prompt_name": "Preset prompt",
                "positive_base": positive,
                "positive_json": "{\"version\":1,\"categories\":{}}",
                "negative_base": "",
                "negative_json": "{\"version\":1,\"categories\":{}}",
                "category_order": "",
                "seed": 0,
                "randomize": True,
                "scene_prompt": ["1", 0],
            },
        },
        "3": {
            "class_type": "ScenePresetOutput",
            "inputs": {"preset_id": "test", "preset_name": "Test", "scene_prompt": ["2", 0]},
        },
    }


def matrix_line(name, **overrides):
    line = {
        "type": "SCENE_MATRIX_LINE",
        "version": 1,
        "row_id": f"row-{name}",
        "node_id": "",
        "category": "",
        "name": name,
        "path_label": name,
        "enabled": True,
        "positive_base": "",
        "positive_json": "{\"version\":1,\"categories\":{}}",
        "negative_base": "",
        "negative_json": "{\"version\":1,\"categories\":{}}",
        "category_order": "",
        "positive_parts": [],
        "negative_parts": [],
        "display_labels": [],
        "display_label_groups": [],
    }
    line.update(overrides)
    return line


class ScenePresetTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.module = load_presets_module(self.root)
        self.nodes = sys.modules[f"{self.module.__package__}.nodes"]
        self.preset_metadata = importlib.import_module(f"{self.module.__package__}.preset_metadata")

    def tearDown(self):
        self.temp.cleanup()

    def test_reference_filename_option_matches_runtime_expansion_and_route_order(self):
        inner = basic_nodes()
        inner["2"]["inputs"].update(prompt_name="内側", filename_enabled=True)
        saved = self.save("filename", inner)
        for enabled in (False, True):
            with self.subTest(enabled=enabled):
                source = basic_nodes()["2"]
                source["inputs"].pop("scene_prompt")
                source["inputs"].update(prompt_name="前", filename_enabled=True)
                reference = {"class_type": "ScenePresetReference", "_meta": {"title": "参照名"}, "inputs": {
                    "preset_id": "filename", "scene_prompt": ["outer", 0], "filename_enabled": enabled,
                }}
                nodes = {"outer": source, "reference": reference}
                plan = self.module._scene_node_value(nodes, "reference", {"filename": saved}, set())
                expected = ["前", "内側", *(["参照名"] if enabled else [])]
                self.assertEqual(plan["rows"][0]["row"]["filename_parts"], expected)
                upstream = self.module._scene_node_value({"outer": source}, "outer", {}, set())
                actual = self.module.expand_preset_reference("filename", upstream, source_node_id="reference", source_node_name="参照名", filename_enabled=enabled)
                self.assertEqual(actual["rows"][0]["row"]["filename_parts"], expected)
                self.assertEqual(actual["stats"], plan["stats"])
                self.assertEqual(list(actual["rows"]), list(plan["rows"]))

    def test_nested_reference_filename_is_local_to_each_occurrence(self):
        saved = self.save("filename-child", basic_nodes())
        parent = basic_nodes()
        parent["2"] = {"class_type": "ScenePresetReference", "_meta": {"title": "子の名前"}, "inputs": {
            "preset_id": "filename-child", "scene_prompt": ["1", 0], "filename_enabled": True,
        }}
        outer = self.save("filename-parent", parent)
        nodes = {"a": {"class_type": "ScenePresetReference", "_meta": {"title": "参照A"}, "inputs": {
            "preset_id": "filename-parent", "filename_enabled": True,
        }}, "b": {"class_type": "ScenePresetReference", "_meta": {"title": "参照B"}, "inputs": {
            "preset_id": "filename-parent", "filename_enabled": False,
        }}, "queue": {"class_type": "ScenePrompterQueue", "inputs": {"scene_prompt1": ["a", 0], "scene_prompt2": ["b", 0]}}}
        plan = self.module._scene_node_value(nodes, "queue", {"filename-child": saved, "filename-parent": outer}, set())
        self.assertEqual([item["row"]["filename_parts"] for item in plan["rows"]], [["子の名前", "参照A"], ["子の名前"]])

    def test_desktop_callback_producer_is_preset_safe_and_pure(self):
        nodes = basic_nodes()
        nodes["4"] = {"class_type": "ScenePromptCallbackDesktop", "inputs": {"title": "Ready", "text": "{all_positive}"}}
        nodes["5"] = {"class_type": "ScenePromptCallback", "inputs": {"callback": ["4", 0], "scene_prompt": ["2", 0]}}
        nodes["3"]["inputs"]["scene_prompt"] = ["5", 0]
        self.assertIs(self.module.SAFE_NODE_CLASSES["ScenePromptCallbackDesktop"], self.nodes.ScenePromptCallbackDesktop)
        saved = self.save("desktop", nodes)
        self.assertEqual(saved["metadata"]["preset_id"], "desktop")
        self.assertEqual(self.nodes.ScenePromptCallbackDesktop().build("Ready", "{all_positive}")[0], {
            "kind": "desktop", "title": "Ready", "text": "{all_positive}",
        })

    def test_lora_node_is_preset_safe(self):
        nodes = basic_nodes()
        nodes["4"] = {
            "class_type": "SceneApplyLora",
            "inputs": {
                "scene_prompt": ["2", 0],
                "lora_name": "style/example.safetensors",
                "strength_model": 0.8,
                "strength_clip": 0.7,
            },
        }
        nodes["3"]["inputs"]["scene_prompt"] = ["4", 0]
        saved = self.save("lora", nodes)
        plan = self.module._evaluate_preset_scene(saved, {}, None)
        self.assertEqual(plan["rows"][0]["row"]["loras"], [{
            "name": "style/example.safetensors",
            "strength_model": 0.8,
            "strength_clip": 0.7,
            "model_mode": "Illustrious",
            "positive_parts": [], "negative_parts": [],
            "source_node_id": "4",
        }])

    def test_repeated_nested_preset_lora_identities_match_real_expansion(self):
        for saved_identity in (None, "reused-source", ""):
            with self.subTest(saved_identity=saved_identity):
                child_nodes = basic_nodes("base")
                child_nodes["4"] = {"class_type": "SceneApplyLora", "inputs": {
                    "scene_prompt": ["2", 0], "lora_name": "style/example.safetensors",
                    "strength_model": 0.8, "strength_clip": 0.7, "positive": "trigger",
                }}
                if saved_identity is not None:
                    child_nodes["4"]["inputs"]["source_node_id"] = saved_identity
                for node_id, text in (("5", "left"), ("6", "right")):
                    child_nodes[node_id] = {"class_type": "ScenePrompter", "inputs": {
                        **basic_nodes(text)["2"]["inputs"], "scene_prompt": ["4", 0],
                    }}
                child_nodes["7"] = {"class_type": "ScenePrompterMerge", "inputs": {
                    "scene_prompt1": ["5", 0], "scene_prompt2": ["6", 0],
                }}
                child_nodes["3"]["inputs"]["scene_prompt"] = ["7", 0]
                child = self.save("lora-child", child_nodes)
                parent_nodes = {
                    "1": {"class_type": "ScenePresetInput", "inputs": {}},
                    "4": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "lora-child", "scene_prompt": ["1", 0]}},
                    "5": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "lora-child", "scene_prompt": ["1", 0]}},
                    "6": {"class_type": "ScenePrompterMerge", "inputs": {"scene_prompt1": ["4", 0], "scene_prompt2": ["5", 0]}},
                    "3": {"class_type": "ScenePresetOutput", "inputs": {"scene_prompt": ["6", 0]}},
                }
                parent = self.save("lora-parent", parent_nodes)
                upstream = self.nodes.SceneApplyModel().apply_model(["model", 0], ["clip", 0], ["vae", 0])[0]
                plan = self.module._evaluate_preset_scene(parent, {"lora-child": child}, upstream, reference_node_id="outer")
                descriptors = plan["rows"][0]["row"]["loras"]
                self.assertEqual([descriptor["source_node_id"] for descriptor in descriptors], ["outer/4/4", "outer/5/4"])
                result = self.nodes.ScenePromptExpand().expand(scene_prompt=plan, timestamp_dir=False)
                self.assertEqual(len(result["expand"]), 2)
                self.assertEqual(result["result"][0], "base, left, right, trigger")
                runtime = self.module.expand_preset_reference("lora-parent", upstream, source_node_id="outer")
                self.assertEqual(runtime["rows"][0]["row"]["loras"], descriptors)
                shared = self.module._evaluate_preset_scene(child, {}, upstream, reference_node_id="shared")
                reconverged = self.nodes.ScenePromptMerge().merge(shared, shared)[0]
                self.assertEqual([descriptor["source_node_id"] for descriptor in reconverged["rows"][0]["row"]["loras"]], ["shared/4"])
                self.assertEqual(len(self.nodes.ScenePromptExpand().expand(scene_prompt=reconverged, timestamp_dir=False)["expand"]), 1)

    def test_top_level_lora_evaluation_preserves_supplied_replay_identity(self):
        nodes = {"4": {"class_type": "SceneApplyLora", "inputs": {
            "lora_name": "style/example.safetensors", "source_node_id": "outer/replay/4",
        }}}
        plan = self.module._scene_node_value(nodes, "4", {}, set())
        self.assertEqual(plan["rows"][0]["row"]["loras"][0]["source_node_id"], "outer/replay/4")

    def test_preset_scene_prompt_preserves_outer_model_and_lora_route(self):
        saved = self.save("outer-model", basic_nodes())
        upstream = self.nodes.SceneApplyModel().apply_model(
            ["checkpoint", 0], ["checkpoint", 1], ["checkpoint", 2],
        )[0]
        upstream = self.nodes.SceneApplyLora().apply_lora(
            "style/example.safetensors", 0.8, 0.7, upstream,
        )[0]

        plan = self.module._evaluate_preset_scene(saved, {}, upstream)
        row = plan["rows"][0]["row"]
        self.assertEqual(row["model_links"], {
            "model": ["checkpoint", 0], "clip": ["checkpoint", 1], "vae": ["checkpoint", 2],
        })
        self.assertEqual(row["loras"], [{
            "name": "style/example.safetensors", "strength_model": 0.8, "strength_clip": 0.7,
            "model_mode": "Illustrious",
            "positive_parts": [], "negative_parts": [],
        }])

    def test_preset_lora_keeps_its_model_mode_through_save_load_and_expand(self):
        nodes = basic_nodes()
        nodes["4"] = {"class_type": "SceneApplyLora", "inputs": {
            "scene_prompt": ["2", 0], "lora_name": "style/example.safetensors",
            "strength_model": 0.8, "strength_clip": 0.7, "model_mode": "Anima",
            "positive": "anima trigger", "negative": "excluded tag",
        }}
        nodes["3"]["inputs"]["scene_prompt"] = ["4", 0]
        saved = self.save("anima-lora", nodes)
        loaded = self.module.load_preset("anima-lora")
        self.assertEqual(loaded["api_graph"]["output"]["4"]["inputs"]["model_mode"], "Anima")
        self.assertEqual(loaded["api_graph"]["output"]["4"]["inputs"]["positive"], "anima trigger")
        upstream = self.nodes.SceneApplyModel().apply_model(["model", 0], ["clip", 0], ["vae", 0])[0]
        plan = self.module._evaluate_preset_scene(loaded, {}, upstream)
        for mode, count in (("Anima", 1), ("Illustrious", 0)):
            result = self.nodes.ScenePromptExpand().expand(seed_base=7, timestamp_dir=False, scene_prompt=plan, model_mode=mode)
            self.assertEqual(len(result["expand"]), count)
            self.assertEqual("anima trigger" in result["result"][0], mode == "Anima")
            self.assertEqual("excluded tag" in result["result"][1], mode == "Anima")

    def test_preset_lora_candidates_survive_replay_and_model_filter(self):
        def selected(category, prompt):
            return json.dumps({"version": 1, "categories": {category: [{
                "id": f"{category}-item", "label": prompt, "prompt": prompt,
                "category_path": [category], "category_key": category, "category_label": category,
            }]}})

        nodes = basic_nodes("base")
        nodes["4"] = {"class_type": "SceneApplyLora", "inputs": {
            "scene_prompt": ["2", 0], "lora_name": "style/example.safetensors",
            "model_mode": "Anima", "positive": "typed", "negative": "typed-negative",
            "positive_json": selected("Positive", "chosen"),
            "negative_json": selected("Negative", "blocked"),
            "category_order": "Positive,Negative",
        }}
        nodes["3"]["inputs"]["scene_prompt"] = ["4", 0]
        self.save("candidate-lora", nodes)
        loaded = self.module.load_preset("candidate-lora")
        self.assertEqual(loaded["api_graph"]["output"]["4"]["inputs"]["positive_json"],
                         nodes["4"]["inputs"]["positive_json"])
        upstream = self.nodes.SceneApplyModel().apply_model(["model", 0], ["clip", 0], ["vae", 0])[0]
        plan = self.module._evaluate_preset_scene(loaded, {}, upstream)
        self.assertEqual(plan["rows"][0]["row"]["loras"][0]["positive_parts"], ["typed", "chosen"])
        self.assertEqual(plan["rows"][0]["row"]["loras"][0]["negative_parts"], ["typed-negative", "blocked"])
        for mode, expected, count in (
            ("Anima", ("base, typed, chosen", "typed-negative, blocked"), 1),
            ("Illustrious", ("base", ""), 0),
        ):
            result = self.nodes.ScenePromptExpand().expand(
                seed_base=7, timestamp_dir=False, scene_prompt=plan, model_mode=mode,
            )
            self.assertEqual(result["result"][:2], expected)
            self.assertEqual(len(result["expand"]), count)

    def test_mixed_four_mode_preset_save_reload_and_repeated_expand(self):
        modes = ("Illustrious", "Anima", "NoobAI", "Pony")
        nodes = basic_nodes("base")
        upstream_id = "2"
        for index, mode in enumerate(modes, 4):
            nodes[str(index)] = {"class_type": "SceneApplyLora", "inputs": {
                "scene_prompt": [upstream_id, 0], "lora_name": "style/example.safetensors",
                "model_mode": mode, "strength_model": index / 10, "strength_clip": 0.7,
                "positive": f"{mode} trigger", "negative": f"{mode} excluded",
            }}
            upstream_id = str(index)
        nodes["3"]["inputs"]["scene_prompt"] = [upstream_id, 0]
        self.save("four-modes", nodes)
        loaded = self.module.load_preset("four-modes")
        upstream = self.nodes.SceneApplyModel().apply_model(["model", 0], ["clip", 0], ["vae", 0])[0]
        plan = self.module._evaluate_preset_scene(loaded, {}, upstream)
        plan = self.nodes.ScenePromptCounter().count(count=3, scene_prompt=plan)[0]
        for index, mode in enumerate(modes, 4):
            for current_index in range(3):
                result = self.nodes.ScenePromptExpand().expand(
                    current_index=current_index, seed_base=7, timestamp_dir=False, scene_prompt=plan, model_mode=mode)
                self.assertEqual(result["result"][:2], (f"base, {mode} trigger", f"{mode} excluded"))
                loaders = list(result["expand"].values())
                self.assertEqual(len(loaders), 1)
                self.assertEqual(loaders[0]["inputs"]["strength_model"], index / 10)

    def test_save_prunes_root_and_extra_reroutes_for_removed_links(self):
        workflow = {
            "version": 1,
            "nodes": [
                {"id": 1, "type": "ScenePresetInput", "inputs": [], "outputs": [{"links": [10, 11]}]},
                {"id": 2, "type": "ScenePrompter", "inputs": [{"name": "scene_prompt", "link": 10}], "outputs": [{"links": [12]}]},
                {"id": 3, "type": "ScenePresetOutput", "inputs": [{"name": "scene_prompt", "link": 12}], "outputs": []},
                {"id": 4, "type": "Unused", "inputs": [{"name": "scene_prompt", "link": 11}], "outputs": []},
            ],
            "links": [[10, 1, 0, 2, 0, "SCENE_PROMPT"], [11, 1, 0, 4, 0, "SCENE_PROMPT"], [12, 2, 0, 3, 0, "SCENE_PROMPT"]],
            "reroutes": [{"id": 1, "linkIds": [10, 11]}],
            "extra": {
                "reroutes": [{"id": 2, "linkIds": [10, 11]}],
                "linkExtensions": [{"id": 10, "parentId": 1}, {"id": 11, "parentId": 2}],
            },
        }
        saved = self.save("reroutes", basic_nodes(), workflow=workflow)
        saved_workflow = saved["workflow"]
        self.assertEqual(saved_workflow["reroutes"][0]["linkIds"], [10])
        self.assertEqual(saved_workflow["extra"]["reroutes"][0]["linkIds"], [10])
        self.assertEqual(saved_workflow["extra"]["linkExtensions"], [{"id": 10, "parentId": 1}])

    def save(self, preset_id, nodes, name=None, workflow=None, user_id="default", output_node_id=None, expected_revision=None):
        if output_node_id is None:
            output_node_id = next((
                str(node_id) for node_id, node in nodes.items()
                if isinstance(node, dict) and node.get("class_type") == "ScenePresetOutput"
            ), "3")
        payload = {
            "preset_id": preset_id,
            "name": name or preset_id,
            "output_node_id": output_node_id,
            "api_graph": graph(nodes),
            "workflow": workflow or {"version": 1, "nodes": []},
        }
        if expected_revision is not None:
            payload["expected_revision"] = expected_revision
        return self.module.save_preset(payload, user_id)

    def write_preset_without_runtime_validation(self, preset_id, nodes, user_id="default"):
        workflow = {"version": 1, "nodes": []}
        api_graph = graph(nodes)
        payload = {
            "schema_version": self.module.PRESET_SCHEMA_VERSION,
            "metadata": {
                "preset_id": preset_id,
                "name": preset_id,
                "revision": 1,
                "sha256": self.module._content_hash(api_graph, workflow),
            },
            "workflow": workflow,
            "api_graph": api_graph,
        }
        path = self.module._preset_path(preset_id, user_id)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(payload), encoding="utf-8")

    def selected_prompt_json(self):
        return json.dumps({
            "version": 1,
            "categories": {
                "Emotion": [{
                    "id": "fear",
                    "label": "怯え",
                    "prompt": "scared",
                    "category_path": ["Emotion"],
                    "category_key": "Emotion",
                    "category_label": "Emotion",
                }],
            },
        }, ensure_ascii=False)

    def test_save_is_atomic_and_last_save_wins(self):
        first = self.save("preset_a", basic_nodes("first"))
        path = self.module._preset_path("preset_a")
        self.assertTrue(path.exists())
        self.assertNotIn("revision", first["metadata"])
        self.assertEqual(len(first["metadata"]["sha256"]), 64)
        self.assertFalse(list(path.parent.glob("*.tmp")))

        second = self.save("preset_a", basic_nodes("second"), "Renamed")
        self.assertNotIn("revision", second["metadata"])
        self.assertNotEqual(first["metadata"]["sha256"], second["metadata"]["sha256"])
        with path.open("r", encoding="utf-8") as handle:
            on_disk = json.load(handle)
        self.assertEqual(on_disk["metadata"]["name"], "Renamed")
        self.assertNotIn("revision", on_disk["metadata"])

    def test_save_keeps_only_output_in_api_graph(self):
        nodes = basic_nodes()
        payload_graph = {
            "output": nodes,
            "workflow": {"large": ["unused"] * 1000},
            "extra": {"unused": True},
        }
        saved = self.module.save_preset({
            "preset_id": "compact-api-graph",
            "name": "compact-api-graph",
            "output_node_id": "3",
            "api_graph": payload_graph,
            "workflow": {"version": 1, "nodes": []},
        })
        self.assertEqual(set(saved["api_graph"]), {"output"})
        on_disk = json.loads(self.module._preset_path("compact-api-graph").read_text(encoding="utf-8"))
        self.assertEqual(set(on_disk["api_graph"]), {"output"})

    def test_case_distinct_preset_ids_respect_filesystem_identity(self):
        self.save("CasePreset", basic_nodes("original"))
        path = self.module._preset_path("CasePreset")
        before = path.read_bytes()
        if self.module._preset_path("casepreset").exists():
            with self.assertRaisesRegex(self.module.ScenePresetError, "casepreset.*CasePreset"):
                self.save("casepreset", basic_nodes("replacement"))
            self.assertEqual(path.read_bytes(), before)
            with self.assertRaisesRegex(self.module.ScenePresetError, "casepreset.*CasePreset"):
                self.module.load_preset("casepreset")
        else:
            self.save("casepreset", basic_nodes("separate"))
            self.assertEqual(self.module.load_preset("casepreset")["metadata"]["preset_id"], "casepreset")
            self.assertEqual(path.read_bytes(), before)
        references = {"10": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "CasePreset"}}}
        occurrences = self.module.prepare_preset_occurrences(references)
        self.assertEqual(occurrences["10"]["api_graph"]["output"]["2"]["inputs"]["positive_base"], "original")
        self.save("CasePreset", basic_nodes("edited"))
        self.assertEqual(self.module.load_preset("CasePreset")["api_graph"]["output"]["2"]["inputs"]["positive_base"], "edited")
        self.assertFalse(list(path.parent.glob("*.tmp")))

    def test_load_reports_preset_file_identity_mismatch(self):
        self.save("expected", basic_nodes())
        path = self.module._preset_path("expected")
        data = json.loads(path.read_text(encoding="utf-8"))
        data["metadata"]["preset_id"] = "different"
        path.write_text(json.dumps(data), encoding="utf-8")
        with self.assertRaisesRegex(self.module.ScenePresetError, "expected.*different"):
            self.module.load_preset("expected")

    def test_concurrent_case_distinct_saves_preserve_preset_identity(self):
        probe = self.root / "CaseProbe"
        probe.touch()
        case_sensitive = not (self.root / "caseprobe").exists()
        probe.unlink()
        barrier = threading.Barrier(2)
        saved, errors = [], []

        def save(preset_id):
            barrier.wait()
            try:
                saved.append(self.save(preset_id, basic_nodes(preset_id)))
            except Exception as exc:
                errors.append(exc)

        threads = [threading.Thread(target=save, args=(preset_id,)) for preset_id in ("RacePreset", "racepreset")]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(timeout=10)
            self.assertFalse(thread.is_alive())
        self.assertEqual(len(saved), 2 if case_sensitive else 1)
        self.assertEqual(len(errors), 0 if case_sensitive else 1)
        for error in errors:
            self.assertIsInstance(error, self.module.ScenePresetError)
            self.assertIn("RacePreset", str(error))
            self.assertIn("racepreset", str(error))
        for result in saved:
            preset_id = result["metadata"]["preset_id"]
            self.assertEqual(self.module.load_preset(preset_id), result)
        self.assertFalse(list(self.module.preset_directory().glob("*.tmp")))

    def test_load_normalizes_legacy_embedded_workflow_after_hash_validation_without_rewriting(self):
        saved = self.save("legacy-heavy", basic_nodes("legacy"))
        path = self.module._preset_path("legacy-heavy")
        legacy = copy.deepcopy(saved)
        legacy["api_graph"]["workflow"] = {
            "nodes": [{"id": index, "payload": "x" * 1000} for index in range(1000)]
        }
        legacy["metadata"]["sha256"] = self.module._content_hash(
            legacy["api_graph"], legacy["workflow"]
        )
        path.write_text(json.dumps(legacy, ensure_ascii=False), encoding="utf-8")
        before_bytes = path.read_bytes()
        before_mtime = path.stat().st_mtime_ns

        loaded = self.module.load_preset("legacy-heavy")

        self.assertEqual(set(loaded["api_graph"]), {"output"})
        self.assertEqual(
            loaded["metadata"]["sha256"],
            self.module._content_hash(loaded["api_graph"], loaded["workflow"]),
        )
        self.assertEqual(path.read_bytes(), before_bytes)
        self.assertEqual(path.stat().st_mtime_ns, before_mtime)
        self.assertEqual(
            self.module.load_preset("legacy-heavy")["metadata"]["sha256"],
            loaded["metadata"]["sha256"],
        )

        response = self.module.snapshot_presets_for_run(
            "legacy-heavy-run",
            graph({
                "10": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "legacy-heavy"}},
                "11": {"class_type": "ScenePrompterExpand", "inputs": {"scene_prompt": ["10", 0]}},
            }),
            "11",
        )
        serialized_response = json.dumps(response)
        self.assertNotIn("preset_graphs", response)
        self.assertNotIn('"payload"', serialized_response)
        self.assertLess(len(serialized_response), 1024)
        self.assertEqual(
            set(self.module._RUN_SNAPSHOTS[("default", "legacy-heavy-run")]["presets"]["legacy-heavy"]["api_graph"]),
            {"output"},
        )

        corrupt = copy.deepcopy(legacy)
        corrupt["api_graph"]["workflow"]["nodes"][0]["payload"] = "tampered"
        path.write_text(json.dumps(corrupt, ensure_ascii=False), encoding="utf-8")
        with self.assertRaisesRegex(self.module.ScenePresetError, "hash"):
            self.module.load_preset("legacy-heavy")

    def test_save_ignores_stale_and_invalid_expected_revision(self):
        self.save("revision", basic_nodes("first"))
        self.save("revision", basic_nodes("second"), expected_revision=1)
        self.save("revision", basic_nodes("stale"), expected_revision=1)
        self.save("revision", basic_nodes("final"), expected_revision="not-a-revision")
        saved = self.module.load_preset("revision")
        self.assertNotIn("revision", saved["metadata"])
        self.assertEqual(saved["api_graph"]["output"]["2"]["inputs"]["positive_base"], "final")

    def test_load_returns_fresh_owned_definitions_and_reads_latest_file(self):
        self.save("cached", basic_nodes("first"))
        original_read = self.module._read_json
        with mock.patch.object(self.module, "_read_json", wraps=original_read) as read_json:
            first = self.module.load_preset("cached")
            first["metadata"]["name"] = "mutated-copy"
            second = self.module.load_preset("cached")
        self.assertEqual(read_json.call_count, 2)
        self.assertEqual(second["metadata"]["name"], "cached")

        self.save("cached", basic_nodes("second"))
        with mock.patch.object(self.module, "_read_json", wraps=original_read) as read_json:
            changed = self.module.load_preset("cached")
        self.assertEqual(read_json.call_count, 1)
        self.assertEqual(changed["api_graph"]["output"]["2"]["inputs"]["positive_base"], "second")

    def test_expired_equal_signature_reloads_changed_preset_content(self):
        self.save("cached-external", basic_nodes("first"))
        path = self.module._preset_path("cached-external")
        original_stat = path.stat()
        with mock.patch.object(self.module.time, "monotonic", return_value=0):
            self.assertEqual(self.module.load_preset("cached-external")["api_graph"]["output"]["2"]["inputs"]["positive_base"], "first")
        original_text = path.read_text(encoding="utf-8")
        original = json.loads(original_text)
        changed = copy.deepcopy(original)
        changed["api_graph"]["output"]["2"]["inputs"]["positive_base"] = "other"
        changed["metadata"]["sha256"] = self.module._content_hash(changed["api_graph"], changed["workflow"])
        changed_text = original_text.replace('"positive_base": "first"', '"positive_base": "other"', 1)
        changed_text = changed_text.replace(
            original["metadata"]["sha256"], changed["metadata"]["sha256"], 1,
        )
        with path.open("w", encoding="utf-8", newline="\n") as handle:
            handle.write(changed_text)
        self.assertEqual(path.stat().st_size, original_stat.st_size)
        os.utime(path, ns=(original_stat.st_atime_ns, original_stat.st_mtime_ns))
        with mock.patch.object(self.module.time, "monotonic", return_value=999):
            loaded = self.module.load_preset("cached-external")
        self.assertEqual(loaded["api_graph"]["output"]["2"]["inputs"]["positive_base"], "other")

    def test_expired_list_reloads_equal_signature_preset_content(self):
        self.save("listed-external", basic_nodes("first"))
        path = self.module._preset_path("listed-external")
        original_stat = path.stat()
        with mock.patch.object(self.module.time, "monotonic", return_value=0):
            listed = self.module.list_presets()
        first_hash = listed["presets"][0]["metadata"]["sha256"]
        original_text = path.read_text(encoding="utf-8")
        original = json.loads(original_text)
        changed = copy.deepcopy(original)
        changed["api_graph"]["output"]["2"]["inputs"]["positive_base"] = "other"
        changed["metadata"]["sha256"] = self.module._content_hash(changed["api_graph"], changed["workflow"])
        changed_text = original_text.replace('"positive_base": "first"', '"positive_base": "other"', 1)
        changed_text = changed_text.replace(original["metadata"]["sha256"], changed["metadata"]["sha256"], 1)
        with path.open("w", encoding="utf-8", newline="\n") as handle:
            handle.write(changed_text)
        self.assertEqual(path.stat().st_size, original_stat.st_size)
        os.utime(path, ns=(original_stat.st_atime_ns, original_stat.st_mtime_ns))
        with mock.patch.object(self.module.time, "monotonic", return_value=999):
            listed = self.module.list_presets()
        self.assertEqual(listed["presets"][0]["metadata"]["sha256"], changed["metadata"]["sha256"])
        self.assertNotEqual(listed["presets"][0]["metadata"]["sha256"], first_hash)

    def test_save_recreates_a_deleted_preset_when_expected_revision_is_stale(self):
        self.save("deleted", basic_nodes("first"))
        path = self.module._preset_path("deleted")
        path.unlink()
        saved = self.save("deleted", basic_nodes("second"), expected_revision=1)
        self.assertTrue(path.exists())
        self.assertEqual(saved["api_graph"]["output"]["2"]["inputs"]["positive_base"], "second")
        self.assertNotIn("revision", saved["metadata"])

    def test_concurrent_saves_all_succeed_without_temp_files(self):
        barrier = threading.Barrier(4)
        results = []
        errors = []

        def save_after_barrier(content):
            try:
                barrier.wait(2)
                results.append(self.save("shared", basic_nodes(content), expected_revision=1))
            except Exception as exc:
                errors.append(exc)

        workers = [threading.Thread(target=save_after_barrier, args=(f"content-{index}",)) for index in range(4)]
        for worker in workers:
            worker.start()
        for worker in workers:
            worker.join(2)
            self.assertFalse(worker.is_alive())

        self.assertEqual(errors, [])
        self.assertEqual(len(results), 4)
        loaded = self.module.load_preset("shared")
        self.assertIn(
            loaded["api_graph"]["output"]["2"]["inputs"]["positive_base"],
            {f"content-{index}" for index in range(4)},
        )
        self.assertEqual(
            loaded["metadata"]["sha256"],
            self.module._content_hash(loaded["api_graph"], loaded["workflow"]),
        )
        self.assertFalse(list(path for path in self.module._preset_path("shared").parent.glob("*.tmp")))

    def test_preset_requires_connected_input_and_single_output(self):
        missing_input = basic_nodes()
        del missing_input["1"]
        missing_input["2"]["inputs"].pop("scene_prompt")
        with self.assertRaisesRegex(self.module.ScenePresetError, "Input は1個だけ必要"):
            self.save("missing-input", missing_input)

        disconnected_input = basic_nodes()
        disconnected_input["2"]["inputs"].pop("scene_prompt")
        with self.assertRaisesRegex(self.module.ScenePresetError, "Output へ接続"):
            self.module._validate_preset_graph(disconnected_input)

        multiple_output = basic_nodes()
        multiple_output["4"] = {
            "class_type": "ScenePresetOutput",
            "inputs": {"scene_prompt": ["2", 0]},
        }
        with self.assertRaisesRegex(self.module.ScenePresetError, "Output は1個だけ必要"):
            self.module._validate_preset_graph(multiple_output)

    def test_save_selected_scene_prompt_does_not_require_a_generation_context(self):
        nodes = basic_nodes()
        nodes["2"]["inputs"]["positive_json"] = self.selected_prompt_json()

        saved = self.save("selected-prompt", nodes)

        self.assertEqual(saved["metadata"]["preset_id"], "selected-prompt")

    def test_save_selected_matrix_does_not_require_a_generation_context(self):
        nodes = basic_nodes()
        nodes["4"] = {
            "class_type": "SceneMatrix",
            "inputs": {
                "matrix_json": json.dumps({
                    "version": 1,
                    "sets": [matrix_line("Fear", positive_json=self.selected_prompt_json())],
                }, ensure_ascii=False),
                "scene_prompt": ["2", 0],
            },
        }
        nodes["3"]["inputs"]["scene_prompt"] = ["4", 0]

        saved = self.save("selected-matrix", nodes)

        self.assertEqual(saved["metadata"]["preset_id"], "selected-matrix")

    def test_save_nested_selected_prompt_uses_only_the_stored_selection(self):
        inner = basic_nodes()
        inner["2"]["inputs"]["positive_json"] = self.selected_prompt_json()
        self.save("selected-inner", inner, user_id="alice")
        outer = basic_nodes()
        outer["2"] = {
            "class_type": "ScenePresetReference",
            "inputs": {"preset_id": "selected-inner", "scene_prompt": ["1", 0]},
        }

        saved = self.save("selected-outer", outer, user_id="alice")

        self.assertEqual(saved["metadata"]["preset_id"], "selected-outer")

    def test_selected_prompt_uses_the_value_stored_in_the_node(self):
        plan = self.module.ScenePrompt().build(
            "Prompt",
            "",
            self.selected_prompt_json(),
            "",
            '{"version":1,"categories":{}}',
            "",
            0,
            True,
        )[0]

        self.assertEqual(plan["rows"][0]["row"]["positive_parts"], ["scared"])

    def test_preset_paths_reject_untrusted_user_ids(self):
        for user_id in ("", "../outside", "/outside", "C:" + chr(92) + "outside", "__system"):
            with self.subTest(user_id=user_id):
                with self.assertRaises(self.module.ScenePresetError):
                    self.module.preset_directory(user_id)

    def test_atomic_save_validates_temp_before_replace(self):
        first = self.save("atomic", basic_nodes("first"))
        path = self.module._preset_path("atomic")
        original_bytes = path.read_bytes()
        original_validator = self.module._validate_preset_payload

        def reject_second_content(payload):
            if payload["api_graph"]["output"]["2"]["inputs"]["positive_base"] == "second":
                raise self.module.ScenePresetError("一時ファイルの検証に失敗しました。")
            return original_validator(payload)

        self.module._validate_preset_payload = reject_second_content
        try:
            with self.assertRaisesRegex(self.module.ScenePresetError, "一時ファイル"):
                self.save("atomic", basic_nodes("second"))
        finally:
            self.module._validate_preset_payload = original_validator

        self.assertEqual(path.read_bytes(), original_bytes)
        with path.open("r", encoding="utf-8") as handle:
            self.assertEqual(json.load(handle)["metadata"]["sha256"], first["metadata"]["sha256"])

    def test_overwrite_replaces_a_corrupt_existing_preset(self):
        self.save("corrupt", basic_nodes("first"))
        path = self.module._preset_path("corrupt")
        path.write_text('{"schema_version":0}', encoding="utf-8")
        saved = self.save("corrupt", basic_nodes("second"))
        self.assertEqual(saved["api_graph"]["output"]["2"]["inputs"]["positive_base"], "second")
        self.assertEqual(self.module.load_preset("corrupt")["metadata"]["sha256"], saved["metadata"]["sha256"])

    def test_validation_rejects_missing_output_and_ignores_disconnected_nodes(self):
        nodes = basic_nodes()
        del nodes["3"]
        with self.assertRaisesRegex(self.module.ScenePresetError, "保存元"):
            self.save("missing_output", nodes)

        nodes = basic_nodes()
        nodes["4"] = {"class_type": "ScenePrompter", "inputs": {}}
        saved = self.save("unused", nodes)
        self.assertSetEqual(set(saved["api_graph"]["output"]), {"1", "2", "3"})

    def test_save_prunes_disconnected_workflow_nodes_and_links(self):
        nodes = basic_nodes()
        nodes["12"] = {"class_type": "ScenePrompter", "inputs": {}}
        workflow = {
            "version": 1,
            "nodes": [
                {"id": 1, "type": "ScenePresetInput"},
                {"id": 2, "type": "ScenePrompter"},
                {"id": 3, "type": "ScenePresetOutput"},
                {"id": 12, "type": "ScenePrompter", "title": "パニック・恐怖"},
            ],
            "links": [
                [1, 1, 0, 2, 0, "SCENE_PROMPT"],
                [2, 2, 0, 3, 0, "SCENE_PROMPT"],
                [3, 12, 0, 12, 0, "SCENE_PROMPT"],
            ],
        }
        saved = self.save("connected_only", nodes, workflow=workflow)
        self.assertEqual([node["id"] for node in saved["workflow"]["nodes"]], [1, 2, 3])
        self.assertEqual([link[0] for link in saved["workflow"]["links"]], [1, 2])

    def test_save_keeps_consecutive_bypassed_nodes_and_cleans_excluded_slot_links(self):
        nodes = basic_nodes()
        nodes["5"] = nodes.pop("3")
        nodes["5"]["inputs"]["scene_prompt"] = ["2", 0]
        workflow = {
            "nodes": [
                {"id": 1, "type": "ScenePresetInput", "mode": 0, "inputs": [], "outputs": [{"links": [1]}]},
                {"id": 2, "type": "ScenePrompter", "mode": 0, "widgets_values": ["kept"], "inputs": [{"link": 1}], "outputs": [{"links": [2, 99]}]},
                {"id": 3, "type": "ScenePromptCounter", "mode": 4, "widgets_values": [7], "inputs": [{"link": 2}], "outputs": [{"links": [3]}]},
                {"id": 4, "type": "ScenePromptReverse", "mode": 4, "widgets_values": ["all"], "inputs": [{"link": 3}], "outputs": [{"links": [4]}]},
                {"id": 5, "type": "ScenePresetOutput", "mode": 0, "inputs": [{"link": 4}], "outputs": []},
                {"id": 99, "type": "KSampler", "inputs": [{"link": 99}], "outputs": []},
            ],
            "links": [
                [1, 1, 0, 2, 0, "SCENE_PROMPT"],
                [2, 2, 0, 3, 0, "SCENE_PROMPT"],
                [3, 3, 0, 4, 0, "SCENE_PROMPT"],
                [4, 4, 0, 5, 0, "SCENE_PROMPT"],
                [99, 2, 0, 99, 0, "SCENE_PROMPT"],
            ],
        }
        saved = self.save("bypass-chain", nodes, workflow=workflow, output_node_id="5")
        saved_nodes = {str(node["id"]): node for node in saved["workflow"]["nodes"]}
        self.assertSetEqual(set(saved_nodes), {"1", "2", "3", "4", "5"})
        self.assertEqual(saved_nodes["3"]["mode"], 4)
        self.assertEqual(saved_nodes["4"]["widgets_values"], ["all"])
        self.assertEqual([link[0] for link in saved["workflow"]["links"]], [1, 2, 3, 4])
        self.assertEqual(saved_nodes["2"]["outputs"][0]["links"], [2])

        resaved = self.save(
            "bypass-chain", saved["api_graph"]["output"], workflow=saved["workflow"], output_node_id="5",
        )
        restored = {str(node["id"]): node for node in resaved["workflow"]["nodes"]}
        self.assertEqual(restored["3"]["mode"], 4)
        self.assertEqual(restored["4"]["widgets_values"], ["all"])

    def test_save_keeps_active_merge_inputs_behind_a_bypass(self):
        nodes = basic_nodes()
        nodes["5"] = nodes.pop("3")
        nodes["5"]["inputs"]["scene_prompt"] = ["2", 0]
        workflow = {
            "nodes": [
                {"id": 1, "type": "ScenePresetInput"},
                {"id": 2, "type": "ScenePrompter"},
                {"id": 3, "type": "ScenePrompter", "mode": 0, "widgets_values": ["second input"]},
                {"id": 4, "type": "ScenePrompterMerge", "mode": 4},
                {"id": 5, "type": "ScenePresetOutput"},
            ],
            "links": [
                [1, 1, 0, 2, 0, "SCENE_PROMPT"],
                [2, 1, 0, 3, 0, "SCENE_PROMPT"],
                [3, 2, 0, 4, 0, "SCENE_PROMPT"],
                [4, 3, 0, 4, 1, "SCENE_PROMPT"],
                [5, 4, 0, 5, 0, "SCENE_PROMPT"],
            ],
        }
        saved = self.save("bypass-merge", nodes, workflow=workflow, output_node_id="5")
        self.assertSetEqual(
            {str(node["id"]) for node in saved["workflow"]["nodes"]}, {"1", "2", "3", "4", "5"}
        )
        self.assertNotIn("3", saved["api_graph"]["output"])
        self.assertEqual(next(node for node in saved["workflow"]["nodes"] if node["id"] == 4)["mode"], 4)

    def test_save_rejects_unsafe_workflow_only_node(self):
        nodes = basic_nodes()
        workflow = {
            "nodes": [
                {"id": 1, "type": "ScenePresetInput"},
                {"id": 2, "type": "ScenePrompter"},
                {"id": 3, "type": "ScenePresetOutput"},
                {"id": 4, "type": "KSampler", "mode": 4},
            ],
            "links": [
                [1, 1, 0, 2, 0, "SCENE_PROMPT"],
                [2, 2, 0, 4, 0, "SCENE_PROMPT"],
                [3, 4, 0, 3, 0, "SCENE_PROMPT"],
            ],
        }
        with self.assertRaisesRegex(self.module.ScenePresetError, "Preset内で使えません"):
            self.save("unsafe-bypass", nodes, workflow=workflow)

    def test_workflow_snapshot_ignores_muted_and_bypassed_references(self):
        workflow = {
            "nodes": [
                {"id": 10, "type": "ScenePresetReference", "mode": 4, "widgets_values": ["missing-bypass"]},
                {"id": 11, "type": "ScenePresetReference", "mode": 2, "widgets_values": ["missing-muted"]},
            ],
        }
        self.assertEqual(self.module._workflow_references(workflow), [])

    def test_save_uses_the_output_node_that_requested_the_save(self):
        nodes = basic_nodes("first")
        nodes["4"] = {
            "class_type": "ScenePrompter",
            "inputs": {
                **nodes["2"]["inputs"],
                "positive_base": "second",
                "scene_prompt": ["1", 0],
            },
        }
        nodes["5"] = {
            "class_type": "ScenePresetOutput",
            "inputs": {"scene_prompt": ["4", 0]},
        }
        saved = self.save("second_output", nodes, output_node_id="5")
        self.assertSetEqual(set(saved["api_graph"]["output"]), {"1", "4", "5"})
        self.assertEqual(saved["api_graph"]["output"]["4"]["inputs"]["positive_base"], "second")

    def test_validation_rejects_cycle_and_nonzero_output_index(self):
        nodes = basic_nodes()
        nodes["2"] = {
            "class_type": "ScenePrompterMerge",
            "inputs": {"scene_prompt1": ["1", 0], "scene_prompt2": ["4", 0]},
        }
        nodes["4"] = {"class_type": "ScenePath", "inputs": {"scene_prompt": ["2", 0]}}
        with self.assertRaisesRegex(self.module.ScenePresetError, "循環"):
            self.save("cycle", nodes)

        nodes = basic_nodes()
        nodes["3"]["inputs"]["scene_prompt"] = ["2", 1]
        with self.assertRaisesRegex(self.module.ScenePresetError, "出力0"):
            self.save("bad_output", nodes)

    def test_workflow_ignores_disconnected_execution_nodes_and_preserves_annotations(self):
        workflow = {
            "version": 1,
            "nodes": [
                {"id": 1, "type": "ScenePresetInput"},
                {"id": 2, "type": "ScenePrompter"},
                {"id": 3, "type": "ScenePresetOutput"},
                {"id": 90, "type": "Reroute"},
                {"id": 91, "type": "Note"},
                {"id": 92, "type": "KSampler"},
            ],
        }
        saved = self.save("workflow_side_effect", basic_nodes(), workflow=workflow)
        self.assertEqual([node["id"] for node in saved["workflow"]["nodes"]], [1, 2, 3, 90, 91])

    def test_workflow_rejects_type_mismatch_and_duplicate_in_the_selected_branch(self):
        connected = [
            {"id": 1, "type": "ScenePresetInput"},
            {"id": 2, "type": "ScenePrompter"},
            {"id": 3, "type": "ScenePresetOutput"},
        ]
        with self.assertRaisesRegex(self.module.ScenePresetError, "種類が一致"):
            self.save("workflow-type", basic_nodes(), workflow={"nodes": [
                connected[0], {"id": 2, "type": "ScenePath"}, connected[2],
            ]})
        with self.assertRaisesRegex(self.module.ScenePresetError, "重複"):
            self.save("workflow-duplicate", basic_nodes(), workflow={"nodes": [
                *connected, {"id": 2, "type": "ScenePrompter"},
            ]})

    def test_reference_plan_keeps_upstream_prompts_sources_and_queue_boundary(self):
        nodes = basic_nodes()
        nodes["4"] = {"class_type": "ScenePrompterQueue", "inputs": {"scene_prompt1": ["2", 0]}}
        nodes["3"]["inputs"]["scene_prompt"] = ["4", 0]
        self.save("expanded", nodes)
        outer = basic_nodes("outer")["2"]
        outer["inputs"].pop("scene_prompt")
        upstream = self.module._scene_node_value({"outside": outer}, "outside", {}, set())
        plan = self.module.expand_preset_reference("expanded", upstream, source_node_id="reference_20", source_node_name="Ref")
        self.assertEqual(plan["rows"][0]["row"]["positive_parts"], ["outer", "first"])
        self.assertTrue(plan["contains_queue_boundary"])
        self.assertIn("outside", plan["rows"][0]["row"]["source_node_ids"])
        self.assertIn("reference_20/2", plan["rows"][0]["row"]["source_node_ids"])
        self.assertEqual(plan["rows"][0]["row"]["source_node_names"]["reference_20"], "Ref")
        self.assertNotIn("expand", plan)
        source = self.module.expand_preset_reference("expanded")
        self.assertEqual(source["rows"][0]["row"]["positive_parts"], ["first"])

    def test_queue_matrix_merge_order_is_preserved_by_scene_nodes(self):
        matrix = self.module.SceneMatrix().build(
            json.dumps({"version": 1, "sets": [
                matrix_line("A", positive_parts=["a"]),
                matrix_line("B", positive_parts=["b"]),
            ]}),
        )[0]
        right = self.module.ScenePrompt().build(
            "Right", "right", "{\"version\":1,\"categories\":{}}", "", "{\"version\":1,\"categories\":{}}", "", 0, True,
        )[0]
        merged = self.module.ScenePromptMerge().merge(matrix, right)[0]
        queued = self.module.ScenePromptQueue().queue(scene_prompt1=merged, scene_prompt2=matrix)[0]
        labels = [item["row"]["labels"] for item in self.nodes.normalize_plan(queued)["rows"]]
        self.assertEqual(labels, [["A", "Right"], ["B", "Right"], ["A"], ["B"]])
        self.assertEqual(queued["total_images"], 4)

    def test_scene_dag_memo_evaluates_a_nine_node_shared_branch_once_each(self):
        source_inputs = {
            name: value for name, value in basic_nodes("root")["2"]["inputs"].items()
            if name != "scene_prompt"
        }
        nodes = {"1": {"class_type": "ScenePrompter", "inputs": source_inputs}}
        for index in range(2, 10):
            nodes[str(index)] = {
                "class_type": "ScenePrompterMerge",
                "inputs": {"scene_prompt1": [str(index - 1), 0], "scene_prompt2": [str(index - 1), 0]},
            }
        calls = []
        original_build = self.module.ScenePrompt.build
        original_merge = self.module.ScenePromptMerge.merge

        def count_build(instance, *args, **kwargs):
            calls.append("build")
            return original_build(instance, *args, **kwargs)

        def count_merge(instance, *args, **kwargs):
            calls.append("merge")
            return original_merge(instance, *args, **kwargs)

        with mock.patch.object(self.module.ScenePrompt, "build", count_build), mock.patch.object(
            self.module.ScenePromptMerge, "merge", count_merge
        ):
            self.module._scene_node_value(nodes, "9", {}, set())
        self.assertEqual(len(calls), 9)  # The un-memoized shared branch takes 2**9 - 1 evaluations.

    def test_nested_preset_evaluation_keeps_distinct_input_scopes(self):
        self.save("inner", basic_nodes("inner"))

        def outer_prompt(label):
            inputs = {
                name: value for name, value in basic_nodes(label)["2"]["inputs"].items()
                if name != "scene_prompt"
            }
            inputs["prompt_name"] = label
            return {"class_type": "ScenePrompter", "inputs": inputs}

        outer = {
            "1": outer_prompt("left"),
            "2": outer_prompt("right"),
            "3": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "inner", "scene_prompt": ["1", 0]}},
            "4": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "inner", "scene_prompt": ["2", 0]}},
            "5": {"class_type": "ScenePrompterQueue", "inputs": {"scene_prompt1": ["3", 0], "scene_prompt2": ["4", 0]}},
        }
        plan = self.module._scene_node_value(outer, "5", {"inner": self.module.load_preset("inner")}, set())
        self.assertEqual(
            [row["row"]["positive_parts"] for row in plan["rows"]],
            [["left", "inner"], ["right", "inner"]],
        )

    def test_preset_input_is_part_of_the_saved_preset_graph(self):
        nodes = {
            "1": {"class_type": "ScenePresetInput", "inputs": {}},
            "2": {
                "class_type": "SceneEmptyLatent",
                "inputs": {"scene_prompt": ["1", 0], "width": 832, "height": 1216, "batch_size": 2},
            },
            "3": {
                "class_type": "ScenePresetOutput",
                "inputs": {"scene_prompt": ["2", 0]},
            },
        }
        self.save("standalone", nodes)
        expanded = self.module.expand_preset_reference("standalone")
        self.assertEqual(expanded["rows"][0]["row"]["latent"], {"width": 832, "height": 1216, "batch_size": 2})

        result = self.module.snapshot_presets_for_run("standalone-run", graph({
            "10": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "standalone"}},
            "11": {"class_type": "ScenePrompterExpand", "inputs": {"scene_prompt": ["10", 0]}},
        }), "11")
        self.assertEqual(result["total_batches"], 1)
        self.assertEqual(result["total_images"], 2)

    def test_nested_cycle_is_rejected_when_snapshotting(self):
        a_nodes = basic_nodes()
        a_nodes["2"] = {"class_type": "ScenePresetReference", "inputs": {"preset_id": "preset_b", "scene_prompt": ["1", 0]}}
        b_nodes = basic_nodes()
        b_nodes["2"] = {"class_type": "ScenePresetReference", "inputs": {"preset_id": "preset_a", "scene_prompt": ["1", 0]}}
        for preset_id, nodes in (("preset_a", a_nodes), ("preset_b", b_nodes)):
            api_graph = graph(nodes)
            workflow = {"version": 1, "nodes": []}
            payload = {
                "schema_version": self.module.PRESET_SCHEMA_VERSION,
                "metadata": {
                    "preset_id": preset_id,
                    "name": preset_id,
                    "revision": 1,
                    "sha256": self.module._content_hash(api_graph, workflow),
                },
                "workflow": workflow,
                "api_graph": api_graph,
            }
            path = self.module._preset_path(preset_id)
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(json.dumps(payload), encoding="utf-8")
        with self.assertRaisesRegex(self.module.ScenePresetError, "循環"):
            self.module.snapshot_presets_for_run("run-cycle", graph({
                "10": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "preset_a"}},
                "11": {"class_type": "ScenePrompterExpand", "inputs": {"scene_prompt": ["10", 0]}},
            }), "11")

    def test_run_snapshot_is_fixed_after_later_save(self):
        self.save("fixed", basic_nodes("first"))
        self.module.snapshot_presets_for_run("run-fixed", graph({
            "10": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "fixed"}},
            "11": {"class_type": "ScenePrompterExpand", "inputs": {"scene_prompt": ["10", 0]}},
        }), "11")
        self.save("fixed", basic_nodes("second"))
        result = self.module.expand_preset_reference("fixed", run_handle="run-fixed")
        self.assertEqual(result["rows"][0]["row"]["positive_parts"], ["first"])
        self.module.release_scene_preset_snapshot("run-fixed")
        fresh = self.module.expand_preset_reference("fixed")
        self.assertEqual(fresh["rows"][0]["row"]["positive_parts"], ["second"])

    def test_expand_conversion_options_transform_preset_prompt_without_mutating_the_snapshot(self):
        preset_nodes = basic_nodes("preset_hair, (preset_weight:1.4)")
        preset_nodes["2"]["inputs"]["negative_base"] = "preset_hands, (bad_weight:1.2)"
        self.save("model-mode", preset_nodes)
        api_graph = graph({
            "20": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "model-mode"}},
            "21": {"class_type": "ScenePrompterExpand", "inputs": {"scene_prompt": ["20", 0]}},
        })
        run_handle = "model-mode-run"
        self.module.snapshot_presets_for_run(run_handle, api_graph, "21")
        plan = self.module.expand_preset_reference("model-mode", run_handle=run_handle, source_node_id="20")

        expected = {
            (False, False): ("preset_hair, (preset_weight:1.4)", "preset_hands, (bad_weight:1.2)"),
            (True, False): ("preset hair, (preset weight:1.4)", "preset hands, (bad weight:1.2)"),
            (False, True): ("preset_hair, (preset_weight:3)", "preset_hands, (bad_weight:2)"),
            (True, True): ("preset hair, (preset weight:3)", "preset hands, (bad weight:2)"),
        }
        for flags, prompts in expected.items():
            with self.subTest(flags=flags):
                expanded = self.nodes.ScenePromptExpand().expand(
                    current_index=0, seed_base=7, timestamp_dir=False, scene_prompt=plan,
                    replace_underscores=flags[0], convert_anima_weights=flags[1],
                )
                self.assertEqual(expanded[:2], prompts)
                self.assertEqual(expanded[2]["positive"], expanded[0])
                self.assertEqual(expanded[2]["negative"], expanded[1])
        self.assertEqual(plan["rows"][0]["row"]["positive_parts"], ["preset_hair", "(preset_weight:1.4)"])
        self.assertEqual(plan["rows"][0]["row"]["negative_parts"], ["preset_hands", "(bad_weight:1.2)"])
        self.assertEqual(preset_nodes["2"]["inputs"]["positive_base"], "preset_hair, (preset_weight:1.4)")
        self.assertEqual(preset_nodes["2"]["inputs"]["negative_base"], "preset_hands, (bad_weight:1.2)")
        self.module.release_scene_preset_snapshot(run_handle)

    def test_reverse_previous_treats_preset_reference_as_one_structural_node(self):
        child = basic_nodes("child_pos")
        child["2"]["inputs"]["negative_base"] = "child_neg"
        self.save("reverse-child", child)

        plan = self.module.expand_preset_reference("reverse-child", source_node_id="20")
        reversed_plan = self.nodes.ScenePromptReverse().reverse(plan, "直前のノード")[0]
        row = reversed_plan["rows"][0]["row"]
        self.assertEqual(row["positive_parts"], ["child_neg"])
        self.assertEqual(row["negative_parts"], ["child_pos"])

        outer_nodes = {
            "1": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "reverse-child"}},
            "2": {
                "class_type": "ScenePromptReverse",
                "inputs": {"scene_prompt": ["1", 0], "reverse_scope": "直前のノード"},
            },
        }
        nested = self.module._scene_node_value(
            outer_nodes,
            "2",
            {"reverse-child": self.module.load_preset("reverse-child")},
            set(),
        )
        nested_row = nested["rows"][0]["row"]
        self.assertEqual(nested_row["positive_parts"], ["child_neg"])
        self.assertEqual(nested_row["negative_parts"], ["child_pos"])

    def test_run_snapshot_never_falls_back_to_latest_preset(self):
        self.save("fixed", basic_nodes("first"))
        with self.assertRaisesRegex(self.module.ScenePresetError, "スナップショットがありません"):
            self.module.expand_preset_reference("fixed", ["outer", 0], "missing-run")

        self.module.snapshot_presets_for_run(
            "run-without-fixed",
            graph({
                "10": {"class_type": "ScenePresetInput", "inputs": {}},
                "11": {"class_type": "ScenePrompterExpand", "inputs": {"scene_prompt": ["10", 0]}},
            }),
            "11",
        )
        with self.assertRaisesRegex(self.module.ScenePresetError, "含まれていません"):
            self.module.expand_preset_reference("fixed", ["outer", 0], "run-without-fixed")

    def test_cancel_tombstone_rejects_snapshot_before_save(self):
        self.save("fixed", basic_nodes("first"))
        api_graph = graph({
            "10": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "fixed"}},
            "11": {"class_type": "ScenePrompterExpand", "inputs": {"scene_prompt": ["10", 0]}},
        })
        self.module.release_scene_preset_snapshot("cancelled-before-save")
        with self.assertRaisesRegex(self.module.ScenePresetError, "キャンセル"):
            self.module.snapshot_presets_for_run("cancelled-before-save", api_graph, "11")
        self.assertNotIn("cancelled-before-save", self.module._RUN_SNAPSHOTS)

    def test_cancel_race_releases_snapshot_after_resolve_has_started(self):
        self.save("fixed", basic_nodes("first"))
        api_graph = graph({
            "10": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "fixed"}},
            "11": {"class_type": "ScenePrompterExpand", "inputs": {"scene_prompt": ["10", 0]}},
        })
        started = threading.Event()
        continue_resolve = threading.Event()
        result = {}
        original = self.module._resolve_preset_tree

        def delayed_resolve(*args, **kwargs):
            started.set()
            self.assertTrue(continue_resolve.wait(2))
            return original(*args, **kwargs)

        self.module._resolve_preset_tree = delayed_resolve
        try:
            def resolve_snapshot():
                try:
                    result["value"] = self.module.snapshot_presets_for_run("race-run", api_graph, "11")
                except Exception as exc:
                    result["error"] = exc

            resolver = threading.Thread(target=resolve_snapshot)
            resolver.start()
            self.assertTrue(started.wait(2))
            releaser = threading.Thread(target=lambda: self.module.release_scene_preset_snapshot("race-run"))
            releaser.start()
            releaser.join(2)
            self.assertFalse(releaser.is_alive())
            continue_resolve.set()
            resolver.join(2)
        finally:
            self.module._resolve_preset_tree = original
        self.assertIsInstance(result.get("error"), self.module.ScenePresetError)
        self.assertNotIn("race-run", self.module._RUN_SNAPSHOTS)
        with self.assertRaisesRegex(self.module.ScenePresetError, "スナップショットがありません"):
            self.module.expand_preset_reference("fixed", ["outer", 0], "race-run")

    def test_cancelled_resolving_run_cannot_be_evicted_and_resurrected(self):
        self.save("fixed", basic_nodes("first"))
        api_graph = graph({
            "10": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "fixed"}},
            "11": {"class_type": "ScenePrompterExpand", "inputs": {"scene_prompt": ["10", 0]}},
        })
        started = threading.Event()
        continue_resolve = threading.Event()
        result = {}
        original = self.module._resolve_preset_tree

        def delayed_resolve(*args, **kwargs):
            started.set()
            self.assertTrue(continue_resolve.wait(2))
            return original(*args, **kwargs)

        self.module._resolve_preset_tree = delayed_resolve
        try:
            def resolve_snapshot():
                try:
                    result["value"] = self.module.snapshot_presets_for_run("protected-run", api_graph, "11")
                except Exception as exc:
                    result["error"] = exc

            resolver = threading.Thread(target=resolve_snapshot)
            resolver.start()
            self.assertTrue(started.wait(2))
            self.module.release_scene_preset_snapshot("protected-run")
            for index in range(300):
                self.module.release_scene_preset_snapshot(f"other-run-{index}")
            self.assertIn(("default", "protected-run"), self.module._CANCELLED_RUNS)
            continue_resolve.set()
            resolver.join(2)
        except Exception as exc:
            result["error"] = exc
        finally:
            self.module._resolve_preset_tree = original
        self.assertFalse(resolver.is_alive())
        self.assertNotIn(("default", "protected-run"), self.module._RUN_SNAPSHOTS)
        self.assertNotIn("value", result)
        self.assertIsInstance(result.get("error"), self.module.ScenePresetError)

    def test_preset_reference_supports_large_sibling_expansions(self):
        def sized_nodes(positive):
            nodes = basic_nodes(positive)
            previous = "2"
            for index in range(61):
                node_id = str(10 + index)
                nodes[node_id] = {
                    "class_type": "ScenePromptCounter",
                    "inputs": {"scene_prompt": [previous, 0], "count": 1},
                }
                previous = node_id
            nodes["3"]["inputs"]["scene_prompt"] = [previous, 0]
            return nodes

        self.save("left", sized_nodes("left"))
        self.save("right", sized_nodes("right"))
        api_graph = graph({
            "10": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "left"}},
            "20": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "right"}},
            "30": {
                "class_type": "ScenePrompterQueue",
                "inputs": {"scene_prompt1": ["10", 0], "scene_prompt2": ["20", 0]},
            },
            "40": {"class_type": "ScenePrompterExpand", "inputs": {"scene_prompt": ["30", 0]}},
        })
        snapshot = self.module.snapshot_presets_for_run("large-siblings", api_graph, "40")
        self.assertEqual([preset["preset_id"] for preset in snapshot["presets"]], ["left", "right"])

    def test_shared_nested_preset_keeps_independent_occurrence_sources(self):
        self.save("shared-child", basic_nodes("child"))
        parent = basic_nodes()
        parent["4"] = {
            "class_type": "ScenePresetReference",
            "inputs": {"preset_id": "shared-child", "scene_prompt": ["1", 0]},
        }
        parent["5"] = {
            "class_type": "ScenePresetReference",
            "inputs": {"preset_id": "shared-child", "scene_prompt": ["1", 0]},
        }
        parent["6"] = {
            "class_type": "ScenePrompterQueue",
            "inputs": {"scene_prompt1": ["4", 0], "scene_prompt2": ["5", 0]},
        }
        parent["3"]["inputs"]["scene_prompt"] = ["6", 0]
        self.save("shared-parent", parent)
        api_graph = graph({
            "10": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "shared-parent"}},
            "11": {"class_type": "ScenePrompterExpand", "inputs": {"scene_prompt": ["10", 0]}},
        })

        original_build = self.module.ScenePrompt.build
        build_calls = []

        def counted_build(instance, *args, **kwargs):
            build_calls.append(args)
            return original_build(instance, *args, **kwargs)

        with mock.patch.object(self.module.ScenePrompt, "build", counted_build):
            self.module.snapshot_presets_for_run("shared-evaluation", api_graph, "11")
        self.assertEqual(len(build_calls), 2)

    def test_preset_output_link_rejects_boolean_and_float_indexes(self):
        for name, invalid_index in (("boolean", False), ("float", 0.0)):
            nodes = basic_nodes()
            nodes["2"]["inputs"]["scene_prompt"] = ["1", invalid_index]
            with self.subTest(invalid_index=invalid_index):
                with self.assertRaisesRegex(self.module.ScenePresetError, "出力0だけ"):
                    self.save(f"invalid-output-{name}", nodes)

    def test_concurrent_preset_saves_cannot_commit_a_reference_cycle(self):
        self.save("a", basic_nodes("a"))
        self.save("b", basic_nodes("b"))

        def nodes_referencing(preset_id):
            nodes = basic_nodes()
            nodes["4"] = {
                "class_type": "ScenePresetReference",
                "inputs": {"preset_id": preset_id, "scene_prompt": ["1", 0]},
            }
            nodes["2"]["inputs"]["scene_prompt"] = ["4", 0]
            return nodes

        barrier = threading.Barrier(2)
        results = []

        def save_after_barrier(preset_id, target_id):
            barrier.wait(2)
            try:
                self.save(preset_id, nodes_referencing(target_id))
                results.append((preset_id, "saved"))
            except self.module.ScenePresetError:
                results.append((preset_id, "rejected"))

        workers = [
            threading.Thread(target=save_after_barrier, args=("a", "b")),
            threading.Thread(target=save_after_barrier, args=("b", "a")),
        ]
        for worker in workers:
            worker.start()
        for worker in workers:
            worker.join(2)
            self.assertFalse(worker.is_alive())

        self.assertEqual(sorted(status for _preset_id, status in results), ["rejected", "saved"])

    def test_snapshot_includes_all_references_in_sliced_prompt(self):
        self.save("reachable", basic_nodes("reachable"))
        api_graph = graph({
            "10": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "reachable"}},
            "11": {"class_type": "ScenePrompterExpand", "inputs": {"scene_prompt": ["10", 0]}},
            "20": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "missing_preset"}},
            "21": {"class_type": "ScenePrompterExpand", "inputs": {"scene_prompt": ["20", 0]}},
        })
        with self.assertRaisesRegex(self.module.ScenePresetResolutionError, "missing_preset"):
            self.module.snapshot_presets_for_run("run-closure", api_graph, "11")
        with self.assertRaisesRegex(self.module.ScenePresetResolutionError, "missing_preset") as error:
            self.module.snapshot_presets_for_run("run-other-closure", api_graph, "21")
        self.assertEqual(error.exception.node_id, "20")

    def test_snapshot_includes_disconnected_workflow_references(self):
        self.save("workflow_only", basic_nodes("workflow only"))
        outer_nodes = basic_nodes("outer")
        outer_nodes.pop("3")
        outer_nodes["11"] = {"class_type": "ScenePrompterExpand", "inputs": {"scene_prompt": ["2", 0]}}
        outer_nodes["12"] = {
            "class_type": "SceneSaveImage",
            "inputs": {
                "images": ["13", 0],
                "metadata_mode": "ワークフロー全体",
                "expand_preset_contents": True,
                "scene_info": ["11", 2],
            },
        }
        outer_nodes["13"] = {"class_type": "EmptyImage", "inputs": {"width": 16, "height": 16, "batch_size": 1, "color": 0}}
        api_graph = graph(outer_nodes)
        workflow = {
            "nodes": [
                {"id": 50, "type": "ScenePresetReference", "widgets_values": ["workflow_only"]},
            ],
            "links": [],
            "groups": [],
        }
        result = self.module.snapshot_presets_for_run(
            "workflow-only-run", api_graph, "11", workflow=workflow
        )
        self.assertEqual([item["preset_id"] for item in result["presets"]], ["workflow_only"])
        snapshots = self.module.snapshot_presets_for_metadata("workflow-only-run")
        self.assertIn("workflow_only", snapshots)
        self.assertEqual(snapshots, self.module._RUN_SNAPSHOTS[("default", "workflow-only-run")]["presets"])
        with self.assertRaises(TypeError):
            snapshots["workflow_only"] = {}
        self.save("workflow_only", basic_nodes("updated"))
        self.assertEqual(
            snapshots["workflow_only"]["api_graph"]["output"]["2"]["inputs"]["positive_base"],
            "workflow only",
        )

    def test_one_shot_full_save_snapshots_canvas_references_without_scene_info(self):
        self.save("workflow_only", basic_nodes("workflow only"))
        nodes = basic_nodes("outer")
        nodes["12"] = {
            "class_type": "SceneSaveImage",
            "inputs": {
                "images": ["13", 0],
                "metadata_mode": "ワークフロー全体",
                "expand_preset_contents": True,
            },
        }
        nodes["13"] = {
            "class_type": "EmptyImage",
            "inputs": {"width": 16, "height": 16, "batch_size": 1, "color": 0},
        }
        workflow = {
            "nodes": [
                {"id": 50, "type": "ScenePresetReference", "widgets_values": ["workflow_only"]},
            ],
            "links": [],
        }
        result = self.module.snapshot_presets_for_run(
            "one-shot-workflow-run", graph(nodes), workflow=workflow
        )
        self.assertEqual([item["preset_id"] for item in result["presets"]], ["workflow_only"])

    def test_batch_full_save_snapshots_canvas_presets_through_image_ancestry(self):
        self.save("canvas_only", basic_nodes("frozen canvas"))
        workflow = {"nodes": [{"id": 50, "type": "ScenePresetReference", "widgets_values": ["canvas_only"]}], "links": []}
        prompt_inputs = {name: value for name, value in basic_nodes("outer")["2"]["inputs"].items() if name != "scene_prompt"}
        for target, info, second_save, expected in (("2", None, False, True), ("5", None, False, False),
                                                    ("5", "2", False, True), ("5", None, True, True)):
            with self.subTest(target=target, info=info, second=second_save):
                nodes = {
                    "1": {"class_type": "ScenePrompter", "inputs": prompt_inputs},
                    "2": {"class_type": "ScenePrompterExpand", "inputs": {"scene_prompt": ["1", 0]}},
                    "5": {"class_type": "ScenePrompterExpand", "inputs": {"scene_prompt": ["1", 0]}},
                    "3": {"class_type": "ImageFromLatent", "inputs": {"samples": [target, 4]}},
                    "4": {"class_type": "SceneSaveImage", "inputs": {"images": ["3", 0], "metadata_mode": "ワークフロー全体", "expand_preset_contents": True}},
                }
                if info:
                    nodes["4"]["inputs"]["scene_info"] = [info, 2]
                if second_save:
                    nodes["6"] = {"class_type": "SceneSaveImage", "inputs": {"images": ["2", 4], "metadata_mode": "ワークフロー全体", "expand_preset_contents": True}}
                result = self.module.snapshot_presets_for_run(f"canvas-{target}-{info}-{second_save}", graph(nodes), "2", workflow=workflow)
                self.assertEqual([item["preset_id"] for item in result["presets"]], ["canvas_only"] if expected else [])

    def test_snapshot_ignores_disconnected_workflow_references_without_connected_full_save(self):
        workflow = {
            "nodes": [
                {"id": 50, "type": "ScenePresetReference", "widgets_values": ["missing"]},
            ],
            "links": [],
            "groups": [],
        }
        for label, save_inputs, expand_id in (
            ("no save", None, "2"),
            ("off", {"metadata_mode": "ワークフロー全体", "expand_preset_contents": False, "scene_info": ["2", 2]}, "2"),
            ("prompt only", {"metadata_mode": "プロンプトのみ", "expand_preset_contents": True, "scene_info": ["2", 2]}, "2"),
            ("execution path", {"metadata_mode": "生成経路ノードのみ", "expand_preset_contents": True, "scene_info": ["2", 2]}, "2"),
            ("other expand", {"metadata_mode": "ワークフロー全体", "expand_preset_contents": True, "scene_info": ["4", 2]}, "2"),
        ):
            with self.subTest(label=label):
                current_inputs = {
                    name: value for name, value in basic_nodes("current")["2"]["inputs"].items()
                    if name != "scene_prompt"
                }
                other_inputs = {
                    name: value for name, value in basic_nodes("other")["2"]["inputs"].items()
                    if name != "scene_prompt"
                }
                nodes = {
                    "1": {"class_type": "ScenePrompter", "inputs": current_inputs},
                    "2": {"class_type": "ScenePrompterExpand", "inputs": {"scene_prompt": ["1", 0]}},
                    "3": {"class_type": "ScenePrompter", "inputs": other_inputs},
                    "4": {"class_type": "ScenePrompterExpand", "inputs": {"scene_prompt": ["3", 0]}},
                }
                if save_inputs is not None:
                    nodes["9"] = {"class_type": "SceneSaveImage", "inputs": save_inputs}
                result = self.module.snapshot_presets_for_run(
                    f"workflow-ignore-{label}", graph(nodes), expand_id, workflow=workflow
                )
                self.assertEqual(result["presets"], [])

    def test_standard_queue_snapshot_covers_every_expand_branch(self):
        self.save("first", basic_nodes("first branch"))
        self.save("second", basic_nodes("second branch"))
        api_graph = graph({
            "10": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "first"}},
            "11": {"class_type": "ScenePrompterExpand", "inputs": {"scene_prompt": ["10", 0]}},
            "20": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "second"}},
            "21": {"class_type": "ScenePrompterExpand", "inputs": {"scene_prompt": ["20", 0]}},
        })

        snapshot = self.module.snapshot_presets_for_run("queue-run", api_graph)

        self.assertEqual({item["preset_id"] for item in snapshot["presets"]}, {"first", "second"})
        first = self.module.expand_preset_reference("first", run_handle="queue-run")
        second = self.module.expand_preset_reference("second", run_handle="queue-run")
        self.assertEqual(first["rows"][0]["row"]["positive_parts"], ["first branch"])
        self.assertEqual(second["rows"][0]["row"]["positive_parts"], ["second branch"])

    def test_nested_preset_failure_keeps_outer_reference_node_id(self):
        outer_nodes = basic_nodes()
        outer_nodes["2"] = {
            "class_type": "ScenePresetReference",
            "inputs": {"preset_id": "missing_nested", "scene_prompt": ["1", 0]},
        }
        with self.assertRaisesRegex(self.module.ScenePresetResolutionError, "missing_nested") as error:
            self.save("outer", outer_nodes)
        self.assertEqual(error.exception.node_id, "2")

    def test_save_reports_empty_reference_with_node_label_and_node_id(self):
        cases = (("custom", "参照先", "ノード「参照先」"), ("default", None, "ノード「Scene Preset Reference」"))
        for preset_id, title, expected_label in cases:
            with self.subTest(title=title):
                nodes = basic_nodes()
                reference = {
                    "class_type": "ScenePresetReference",
                    "inputs": {"preset_id": "", "scene_prompt": ["2", 0]},
                }
                if title:
                    reference["_meta"] = {"title": title}
                nodes["4"] = reference
                nodes["3"]["inputs"]["scene_prompt"] = ["4", 0]

                with self.assertRaises(self.module.ScenePresetResolutionError) as error:
                    self.save(f"empty-reference-{preset_id}", nodes)

                self.assertEqual(
                    str(error.exception),
                    f"Preset「empty-reference-{preset_id}」: {expected_label} でPresetが選択されていません。",
                )
                self.assertEqual(error.exception.node_id, "4")

    def test_save_rejects_runtime_invalid_count_with_node_id(self):
        nodes = basic_nodes()
        nodes["4"] = {
            "class_type": "ScenePromptCounter",
            "inputs": {"scene_prompt": ["2", 0], "count": "not-an-int"},
        }
        nodes["3"]["inputs"]["scene_prompt"] = ["4", 0]
        with self.assertRaisesRegex(self.module.ScenePresetResolutionError, "生成回数.*整数") as error:
            self.save("invalid_count", nodes)
        self.assertEqual(error.exception.node_id, "4")

    def test_nested_preset_paths_share_the_requested_run_timestamp(self):
        inner = basic_nodes("alpha")
        inner["4"] = {"class_type": "ScenePath", "inputs": {"path_name": "inside", "path_mode": self.nodes.PATH_DIRECTORY,
                       "folder_name_mode": "ノード名+タイムスタンプ", "scene_prompt": ["2", 0]}}
        inner["3"]["inputs"]["scene_prompt"] = ["4", 0]
        self.save("timestamp-inner", inner, user_id="alice")
        outer = basic_nodes()
        outer["2"] = {"class_type": "ScenePresetReference", "inputs": {"preset_id": "timestamp-inner", "scene_prompt": ["1", 0]}}
        outer["4"] = {"class_type": "ScenePath", "inputs": {"path_name": "outside", "path_mode": self.nodes.PATH_DIRECTORY,
                       "folder_name_mode": "タイムスタンプ", "scene_prompt": ["2", 0]}}
        outer["3"]["inputs"]["scene_prompt"] = ["4", 0]
        self.save("timestamp-outer", outer, user_id="alice")
        run_graph = graph({"10": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "timestamp-outer"}},
                           "11": {"class_type": "ScenePrompterExpand", "inputs": {"scene_prompt": ["10", 0]}}})
        runs = sys.modules[f"{self.module.__package__}.runs"]
        handle = runs.create_run_context("alice", continuous=True, path_timestamp="2026_1117_235959")
        try:
            self.module.snapshot_presets_for_run(handle, run_graph, "11", "alice")
            resolved = self.module._RUN_SNAPSHOTS[("alice", handle)]["presets"]
            with mock.patch.object(self.nodes, "datetime") as clock:
                clock.now.side_effect = AssertionError("nested preset must use its run context")
                for _ in range(2):
                    plan = self.module._scene_node_value(run_graph["output"], "10", resolved, set(), user_id="alice", run_handle=handle)
                    self.assertEqual(self.nodes.item_for_normalized_plan(plan, 0)["row"]["path_parts"],
                                     ["inside2026_1117_235959", "2026_1117_235959"])
        finally:
            self.module.release_scene_preset_snapshot(handle, "alice")
            runs.release_run_context(handle, "alice")

    def test_save_accepts_only_current_scene_path_choices_and_valid_numeric_range(self):
        choices = self.nodes.ScenePath.INPUT_TYPES()["required"]["path_mode"][0]
        for index, path_mode in enumerate(choices):
            nodes = basic_nodes()
            nodes["4"] = {
                "class_type": "ScenePath",
                "inputs": {"scene_prompt": ["2", 0], "path_name": "chapter", "path_mode": path_mode},
            }
            nodes["3"]["inputs"]["scene_prompt"] = ["4", 0]
            self.save(f"valid-path-mode-{index}", nodes)

        for path_mode in ("directory", "append", "broken"):
            nodes = basic_nodes()
            nodes["4"] = {
                "class_type": "ScenePath",
                "inputs": {"scene_prompt": ["2", 0], "path_name": "chapter", "path_mode": path_mode},
            }
            nodes["3"]["inputs"]["scene_prompt"] = ["4", 0]
            with self.subTest(path_mode=path_mode), self.assertRaises(self.module.ScenePresetResolutionError) as error:
                self.save(f"invalid-path-mode-{path_mode}", nodes)
            self.assertEqual(error.exception.node_id, "4")

        nodes = basic_nodes()
        nodes["4"] = {
            "class_type": "SceneEmptyLatent",
            "inputs": {"scene_prompt": ["2", 0], "width": 1, "height": 1216, "batch_size": 1},
        }
        nodes["3"]["inputs"]["scene_prompt"] = ["4", 0]
        with self.assertRaises(self.module.ScenePresetResolutionError) as error:
            self.save("invalid-latent-width", nodes)
        self.assertEqual(error.exception.node_id, "4")

    def test_nested_counter_chain_has_no_plugin_resolution_limit(self):
        previous_preset_id = None
        def counter_preset_nodes(nested_preset_id, counter_count=20):
            nodes = {"1": {"class_type": "ScenePresetInput", "inputs": {}}}
            source = ["1", 0]
            if nested_preset_id is not None:
                nodes["2"] = {
                    "class_type": "ScenePresetReference",
                    "inputs": {"preset_id": nested_preset_id, "scene_prompt": source},
                }
                source = ["2", 0]
            for counter_index in range(counter_count):
                node_id = str(10 + counter_index)
                nodes[node_id] = {
                    "class_type": "ScenePromptCounter",
                    "inputs": {"scene_prompt": source, "count": 1},
                }
                source = [node_id, 0]
            nodes["3"] = {"class_type": "ScenePresetOutput", "inputs": {"scene_prompt": source}}
            return nodes

        for preset_index in range(5):
            nodes = counter_preset_nodes(previous_preset_id)
            preset_id = f"nested-{preset_index}"
            self.write_preset_without_runtime_validation(preset_id, nodes)
            previous_preset_id = preset_id

        large_nodes = counter_preset_nodes(previous_preset_id, counter_count=30)
        saved = self.save("nested-large", large_nodes)
        self.assertEqual(saved["metadata"]["preset_id"], "nested-large")

        api_graph = graph({
            "100": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "nested-large"}},
            "101": {"class_type": "ScenePrompterExpand", "inputs": {"scene_prompt": ["100", 0]}},
        })
        snapshot = self.module.snapshot_presets_for_run("nested-large-run", api_graph, "101")
        self.assertEqual(snapshot["presets"][-1]["preset_id"], "nested-large")

    def test_more_than_64_nested_presets_resolve(self):
        previous_preset_id = None
        for index in range(100):
            nodes = {
                "1": {"class_type": "ScenePresetInput", "inputs": {}},
                "3": {"class_type": "ScenePresetOutput", "inputs": {"scene_prompt": ["1", 0]}},
            }
            if previous_preset_id is not None:
                nodes["2"] = {
                    "class_type": "ScenePresetReference",
                    "inputs": {"preset_id": previous_preset_id, "scene_prompt": ["1", 0]},
                }
                nodes["3"]["inputs"]["scene_prompt"] = ["2", 0]
            preset_id = f"deep-{index}"
            self.write_preset_without_runtime_validation(preset_id, nodes)
            previous_preset_id = preset_id

        api_graph = graph({
            "100": {"class_type": "ScenePresetReference", "inputs": {"preset_id": previous_preset_id}},
            "101": {"class_type": "ScenePrompterExpand", "inputs": {"scene_prompt": ["100", 0]}},
        })
        snapshot = self.module.snapshot_presets_for_run("deep-reference-run", api_graph, "101")
        self.assertEqual(len(snapshot["presets"]), 100)

    def test_snapshot_counts_outer_scene_nodes_with_nested_preset(self):
        self.save("nested-small", basic_nodes("nested"))

        def outer_graph(counter_count):
            nodes = {}
            previous = None
            for index in range(counter_count):
                node_id = f"outer-{index}"
                inputs = {"count": 1}
                if previous is not None:
                    inputs["scene_prompt"] = [previous, 0]
                nodes[node_id] = {"class_type": "ScenePromptCounter", "inputs": inputs}
                previous = node_id
            nodes["outer-reference"] = {
                "class_type": "ScenePresetReference",
                "inputs": {"preset_id": "nested-small", "scene_prompt": [previous, 0]},
            }
            nodes["outer-expand"] = {
                "class_type": "ScenePrompterExpand",
                "inputs": {"scene_prompt": ["outer-reference", 0]},
            }
            return graph(nodes)

        large = self.module.snapshot_presets_for_run(
            "outer-large", outer_graph(300), "outer-expand"
        )
        self.assertEqual([preset["preset_id"] for preset in large["presets"]], ["nested-small"])

    def test_nested_presets_resolve_with_the_request_user(self):
        inner = basic_nodes("alice-inner")
        outer = basic_nodes()
        outer["2"] = {
            "class_type": "ScenePresetReference",
            "inputs": {"preset_id": "inner", "scene_prompt": ["1", 0]},
        }
        self.save("inner", inner, user_id="alice")
        self.save("outer", outer, user_id="alice")
        self.save("inner", basic_nodes("bob-inner"), user_id="bob")
        self.save("outer", outer, user_id="bob")
        graph_data = graph({
            "10": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "outer"}},
            "11": {"class_type": "ScenePrompterExpand", "inputs": {"scene_prompt": ["10", 0]}},
        })
        runs = sys.modules[f"{self.module.__package__}.runs"]
        handle = runs.create_run_context("alice")
        self.module.snapshot_presets_for_run(handle, graph_data, "11", "alice")
        resolved = self.module._RUN_SNAPSHOTS[("alice", handle)]["presets"]
        value = self.module._scene_node_value(
            graph_data["output"], "10", resolved, set(), user_id="alice", run_handle=handle
        )
        self.assertEqual(value["rows"][0]["row"]["positive_parts"], ["alice-inner"])
        runs.release_run_context(handle, "alice")
        self.module.release_scene_preset_snapshot(handle, "alice")

    def test_reference_is_changed_is_read_only_for_run_and_snapshot_state(self):
        self.save("fixed", basic_nodes("first"), user_id="alice")
        graph_data = graph({
            "10": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "fixed"}},
            "11": {"class_type": "ScenePrompterExpand", "inputs": {"scene_prompt": ["10", 0]}},
        })
        runs = sys.modules[f"{self.module.__package__}.runs"]
        handle = runs.create_run_context("alice")
        try:
            self.module.snapshot_presets_for_run(handle, graph_data, "11", "alice")
            before_runs = copy.deepcopy(runs.RUN_CONTEXTS._entries)
            before_snapshots = copy.deepcopy(self.module._RUN_SNAPSHOTS)
            first = self.module.ScenePresetReference.IS_CHANGED("fixed", run_handle=handle)
            second = self.module.ScenePresetReference.IS_CHANGED("fixed", run_handle=handle)
            self.assertEqual(first, second)
            sha256 = before_snapshots[("alice", handle)]["presets"]["fixed"]["metadata"]["sha256"]
            self.assertEqual(first, f"fixed:{sha256}:{handle}:{((False,) * 10, ())}")
            self.assertEqual(runs.RUN_CONTEXTS._entries, before_runs)
            self.assertEqual(self.module._RUN_SNAPSHOTS, before_snapshots)
        finally:
            runs.release_run_context(handle, "alice")
            self.module.release_scene_preset_snapshot(handle, "alice")

    def test_preset_graph_accepts_more_than_128_nodes(self):
        nodes = basic_nodes()
        previous = "2"
        for index in range(200):
            node_id = str(10 + index)
            nodes[node_id] = {
                "class_type": "ScenePromptCounter",
                "inputs": {"scene_prompt": [previous, 0], "count": 1},
            }
            previous = node_id
        nodes["3"]["inputs"]["scene_prompt"] = [previous, 0]
        saved = self.save("large-graph", nodes)
        self.assertEqual(saved["metadata"]["preset_id"], "large-graph")

    def test_long_linear_preset_has_no_plugin_node_limit(self):
        nodes = basic_nodes()
        previous = "2"
        counter_count = 300
        for index in range(counter_count):
            node_id = str(10 + index)
            nodes[node_id] = {
                "class_type": "ScenePromptCounter",
                "inputs": {"scene_prompt": [previous, 0], "count": 1},
            }
            previous = node_id
        nodes["3"]["inputs"]["scene_prompt"] = [previous, 0]

        saved = self.save("linear-large", nodes)
        self.assertEqual(saved["metadata"]["preset_id"], "linear-large")

    def test_repeated_resolve_keeps_the_first_snapshot_and_response(self):
        self.save("fixed", basic_nodes("first"))
        api_graph = graph({
            "10": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "fixed"}},
            "11": {"class_type": "ScenePrompterExpand", "inputs": {"scene_prompt": ["10", 0]}},
        })
        first = self.module.snapshot_presets_for_run("same-run", api_graph, "11")
        self.assertNotIn("revision", first["presets"][0])
        self.save("fixed", basic_nodes("second"))
        second = self.module.snapshot_presets_for_run("same-run", api_graph, "11")
        self.assertEqual(second, first)
        snapshot = self.module._snapshot_preset("same-run", "fixed")
        self.assertNotIn("revision", snapshot["metadata"])
        self.assertEqual(snapshot["metadata"]["sha256"], first["presets"][0]["sha256"])
        self.assertEqual(snapshot["api_graph"]["output"]["2"]["inputs"]["positive_base"], "first")
        next_run = self.module.snapshot_presets_for_run("next-run", api_graph, "11")
        self.assertNotIn("preset_graphs", next_run)
        self.assertNotIn("preset_graphs", self.module._RUN_SNAPSHOTS[("default", "next-run")]["response"])
        self.assertEqual(
            self.module._snapshot_preset("next-run", "fixed")["api_graph"]["output"]["2"]["inputs"]["positive_base"],
            "second",
        )

    def test_concurrent_resolve_publishes_one_valid_snapshot(self):
        self.save("fixed", basic_nodes("first"))
        api_graph = graph({
            "10": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "fixed"}},
            "11": {"class_type": "ScenePrompterExpand", "inputs": {"scene_prompt": ["10", 0]}},
        })
        barrier = threading.Barrier(2)
        original = self.module._resolve_preset_tree

        def delayed_resolve(*args, **kwargs):
            barrier.wait(2)
            return original(*args, **kwargs)

        self.module._resolve_preset_tree = delayed_resolve
        results = []
        errors = []

        def resolve_snapshot():
            try:
                results.append(self.module.snapshot_presets_for_run("concurrent-run", api_graph, "11"))
            except Exception as exc:
                errors.append(exc)

        try:
            workers = [threading.Thread(target=resolve_snapshot) for _ in range(2)]
            for worker in workers:
                worker.start()
            for worker in workers:
                worker.join(2)
                self.assertFalse(worker.is_alive())
        finally:
            self.module._resolve_preset_tree = original

        self.assertEqual(errors, [])
        self.assertEqual(results[0], results[1])
        self.assertEqual(len(self.module._RUN_SNAPSHOTS), 1)
        self.assertEqual(self.module._RUN_SNAPSHOTS[("default", "concurrent-run")]["response"], results[0])

    def test_unlinked_expand_run_is_snapshotted_and_cannot_be_reused_after_release(self):
        api_graph = graph({
            "11": {"class_type": "ScenePrompterExpand", "inputs": {}},
        })
        first = self.module.snapshot_presets_for_run("unlinked-run", api_graph, "11")
        second = self.module.snapshot_presets_for_run("unlinked-run", api_graph, "11")
        self.assertEqual(second, first)
        self.assertTrue(self.module.release_scene_preset_snapshot("unlinked-run"))
        with self.assertRaisesRegex(self.module.ScenePresetError, "キャンセル"):
            self.module.snapshot_presets_for_run("unlinked-run", api_graph, "11")

    def test_empty_top_level_reference_keeps_its_node_id(self):
        api_graph = graph({
            "51": {"class_type": "ScenePresetReference", "inputs": {"preset_id": ""}},
            "52": {"class_type": "ScenePrompterExpand", "inputs": {"scene_prompt": ["51", 0]}},
        })
        with self.assertRaisesRegex(self.module.ScenePresetResolutionError, "preset_id") as error:
            self.module.snapshot_presets_for_run("run-empty-reference", api_graph, "52")
        self.assertEqual(error.exception.node_id, "51")

    def test_lists_saved_presets(self):
        self.save("zeta", basic_nodes(), "Zeta")
        self.save("alpha", basic_nodes(), "Alpha")
        listed = self.module.list_presets()
        self.assertEqual(
            [item["metadata"]["preset_id"] for item in listed["presets"]],
            ["alpha", "zeta"],
        )
        self.assertEqual(listed["errors"], [])

    def test_preset_id_has_no_plugin_fixed_character_limit(self):
        preset_id = "preset_" + ("a" * 120)
        saved = self.save(preset_id, basic_nodes("long"))
        self.assertEqual(saved["metadata"]["preset_id"], preset_id)
        self.assertEqual(self.module.load_preset(preset_id)["metadata"]["preset_id"], preset_id)

    def test_list_skips_corrupt_preset_and_keeps_valid_entries(self):
        self.save("valid", basic_nodes(), "Valid")
        broken = self.module._preset_path("broken")
        broken.parent.mkdir(parents=True, exist_ok=True)
        broken.write_text("{not json", encoding="utf-8")
        listed = self.module.list_presets()
        self.assertEqual([item["metadata"]["preset_id"] for item in listed["presets"]], ["valid"])
        self.assertEqual([item["preset_id"] for item in listed["errors"]], ["broken"])

    def test_real_scene_executor_keeps_matrix_merge_queue_path_latent_and_primitive_count(self):
        nodes = basic_nodes("left")
        nodes["4"] = {
            "class_type": "SceneMatrix",
            "inputs": {
                "matrix_json": json.dumps({
                    "version": 1,
                    "sets": [
                        matrix_line("A", positive_parts=["a"]),
                        matrix_line("B", positive_parts=["b"]),
                    ],
                }),
                "scene_prompt": ["2", 0],
            },
        }
        nodes["5"] = {
            "class_type": "ScenePrompter",
            "inputs": {
                "prompt_name": "right",
                "positive_base": "right",
                "positive_json": "{\"version\":1,\"categories\":{}}",
                "negative_base": "",
                "negative_json": "{\"version\":1,\"categories\":{}}",
                "category_order": "",
                "seed": 0,
                "randomize": True,
            },
        }
        nodes["6"] = {"class_type": "ScenePrompterMerge", "inputs": {"scene_prompt1": ["4", 0], "scene_prompt2": ["5", 0]}}
        nodes["7"] = {"class_type": "ScenePromptCounter", "inputs": {"scene_prompt": ["6", 0], "count": 2}}
        nodes["8"] = {"class_type": "ScenePath", "inputs": {"scene_prompt": ["7", 0], "path_name": "preset_path", "path_mode": self.nodes.PATH_DIRECTORY}}
        nodes["9"] = {"class_type": "SceneEmptyLatent", "inputs": {"scene_prompt": ["8", 0], "width": 832, "height": 1216, "batch_size": 1}}
        nodes["10"] = {"class_type": "ScenePrompterQueue", "inputs": {"scene_prompt1": ["9", 0], "scene_prompt2": ["4", 0]}}
        nodes["3"]["inputs"]["scene_prompt"] = ["10", 0]
        self.save("integrated", nodes)
        expanded = self.module.expand_preset_reference("integrated")
        self.assertEqual(expanded["stats"]["total_images"], 6)
        self.assertEqual(expanded["rows"][0]["row"]["latent"], {"width": 832, "height": 1216, "batch_size": 1})
        api_graph = graph({
            "20": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "integrated"}},
            "21": {"class_type": "PrimitiveInt", "inputs": {"value": 3}},
            "22": {"class_type": "ScenePromptCounter", "inputs": {"scene_prompt": ["20", 0], "count": ["21", 0]}},
            "23": {"class_type": "ScenePrompterExpand", "inputs": {"scene_prompt": ["22", 0]}},
        })
        result = self.module.snapshot_presets_for_run("run-integrated", api_graph, "23")
        self.assertEqual(result["total_images"], 18)
        scene = self.module._scene_node_value(
            api_graph["output"], "22", {"integrated": self.module.load_preset("integrated")}, set()
        )
        self.assertEqual(scene["total_images"], 18)
        self.assertEqual(
            [item["row"]["labels"] for item in scene["rows"]],
            [["Preset prompt", "A", "right"], ["Preset prompt", "B", "right"], ["Preset prompt", "A"], ["Preset prompt", "B"]],
        )
        self.assertEqual(scene["rows"][0]["row"]["path_parts"], ["preset_path"])
        self.assertEqual(scene["rows"][0]["row"]["latent"], {"width": 832, "height": 1216, "batch_size": 1})

    def test_expanded_queue_matrix_lineage_drives_selected_save_path(self):
        nodes = {
            "1": {"class_type": "ScenePresetInput", "inputs": {}},
            "2": {"class_type": "ScenePrompter", "inputs": {**basic_nodes("left")["2"]["inputs"], "prompt_name": "left", "scene_prompt": ["1", 0]}},
            "3": {"class_type": "ScenePrompter", "inputs": {**basic_nodes("right")["2"]["inputs"], "prompt_name": "right", "scene_prompt": ["1", 0]}},
            "4": {"class_type": "SceneMatrix", "inputs": {
                "scene_prompt": ["2", 0],
                "matrix_json": json.dumps({"version": 1, "sets": [matrix_line("A"), matrix_line("B")]})}},
            "5": {"class_type": "ScenePrompterQueue", "inputs": {"scene_prompt1": ["4", 0], "scene_prompt2": ["3", 0]}},
            "6": {"class_type": "ScenePresetOutput", "inputs": {"preset_id": "lineage", "preset_name": "Lineage", "scene_prompt": ["5", 0]}},
        }
        preset_workflow = {
            "version": 1,
            "nodes": [
                {
                    "id": int(node_id),
                    "type": node["class_type"],
                    "pos": [int(node_id) * 100, 0],
                    "inputs": [],
                    "outputs": [],
                }
                for node_id, node in nodes.items()
            ],
            "links": [],
        }
        self.save("lineage", nodes, output_node_id="6", workflow=preset_workflow)
        outer_graph = graph({
            "20": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "lineage"}},
            "21": {"class_type": "ScenePrompterExpand", "inputs": {"scene_prompt": ["20", 0]}},
            "30": {"class_type": "EmptyImage", "inputs": {"width": 16, "height": 16, "batch_size": 1, "color": 0}},
            "9": {"class_type": "SceneSaveImage", "inputs": {
                "images": ["30", 0],
                "metadata_mode": self.nodes.SAVE_METADATA_EXECUTION_PATH,
                "expand_preset_contents": True,
                "scene_info": ["21", 2],
            }},
        })
        runs = sys.modules[f"{self.module.__package__}.runs"]
        run_handle = runs.create_run_context("default")
        self.module.snapshot_presets_for_run(run_handle, outer_graph, "21")
        plan = self.module.expand_preset_reference("lineage", run_handle=run_handle, source_node_id="20")
        info = self.nodes.ScenePromptExpand().expand(
            current_index=2,
            timestamp_dir=False,
            scene_prompt=plan,
            unique_id="21",
        )[2]
        self.assertIn("20/3", info["source_node_ids"])
        self.assertNotIn("20/2", info["source_node_ids"])
        self.assertNotIn("20/4", info["source_node_ids"])
        workflow = {
            "nodes": [
                {"id": 20, "type": "ScenePresetReference", "widgets_values": ["lineage"]},
                {"id": 21, "type": "ScenePrompterExpand", "widgets_values": []},
                {"id": 30, "type": "EmptyImage", "widgets_values": []},
                {"id": 9, "type": "SceneSaveImage", "widgets_values": []},
            ],
            "links": [],
        }
        _expanded_prompt, _expanded_workflow, aliases = self.preset_metadata.expand_preset_references(
            outer_graph["output"], workflow, self.module.snapshot_presets_for_metadata(run_handle)
        )
        selected_ids = {
            node_id for node_id, source_id in aliases.items()
            if source_id in info["source_node_ids"]
        }
        selected_sources = {aliases[node_id] for node_id in selected_ids}
        self.assertIn("20/3", selected_sources)
        self.assertNotIn("20/2", selected_sources)
        self.assertNotIn("20/4", selected_sources)

        matrix_info = self.nodes.ScenePromptExpand().expand(
            current_index=0,
            timestamp_dir=False,
            scene_prompt=plan,
            unique_id="21",
        )[2]
        matrix_info["run_handle"] = run_handle
        self.assertIn("20/2", matrix_info["source_node_ids"])
        self.assertIn("20/4", matrix_info["source_node_ids"])
        self.assertNotIn("20/3", matrix_info["source_node_ids"])
        saved_prompt, saved_extra = self.nodes._metadata_for_save_mode(
            outer_graph["output"],
            {"workflow": workflow},
            "9",
            self.nodes.SAVE_METADATA_EXECUTION_PATH,
            matrix_info,
            True,
        )
        names = {
            node.get("inputs", {}).get("prompt_name")
            for node in saved_prompt.values()
            if node.get("class_type") == "ScenePrompter"
        }
        self.assertIn("left", names)
        self.assertNotIn("right", names)
        self.assertIn("SceneMatrix", {node["class_type"] for node in saved_prompt.values()})
        self.assertEqual(
            {str(node["id"]) for node in saved_extra["workflow"]["nodes"]},
            set(saved_prompt),
        )
        runs.release_run_context(run_handle, "default")
        self.module.release_scene_preset_snapshot(run_handle)

    def test_expanded_preset_keeps_both_models_and_physical_ancestor(self):
        prompt_inputs = basic_nodes()["2"]["inputs"]
        preset_nodes = {
            "1": {"class_type": "ScenePresetInput", "inputs": {}},
            "2": {"class_type": "ScenePrompter", "inputs": {**prompt_inputs, "prompt_name": "left", "scene_prompt": ["1", 0]}},
            "3": {"class_type": "ScenePrompter", "inputs": {**prompt_inputs, "prompt_name": "right", "scene_prompt": ["1", 0]}},
            "4": {"class_type": "CheckpointLoaderSimple", "inputs": {}},
            "5": {"class_type": "CheckpointLoaderSimple", "inputs": {}},
            "6": {"class_type": "SceneApplyModel", "inputs": {
                "scene_prompt": ["2", 0], "model": ["4", 0], "clip": ["4", 1], "vae": ["4", 2],
            }},
            "7": {"class_type": "SceneApplyModel", "inputs": {
                "scene_prompt": ["3", 0], "model": ["5", 0], "clip": ["5", 1], "vae": ["5", 2],
            }},
            "8": {"class_type": "ScenePrompterMerge", "inputs": {
                "scene_prompt1": ["6", 0], "scene_prompt2": ["7", 0],
            }},
            "9": {"class_type": "ScenePresetOutput", "inputs": {"scene_prompt": ["8", 0]}},
        }
        preset_workflow = {
            "nodes": [
                {"id": int(node_id), "type": node["class_type"], "inputs": [], "outputs": []}
                for node_id, node in preset_nodes.items()
            ] + [{"id": 10, "type": "Reroute", "inputs": [], "outputs": []}],
            # The canvas-only reroute is physically on the same selected path.
            "links": [[1, 10, 0, 7, 0, "SCENE_PROMPT"]],
            "groups": [],
        }
        snapshot = {"api_graph": graph(preset_nodes), "workflow": preset_workflow}
        outer_prompt = {
            "20": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "model-branches"}},
            "21": {"class_type": "ScenePrompterExpand", "inputs": {"scene_prompt": ["20", 0]}},
            "30": {"class_type": "EmptyImage", "inputs": {}},
            "9": {"class_type": "SceneSaveImage", "inputs": {"images": ["30", 0], "scene_info": ["21", 2]}},
        }
        outer_workflow = {
            "nodes": [
                {"id": int(node_id), "type": node["class_type"], "inputs": [], "outputs": []}
                for node_id, node in outer_prompt.items()
            ],
            "links": [[1, 20, 0, 21, 0, "SCENE_PROMPT"], [2, 30, 0, 9, 0, "IMAGE"], [3, 21, 2, 9, 1, "SCENE_SAVE_INFO"]],
            "groups": [],
        }
        _expanded_prompt, _expanded_workflow, aliases = self.preset_metadata.expand_preset_references(
            outer_prompt, outer_workflow, {"model-branches": snapshot}, retain_inputs=True,
        )
        by_alias = {alias: node_id for node_id, alias in aliases.items()}
        physical_id = str(next(node["id"] for node in _expanded_workflow["nodes"] if node.get("type") == "Reroute"))
        runs = sys.modules[f"{self.module.__package__}.runs"]
        run_handle = runs.create_run_context("default")
        try:
            with mock.patch.object(self.module, "snapshot_presets_for_metadata", return_value={"model-branches": snapshot}):
                saved_prompt, saved_extra = self.nodes._metadata_for_save_mode(
                    outer_prompt,
                    {"workflow": outer_workflow},
                    "9",
                    self.nodes.SAVE_METADATA_EXECUTION_PATH,
                    {"run_handle": run_handle, "source_node_ids": ["20/2", "20/6", "20/3", "20/7", "20/8", "21"]},
                    True,
                )
        finally:
            runs.release_run_context(run_handle, "default")

        for model_alias, loader_alias in (("20/6", "20/4"), ("20/7", "20/5")):
            self.assertEqual(saved_prompt[by_alias[model_alias]]["class_type"], "SceneApplyModel")
            self.assertEqual(saved_prompt[by_alias[model_alias]]["inputs"]["model"], [by_alias[loader_alias], 0])
        self.assertEqual(saved_prompt[by_alias["20/8"]]["inputs"]["scene_prompt1"], [by_alias["20/6"], 0])
        self.assertEqual(saved_prompt[by_alias["20/8"]]["inputs"]["scene_prompt2"], [by_alias["20/7"], 0])
        plan = self.module._scene_node_value(saved_prompt, by_alias["20/8"], {}, set())
        self.assertEqual(self.nodes.item_for_normalized_plan(plan, 0)["row"]["model_links"],
                         {"model": [by_alias["20/5"], 0], "clip": [by_alias["20/5"], 1], "vae": [by_alias["20/5"], 2]})
        saved_workflow = saved_extra["workflow"]
        saved_ids = {str(node["id"]) for node in saved_workflow["nodes"]}
        self.assertEqual(saved_ids, set(saved_prompt) | {physical_id})
        self.assertTrue(all(
            str(link[1]) in saved_ids and str(link[3]) in saved_ids
            for link in saved_workflow["links"]
        ))

    def test_snapshot_uses_real_scene_nodes_for_expand_total(self):
        nodes = basic_nodes()
        nodes["4"] = {
            "class_type": "SceneMatrix",
            "inputs": {
                "matrix_json": json.dumps({
                    "version": 1,
                    "sets": [
                        matrix_line("A"),
                        matrix_line("B"),
                    ],
                }),
                "scene_prompt": ["2", 0],
            },
        }
        nodes["5"] = {"class_type": "ScenePresetOutput", "inputs": {"scene_prompt": ["4", 0]}}
        del nodes["3"]
        self.save("total", nodes, output_node_id="5")
        api_graph = graph({
            "10": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "total"}},
            "11": {"class_type": "ScenePrompterExpand", "inputs": {"scene_prompt": ["10", 0]}},
        })
        result = self.module.snapshot_presets_for_run("run-total", api_graph, "11")
        self.assertEqual(result["total_images"], 2)

    def test_presets_and_run_snapshots_are_isolated_by_user(self):
        self.save("shared", basic_nodes("alice"), user_id="alice")
        self.save("shared", basic_nodes("bob"), user_id="bob")
        self.assertEqual(self.module.load_preset("shared", "alice")["api_graph"]["output"]["2"]["inputs"]["positive_base"], "alice")
        self.assertEqual(self.module.load_preset("shared", "bob")["api_graph"]["output"]["2"]["inputs"]["positive_base"], "bob")

        graph_data = graph({"11": {"class_type": "ScenePrompterExpand", "inputs": {}}})
        self.module.snapshot_presets_for_run("same-run", graph_data, "11", "alice")
        self.module.snapshot_presets_for_run("same-run", graph_data, "11", "bob")
        self.assertIn(("alice", "same-run"), self.module._RUN_SNAPSHOTS)
        self.assertIn(("bob", "same-run"), self.module._RUN_SNAPSHOTS)

    def test_snapshot_cache_keeps_active_entries_until_release(self):
        self.module._RUN_SNAPSHOTS.clear()
        self.module._CANCELLED_RUNS.clear()
        try:
            graph_data = graph({"11": {"class_type": "ScenePrompterExpand", "inputs": {}}})
            self.module.snapshot_presets_for_run("one", graph_data, "11")
            self.module.snapshot_presets_for_run("two", graph_data, "11")
            self.module.snapshot_presets_for_run("one", graph_data, "11")
            self.module.snapshot_presets_for_run("three", graph_data, "11")
            self.assertIn(("default", "one"), self.module._RUN_SNAPSHOTS)
            self.assertIn(("default", "two"), self.module._RUN_SNAPSHOTS)
            self.assertIn(("default", "three"), self.module._RUN_SNAPSHOTS)
            for run_id in ("cancel-one", "cancel-two", "cancel-three"):
                self.module.release_scene_preset_snapshot(run_id)
            self.assertEqual(list(self.module._CANCELLED_RUNS), [
                ("default", "cancel-one"), ("default", "cancel-two"), ("default", "cancel-three")
            ])
        finally:
            self.module._RUN_SNAPSHOTS.clear()
            self.module._CANCELLED_RUNS.clear()

    def test_preset_node_rejects_missing_run_handle(self):
        self.save("standalone", basic_nodes())
        with self.assertRaisesRegex(ValueError, "実行コンテキスト"):
            self.module.ScenePresetReference().expand("standalone")
        with self.assertRaisesRegex(ValueError, "実行コンテキスト"):
            self.module.ScenePresetReference().expand("standalone", run_handle="forged")

    def test_preset_source_name_uses_saved_input_then_title_then_display_name(self):
        self.assertEqual(
            self.module._source_node_name({"class_type": "ScenePrompter", "inputs": {"source_node_name": "Stored"}, "_meta": {"title": "Title"}}),
            "Stored",
        )
        self.assertEqual(
            self.module._source_node_name({"class_type": "ScenePrompter", "inputs": {}, "_meta": {"title": "Title"}}),
            "Title",
        )
        self.assertEqual(self.module._source_node_name({"class_type": "ScenePrompter", "inputs": {}}), "Scene Prompt")


if __name__ == "__main__":
    unittest.main()
