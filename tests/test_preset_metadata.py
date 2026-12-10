import copy
import importlib
import json
import sys
import tempfile
import time
import types
import unittest
from pathlib import Path
from unittest import mock

from PIL import Image

from comfy_stubs import install_comfy_execution_stub, install_torch_stub


torch = install_torch_stub()
ROOT = Path(__file__).resolve().parents[1]
PACKAGE_ROOT = ROOT / "scene_prompt_tools"


def install_stubs(root):
    install_comfy_execution_stub()
    comfy = types.ModuleType("comfy")
    model_management = types.ModuleType("comfy.model_management")
    model_management.intermediate_device = lambda: "cpu"
    model_management.intermediate_dtype = lambda: torch.float32
    cli_args = types.ModuleType("comfy.cli_args")
    cli_args.args = types.SimpleNamespace(disable_metadata=False)
    comfy.model_management = model_management
    folder_paths = types.ModuleType("folder_paths")
    folder_paths.get_output_directory = lambda: str(root / "output")
    folder_paths.get_user_directory = lambda: str(root / "user")
    folder_paths.get_public_user_directory = lambda user_id: str(root / "user" / user_id)
    folder_paths.get_system_user_directory = lambda name: str(root / "user" / "__system__" / name)
    sys.modules.update({
        "comfy": comfy,
        "comfy.model_management": model_management,
        "comfy.cli_args": cli_args,
        "folder_paths": folder_paths,
    })


def load_modules(root):
    install_stubs(root)
    package_name = "scene_preset_metadata_test"
    for module_name in list(sys.modules):
        if module_name == package_name or module_name.startswith(f"{package_name}."):
            del sys.modules[module_name]
    package = types.ModuleType(package_name)
    package.__path__ = [str(PACKAGE_ROOT)]
    sys.modules[package_name] = package
    return {
        name: importlib.import_module(f"{package_name}.{name}")
        for name in ("nodes", "presets", "runs", "preset_metadata")
    }


def scene_prompt(name, upstream=None):
    inputs = {
        "prompt_name": name,
        "positive_base": name,
        "positive_json": '{"version":1,"categories":{}}',
        "negative_base": "",
        "negative_json": '{"version":1,"categories":{}}',
        "category_order": "",
        "seed": 0,
        "randomize": True,
    }
    if upstream:
        inputs["scene_prompt"] = upstream
    return {"class_type": "ScenePrompter", "inputs": inputs}


def preset(preset_id, nodes, workflow_nodes):
    return {
        "schema_version": 1,
        "metadata": {"preset_id": preset_id, "name": preset_id, "revision": 1, "sha256": "snapshot"},
        "api_graph": {"output": nodes},
        "workflow": {"nodes": workflow_nodes, "links": [], "groups": [], "last_node_id": 30, "last_link_id": 20},
    }


def workflow_node(node_id, node_type, position, inputs=(), outputs=1):
    return {
        "id": int(node_id),
        "type": node_type,
        "pos": list(position),
        "size": [220, 120],
        "flags": {},
        "order": 0,
        "mode": 0,
        "properties": {},
        "inputs": [{"name": name, "type": "SCENE_PROMPT", "link": None} for name in inputs],
        "outputs": [{"name": "scene_prompt", "type": "SCENE_PROMPT", "links": []} for _ in range(outputs)],
        "widgets_values": [node_type],
    }


def outer_workflow(prompt):
    result = []
    for index, (node_id, node) in enumerate(prompt.items()):
        inputs = tuple(node.get("inputs", {}))
        result.append(workflow_node(node_id, node["class_type"], [index * 150, index * 50], inputs))
    return {"nodes": result, "links": [], "groups": [], "last_node_id": 9, "last_link_id": 0}


def simple_preset(preset_id, prompt_id="11", output_id="12", input_id="10", name="inside"):
    nodes = {
        input_id: {"class_type": "ScenePresetInput", "inputs": {}},
        prompt_id: scene_prompt(name, [input_id, 0]),
        output_id: {
            "class_type": "ScenePresetOutput",
            "inputs": {"preset_id": preset_id, "preset_name": preset_id, "scene_prompt": [prompt_id, 0]},
        },
    }
    workflow = [
        workflow_node(input_id, "ScenePresetInput", [0, 0]),
        workflow_node(prompt_id, "ScenePrompter", [40, 60], ("scene_prompt",)),
        workflow_node(output_id, "ScenePresetOutput", [300, 60], ("scene_prompt",)),
    ]
    return preset(preset_id, nodes, workflow)


def physical_source(workflow, target_id):
    nodes = {str(node["id"]): node for node in workflow["nodes"]}
    edges = {str(link[3]): str(link[1]) for link in workflow["links"]}
    source = edges[str(target_id)]
    while nodes[source].get("properties", {}).get("scene_prompt_trace_kind") == "whole":
        source = edges[source]
    return source


def bypassed_preset(preset_id, placement):
    input_id, active_id, bypass_id, output_id = "10", "11", "12", "13"
    nodes = {
        input_id: {"class_type": "ScenePresetInput", "inputs": {}},
        active_id: scene_prompt("inside", [input_id, 0]),
        output_id: {"class_type": "ScenePresetOutput", "inputs": {"scene_prompt": [active_id, 0]}},
    }
    workflow = [
        workflow_node(input_id, "ScenePresetInput", [0, 0]),
        workflow_node(active_id, "ScenePrompter", [160, 0], ("scene_prompt",)),
        workflow_node(bypass_id, "ScenePromptCounter", [80, 0], ("scene_prompt",)),
        workflow_node(output_id, "ScenePresetOutput", [320, 0], ("scene_prompt",)),
    ]
    workflow_by_id = {str(node["id"]): node for node in workflow}
    workflow_by_id[bypass_id]["mode"] = 4
    if placement == "first":
        edges = [(input_id, bypass_id), (bypass_id, active_id), (active_id, output_id)]
    elif placement == "last":
        nodes[output_id]["inputs"]["scene_prompt"] = [active_id, 0]
        edges = [(input_id, active_id), (active_id, bypass_id), (bypass_id, output_id)]
    elif placement == "all":
        output_id = "14"
        nodes = {
            input_id: {"class_type": "ScenePresetInput", "inputs": {}},
            output_id: {"class_type": "ScenePresetOutput", "inputs": {"scene_prompt": [input_id, 0]}},
        }
        workflow = [
            workflow_node(input_id, "ScenePresetInput", [0, 0]),
            workflow_node(bypass_id, "ScenePromptCounter", [80, 0], ("scene_prompt",)),
            workflow_node("13", "ScenePromptReverse", [160, 0], ("scene_prompt",)),
            workflow_node(output_id, "ScenePresetOutput", [240, 0], ("scene_prompt",)),
        ]
        workflow_by_id = {str(node["id"]): node for node in workflow}
        workflow_by_id[bypass_id]["mode"] = 4
        workflow_by_id["13"]["mode"] = 4
        edges = [(input_id, bypass_id), (bypass_id, "13"), ("13", output_id)]
    else:
        raise ValueError(placement)
    links = []
    for link_id, (source_id, target_id) in enumerate(edges, start=1):
        workflow_by_id[source_id]["outputs"][0]["links"] = [link_id]
        workflow_by_id[target_id]["inputs"][0]["link"] = link_id
        links.append([link_id, int(source_id), 0, int(target_id), 0, "SCENE_PROMPT"])
    result = preset(preset_id, nodes, workflow)
    result["workflow"]["links"] = links
    return result


def workflow_v1(workflow):
    node_id = workflow.pop("last_node_id")
    link_id = workflow.pop("last_link_id")
    workflow.update(version=1, state={"lastNodeId": node_id, "lastLinkId": link_id, "lastRerouteId": 9})
    keys = ("id", "origin_id", "origin_slot", "target_id", "target_slot", "type")
    workflow["links"] = [dict(zip(keys, link)) for link in workflow["links"]]
    return workflow


class PresetMetadataTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        modules = load_modules(self.root)
        self.nodes = modules["nodes"]
        self.presets = modules["presets"]
        self.runs = modules["runs"]
        self.metadata_module = modules["preset_metadata"]
        self.run_handle = self.runs.create_run_context("default")

    def tearDown(self):
        self.temp.cleanup()

    def put_snapshots(self, values):
        key = ("default", self.run_handle)
        self.presets._RUN_SNAPSHOTS[key] = {
            "presets": copy.deepcopy(values),
            "response": {},
            "last_access": time.monotonic(),
        }

    def metadata(self, prompt, mode, sources, expand=True):
        return self.nodes._metadata_for_save_mode(
            prompt,
            {"workflow": outer_workflow(prompt), "custom": {"kept": True}},
            "9",
            mode,
            {"run_handle": self.run_handle, "source_node_ids": sources},
            expand,
        )

    def test_expansion_preserves_exact_graph_workflow_aliases_and_fanout(self):
        prompt = {
            "1": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "one"}},
            "2": {"class_type": "ScenePrompterMerge", "inputs": {
                "scene_prompt1": ["1", 0], "scene_prompt2": ["1", 0]}},
        }
        workflow = outer_workflow(prompt)
        snapshots = {"one": simple_preset("one")}
        before = copy.deepcopy((prompt, workflow, snapshots))
        expanded, visual, aliases = self.metadata_module.expand_preset_references(prompt, workflow, snapshots)
        binding = {"values": [False] * 10, "by_id": {}}
        expected = {
            "2": {"class_type": "ScenePrompterMerge", "inputs": {
                "scene_prompt1": ["5", 0], "scene_prompt2": ["5", 0]}},
            "3": {"class_type": "ScenePresetInput", "inputs": {"switch_values": binding}},
            "4": scene_prompt("inside", ["3", 0]),
            "5": {"class_type": "ScenePromptCounter", "inputs": {"scene_prompt": ["4", 0],
                "count": 1, "enable_downstream_count": True, "prompt_trace_kind": "whole", "source_node_name": ""}},
        }
        self.assertEqual(expanded, expected)
        self.assertEqual(list(expanded), ["2", "3", "4", "5"])
        merge = workflow_node("2", "ScenePrompterMerge", [150, 50], ("scene_prompt1", "scene_prompt2"))
        seed = workflow_node("3", "ScenePresetInput", [0, 0])
        seed["properties"]["scene_switch_values"] = copy.deepcopy(binding)
        inside = workflow_node("4", "ScenePrompter", [40, 60], ("scene_prompt",))
        counter = workflow_node("5", "ScenePromptCounter", [300, 60], ("scene_prompt",))
        counter.update(title="Scene Preset Output", widgets_values=[1, True],
                       properties={"Node name for S&R": "ScenePromptCounter", "scene_prompt_trace_kind": "whole",
                                   "scene_preset_source_name": "Scene Preset Reference"})
        for node, input_links, output_links in (
                (merge, [1, 2], []), (seed, [], [3]), (inside, [3], [4]), (counter, [4], [1, 2])):
            for socket, link in zip(node["inputs"], input_links):
                socket["link"] = link
            node["outputs"][0]["links"] = output_links
        self.assertEqual(visual, {"nodes": [merge, seed, inside, counter], "links": [
            [1, 5, 0, 2, 0, "SCENE_PROMPT"], [2, 5, 0, 2, 1, "SCENE_PROMPT"],
            [3, 3, 0, 4, 0, "SCENE_PROMPT"], [4, 4, 0, 5, 0, "SCENE_PROMPT"]],
            "groups": [], "last_node_id": 5, "last_link_id": 4})
        self.assertEqual(list(aliases.items()), [("1", "1"), ("2", "2"), ("3", "1/10"), ("4", "1/11"), ("5", "1")])
        self.assertEqual((prompt, workflow, snapshots), before)
        self.assertIsNot(expanded["2"]["inputs"]["scene_prompt1"], expanded["2"]["inputs"]["scene_prompt2"])

    def test_reference_rewiring_visits_only_registered_consumers(self):
        class Unvisited(dict):
            def __getitem__(self, key):
                raise AssertionError("unrelated node was inspected during rewiring")

            def get(self, key, default=None):
                raise AssertionError("unrelated node was inspected during rewiring")

        prompt = {"unrelated": Unvisited(), "8": {"inputs": {"a": ["2", 0], "b": ("2", 1)}},
                  "9": {"inputs": {"a": ["other", 0]}}}
        consumers = {"2": {("8", "a"), ("8", "b")}, "other": {("9", "a")}}
        self.metadata_module._replace_reference_links(prompt, "2", ["20", 0], consumers)
        self.assertEqual(prompt["8"], {"inputs": {"a": ["20", 0], "b": ["20", 0]}})
        self.assertIsNot(prompt["8"]["inputs"]["a"], prompt["8"]["inputs"]["b"])
        self.assertEqual(consumers, {"20": {("8", "a"), ("8", "b")}, "other": {("9", "a")}})

    def test_deleted_reference_unregisters_upstream_before_later_reference_expands(self):
        prompt = {
            "1": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "after", "scene_prompt": ["2", 0]}},
            "2": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "before"}},
            "3": {"class_type": "ScenePrompterExpand", "inputs": {"scene_prompt": ["1", 0]}},
        }
        expanded, _visual, _aliases = self.metadata_module.expand_preset_references(prompt, outer_workflow(prompt), {
            "after": simple_preset("after", name="after"), "before": simple_preset("before", name="before")})
        self.assertEqual(list(expanded), ["3", "4", "5", "6", "7", "8"])
        self.assertEqual(expanded["4"]["inputs"]["scene_prompt"], ["8", 0])
        self.assertEqual(expanded["3"]["inputs"]["scene_prompt"], ["5", 0])
        replay = self.presets._scene_node_value(expanded, "5", {}, set())
        self.assertEqual(self.nodes.ScenePromptExpand().expand(scene_prompt=replay)[0], "before, after")

    def test_large_nested_matrix_expansion_prepares_ids_once_and_visits_each_matrix_once(self):
        leaf = simple_preset("leaf")
        rows = [{"row_id": f"row-{index}", "name": f"row-{index}", "path_label": f"row-{index}",
                 "row_kind": "preset", "preset_id": "leaf"} for index in range(4)]
        middle = simple_preset("middle")
        middle["api_graph"]["output"]["11"] = {"class_type": "SceneMatrix", "inputs": {
            "scene_prompt": ["10", 0], "matrix_json": json.dumps({"version": 1, "sets": rows})}}
        middle["workflow"]["nodes"][1]["type"] = "SceneMatrix"
        prompt = {"1": scene_prompt("outside"), "2": {"class_type": "SceneMatrix", "inputs": {
            "scene_prompt": ["1", 0], "matrix_json": '{"version":1,"sets":[]}'}}}
        for number in range(3, 27):
            prompt[str(number)] = {"class_type": "ScenePresetReference", "inputs": {
                "preset_id": "middle", "scene_prompt": [str(number - 1), 0]}}
        prompt["27"] = {"class_type": "ScenePrompterExpand", "inputs": {"scene_prompt": ["26", 0]}}
        snapshots = {"leaf": leaf, "middle": middle}
        workflow = outer_workflow(prompt)
        before = copy.deepcopy((prompt, workflow, snapshots))
        matrices, rewired = [], []
        inline_matrix = self.metadata_module._inline_matrix_presets
        replace_links = self.metadata_module._replace_reference_links

        def inspect_matrix(graph, visual, node_id, aliases, state, preset_snapshots=None):
            if graph[node_id]["class_type"] == "SceneMatrix":
                matrices.append(node_id)
            return inline_matrix(graph, visual, node_id, aliases, state, preset_snapshots)

        def inspect_rewire(graph, reference_id, output, consumers):
            targets = set(consumers.get(reference_id, ()))
            self.assertTrue(targets)
            self.assertNotIn(reference_id, {target for target, _name in targets})
            replace_links(graph, reference_id, output, consumers)
            for target, name in targets:
                self.assertEqual(graph[target]["inputs"][name], output)
            rewired.append(reference_id)

        with mock.patch.object(self.metadata_module, "_new_node_ids", wraps=self.metadata_module._new_node_ids) as allocator, \
                mock.patch.object(self.presets, "matrix_execution_graph", wraps=self.presets.matrix_execution_graph) as lower_matrix, \
                mock.patch.object(self.metadata_module, "_inline_matrix_presets", side_effect=inspect_matrix), \
                mock.patch.object(self.metadata_module, "_replace_reference_links", side_effect=inspect_rewire):
            expanded, visual, aliases = self.metadata_module.expand_preset_references(prompt, workflow, snapshots)
        self.assertEqual(allocator.call_count, 1)
        self.assertEqual(lower_matrix.call_count, 24)
        self.assertEqual(len(matrices), 121)  # Original + 24 parents + their 96 normal row matrices.
        self.assertEqual(len(set(matrices)), 121)
        self.assertEqual(matrices[0], "2")
        self.assertEqual(len(rewired), 120)
        self.assertEqual(rewired[:24], [str(number) for number in range(3, 27)])
        self.assertFalse(any(node["class_type"] == "ScenePresetReference" for node in expanded.values()))
        self.assertEqual(sum(node["class_type"] == "ScenePrompter" for node in expanded.values()), 97)
        self.assertEqual(len(visual["nodes"]), len(expanded))
        self.assertTrue(all(node_id in aliases for node_id in expanded))
        self.assertEqual((prompt, workflow, snapshots), before)

    def test_lowered_matrix_unregisters_its_old_inputs_before_a_source_reference_expands(self):
        row = {"row_id": "preset", "name": "preset", "path_label": "preset",
               "row_kind": "preset", "preset_id": "leaf"}
        prompt = {"1": scene_prompt("outside"),
            "2": {"class_type": "SceneMatrix", "inputs": {"scene_prompt": ["3", 0],
                "matrix_json": json.dumps({"version": 1, "sets": [row]})}},
            "3": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "leaf", "scene_prompt": ["1", 0]}},
            "4": {"class_type": "ScenePrompterExpand", "inputs": {"scene_prompt": ["2", 0]}}}
        snapshots = {"leaf": simple_preset("leaf")}
        runtime = self.presets._scene_node_value(prompt, "2", snapshots, set())
        expanded, _visual, _aliases = self.metadata_module.expand_preset_references(prompt, outer_workflow(prompt), snapshots)
        self.assertEqual(expanded["2"]["class_type"], "ScenePrompterMerge")
        self.assertEqual(set(expanded["2"]["inputs"]), {
            "scene_prompt1", "scene_prompt2", "source_node_id", "source_node_name", "scene_scope_only_right"})
        replay = self.presets._scene_node_value(expanded, "2", {}, set())
        for plan in (runtime, replay):
            self.assertEqual(self.nodes.ScenePromptExpand().expand(scene_prompt=plan)[0], "outside, inside")

    def test_reference_filename_survives_inline_metadata_with_a_linked_boolean(self):
        definition = simple_preset("reference-name")
        definition["api_graph"]["output"]["11"]["inputs"]["filename_enabled"] = True
        self.put_snapshots({"reference-name": definition})
        for enabled in (False, True):
            with self.subTest(enabled=enabled):
                source = scene_prompt("before")
                source["inputs"]["filename_enabled"] = True
                prompt = {"1": source, "2": {"class_type": "ScenePresetReference", "inputs": {
                    "preset_id": "reference-name", "scene_prompt": ["1", 0], "filename_enabled": ["6", 0], "source_node_name": "表の参照",
                }}, "6": {"class_type": "PrimitiveBoolean", "inputs": {"value": enabled}},
                    "8": {"class_type": "ScenePrompterExpand", "inputs": {"scene_prompt": ["2", 0]}},
                    "9": {"class_type": "SceneSaveImage", "inputs": {"scene_info": ["8", 2]}}}
                before = copy.deepcopy(prompt)
                saved, extra = self.metadata(prompt, self.nodes.SAVE_METADATA_WORKFLOW, ["1", "2"])
                markers = [node for node in saved.values() if node["class_type"] == "ScenePromptCounter"]
                self.assertEqual([node["inputs"].get("filename_part", "") for node in markers], ["表の参照" if enabled else ""])
                workflow_markers = [node for node in extra["workflow"]["nodes"] if node["type"] == "ScenePromptCounter"]
                self.assertEqual([node["properties"].get("scene_filename_part", "") for node in workflow_markers], ["表の参照" if enabled else ""])
                source_id = saved["8"]["inputs"]["scene_prompt"][0]
                actual = self.presets._scene_node_value(saved, source_id, {}, set())
                self.assertEqual(actual["rows"][0]["row"]["filename_parts"], ["before", "inside", *(["表の参照"] if enabled else [])])
                self.assertEqual(prompt, before)

    def test_off_returns_the_existing_metadata_objects(self):
        prompt = {"1": scene_prompt("outside"), "9": {"class_type": "SceneSaveImage", "inputs": {}}}
        extra = {"workflow": outer_workflow(prompt)}
        saved_prompt, saved_extra = self.nodes._metadata_for_save_mode(
            prompt, extra, "9", self.nodes.SAVE_METADATA_WORKFLOW, {"run_handle": self.run_handle}, False
        )
        self.assertIs(saved_prompt, prompt)
        self.assertIs(saved_extra, extra)

    def test_enabled_expansion_without_a_reference_does_not_require_a_snapshot(self):
        prompt = {"1": scene_prompt("outside"), "9": {"class_type": "SceneSaveImage", "inputs": {}}}
        extra = {"workflow": outer_workflow(prompt)}
        saved_prompt, saved_extra = self.nodes._metadata_for_save_mode(
            prompt, extra, "9", self.nodes.SAVE_METADATA_WORKFLOW,
            {"run_handle": "missing"}, True,
        )
        self.assertIs(saved_prompt, prompt)
        self.assertIs(saved_extra, extra)

    def test_serial_references_keep_physical_connections_after_png_reload(self):
        def physical_workflow(nodes):
            workflow = outer_workflow(nodes)
            by_id = {str(node["id"]): node for node in workflow["nodes"]}
            for node_id, node in by_id.items():
                node["inputs"] = [slot for slot in node["inputs"] if isinstance(nodes[node_id]["inputs"][slot["name"]], list)]
            for target_id, node in nodes.items():
                for name, value in node["inputs"].items():
                    if not isinstance(value, list):
                        continue
                    source_id, source_slot = value
                    slot = next(index for index, item in enumerate(by_id[target_id]["inputs"]) if item["name"] == name)
                    link_id = len(workflow["links"]) + 1
                    workflow["links"].append([link_id, int(source_id), source_slot, int(target_id), slot, "SCENE_PROMPT"])
                    by_id[source_id]["outputs"][source_slot]["links"].append(link_id)
                    by_id[target_id]["inputs"][slot]["link"] = link_id
            workflow["last_link_id"] = len(workflow["links"])
            return workflow

        for count in (2, 3):
            for fanout in (False, True):
                with self.subTest(count=count, fanout=fanout):
                    snapshots, prompt = {}, {"1": scene_prompt("outside")}
                    previous = "1"
                    for index in range(count):
                        name = f"preset-{index}"
                        snapshot = simple_preset(name, name=name)
                        nodes = snapshot["api_graph"]["output"]
                        if fanout:
                            nodes["13"] = scene_prompt(f"{name}-right", ["10", 0])
                            nodes["14"] = {"class_type": "ScenePrompterMerge", "inputs": {
                                "scene_prompt1": ["11", 0], "scene_prompt2": ["13", 0]}}
                            nodes["12"]["inputs"]["scene_prompt"] = ["14", 0]
                        snapshot["workflow"] = physical_workflow(nodes)
                        snapshots[name] = snapshot
                        current = str(index + 2)
                        prompt[current] = {"class_type": "ScenePresetReference", "inputs": {
                            "preset_id": name, "scene_prompt": [previous, 0]}}
                        previous = current
                    prompt["9"] = scene_prompt("after", [previous, 0])
                    workflow = physical_workflow(prompt)
                    original = copy.deepcopy((prompt, workflow, snapshots))
                    expanded, visual, _aliases = self.metadata_module.expand_preset_references(prompt, workflow, snapshots)
                    replay = copy.deepcopy(expanded)
                    visual_nodes = {str(node["id"]): node for node in visual["nodes"]}
                    for node in replay.values():
                        node["inputs"] = {key: value for key, value in node["inputs"].items() if not isinstance(value, list)}
                    for link_id, source_id, source_slot, target_id, target_slot, _link_type in visual["links"]:
                        target = visual_nodes[str(target_id)]["inputs"][target_slot]
                        self.assertEqual(target["link"], link_id)
                        replay[str(target_id)]["inputs"][target["name"]] = [str(source_id), source_slot]
                    expected = self.presets._scene_node_value(expanded, "9", {}, set())
                    actual = self.presets._scene_node_value(replay, "9", {}, set())
                    self.assertEqual(actual, expected)
                    parts = actual["rows"][0]["row"]["positive_parts"]
                    self.assertEqual(parts[0], "outside")
                    self.assertEqual(parts[-1], "after")
                    for index in range(count):
                        self.assertIn(f"preset-{index}", parts)
                    self.assertEqual((prompt, workflow, snapshots), original)

    def test_full_expansion_rewires_graph_preserves_layout_and_rebuilds_links(self):
        self.put_snapshots({"one": simple_preset("one")})
        prompt = {
            "1": scene_prompt("outside"),
            "2": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "one", "scene_prompt": ["1", 0]}},
            "3": scene_prompt("after", ["2", 0]),
            "9": {"class_type": "SceneSaveImage", "inputs": {"images": ["3", 0]}},
        }
        saved_prompt, saved_extra = self.metadata(prompt, self.nodes.SAVE_METADATA_WORKFLOW, ["1", "2", "3"])
        self.assertNotIn("2", saved_prompt)
        self.assertNotIn("ScenePresetReference", {node["class_type"] for node in saved_prompt.values()})
        self.assertNotIn("ScenePresetInput", {node["class_type"] for node in saved_prompt.values()})
        self.assertNotIn("ScenePresetOutput", {node["class_type"] for node in saved_prompt.values()})
        inside_id = next(
            node_id
            for node_id, node in saved_prompt.items()
            if node.get("inputs", {}).get("prompt_name") == "inside"
        )
        self.assertEqual(saved_prompt[inside_id]["inputs"]["scene_prompt"], ["1", 0])
        marker = saved_prompt[saved_prompt["3"]["inputs"]["scene_prompt"][0]]
        self.assertEqual(marker["inputs"]["prompt_trace_kind"], "whole")
        self.assertEqual(marker["inputs"]["scene_prompt"], [inside_id, 0])
        workflow = saved_extra["workflow"]
        workflow_by_id = {str(node["id"]): node for node in workflow["nodes"]}
        self.assertEqual(workflow_by_id["1"]["pos"], [0, 0])
        self.assertEqual(workflow_by_id[inside_id]["pos"], [150.0, 50.0])
        self.assertEqual(workflow["last_node_id"], max(node["id"] for node in workflow["nodes"]))
        self.assertEqual(workflow["last_link_id"], len(workflow["links"]))
        self.assertTrue(all(str(link[1]) in workflow_by_id and str(link[3]) in workflow_by_id for link in workflow["links"]))

    def test_png_expansion_keeps_bypassed_preset_boundary_links(self):
        for placement in ("first", "last", "all"):
            with self.subTest(placement=placement):
                snapshot = bypassed_preset("bypass", placement)
                prompt = {
                    "1": scene_prompt("outside"),
                    "2": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "bypass", "scene_prompt": ["1", 0]}},
                    "3": scene_prompt("after", ["2", 0]),
                }
                workflow = outer_workflow(prompt)
                workflow_by_id = {str(node["id"]): node for node in workflow["nodes"]}
                reference_slot = next(index for index, slot in enumerate(workflow_by_id["2"]["inputs"]) if slot["name"] == "scene_prompt")
                target_slot = next(index for index, slot in enumerate(workflow_by_id["3"]["inputs"]) if slot["name"] == "scene_prompt")
                workflow["links"] = [
                    [1, 1, 0, 2, reference_slot, "SCENE_PROMPT"],
                    [2, 2, 0, 3, target_slot, "SCENE_PROMPT"],
                ]
                workflow_by_id["1"]["outputs"][0]["links"] = [1]
                workflow_by_id["2"]["inputs"][reference_slot]["link"] = 1
                workflow_by_id["2"]["outputs"][0]["links"] = [2]
                workflow_by_id["3"]["inputs"][target_slot]["link"] = 2
                _prompt, expanded, _aliases = self.metadata_module.expand_preset_references(
                    prompt, workflow, {"bypass": snapshot}
                )
                cloned = next(node for node in expanded["nodes"] if node.get("type") == "ScenePromptCounter")
                self.assertEqual(cloned["mode"], 4)
                target_slots = [(str(link[3]), link[4]) for link in expanded["links"]]
                self.assertEqual(len(target_slots), len(set(target_slots)))
                incoming = next(link for link in expanded["links"] if str(link[3]) == str(cloned["id"]))
                outgoing = next(link for link in expanded["links"] if str(link[1]) == str(cloned["id"]))
                if placement == "first":
                    self.assertEqual(str(incoming[1]), "1")
                elif placement == "last":
                    self.assertEqual(physical_source(expanded, "3"), str(cloned["id"]))
                else:
                    bypass_nodes = [node for node in expanded["nodes"] if node.get("mode") == 4]
                    self.assertEqual(len(bypass_nodes), 2)
                    self.assertEqual(str(incoming[1]), "1")
                    last_bypass = next(node for node in bypass_nodes if node.get("type") == "ScenePromptReverse")
                    self.assertEqual(physical_source(expanded, "3"), str(last_bypass["id"]))

    def test_full_metadata_leaves_muted_and_bypassed_references_without_a_context(self):
        prompt = {"1": scene_prompt("outside")}
        workflow = outer_workflow(prompt)
        workflow["nodes"].extend([
            {"id": 20, "type": "ScenePresetReference", "mode": 2, "widgets_values": ["missing-muted"]},
            {"id": 21, "type": "ScenePresetReference", "mode": 4, "widgets_values": ["missing-bypass"]},
        ])
        saved_prompt, saved_extra = self.nodes._metadata_for_save_mode(
            prompt,
            {"workflow": workflow},
            "1",
            self.nodes.SAVE_METADATA_WORKFLOW,
            {"run_handle": "missing"},
            True,
        )
        self.assertIs(saved_prompt, prompt)
        self.assertEqual(saved_extra["workflow"]["nodes"][-2:], workflow["nodes"][-2:])

    def test_full_metadata_keeps_a_cloned_display_only_reference_without_snapshotting_it(self):
        outer = simple_preset("outer")
        display_only = workflow_node("99", "ScenePresetReference", [450, 0], ("scene_prompt",))
        display_only["widgets_values"] = ["missing-display-only"]
        outer["workflow"]["nodes"].append(display_only)
        outer["workflow"]["links"] = [[1, 11, 0, 99, 0, "SCENE_PROMPT"]]
        prompt = {
            "1": scene_prompt("outside"),
            "2": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "outer", "scene_prompt": ["1", 0]}},
            "3": scene_prompt("after", ["2", 0]),
        }
        workflow = outer_workflow(prompt)
        _prompt, expanded, _aliases = self.metadata_module.expand_preset_references(
            prompt, workflow, {"outer": outer}, expand_workflow_references=True
        )
        retained = next(node for node in expanded["nodes"] if node.get("type") == "ScenePresetReference")
        self.assertEqual(retained["widgets_values"], ["missing-display-only"])

    def test_workflow_only_expansion_keeps_a_cloned_display_only_reference(self):
        outer = simple_preset("outer")
        display_only = workflow_node("99", "ScenePresetReference", [450, 0], ("scene_prompt",))
        display_only["widgets_values"] = ["missing-display-only"]
        outer["workflow"]["nodes"].append(display_only)
        outer["workflow"]["links"] = [[1, 11, 0, 99, 0, "SCENE_PROMPT"]]
        workflow = {
            "nodes": [workflow_node("50", "ScenePresetReference", [0, 0], ("scene_prompt",))],
            "links": [],
        }
        workflow["nodes"][0]["widgets_values"] = ["outer"]
        self.metadata_module._expand_workflow_only_references(workflow, {"outer": outer})
        retained = next(node for node in workflow["nodes"] if node.get("type") == "ScenePresetReference")
        self.assertEqual(retained["widgets_values"], ["missing-display-only"])

    def test_execution_path_keeps_a_terminal_bypass_without_restoring_an_unselected_queue_input(self):
        workflow = {
            "nodes": [
                {"id": 1, "inputs": [], "outputs": [{"links": [1]}]},
                {"id": 2, "inputs": [], "outputs": [{"links": [2]}]},
                {"id": 3, "inputs": [{"link": 1}, {"link": 2}], "outputs": [{"links": [3]}]},
                {"id": 4, "mode": 4, "inputs": [{"link": 3}], "outputs": [{"links": [4]}]},
                {"id": 5, "inputs": [{"link": 4}], "outputs": []},
            ],
            "links": [
                [1, 1, 0, 3, 0, "SCENE_PROMPT"],
                [2, 2, 0, 3, 1, "SCENE_PROMPT"],
                [3, 3, 0, 4, 0, "SCENE_PROMPT"],
                [4, 4, 0, 5, 0, "SCENE_PROMPT"],
            ],
        }
        sliced = self.nodes._slice_workflow_for_output(
            workflow, {"1", "3", "5"}, preserve_physical_ancestors=True,
            physical_prompt_ids={"1", "2", "3", "5"},
        )
        self.assertSetEqual({str(node["id"]) for node in sliced["nodes"]}, {"1", "3", "4", "5"})
        self.assertEqual(next(node for node in sliced["nodes"] if node["id"] == 4)["mode"], 4)
        self.assertTrue(all(str(link[1]) != "2" for link in sliced["links"]))
        link_ids = {link[0] for link in sliced["links"]}
        for node in sliced["nodes"]:
            for slot in node.get("inputs", []):
                self.assertTrue(slot.get("link") is None or slot["link"] in link_ids)
            for slot in node.get("outputs", []):
                self.assertTrue(set(slot.get("links", ())).issubset(link_ids))

    def test_nested_reference_uses_the_physical_bypass_for_child_and_passthrough_outputs(self):
        def outer_with_child_reference():
            outer = bypassed_preset("outer", "first")
            outer["api_graph"]["output"]["11"] = {
                "class_type": "ScenePresetReference",
                "inputs": {"preset_id": "child", "scene_prompt": ["10", 0]},
            }
            workflow_reference = next(node for node in outer["workflow"]["nodes"] if node["id"] == 11)
            workflow_reference["type"] = "ScenePresetReference"
            workflow_reference["widgets_values"] = ["child"]
            return outer

        def expand(outer, child):
            prompt = {
                "1": scene_prompt("outside"),
                "2": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "outer", "scene_prompt": ["1", 0]}},
                "3": scene_prompt("after", ["2", 0]),
            }
            workflow = outer_workflow(prompt)
            by_id = {str(node["id"]): node for node in workflow["nodes"]}
            reference_slot = next(index for index, slot in enumerate(by_id["2"]["inputs"]) if slot["name"] == "scene_prompt")
            target_slot = next(index for index, slot in enumerate(by_id["3"]["inputs"]) if slot["name"] == "scene_prompt")
            workflow["links"] = [[1, 1, 0, 2, reference_slot, "SCENE_PROMPT"], [2, 2, 0, 3, target_slot, "SCENE_PROMPT"]]
            by_id["1"]["outputs"][0]["links"] = [1]
            by_id["2"]["inputs"][reference_slot]["link"] = 1
            by_id["2"]["outputs"][0]["links"] = [2]
            by_id["3"]["inputs"][target_slot]["link"] = 2
            return self.metadata_module.expand_preset_references(prompt, workflow, {"outer": outer, "child": child})[1]

        physical_child = simple_preset("child")
        physical_child["workflow"]["links"] = [[1, 10, 0, 11, 0, "SCENE_PROMPT"], [2, 11, 0, 12, 0, "SCENE_PROMPT"]]
        legacy_child = simple_preset("child")
        for child in (physical_child, legacy_child):
            with self.subTest(child="physical" if child is physical_child else "legacy"):
                expanded = expand(outer_with_child_reference(), child)
                links = expanded["links"]
                self.assertEqual(len({(str(link[3]), link[4]) for link in links}), len(links))
                bypass = next(node for node in expanded["nodes"] if node.get("type") == "ScenePromptCounter")
                self.assertTrue(
                    any(str(link[1]) == str(bypass["id"]) and str(link[3]) != "3" for link in links),
                    links,
                )

        passthrough = {
            "schema_version": 1,
            "metadata": {"preset_id": "child", "name": "child", "revision": 1, "sha256": "snapshot"},
            "api_graph": {"output": {
                "10": {"class_type": "ScenePresetInput", "inputs": {}},
                "12": {"class_type": "ScenePresetOutput", "inputs": {"scene_prompt": ["10", 0]}},
            }},
            "workflow": {"nodes": [
                workflow_node("10", "ScenePresetInput", [0, 0]),
                workflow_node("12", "ScenePresetOutput", [120, 0], ("scene_prompt",)),
            ], "links": [[1, 10, 0, 12, 0, "SCENE_PROMPT"]]},
        }
        expanded = expand(outer_with_child_reference(), passthrough)
        bypass = next(node for node in expanded["nodes"] if node.get("type") == "ScenePromptCounter")
        self.assertEqual(physical_source(expanded, "3"), str(bypass["id"]))

    def test_top_level_passthrough_reference_uses_its_physical_input(self):
        passthrough = {
            "schema_version": 1,
            "metadata": {"preset_id": "pass", "name": "pass", "revision": 1, "sha256": "snapshot"},
            "api_graph": {"output": {
                "10": {"class_type": "ScenePresetInput", "inputs": {}},
                "12": {"class_type": "ScenePresetOutput", "inputs": {"scene_prompt": ["10", 0]}},
            }},
            "workflow": {"nodes": [
                workflow_node("10", "ScenePresetInput", [0, 0]),
                workflow_node("12", "ScenePresetOutput", [120, 0], ("scene_prompt",)),
            ], "links": [[1, 10, 0, 12, 0, "SCENE_PROMPT"]]},
        }
        prompt = {
            "1": scene_prompt("outside"),
            "2": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "pass", "scene_prompt": ["1", 0]}},
            "3": scene_prompt("after", ["2", 0]),
        }
        workflow = outer_workflow(prompt)
        workflow["nodes"].append(workflow_node("4", "ScenePromptCounter", [120, 80], ("scene_prompt",)))
        workflow["nodes"][-1]["mode"] = 4
        by_id = {str(node["id"]): node for node in workflow["nodes"]}
        ref_slot = next(index for index, slot in enumerate(by_id["2"]["inputs"]) if slot["name"] == "scene_prompt")
        after_slot = next(index for index, slot in enumerate(by_id["3"]["inputs"]) if slot["name"] == "scene_prompt")
        workflow["links"] = [[1, 1, 0, 4, 0, "SCENE_PROMPT"], [2, 4, 0, 2, ref_slot, "SCENE_PROMPT"], [3, 2, 0, 3, after_slot, "SCENE_PROMPT"]]
        _prompt, expanded, _aliases = self.metadata_module.expand_preset_references(prompt, workflow, {"pass": passthrough})
        self.assertEqual(physical_source(expanded, "3"), "4")

    def test_starting_reference_keeps_seed_and_physical_paths_when_expanded(self):
        passthrough = preset("pass", {
            "10": {"class_type": "ScenePresetInput", "inputs": {}},
            "12": {"class_type": "ScenePresetOutput", "inputs": {"scene_prompt": ["10", 0]}},
        }, [workflow_node("10", "ScenePresetInput", [0, 0]),
            workflow_node("12", "ScenePresetOutput", [120, 0], ("scene_prompt",))])
        passthrough["workflow"]["links"] = [[1, 10, 0, 12, 0, "SCENE_PROMPT"]]
        required = simple_preset("required")
        required["api_graph"]["output"]["11"] = {"class_type": "ScenePromptReverse", "inputs": {"scene_prompt": ["10", 0]}}
        required["workflow"]["nodes"][1]["type"] = "ScenePromptReverse"
        nested = copy.deepcopy(required)
        nested["metadata"]["preset_id"] = "nested"
        nested["api_graph"]["output"]["11"] = {"class_type": "ScenePresetReference", "inputs": {"preset_id": "pass", "scene_prompt": ["10", 0]}}
        nested["workflow"]["nodes"][1].update(type="ScenePresetReference", widgets_values=["pass"])
        for source in (passthrough, required, nested, bypassed_preset("bypass", "all")):
            preset_id = source["metadata"]["preset_id"]
            snapshots = {"pass": passthrough, preset_id: source}
            for workflow_only in (False, True):
                with self.subTest(preset=preset_id, workflow_only=workflow_only):
                    prompt = {"2": {"class_type": "ScenePresetReference", "inputs": {"preset_id": preset_id}},
                        "3": {"class_type": "ScenePromptReverse", "inputs": {"scene_prompt": ["2", 0]}}}
                    workflow = outer_workflow(prompt)
                    workflow["nodes"][0]["widgets_values"] = [preset_id]
                    workflow["links"] = [[1, 2, 0, 3, 0, "SCENE_PROMPT"]]
                    replay, expanded, _ = self.metadata_module.expand_preset_references(
                        {} if workflow_only else prompt, workflow, snapshots, workflow_only)
                    nodes = {str(node["id"]): node for node in expanded["nodes"]}
                    self.assertFalse(any(node["type"] in {"ScenePresetReference", "ScenePresetOutput"} for node in nodes.values()))
                    seeds = [node_id for node_id, node in nodes.items() if node["type"] == "ScenePresetInput"]
                    self.assertEqual(len(seeds), 1)
                    edges = {str(link[3]): str(link[1]) for link in expanded["links"]}
                    current, visited = "3", set()
                    while current != seeds[0]:
                        self.assertNotIn(current, visited)
                        visited.add(current)
                        self.assertIn(current, edges, "the required downstream Scene input must stay connected to the seed")
                        current = edges[current]
                    bypasses = [node for node in nodes.values() if node.get("mode") == 4]
                    self.assertEqual(len(bypasses), 2 if preset_id == "bypass" else 0)
                    if not workflow_only:
                        result = self.presets._scene_node_value(replay, "3", {}, set())
                        self.assertEqual(result["stats"]["total_batches"], 1)

    def test_named_passthrough_keeps_external_physical_input_with_switch_seed_retained(self):
        for nested in (False, True):
            for bypassed in (False, True):
                child = bypassed_preset("child", "all")
                if not bypassed:
                    child["workflow"]["nodes"] = [node for node in child["workflow"]["nodes"] if node.get("mode") != 4]
                    child["workflow"]["links"] = [[1, 10, 0, 14, 0, "SCENE_PROMPT"]]
                child["api_graph"]["output"]["10"]["inputs"]["switch_names_json"] = '["Named"]'
                source = child
                if nested:
                    source = simple_preset("parent")
                    source["api_graph"]["output"]["10"]["inputs"]["switch_names_json"] = '["Parent"]'
                    source["api_graph"]["output"]["11"] = {"class_type": "ScenePresetReference", "inputs": {"scene_prompt": ["10", 0], "preset_id": "child"}}
                    source["workflow"]["nodes"][1].update(type="ScenePresetReference", widgets_values=["child"])
                    source["workflow"]["links"] = [[1, 10, 0, 11, 0, "SCENE_PROMPT"], [2, 11, 0, 12, 0, "SCENE_PROMPT"]]
                preset_id = source["metadata"]["preset_id"]
                for upstream in (False, True):
                    for workflow_only in (False, True):
                        with self.subTest(nested=nested, bypassed=bypassed, upstream=upstream, workflow_only=workflow_only):
                            prompt = {"1": scene_prompt("upstream"), "2": {"class_type": "ScenePresetReference", "inputs": {"preset_id": preset_id}}, "3": scene_prompt("after", ["2", 0])}
                            if upstream:
                                prompt["2"]["inputs"]["scene_prompt"] = ["1", 0]
                            workflow = outer_workflow(prompt)
                            by_id = {str(node["id"]): node for node in workflow["nodes"]}
                            by_id["2"]["widgets_values"] = [preset_id]
                            after_slot = next(i for i, slot in enumerate(by_id["3"]["inputs"]) if slot["name"] == "scene_prompt")
                            workflow["links"] = [[1, 2, 0, 3, after_slot, "SCENE_PROMPT"]]
                            if upstream:
                                ref_slot = next(i for i, slot in enumerate(by_id["2"]["inputs"]) if slot["name"] == "scene_prompt")
                                workflow["links"].append([2, 1, 0, 2, ref_slot, "SCENE_PROMPT"])
                            replay, expanded, _ = self.metadata_module.expand_preset_references(
                                {} if workflow_only else prompt, workflow, {"child": child, preset_id: source}, workflow_only)
                            types = {str(node["id"]): node["type"] for node in expanded["nodes"]}
                            edges = {str(link[3]): str(link[1]) for link in expanded["links"]}
                            current, seen = "3", set()
                            while current in edges:
                                self.assertNotIn(current, seen)
                                seen.add(current)
                                current = edges[current]
                            self.assertEqual(current if upstream else types[current], "1" if upstream else "ScenePresetInput")
                            self.assertIn("ScenePresetInput", types.values(), "named Boolean/bundle source stays available")
                            if not workflow_only:
                                api_source = replay["3"]["inputs"]["scene_prompt"][0]
                                while replay[api_source]["class_type"] == "ScenePromptCounter":
                                    self.assertEqual(replay[api_source]["inputs"]["prompt_trace_kind"], "whole")
                                    api_source = replay[api_source]["inputs"]["scene_prompt"][0]
                                self.assertEqual(api_source, "1" if upstream else current)

    def test_expanded_preset_preserves_previous_prompt_scope_and_shared_fanout(self):
        child = simple_preset("child", name="INSIDE")
        parent = simple_preset("parent")
        parent["api_graph"]["output"]["11"] = {"class_type": "ScenePresetReference", "inputs": {"preset_id": "child", "scene_prompt": ["10", 0]}}
        parent["workflow"]["nodes"][1].update(type="ScenePresetReference", widgets_values=["child"])
        for preset_id in ("child", "parent"):
            for reverse in (False, True):
                with self.subTest(preset=preset_id, reverse=reverse):
                    graph = {"1": scene_prompt("OUTSIDE"),
                        "2": {"class_type": "ScenePresetReference", "inputs": {"preset_id": preset_id, "scene_prompt": ["1", 0]}},
                        "3": {"class_type": "ScenePromptToText", "inputs": {"scene_prompt": ["2", 0], "scope": self.nodes.TEXT_SCOPE_PREVIOUS}},
                        "4": {"class_type": "ScenePromptToText", "inputs": {"scene_prompt": ["1", 0], "scope": self.nodes.TEXT_SCOPE_PREVIOUS}},
                        "5": {"class_type": "ScenePromptToText", "inputs": {"scene_prompt": ["2", 0], "scope": self.nodes.TEXT_SCOPE_PREVIOUS}}}
                    if reverse:
                        graph["6"] = {"class_type": "ScenePromptReverse", "inputs": {"scene_prompt": ["2", 0], "reverse_scope": self.nodes.REVERSE_SCOPE_PREVIOUS}}
                        graph["3"]["inputs"].update(scene_prompt=["6", 0], scope=self.nodes.TEXT_SCOPE_ALL)
                    snapshots = {"child": child, "parent": parent}
                    expected = self.presets._scene_node_value(graph, "3", snapshots, set())
                    self.assertEqual(expected, ("", "OUTSIDE, INSIDE") if reverse else ("OUTSIDE, INSIDE", ""))
                    replay, workflow, aliases = self.metadata_module.expand_preset_references(graph, outer_workflow(graph), snapshots)
                    self.assertEqual(self.presets._scene_node_value(replay, "3", {}, set()), expected)
                    self.assertEqual(self.presets._scene_node_value(replay, "4", {}, set()), ("OUTSIDE", ""))
                    self.assertEqual(self.presets._scene_node_value(replay, "5", {}, set()), ("OUTSIDE, INSIDE", ""))
                    markers = [node for node in workflow["nodes"] if node.get("properties", {}).get("scene_prompt_trace_kind") == "whole"]
                    self.assertEqual(len(markers), 2 if preset_id == "parent" else 1)
                    for marker in markers:
                        self.assertEqual(marker["widgets_values"], [1, True])
                        self.assertIn(aliases[str(marker["id"])], {"2", "2/11"})
                        self.assertNotIn("source_node_id", replay[str(marker["id"])]["inputs"], "replayed boundaries use their current graph ID")

    def test_full_expansion_preserves_unrelated_workflow_branch_byte_for_byte(self):
        self.put_snapshots({"one": simple_preset("one")})
        prompt = {
            "1": scene_prompt("outside"),
            "2": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "one", "scene_prompt": ["1", 0]}},
            "3": scene_prompt("after", ["2", 0]),
            "9": {"class_type": "SceneSaveImage", "inputs": {"images": ["3", 0]}},
        }
        workflow = outer_workflow(prompt)
        unrelated_source = workflow_node("70", "UnrelatedSource", [900, 20])
        unrelated_target = workflow_node("71", "UnrelatedTarget", [1100, 20], ("scene_prompt",))
        unrelated_source["outputs"][0]["links"] = [501]
        unrelated_target["inputs"][0]["link"] = 501
        workflow["nodes"].extend([unrelated_source, unrelated_target])
        workflow["links"] = [[501, 70, 0, 71, 0, "SCENE_PROMPT"]]
        workflow["reroutes"] = [{"id": 44, "linkIds": [501], "pos": [1000, 70]}]
        workflow["groups"] = [{"title": "unchanged", "bounding": [880, 0, 300, 140]}]
        workflow["last_link_id"] = 501
        saved_prompt, saved_extra = self.nodes._metadata_for_save_mode(
            prompt,
            {"workflow": workflow},
            "9",
            self.nodes.SAVE_METADATA_WORKFLOW,
            {"run_handle": self.run_handle, "source_node_ids": ["1", "2", "3"]},
            True,
        )
        saved_workflow = saved_extra["workflow"]
        self.assertNotIn("2", saved_prompt)
        self.assertIn([501, 70, 0, 71, 0, "SCENE_PROMPT"], saved_workflow["links"])
        saved_nodes = {str(node["id"]): node for node in saved_workflow["nodes"]}
        self.assertEqual(saved_nodes["70"], unrelated_source)
        self.assertEqual(saved_nodes["71"], unrelated_target)
        self.assertEqual(saved_workflow["reroutes"], workflow["reroutes"])
        self.assertEqual(saved_workflow["groups"], workflow["groups"])

    def test_full_expansion_rewires_reference_fanout_outside_api_prompt(self):
        self.put_snapshots({"one": simple_preset("one")})
        prompt = {
            "1": scene_prompt("outside"),
            "2": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "one", "scene_prompt": ["1", 0]}},
            "3": scene_prompt("after", ["2", 0]),
            "9": {"class_type": "SceneSaveImage", "inputs": {"images": ["3", 0]}},
        }
        workflow = outer_workflow(prompt)
        reference = next(node for node in workflow["nodes"] if node["id"] == 2)
        sibling = workflow_node("72", "WorkflowOnlySibling", [520, 90], ("scene_prompt",))
        reference["outputs"][0]["links"] = [601]
        sibling["inputs"][0]["link"] = 601
        workflow["nodes"].append(sibling)
        workflow["links"] = [[601, 2, 0, 72, 0, "SCENE_PROMPT"]]
        workflow["last_link_id"] = 601
        saved_prompt, saved_extra = self.nodes._metadata_for_save_mode(
            prompt,
            {"workflow": workflow},
            "9",
            self.nodes.SAVE_METADATA_WORKFLOW,
            {"run_handle": self.run_handle, "source_node_ids": ["1", "2", "3"]},
            True,
        )
        inside_id = next(
            node_id for node_id, node in saved_prompt.items()
            if node.get("inputs", {}).get("prompt_name") == "inside"
        )
        fanout = next(link for link in saved_extra["workflow"]["links"] if str(link[3]) == "72")
        self.assertGreater(fanout[0], 601)
        self.assertEqual(physical_source(saved_extra["workflow"], "72"), inside_id)
        self.assertEqual(str(fanout[1]), saved_prompt["3"]["inputs"]["scene_prompt"][0])
        self.assertEqual((fanout[2], fanout[4]), (0, 0))
        sibling_after = next(node for node in saved_extra["workflow"]["nodes"] if node["id"] == 72)
        self.assertEqual(sibling_after["inputs"][0]["link"], fanout[0])

    def test_full_expansion_replaces_disconnected_workflow_reference_from_snapshot(self):
        self.put_snapshots({"one": simple_preset("one")})
        prompt = {
            "1": scene_prompt("outside"),
            "9": {"class_type": "SceneSaveImage", "inputs": {"images": ["1", 0]}},
        }
        workflow = outer_workflow(prompt)
        source = workflow_node("50", "ScenePrompter", [500, 0])
        reference = workflow_node("51", "ScenePresetReference", [700, 0], ("scene_prompt",))
        reference["widgets_values"] = ["one"]
        target = workflow_node("52", "ScenePromptCounter", [900, 0], ("scene_prompt",))
        source["outputs"][0]["links"] = [701]
        reference["inputs"][0]["link"] = 701
        reference["outputs"][0]["links"] = [702]
        target["inputs"][0]["link"] = 702
        workflow["nodes"].extend([source, reference, target])
        workflow["links"] = [
            [701, 50, 0, 51, 0, "SCENE_PROMPT"],
            [702, 51, 0, 52, 0, "SCENE_PROMPT"],
        ]
        workflow["last_link_id"] = 702
        _saved_prompt, saved_extra = self.nodes._metadata_for_save_mode(
            prompt,
            {"workflow": workflow},
            "9",
            self.nodes.SAVE_METADATA_WORKFLOW,
            {"run_handle": self.run_handle},
            True,
        )
        saved_workflow = saved_extra["workflow"]
        self.assertNotIn("ScenePresetReference", {node["type"] for node in saved_workflow["nodes"]})
        self.assertNotIn("ScenePresetInput", {node["type"] for node in saved_workflow["nodes"]})
        self.assertNotIn("ScenePresetOutput", {node["type"] for node in saved_workflow["nodes"]})
        inside = next(node for node in saved_workflow["nodes"] if node["type"] == "ScenePrompter" and node["id"] not in {1, 50})
        self.assertTrue(any(str(link[1]) == "50" and str(link[3]) == str(inside["id"]) for link in saved_workflow["links"]))
        self.assertEqual(physical_source(saved_workflow, "52"), str(inside["id"]))

    def test_full_expansion_recurses_through_disconnected_workflow_references(self):
        child = simple_preset("child", name="child inside")
        parent_nodes = {
            "20": {"class_type": "ScenePresetInput", "inputs": {}},
            "21": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "child", "scene_prompt": ["20", 0]}},
            "22": {"class_type": "ScenePresetOutput", "inputs": {"preset_id": "parent", "preset_name": "parent", "scene_prompt": ["21", 0]}},
        }
        parent_workflow = [
            workflow_node("20", "ScenePresetInput", [0, 0]),
            workflow_node("21", "ScenePresetReference", [80, 0], ("scene_prompt",)),
            workflow_node("22", "ScenePresetOutput", [240, 0], ("scene_prompt",)),
        ]
        parent_workflow[1]["widgets_values"] = ["child"]
        self.put_snapshots({"child": child, "parent": preset("parent", parent_nodes, parent_workflow)})
        prompt = {"1": scene_prompt("outside"), "9": {"class_type": "SceneSaveImage", "inputs": {"images": ["1", 0]}}}
        workflow = outer_workflow(prompt)
        reference = workflow_node("50", "ScenePresetReference", [500, 0])
        reference["widgets_values"] = ["parent"]
        workflow["nodes"].append(reference)

        _saved_prompt, saved_extra = self.nodes._metadata_for_save_mode(
            prompt,
            {"workflow": workflow},
            "9",
            self.nodes.SAVE_METADATA_WORKFLOW,
            {"run_handle": self.run_handle},
            True,
        )
        types = {node["type"] for node in saved_extra["workflow"]["nodes"]}
        self.assertNotIn("ScenePresetReference", types)
        self.assertEqual(sum(node["type"] == "ScenePresetInput" for node in saved_extra["workflow"]["nodes"]), 1)
        self.assertNotIn("ScenePresetOutput", types)
        self.assertIn("ScenePrompter", types)

    def test_full_expansion_removes_only_reroutes_for_replaced_reference_links(self):
        self.put_snapshots({"one": simple_preset("one")})
        prompt = {
            "1": scene_prompt("outside"),
            "2": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "one", "scene_prompt": ["1", 0]}},
            "3": scene_prompt("after", ["2", 0]),
            "9": {"class_type": "SceneSaveImage", "inputs": {"images": ["3", 0]}},
        }
        workflow = outer_workflow(prompt)
        nodes = {str(node["id"]): node for node in workflow["nodes"]}
        nodes["1"]["outputs"][0]["links"] = [101]
        nodes["2"]["inputs"][0]["link"] = 101
        nodes["2"]["outputs"][0]["links"] = [102]
        nodes["3"]["inputs"][0]["link"] = 102
        source = workflow_node("80", "UnrelatedSource", [700, 0])
        target = workflow_node("81", "UnrelatedTarget", [900, 0], ("scene_prompt",))
        source["outputs"][0]["links"] = [501]
        target["inputs"][0]["link"] = 501
        workflow["nodes"].extend([source, target])
        workflow["links"] = [
            [101, 1, 0, 2, 0, "SCENE_PROMPT"],
            [102, 2, 0, 3, 0, "SCENE_PROMPT"],
            [501, 80, 0, 81, 0, "SCENE_PROMPT"],
        ]
        unchanged_reroute = {"id": 3, "linkIds": [501], "pos": [800, 0]}
        workflow["reroutes"] = [
            {"id": 1, "linkIds": [101], "pos": [75, 0]},
            {"id": 2, "linkIds": [102], "pos": [225, 0]},
            unchanged_reroute,
            {"id": 4, "linkIds": [101, 501], "pos": [400, 0]},
        ]
        saved_prompt, saved_extra = self.nodes._metadata_for_save_mode(
            prompt,
            {"workflow": workflow},
            "9",
            self.nodes.SAVE_METADATA_WORKFLOW,
            {"run_handle": self.run_handle, "source_node_ids": ["1", "2", "3"]},
            True,
        )
        self.assertNotIn("2", saved_prompt)
        reroutes = saved_extra["workflow"]["reroutes"]
        self.assertEqual(next(reroute for reroute in reroutes if reroute["id"] == 3), unchanged_reroute)
        self.assertEqual(next(reroute for reroute in reroutes if reroute["id"] == 4)["linkIds"], [501])
        self.assertEqual({reroute["id"] for reroute in reroutes}, {3, 4})
        link_ids = {link[0] for link in saved_extra["workflow"]["links"]}
        self.assertTrue(all(link_id in link_ids for reroute in reroutes for link_id in reroute["linkIds"]))
        for node in saved_extra["workflow"]["nodes"]:
            for slot in node.get("inputs", []):
                if isinstance(slot, dict) and slot.get("link") is not None:
                    self.assertIn(slot["link"], link_ids)
            for slot in node.get("outputs", []):
                if isinstance(slot, dict):
                    self.assertTrue(all(link_id in link_ids for link_id in slot.get("links", [])))

    def test_full_expansion_keeps_existing_reroute_link_ids(self):
        self.put_snapshots({"one": simple_preset("one")})
        prompt = {
            "1": scene_prompt("outside"),
            "2": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "one", "scene_prompt": ["1", 0]}},
            "9": {"class_type": "SceneSaveImage", "inputs": {"images": ["2", 0]}},
        }
        workflow = outer_workflow(prompt)
        source = workflow_node("80", "RerouteSource", [700, 0])
        target = workflow_node("81", "RerouteTarget", [900, 0], ("scene_prompt",))
        source["outputs"][0]["links"] = [812]
        target["inputs"][0]["link"] = 812
        workflow["nodes"].extend([source, target])
        workflow["links"] = [[812, 80, 0, 81, 0, "SCENE_PROMPT"]]
        workflow["reroutes"] = [{"id": 98, "linkIds": [812], "pos": [800, 0]}]
        workflow["last_link_id"] = 900
        _saved_prompt, saved_extra = self.nodes._metadata_for_save_mode(
            prompt,
            {"workflow": workflow},
            "9",
            self.nodes.SAVE_METADATA_WORKFLOW,
            {"run_handle": self.run_handle, "source_node_ids": ["1", "2"]},
            True,
        )
        self.assertIn([812, 80, 0, 81, 0, "SCENE_PROMPT"], saved_extra["workflow"]["links"])
        self.assertEqual(saved_extra["workflow"]["reroutes"], workflow["reroutes"])
        self.assertGreater(saved_extra["workflow"]["last_link_id"], 900)

    def test_execution_path_keeps_the_selected_queue_branch_inside_a_preset(self):
        preset_nodes = {
            "10": {"class_type": "ScenePresetInput", "inputs": {}},
            "11": scene_prompt("left", ["10", 0]),
            "12": scene_prompt("right", ["10", 0]),
            "13": {"class_type": "ScenePrompterQueue", "inputs": {"scene_prompt1": ["11", 0], "scene_prompt2": ["12", 0]}},
            "14": {"class_type": "ScenePresetOutput", "inputs": {"preset_id": "queue", "preset_name": "queue", "scene_prompt": ["13", 0]}},
        }
        preset_workflow = [
            workflow_node("10", "ScenePresetInput", [0, 0]),
            workflow_node("11", "ScenePrompter", [10, 40], ("scene_prompt",)),
            workflow_node("12", "ScenePrompter", [10, 130], ("scene_prompt",)),
            workflow_node("13", "ScenePrompterQueue", [260, 80], ("scene_prompt1", "scene_prompt2")),
            workflow_node("14", "ScenePresetOutput", [450, 80], ("scene_prompt",)),
        ]
        self.put_snapshots({"queue": preset("queue", preset_nodes, preset_workflow)})
        prompt = {
            "1": scene_prompt("outside"),
            "2": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "queue", "scene_prompt": ["1", 0]}},
            "4": {"class_type": "ScenePrompterExpand", "inputs": {"scene_prompt": ["2", 0]}},
            "9": {"class_type": "SceneSaveImage", "inputs": {"images": ["4", 0]}},
        }
        saved_prompt, saved_extra = self.metadata(
            prompt,
            self.nodes.SAVE_METADATA_EXECUTION_PATH,
            ["1", "2/11", "2/13", "2", "4"],
        )
        names = {node["inputs"].get("prompt_name") for node in saved_prompt.values() if node["class_type"] == "ScenePrompter"}
        self.assertEqual(names, {"outside", "left"})
        self.assertIn("ScenePrompterQueue", {node["class_type"] for node in saved_prompt.values()})
        self.assertNotIn("right", names)
        saved_ids = {str(node["id"]) for node in saved_extra["workflow"]["nodes"]}
        self.assertEqual(saved_ids, set(saved_prompt))

    def test_execution_path_keeps_the_selected_matrix_node_inside_a_preset(self):
        preset_nodes = {
            "10": {"class_type": "ScenePresetInput", "inputs": {}},
            "11": {"class_type": "SceneMatrix", "inputs": {"matrix_json": '{"version":1,"sets":[]}', "scene_prompt": ["10", 0]}},
            "12": {"class_type": "ScenePresetOutput", "inputs": {"preset_id": "matrix", "preset_name": "matrix", "scene_prompt": ["11", 0]}},
        }
        preset_workflow = [
            workflow_node("10", "ScenePresetInput", [0, 0]),
            workflow_node("11", "SceneMatrix", [60, 60], ("scene_prompt",)),
            workflow_node("12", "ScenePresetOutput", [300, 60], ("scene_prompt",)),
        ]
        self.put_snapshots({"matrix": preset("matrix", preset_nodes, preset_workflow)})
        prompt = {
            "1": scene_prompt("outside"),
            "2": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "matrix", "scene_prompt": ["1", 0]}},
            "4": {"class_type": "ScenePrompterExpand", "inputs": {"scene_prompt": ["2", 0]}},
            "9": {"class_type": "SceneSaveImage", "inputs": {"images": ["4", 0]}},
        }
        saved_prompt, _ = self.metadata(
            prompt,
            self.nodes.SAVE_METADATA_EXECUTION_PATH,
            ["1", "2/11", "2", "4"],
        )
        self.assertEqual(sum(node["class_type"] == "SceneMatrix" for node in saved_prompt.values()), 1)

    def test_matrix_preset_workflow_nodes_keep_required_fields_and_replay_order(self):
        child = simple_preset("child", name="inside")
        parent = simple_preset("parent")
        parent["api_graph"]["output"]["11"] = {
            "class_type": "ScenePresetReference", "inputs": {"preset_id": "child", "scene_prompt": ["10", 0]}}
        parent["workflow"]["nodes"][1]["type"] = "ScenePresetReference"
        snapshots = {"child": child, "parent": parent}
        for nested, preset_rows in ((False, 1), (False, 2), (True, 2)):
            with self.subTest(nested=nested, preset_rows=preset_rows):
                rows = [{"row_id": "normal", "name": "normal", "path_label": "normal", "positive_base": "normal"}]
                rows.extend({"row_id": f"preset-{index}", "name": f"row-{index}", "path_label": f"row-{index}",
                             "row_kind": "preset", "preset_id": "parent" if nested else "child"}
                            for index in range(preset_rows))
                prompt = {"1": scene_prompt("outside"),
                    "4": {"class_type": "SceneMatrix", "inputs": {
                        "scene_prompt": ["1", 0], "matrix_json": json.dumps({"version": 1, "sets": rows})}},
                    "8": {"class_type": "ScenePrompterExpand", "inputs": {"scene_prompt": ["4", 0]}},
                    "9": {"class_type": "SceneSaveImage", "inputs": {"scene_info": ["8", 2]}}}
                workflow = outer_workflow(prompt)
                original = next(node for node in workflow["nodes"] if node["id"] == 4)
                original.update(flags={"collapsed": True, "pinned": True}, order=37)
                before = copy.deepcopy((prompt, workflow, snapshots))
                runtime = self.presets._scene_node_value(prompt, "4", snapshots, set())
                expanded, saved, _aliases = self.metadata_module.expand_preset_references(prompt, workflow, snapshots)
                self.assertEqual((prompt, workflow, snapshots), before)
                self.assertFalse(any(node["class_type"] == "ScenePresetReference" for node in expanded.values()))
                for node in saved["nodes"]:
                    for field in ("id", "type", "pos", "size", "flags", "order", "mode", "properties"):
                        self.assertIn(field, node, (node["id"], field))
                    self.assertIn(type(node["id"]), (int, str))
                    self.assertIsInstance(node["type"], str)
                    for field in ("pos", "size"):
                        self.assertIsInstance(node[field], list)
                        self.assertEqual(len(node[field]), 2)
                        self.assertTrue(all(type(value) in (int, float) for value in node[field]))
                    self.assertIsInstance(node["flags"], dict)
                    self.assertIn(type(node["order"]), (int, float))
                    self.assertIn(type(node["mode"]), (int, float))
                    self.assertIsInstance(node["properties"], dict)
                root = next(node for node in saved["nodes"] if node["id"] == 4)
                self.assertEqual(root["flags"], original["flags"])
                self.assertIsNot(root["flags"], original["flags"])
                self.assertEqual(root["order"], 37)
                generated = [node for node in saved["nodes"] if str(node["id"]) not in prompt]
                self.assertTrue(generated)
                for node in generated:
                    self.assertEqual(node["flags"], {})
                    self.assertEqual(node["order"], 0)
                root["flags"]["collapsed"] = False
                self.assertTrue(original["flags"]["collapsed"])
                for node in workflow["nodes"]:
                    if node["id"] != 4:
                        copied = next(item for item in saved["nodes"] if item["id"] == node["id"])
                        for field in ("flags", "order", "pos", "size", "widgets_values"):
                            self.assertEqual(copied[field], node[field])
                saved_nodes = {str(node["id"]): node for node in saved["nodes"]}
                for link_id, source, source_slot, target, target_slot, _kind in saved["links"]:
                    self.assertIn(link_id, saved_nodes[str(source)]["outputs"][source_slot]["links"])
                    self.assertEqual(saved_nodes[str(target)]["inputs"][target_slot]["link"], link_id)
                replay = self.presets._scene_node_value(expanded, "4", {}, set())
                expected = ["outside, normal", *("outside, inside" for _ in range(preset_rows))]
                for plan in (runtime, replay):
                    self.assertEqual(plan["stats"]["total_batches"], len(expected))
                    self.assertEqual([self.nodes.ScenePromptExpand().expand(scene_prompt=plan, current_index=index)[0]
                                      for index in range(len(expected))], expected)

    def test_matrix_lowering_copies_replaced_root_flags_and_defaults_missing_fields(self):
        matrix = {"class_type": "SceneMatrix", "inputs": {"matrix_json": json.dumps({"version": 1,
            "sets": [{"row_id": "preset", "name": "preset", "path_label": "preset", "row_kind": "preset", "preset_id": "child"}]})}}
        for flags, order in (({"collapsed": True}, 37), (None, None)):
            with self.subTest(flags=flags):
                prompt = {"4": copy.deepcopy(matrix)}
                workflow = outer_workflow(prompt)
                original = workflow["nodes"][0]
                if flags is None:
                    original.pop("flags")
                    original.pop("order")
                else:
                    original.update(flags=flags, order=order)
                state = {"inserted": set(), "physical_links": []}
                self.assertTrue(self.metadata_module._inline_matrix_presets(prompt, workflow, "4", {}, state))
                root = next(node for node in workflow["nodes"] if node["id"] == 4)
                self.assertEqual(root["flags"], flags or {})
                self.assertEqual(root["order"], order or 0)
                self.assertIsNot(root["flags"], flags)
                root["flags"]["collapsed"] = False
                if flags is not None:
                    self.assertTrue(flags["collapsed"])

    def test_nested_and_repeated_references_have_distinct_nodes(self):
        child = simple_preset("child", name="child")
        parent_nodes = {
            "20": {"class_type": "ScenePresetInput", "inputs": {}},
            "21": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "child", "scene_prompt": ["20", 0]}},
            "22": {"class_type": "ScenePresetOutput", "inputs": {"preset_id": "parent", "preset_name": "parent", "scene_prompt": ["21", 0]}},
        }
        parent_workflow = [
            workflow_node("20", "ScenePresetInput", [0, 0]),
            workflow_node("21", "ScenePresetReference", [80, 30], ("scene_prompt",)),
            workflow_node("22", "ScenePresetOutput", [300, 30], ("scene_prompt",)),
        ]
        self.put_snapshots({"child": child, "parent": preset("parent", parent_nodes, parent_workflow)})
        prompt = {
            "1": scene_prompt("outside"),
            "2": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "parent", "scene_prompt": ["1", 0]}},
            "3": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "child", "scene_prompt": ["1", 0]}},
            "4": {"class_type": "ScenePrompterMerge", "inputs": {"scene_prompt1": ["2", 0], "scene_prompt2": ["3", 0]}},
            "9": {"class_type": "SceneSaveImage", "inputs": {"images": ["4", 0]}},
        }
        saved_prompt, _ = self.metadata(prompt, self.nodes.SAVE_METADATA_WORKFLOW, ["1"])
        self.assertNotIn("ScenePresetReference", {node["class_type"] for node in saved_prompt.values()})
        child_nodes = [node_id for node_id, node in saved_prompt.items() if node.get("inputs", {}).get("prompt_name") == "child"]
        self.assertEqual(len(child_nodes), 2)
        self.assertEqual(len(set(child_nodes)), 2)

    def test_snapshot_is_used_and_prompt_only_ignores_expansion(self):
        snapshot = simple_preset("one", name="snapshot")
        self.put_snapshots({"one": snapshot})
        prompt = {
            "1": scene_prompt("outside"),
            "2": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "one", "scene_prompt": ["1", 0]}},
            "9": {"class_type": "SceneSaveImage", "inputs": {"images": ["2", 0]}},
        }
        snapshot["api_graph"]["output"]["11"]["inputs"]["prompt_name"] = "changed later"
        saved_prompt, _ = self.metadata(prompt, self.nodes.SAVE_METADATA_WORKFLOW, ["1"])
        names = {node["inputs"].get("prompt_name") for node in saved_prompt.values() if node["class_type"] == "ScenePrompter"}
        self.assertIn("snapshot", names)
        prompt_only, prompt_only_extra = self.nodes._metadata_for_save_mode(
            prompt, {"workflow": outer_workflow(prompt)}, "9", self.nodes.SAVE_METADATA_PROMPT_ONLY,
            {"run_handle": "missing"}, True,
        )
        self.assertIsNone(prompt_only)
        self.assertNotIn("workflow", prompt_only_extra)

    def test_boolean_input_is_optional_and_default_false(self):
        input_types = self.nodes.SceneSaveImage.INPUT_TYPES()
        self.assertNotIn("expand_preset_contents", input_types["required"])
        optional = input_types["optional"]
        self.assertEqual(list(optional).index("expand_preset_contents"), 0)
        self.assertEqual(list(optional).index("scene_info"), 1)
        self.assertEqual(optional["expand_preset_contents"][0], "BOOLEAN")
        self.assertIs(optional["expand_preset_contents"][1]["default"], False)

    def test_runtime_preset_nodes_record_their_expanded_source_lineage(self):
        value = simple_preset("one")
        value["metadata"]["sha256"] = self.presets._content_hash(value["api_graph"], value["workflow"])
        self.put_snapshots({"one": value})
        expanded = self.presets.expand_preset_reference(
            "one", run_handle=self.run_handle, source_node_id="2"
        )
        self.assertEqual(expanded["rows"][0]["row"]["source_node_ids"], ["2/11", "2"])

    def test_png_metadata_contains_a_reloadable_expanded_graph(self):
        self.put_snapshots({"one": simple_preset("one")})
        prompt = {
            "1": scene_prompt("outside"),
            "2": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "one", "scene_prompt": ["1", 0]}},
            "3": scene_prompt("after", ["2", 0]),
            "9": {"class_type": "SceneSaveImage", "inputs": {"images": ["3", 0]}},
        }
        result = self.nodes.SceneSaveImage().save_images(
            [torch.zeros((8, 8, 3))],
            "metadata",
            metadata_mode=self.nodes.SAVE_METADATA_WORKFLOW,
            expand_preset_contents=True,
            scene_info={"use_run_dir": False, "file_index": 1, "run_handle": self.run_handle, "source_node_ids": ["1", "2/11", "2", "3"]},
            prompt=prompt,
            extra_pnginfo={"workflow": outer_workflow(prompt)},
            unique_id="9",
        )
        with Image.open(Path(result["result"][1])) as image:
            metadata = dict(image.text)
        saved_prompt = json.loads(metadata["prompt"])
        saved_workflow = json.loads(metadata["workflow"])
        self.assertNotIn("ScenePresetReference", {node["class_type"] for node in saved_prompt.values()})
        node_ids = {str(node["id"]) for node in saved_workflow["nodes"]}
        self.assertEqual(node_ids, set(saved_prompt))
        self.assertTrue(all(str(link[1]) in node_ids and str(link[3]) in node_ids for link in saved_workflow["links"]))

    def test_png_preset_expansion_preserves_workflow_v1_links_and_bypass(self):
        child = bypassed_preset("one", "first")
        authored_titles = {10: "Authored input", 11: "Authored interior", 12: "Authored bypass", 13: "Authored output"}
        for child_node in child["workflow"]["nodes"]:
            if child_node["id"] in authored_titles:
                child_node["title"] = authored_titles[child_node["id"]]
        workflow_v1(child["workflow"])
        self.put_snapshots({"one": child})
        prompt = {
            "1": scene_prompt("outside"),
            "2": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "one", "scene_prompt": ["1", 0]}},
            "9": {"class_type": "SceneSaveImage", "inputs": {"images": ["2", 0]}},
        }
        workflow = outer_workflow(prompt)
        workflow["links"] = [[1, 1, 0, 2, 1, "SCENE_PROMPT"], [2, 2, 0, 9, 0, "SCENE_PROMPT"]]
        by_id = {node["id"]: node for node in workflow["nodes"]}
        by_id[2]["title"] = "Calling reference"
        by_id[1]["outputs"][0]["links"] = [1]
        by_id[2]["inputs"][1]["link"] = 1
        by_id[2]["outputs"][0]["links"] = [2]
        by_id[9]["inputs"][0]["link"] = 2
        workflow_v1(workflow)
        workflow["state"].update(lastNodeId=100, lastLinkId=200)
        info = {"use_run_dir": False, "file_index": 1, "run_handle": self.run_handle,
                "source_node_ids": ["1", "2/11", "2"]}
        for mode in (self.nodes.SAVE_METADATA_WORKFLOW, self.nodes.SAVE_METADATA_EXECUTION_PATH):
            with self.subTest(mode=mode):
                result = self.nodes.SceneSaveImage().save_images(
                    [torch.zeros((8, 8, 3))], "workflow-v1", metadata_mode=mode, expand_preset_contents=True,
                    scene_info=info, prompt=prompt, extra_pnginfo={"workflow": workflow}, unique_id="9",
                )
                with Image.open(Path(result["result"][1])) as image:
                    saved = json.loads(image.text["workflow"])
                self.assertEqual(saved["version"], 1)
                self.assertNotIn("last_node_id", saved)
                self.assertNotIn("last_link_id", saved)
                self.assertEqual(saved["state"]["lastRerouteId"], 9)
                nodes = {node["id"]: node for node in saved["nodes"]}
                selected_mode = mode == self.nodes.SAVE_METADATA_EXECUTION_PATH
                expected_titles = set(authored_titles.values()) if selected_mode else set(authored_titles.values()) - {"Authored input"}
                self.assertEqual({node.get("title") for node in nodes.values() if node["id"] > 100}, expected_titles)
                boundary, = [node for node in nodes.values() if "scene_preset_source_name" in node["properties"]]
                self.assertEqual((boundary["type"], boundary["title"], boundary["properties"]["scene_preset_source_name"]),
                                 ("ScenePromptCounter", "Authored output", "Calling reference"))
                bypass, = [node["id"] for node in nodes.values() if node["mode"] == 4]
                self.assertGreater(bypass, 100)
                self.assertNotIn(2, nodes)
                self.assertEqual(saved["state"]["lastNodeId"], max(nodes))
                self.assertTrue(all(isinstance(link, dict) and link["id"] > 200 for link in saved["links"]))
                self.assertEqual(saved["state"]["lastLinkId"], max(link["id"] for link in saved["links"]))
                bypass_source = 1
                if selected_mode:
                    inlet, = [node for node in nodes.values() if node.get("title") == "Authored input"]
                    self.assertEqual(inlet["type"], "ScenePresetInput")
                    bypass_source = inlet["id"]
                    upstream, = [link for link in saved["links"] if link["target_id"] == bypass_source]
                    self.assertEqual((upstream["origin_id"], inlet["inputs"][upstream["target_slot"]]["name"]), (1, "scene_prompt"))
                self.assertEqual({link["origin_id"] for link in saved["links"] if link["target_id"] == bypass}, {bypass_source})
                for link in saved["links"]:
                    source = nodes[link["origin_id"]]["outputs"][link["origin_slot"]]
                    target = nodes[link["target_id"]]["inputs"][link["target_slot"]]
                    self.assertIn(link["id"], source["links"])
                    self.assertEqual(target["link"], link["id"])

    def test_full_expansion_includes_canvas_only_matrix_preset_rows(self):
        self.put_snapshots({"one": simple_preset("one")})
        prompt = {"1": scene_prompt("outside"), "9": {"class_type": "SceneSaveImage", "inputs": {"images": ["1", 0]}}}
        workflow = outer_workflow(prompt)
        matrix = workflow_node("8", "SceneMatrix", [320, 0], ("scene_prompt",))
        matrix["widgets_values"] = []
        matrix["properties"]["scene_matrix_json"] = json.dumps({"version": 1, "sets": [
            {"row_id": "preset", "name": "preset", "path_label": "preset", "row_kind": "preset", "preset_id": "one"},
        ]})
        workflow["nodes"].append(matrix)
        saved_prompt, saved = self.nodes._metadata_for_save_mode(
            prompt, {"workflow": workflow}, "9", self.nodes.SAVE_METADATA_WORKFLOW,
            {"run_handle": self.run_handle, "source_node_ids": ["1"]}, True,
        )
        self.assertEqual(saved_prompt, prompt)
        nodes = {node["id"]: node for node in saved["workflow"]["nodes"]}
        self.assertEqual(nodes[8]["type"], "ScenePrompterMerge")
        self.assertFalse(any(node["type"] == "ScenePresetReference" for node in nodes.values()))
        self.assertEqual(sum(node["type"] == "ScenePrompter" for node in nodes.values()), 2)


if __name__ == "__main__":
    unittest.main()
