import asyncio
import copy
import importlib
import json
import tempfile
import types
import unittest
from pathlib import Path

from test_preset_metadata import scene_prompt, workflow_node
from test_routes import load_routes
from test_scene_presets import matrix_line


def node(kind, **inputs):
    return {"class_type": kind, "inputs": inputs}


class SceneVariablesPresetTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.routes = load_routes(Path(self.temp.name))
        self.presets = importlib.import_module(f"{self.routes.__package__}.presets")
        self.nodes = importlib.import_module(f"{self.routes.__package__}.nodes")
        self.runs = importlib.import_module(f"{self.routes.__package__}.runs")

    def workflow(self, graph):
        nodes, links = {}, []
        for node_id, item in graph.items():
            kind = item["class_type"]
            names = [name for name, value in item["inputs"].items() if isinstance(value, list)]
            outputs = {"ScenePresetInput": 12, "ScenePromptGetter": 2,
                       "ScenePrompterExpand": 8, "ScenePromptRandomRoute": 10}.get(kind, 1)
            nodes[node_id] = workflow_node(node_id, kind, [int(node_id) * 200, 0], names, outputs)
        for node_id, item in graph.items():
            for slot, port in enumerate(nodes[node_id]["inputs"]):
                source, output = item["inputs"][port["name"]]
                port_type = "STRING" if port["name"] == "name" else "SCENE_PROMPT"
                port.update(type=port_type, link=len(links) + 1)
                nodes[source]["outputs"][output]["links"].append(port["link"])
                links.append([port["link"], int(source), output, int(node_id), slot, port_type])
        return {"nodes": list(nodes.values()), "links": links, "groups": [],
                "last_node_id": max(map(int, nodes)), "last_link_id": len(links)}

    def save_preset(self, preset_id, graph):
        self.presets.save_preset({"preset_id": preset_id, "output_node_id": "3", "api_graph": {"output": graph},
                                  "workflow": self.workflow(graph)})

    def prepare(self, graph, expand_id="20", workflow=None):
        payload = {"api_graph": {"output": graph}, "expand_node_id": expand_id}
        if workflow is not None:
            payload["workflow"] = workflow

        async def data():
            return payload

        request = types.SimpleNamespace(json=data, user_id="default")
        response = asyncio.run(self.routes._test_routes[("POST", "/scene_prompt/runs/prepare")](request))
        if handle := response["payload"].get("run_handle"):
            self.addCleanup(self.presets.release_scene_preset_snapshot, handle, "default")
            self.addCleanup(self.runs.release_run_context, handle, "default")
        return response

    def nested_getter(self):
        leaf = {"1": node("ScenePresetInput"),
                "2": node("ScenePromptGetter", name=["4", 0], scene_prompt=["1", 0]),
                "3": node("ScenePresetOutput", scene_prompt=["2", 1]),
                "4": node("PrimitiveString", value="setting")}
        middle = {"1": node("ScenePresetInput"),
                  "2": node("ScenePresetReference", preset_id="leaf", scene_prompt=["1", 0]),
                  "3": node("ScenePresetOutput", scene_prompt=["2", 0])}
        self.save_preset("leaf", leaf)
        self.save_preset("middle", middle)
        compact = self.presets._compact_preset_list_graph({"output": leaf})["output"]
        self.assertEqual(compact["4"]["inputs"]["value"], "setting")
        self.assertEqual(compact["3"]["inputs"]["scene_prompt"], ["2", 1])
        return leaf

    def nested_graph(self):
        return {"1": scene_prompt("pass A"), "2": scene_prompt("saved A"),
                "3": node("ScenePromptSetter", name="setting", scene_prompt=["1", 0], input_scene_prompt=["2", 0]),
                "4": node("ScenePresetReference", preset_id="middle", scene_prompt=["3", 0]),
                "5": scene_prompt("pass B"), "6": scene_prompt("saved B"),
                "7": node("ScenePromptSetter", name="setting", scene_prompt=["5", 0], input_scene_prompt=["6", 0]),
                "8": node("ScenePresetReference", preset_id="middle", scene_prompt=["7", 0]),
                "9": node("ScenePrompterQueue", scene_prompt1=["4", 0], scene_prompt2=["8", 0]),
                "20": node("ScenePrompterExpand", scene_prompt=["9", 0]),
                "30": node("SceneSaveImage", scene_info=["20", 2])}

    def plan(self, graph, handle="", **kwargs):
        resolved = self.presets.snapshot_presets_for_metadata(handle) if handle else {}
        source = graph["20"]["inputs"]["scene_prompt"]
        result = self.presets._scene_node_value(graph, source[0], resolved, set(), run_handle=handle, **kwargs)
        return self.presets._output_value(graph, source, result)

    def texts(self, plan):
        return [self.nodes.ScenePromptExpand().expand(scene_prompt=plan, current_index=index)[0]
                for index in range(plan["stats"]["total_batches"])]

    def test_nested_same_name_is_path_local_and_missing_stops_prepare(self):
        self.nested_getter()
        graph = self.nested_graph()
        response = self.prepare(graph)
        self.assertEqual(response["status"], 200, response)
        self.assertEqual(response["payload"]["total_batches"], 2)
        self.assertEqual(self.texts(self.plan(graph, response["payload"]["run_handle"])), ["saved A", "saved B"])

        missing = copy.deepcopy(graph)
        missing["8"]["inputs"]["scene_prompt"] = ["5", 0]
        response = self.prepare(missing)
        self.assertEqual(response["status"], 400, response)
        self.assertIn("setting", response["payload"]["error"])
        self.assertIn("未登録", response["payload"]["error"])
        self.assertIn("Preset「middle」 → Preset「leaf」", response["payload"]["error"])
        self.assertEqual(response["payload"]["node_id"], "2")
        self.assertNotIn("run_handle", response["payload"])

    def test_positive_random_arms_are_validated_and_zero_gate_arms_are_not(self):
        graph = {"1": scene_prompt("base"),
                 "2": node("ScenePromptRandomRoute", weights_json=json.dumps([10000, 0] + [0] * 8),
                           scene_prompt=["1", 0]),
                 "3": node("ScenePromptSetter", name="setting", scene_prompt=["2", 0]),
                 "4": node("ScenePromptGetter", name="setting", scene_prompt=["3", 0]),
                 "5": node("ScenePromptGetter", name="missing", scene_prompt=["2", 1]),
                 "6": node("ScenePromptRandomRouteOutput", scene_prompt1=["4", 1], scene_prompt2=["5", 1]),
                 "20": node("ScenePrompterExpand", scene_prompt=["6", 0])}
        prepared = self.prepare(graph)
        self.assertEqual(prepared["status"], 200, prepared)
        graph["2"]["inputs"]["weights_json"] = json.dumps([5000, 5000] + [0] * 8)
        failed = self.prepare(graph)
        self.assertEqual(failed["status"], 400, failed)
        self.assertEqual(failed["payload"]["node_id"], "5")
        self.assertIn("missing", failed["payload"]["error"])

        graph = {"1": scene_prompt("base"),
                 "2": node("ScenePromptGetter", name="missing", scene_prompt=["1", 0]),
                 "3": node("ScenePromptGate", enabled=False, scene_prompt=["2", 1]),
                 "4": node("ScenePromptGetter", name="also missing", scene_prompt=["3", 0]),
                 "5": node("ScenePrompterQueue", scene_prompt1=["4", 1], scene_prompt2=["1", 0]),
                 "20": node("ScenePrompterExpand", scene_prompt=["5", 0])}
        response = self.prepare(graph)
        self.assertEqual(response["status"], 200, response)
        self.assertEqual(response["payload"]["total_batches"], 1)

    def test_missing_nested_getter_in_independent_to_text_path_stops_prepare(self):
        self.nested_getter()
        graph = {"1": scene_prompt("ordinary"), "2": scene_prompt("auxiliary"),
                 "3": node("ScenePresetReference", preset_id="middle", scene_prompt=["2", 0]),
                 "4": node("ScenePromptToText", scene_prompt=["3", 0]),
                 "20": node("ScenePrompterExpand", scene_prompt=["1", 0]),
                 "30": node("SceneSaveImage", scene_info=["20", 2], filename_prefix=["4", 0])}
        for inputs in ({"scene_prompt": ["1", 0]}, {}):
            graph["20"]["inputs"] = inputs
            with self.subTest(expand_has_scene_prompt=bool(inputs)):
                response = self.prepare(graph)
                self.assertEqual(response["status"], 400, response)
                self.assertIn("setting", response["payload"]["error"])
        graph["5"] = node("ScenePromptSetter", name="setting", scene_prompt=["2", 0])
        graph["3"]["inputs"]["scene_prompt"] = ["5", 0]
        response = self.prepare(graph)
        self.assertEqual(response["status"], 200, response)
        self.assertEqual(response["payload"]["total_batches"], 1)

    def test_png_modes_keep_setter_inputs_and_getter_slot_without_serializing_values(self):
        self.nested_getter()
        graph = self.nested_graph()
        workflow = self.workflow(graph)
        handle = self.prepare(graph, workflow=workflow)["payload"]["run_handle"]
        plan = self.plan(graph, handle)
        _positive, _negative, info, *_ = self.nodes.ScenePromptExpand().expand(scene_prompt=plan, unique_id="20")
        info["run_handle"] = handle
        for mode, wanted in ((self.nodes.SAVE_METADATA_WORKFLOW, ["saved A", "saved B"]),
                             (self.nodes.SAVE_METADATA_EXECUTION_PATH, ["saved A"])):
            with self.subTest(mode=mode):
                replay, extra = self.nodes._metadata_for_save_mode(graph, {"workflow": workflow}, "30", mode, info, True)
                self.assertEqual(self.texts(self.plan(replay)), wanted)
                self.assertIn("3", replay)
                self.assertIn("1", replay)
                self.assertIn("2", replay)
                self.assertEqual(replay["3"]["inputs"]["input_scene_prompt"], ["2", 0])
                saved = json.dumps((replay, extra), ensure_ascii=False)
                self.assertNotIn("_variable_scope", saved)
                self.assertNotIn("SCENE_PROMPT_PLAN", saved)
                getter_ids = {int(key) for key, value in replay.items() if value["class_type"] == "ScenePromptGetter"}
                workflow_slots = [(edge[1], edge[2]) for edge in extra["workflow"]["links"] if edge[1] in getter_ids]
                self.assertEqual(set(workflow_slots), {(key, 1) for key in getter_ids})

    def test_matrix_preset_row_replays_scope_without_seeding_upstream_prompt_twice(self):
        self.nested_getter()
        graph = {"1": scene_prompt("upstream"), "2": scene_prompt("saved"),
                 "3": node("ScenePromptSetter", name="setting", scene_prompt=["1", 0], input_scene_prompt=["2", 0]),
                 "4": node("SceneMatrix", scene_prompt=["3", 0], matrix_json=json.dumps({"version": 1, "sets": [
                     matrix_line("normal", positive_base="regular"),
                     matrix_line("preset", row_kind="preset", preset_id="middle"),
                 ]})),
                 "20": node("ScenePrompterExpand", scene_prompt=["4", 0]),
                 "30": node("SceneSaveImage", scene_info=["20", 2])}
        workflow = self.workflow(graph)
        response = self.prepare(graph, workflow=workflow)
        self.assertEqual(response["status"], 200, response)
        handle = response["payload"]["run_handle"]
        plan = self.plan(graph, handle)
        self.assertEqual(self.texts(plan), ["upstream, regular", "upstream, saved"])
        _positive, _negative, info, *_ = self.nodes.ScenePromptExpand().expand(scene_prompt=plan, unique_id="20", current_index=1)
        info["run_handle"] = handle
        for mode, wanted in ((self.nodes.SAVE_METADATA_WORKFLOW, ["upstream, regular", "upstream, saved"]),
                             (self.nodes.SAVE_METADATA_EXECUTION_PATH, ["upstream, saved"])):
            with self.subTest(mode=mode):
                replay, extra = self.nodes._metadata_for_save_mode(graph, {"workflow": workflow}, "30", mode, info, True)
                self.assertEqual(self.texts(self.plan(replay)), wanted)
                inlet_ids = {int(key) for key, value in replay.items() if
                             value["class_type"] == "ScenePresetInput" and value["inputs"].get("scene_variables") == ["3", 0]}
                self.assertEqual(len(inlet_ids), 1)
                self.assertEqual({edge[3] for edge in extra["workflow"]["links"] if edge[1] == 3} & inlet_ids, inlet_ids)

    def matrix_after_queue(self):
        self.nested_getter()
        return {"1": scene_prompt("pass A"), "2": scene_prompt("pass B"),
                "3": node("SceneMatrix", matrix_json=json.dumps({"version": 1, "sets": [
                    matrix_line("A-one", positive_base="saved A1"), matrix_line("A-two", positive_base="saved A2"),
                ]})),
                "4": scene_prompt("saved B"),
                "5": node("ScenePromptSetter", name="setting", scene_prompt=["1", 0], input_scene_prompt=["3", 0]),
                "6": node("ScenePromptSetter", name="setting", scene_prompt=["2", 0], input_scene_prompt=["4", 0]),
                "7": node("ScenePrompterQueue", scene_prompt1=["5", 0], scene_prompt2=["6", 0], order_mode="alternate"),
                "8": node("ScenePromptCounter", scene_prompt=["7", 0], count=2),
                "9": node("SceneMatrix", scene_prompt=["8", 0], matrix_json=json.dumps({"version": 1, "sets": [
                     matrix_line("preset", row_kind="preset", preset_id="middle"),
                ]})),
                "20": node("ScenePrompterExpand", scene_prompt=["9", 0]),
                "30": node("SceneSaveImage", scene_info=["20", 2])}

    def test_matrix_preset_getter_uses_each_queue_route_with_unequal_row_counts(self):
        graph = self.matrix_after_queue()
        pattern = ["pass A, saved A1", "pass A, saved A2", "pass B, saved B"]
        for nested_matrix in (False, True):
            case = copy.deepcopy(graph)
            if nested_matrix:
                nested = copy.deepcopy(graph["9"])
                nested["inputs"]["scene_prompt"] = ["1", 0]
                self.save_preset("outer", {"1": node("ScenePresetInput"), "2": nested,
                                           "3": node("ScenePresetOutput", scene_prompt=["2", 0])})
                case["9"] = node("ScenePresetReference", preset_id="outer", scene_prompt=["8", 0])
            with self.subTest(nested_matrix=nested_matrix):
                response = self.prepare(case)
                self.assertEqual(response["status"], 200, response)
                self.assertEqual(response["payload"]["total_batches"], 6)
                self.assertEqual(self.texts(self.plan(case, response["payload"]["run_handle"])), pattern * 2)

        graph["6"]["inputs"]["name"] = "unrelated"
        response = self.prepare(graph)
        self.assertEqual(response["status"], 400, response)
        self.assertIn("変数「setting」はこの生成経路で未登録です", response["payload"]["error"])
        self.assertNotIn("run_handle", response["payload"])

        graph["10"] = node("ScenePromptGate", enabled=False, scene_prompt=["6", 0])
        graph["7"]["inputs"]["scene_prompt2"] = ["10", 0]
        response = self.prepare(graph)
        self.assertEqual(response["status"], 200, response)
        self.assertEqual(self.texts(self.plan(graph, response["payload"]["run_handle"])), pattern[:2] * 2)

    def test_later_matrix_can_still_read_the_queue_routes(self):
        graph = self.matrix_after_queue()
        common = scene_prompt("common")
        common["inputs"]["scene_prompt"] = ["1", 0]
        self.save_preset("ordinary", {"1": node("ScenePresetInput"), "2": common,
                                      "3": node("ScenePresetOutput", scene_prompt=["2", 0])})
        graph["10"] = node("SceneMatrix", scene_prompt=["8", 0], matrix_json=json.dumps({"version": 1, "sets": [
            matrix_line("normal preset", row_kind="preset", preset_id="ordinary"),
        ]}))
        graph["9"]["inputs"]["scene_prompt"] = ["10", 0]
        response = self.prepare(graph)
        self.assertEqual(response["status"], 200, response)
        self.assertEqual(self.texts(self.plan(graph, response["payload"]["run_handle"])),
                         ["pass A, common, saved A1", "pass A, common, saved A2", "pass B, common, saved B"] * 2)

        graph["10"] = node("ScenePromptGetter", scene_prompt=["7", 0], name="setting")
        graph["9"]["inputs"]["scene_prompt"] = ["10", 1]
        response = self.prepare(graph)
        self.assertEqual(response["status"], 200, response)
        self.assertEqual(self.texts(self.plan(graph, response["payload"]["run_handle"])),
                         ["saved A1", "saved A1, saved A2", "saved B", "saved A2, saved A1", "saved A2"])

    def test_expanded_matrix_png_replays_second_queue_arm_and_keeps_rows_editable(self):
        graph = self.matrix_after_queue()
        workflow = self.workflow(graph)
        response = self.prepare(graph, workflow=workflow)
        self.assertEqual(response["status"], 200, response)
        handle = response["payload"]["run_handle"]
        plan = self.plan(graph, handle)
        _positive, _negative, info, *_ = self.nodes.ScenePromptExpand().expand(scene_prompt=plan, unique_id="20", current_index=2)
        info["run_handle"] = handle
        wanted = ["pass A, saved A1", "pass A, saved A2", "pass B, saved B"]
        for mode, ordered in ((self.nodes.SAVE_METADATA_WORKFLOW, wanted * 2),
                              (self.nodes.SAVE_METADATA_EXECUTION_PATH, [wanted[-1]] * 2)):
            with self.subTest(mode=mode):
                replay, extra = self.nodes._metadata_for_save_mode(graph, {"workflow": workflow}, "30", mode, info, True)
                self.assertEqual(self.texts(self.plan(replay)), ordered)
                sink = replay["9"]
                self.assertEqual(sink["class_type"], "SceneExpandedMatrix")
                self.assertNotIn("ScenePresetReference", {value["class_type"] for value in replay.values()})
                self.assertEqual({edge[4] for edge in extra["workflow"]["links"] if edge[3] == 9}, {0, 1, 2})
                resolved_input = self.presets._scene_node_value(replay, sink["inputs"]["scene_prompt"][0], {}, set())
                self.assertEqual(self.texts(self.presets.SceneExpandedMatrix().build(
                    resolved_input, sink["inputs"]["rows"], sink["inputs"]["matrix_seed"], prompt=replay, unique_id="9")[0]), ordered)
                getter = next(value for value in replay.values() if value["class_type"] == "ScenePromptGetter")
                getter["inputs"]["name"] = "edited"
                failed = self.prepare(replay)
                self.assertEqual(failed["status"], 400, failed)
                self.assertIn("変数「edited」", failed["payload"]["error"])

    def test_selected_png_keeps_matrix_event_order_after_fixed_queue_arm_is_pruned(self):
        graph = self.matrix_after_queue()
        graph["4"] = node("SceneMatrix", matrix_json=json.dumps({"version": 1, "sets": [
            matrix_line("B1", positive_base="saved B1"), matrix_line("B2", positive_base="saved B2"),
        ]}))
        graph["8"] = node("ScenePromptCounter", scene_prompt=["5", 0], count=1, enable_downstream_count=False)
        graph["7"]["inputs"].update(scene_prompt1=["8", 0], order_mode="input_order")
        graph["9"]["inputs"]["scene_prompt"] = ["7", 0]
        graph["10"] = node("ScenePromptCounter", scene_prompt=["9", 0], count=2)
        graph["20"]["inputs"]["scene_prompt"] = ["10", 0]
        workflow = self.workflow(graph)
        response = self.prepare(graph, workflow=workflow)
        self.assertEqual(response["status"], 200, response)
        handle = response["payload"]["run_handle"]
        original = self.plan(graph, handle)
        expected_b = ["pass B, saved B1", "pass B, saved B2"] * 2
        self.assertEqual(self.texts(original), ["pass A, saved A1", "pass A, saved A2", *expected_b])
        original_text, _, info, *_ = self.nodes.ScenePromptExpand().expand(scene_prompt=original, unique_id="20", current_index=4)
        info["run_handle"] = handle
        replay, _ = self.nodes._metadata_for_save_mode(
            graph, {"workflow": workflow}, "30", self.nodes.SAVE_METADATA_EXECUTION_PATH, info, True,
        )
        replay_text = self.texts(self.plan(replay))
        self.assertEqual(replay_text, expected_b)
        self.assertEqual(replay_text[replay["20"]["inputs"]["current_index"]], original_text)

    def test_preset_validation_rejects_invalid_getter_slot_and_name_type(self):
        leaf = self.nested_getter()
        bad_slot = copy.deepcopy(leaf)
        bad_slot["3"]["inputs"]["scene_prompt"][1] = 2
        with self.assertRaisesRegex(ValueError, "出力番号"):
            self.presets._validate_preset_graph(bad_slot)
        bad_name = copy.deepcopy(leaf)
        bad_name["2"]["inputs"]["name"] = ["1", 0]
        with self.assertRaisesRegex(ValueError, "接続型"):
            self.presets._validate_preset_graph(bad_name)


if __name__ == "__main__":
    unittest.main()
