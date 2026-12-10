import json
import unittest
from tempfile import TemporaryDirectory
from pathlib import Path
from unittest.mock import patch

from scene_prompt_tools.plan import ScenePlanError, UnboundSceneVariableError, empty_row
from scene_prompt_tools import schedule
from scene_prompt_tools.variables import (
    finish_matrix_variable_scope, get_variable, inherit_matrix_variable_scope, inherit_variable_scope,
    set_variable, variable_scope,
)


def plan_for(label, count=1, **parts):
    row = {**empty_row(), "labels": [label], "positive_parts": [label], **parts}
    return schedule.make_plan([{"row": row, "count": count}])


def prompts(plan, seed=0):
    return [schedule.item_for_normalized_plan(plan, index, seed)["row"]["positive_parts"]
            for index in range(plan["stats"]["total_batches"])]


class ScenePromptVariableTests(unittest.TestCase):
    def test_overwrite_is_route_local_and_either_output_can_read_the_current_scope(self):
        alpha, beta = plan_for("alpha"), plan_for("beta")
        first = set_variable(alpha, "value", "set1")
        other = set_variable(first, "other")
        overwritten = set_variable(inherit_variable_scope(beta, other), "value", "set2")

        self.assertEqual(prompts(get_variable(first, "value")[1]), [["alpha"]])
        through, saved = get_variable(overwritten, "value", "getter")
        for path in (through, saved):
            row = schedule.item_for_normalized_plan(path, 0)["row"]
            self.assertEqual(row["positive_parts"], ["beta"])
            self.assertEqual(row["source_node_ids"], ["set2", "getter"])
            self.assertEqual(prompts(get_variable(path, "other")[1]), [["alpha"]])
            self.assertEqual(prompts(get_variable(path, "value")[1]), [["beta"]])
        for fresh in (beta, json.loads(json.dumps(overwritten))):
            with self.assertRaisesRegex(ScenePlanError, "value.+未登録"):
                get_variable(fresh, "value")

    def test_same_schedule_with_different_bindings_has_separate_identity(self):
        seed = plan_for("caller")
        left = inherit_variable_scope(seed, set_variable(plan_for("left"), "snapshot"))
        right = inherit_variable_scope(seed, set_variable(plan_for("right"), "snapshot"))
        self.assertEqual(left["change_key"], right["change_key"])
        self.assertIsNot(variable_scope(left), variable_scope(right))
        self.assertIsNone(variable_scope(seed))
        self.assertEqual(prompts(get_variable(left, "snapshot")[1]), [["left"]])
        self.assertEqual(prompts(get_variable(right, "snapshot")[1]), [["right"]])

    def test_capture_preserves_path_lora_model_latent_and_large_count_without_enumeration(self):
        lora = {"name": "style.safetensors", "model_mode": "Anima", "strength_model": 0.9,
                "strength_clip": 0.5, "positive_parts": ["trigger"], "negative_parts": []}
        count = 2_000_000
        staged = plan_for("body", count, path_parts=["base", "body"], loras=[lora],
                          negative_parts=["negative"], latent={"width": 512, "height": 512, "batch_size": 2},
                          model_links={kind: ["loader", index] for index, kind in enumerate(("model", "clip", "vae"))})
        before = schedule.item_for_normalized_plan(staged, 0)["row"]
        bound = set_variable(staged, "snapshot", "setter")
        along = schedule.multiply_count(bound, 2)
        with patch.object(schedule, "item_for_normalized_plan", side_effect=AssertionError("expanded rows during lookup")):
            through, saved = get_variable(along, "snapshot", "getter")
        self.assertEqual(through["total_batches"], count * 2)
        self.assertEqual(saved["total_batches"], count)
        self.assertEqual(len(saved["units"]), 1)
        after = schedule.item_for_normalized_plan(saved, count - 1)["row"]
        self.assertEqual(after["source_node_ids"], ["setter", "getter"])
        for key in ("path_parts", "loras", "negative_parts", "latent", "model_links", "prompt_trace"):
            self.assertEqual(after.get(key), before.get(key), key)

    def test_setter_can_capture_a_separate_plan_without_replacing_the_route(self):
        caller = schedule.with_source_node(plan_for("caller"), "caller")
        value = schedule.with_source_node(plan_for("value", 2), "value")
        bound = set_variable(caller, "v", "setter", input_scene_prompt=value)
        through, saved = get_variable(bound, "v", "getter")
        self.assertEqual(prompts(through), [["caller"]])
        self.assertEqual(prompts(saved), [["value"], ["value"]])
        for plan, source in ((through, "caller"), (saved, "value")):
            self.assertEqual(schedule.item_for_normalized_plan(plan, 0)["row"]["source_node_ids"],
                             [source, "setter", "getter"])

        arms = schedule.random_route(caller, [5000, 5000, *([0] * 8)], "gate")
        with self.assertRaisesRegex(ScenePlanError, "v.+別の Random Route"):
            set_variable(arms[0], "v", input_scene_prompt=arms[1])
        saved_arm = get_variable(set_variable(arms[0], "v", input_scene_prompt=value), "v")[1]
        self.assertEqual(saved_arm["random_guards"], arms[0]["random_guards"])

    def test_queue_replays_only_matching_route_snapshots_and_keeps_row_order(self):
        left = set_variable(plan_for("A", 2), "local")
        right = set_variable(plan_for("B", 2), "local")
        for mode, expected in (
            ("input_order", ["A", "A", "A", "A", "B", "B", "B", "B"]),
            ("alternate", ["A", "A", "B", "B", "A", "A", "B", "B"]),
        ):
            with self.subTest(mode=mode):
                joined = schedule.queue([left, right], order_mode=mode, alternate_block_size=2, downstream_count_mode="fixed")
                result = get_variable(joined, "local")[1]
                self.assertEqual(prompts(schedule.multiply_count(result, 9)), [[name] for name in expected])
        self.assertEqual(prompts(get_variable(schedule.queue([left, left]), "local")[1]), [["A"]] * 4)
        self.assertEqual(prompts(get_variable(schedule.queue([left, schedule.make_plan([])]), "local")[1]), [["A"]] * 2)
        with self.assertRaisesRegex(UnboundSceneVariableError, "local.+未登録"):
            get_variable(schedule.queue([left, plan_for("unbound")]), "local")

    def test_merge_distinguishes_reference_and_conflicting_independent_values(self):
        left, right = set_variable(plan_for("A"), "v"), set_variable(plan_for("B"), "v")
        self.assertEqual(prompts(get_variable(schedule.merge(left, plan_for("plain")), "v")[1]), [["A"]])
        shared = inherit_variable_scope(plan_for("extra"), left)
        self.assertEqual(prompts(get_variable(schedule.merge(left, shared), "v")[1]), [["A"]])
        mixed = schedule.merge(left, right)
        with self.assertRaisesRegex(ScenePlanError, "v.+異なる値"):
            get_variable(mixed, "v")
        self.assertEqual(prompts(get_variable(set_variable(mixed, "v"), "v")[1]), [["A", "B"]])

    def test_matrix_scope_rejects_only_retrieval_of_a_branched_upstream(self):
        left = set_variable(plan_for("A"), "v")
        right = set_variable(plan_for("B"), "v")
        with_single = inherit_matrix_variable_scope(plan_for("row"), left)
        self.assertEqual(prompts(get_variable(with_single, "v")[1]), [["A"]])

        upstream = schedule.queue([left, right])
        with_both = inherit_matrix_variable_scope(plan_for("row"), upstream)
        with self.assertRaisesRegex(ScenePlanError, "v.+Matrix.+複数"):
            get_variable(with_both, "v")
        self.assertEqual(prompts(get_variable(set_variable(with_both, "v"), "v")[1]), [["row"]])
        matrix_rows = schedule.queue([with_both, with_both])
        mixed = finish_matrix_variable_scope(schedule.merge(upstream, matrix_rows), upstream, matrix_rows)
        self.assertIs(variable_scope(mixed), variable_scope(upstream))
        self.assertEqual(prompts(get_variable(mixed, "v")[1]), [["A"], ["B"]])
        overlay = set_variable(with_both, "rowValue")
        mixed_with_overlay = finish_matrix_variable_scope(schedule.merge(upstream, overlay), upstream, overlay)
        self.assertEqual(prompts(get_variable(mixed_with_overlay, "v")[1]), [["A"], ["B"]])
        self.assertEqual(prompts(get_variable(mixed_with_overlay, "rowValue")[1]), [["row"]])

    def test_random_routes_keep_guard_identity_validate_all_arms_and_ignore_zero_weight(self):
        weights = [5000, 5000, *([0] * 8)]
        common = set_variable(plan_for("source"), "var")
        arms = schedule.random_route(common, weights, "inner", preserve_join=True, seed_id="inner-seed")
        self.assertEqual(get_variable(arms[2], "missing"), (arms[2], arms[2]))
        for arm in arms[:2]:
            self.assertEqual(get_variable(arm, "var")[1]["random_guards"], arm["random_guards"])

        left = set_variable(inherit_variable_scope(arms[0], set_variable(plan_for("left"), "leaf")), "var")
        right = set_variable(inherit_variable_scope(arms[1], set_variable(plan_for("right"), "leaf")), "var")
        joined = schedule.queue([left, right, arms[2]])
        selected = get_variable(joined, "leaf")[1]
        self.assertEqual(selected["random_guards"], [])
        expect = {0: [["left"]], 1: [["right"]]}
        self.assertEqual({prompts(selected, seed)[0][0] for seed in range(32)}, {"left", "right"})
        for seed in range(32):
            self.assertEqual(prompts(selected, seed), expect[schedule._random_arm(weights, "inner-seed", seed)])
        with self.assertRaisesRegex(ScenePlanError, "leaf.+未登録"):
            get_variable(schedule.queue([left, arms[1], arms[2]]), "leaf")

    def test_closing_inner_random_keeps_outer_guard_open(self):
        weights = [5000, 5000, *([0] * 8)]
        outer = schedule.random_route(plan_for("base"), weights, "outer", preserve_join=True, seed_id="outer-seed")
        inner = schedule.random_route(outer[0], weights, "inner", preserve_join=True, seed_id="inner-seed")
        left = schedule.queue([set_variable(plan, "value") for plan in inner[:2]], queue_boundary=False)
        saved_left = get_variable(left, "value")[1]
        self.assertEqual(saved_left["random_guards"], outer[0]["random_guards"])
        joined = schedule.queue([saved_left, get_variable(set_variable(outer[1], "value"), "value")[1]])
        self.assertEqual(joined["random_guards"], [])
        self.assertEqual(prompts(joined), [["base"]])

    def test_runtime_node_ports_gate_and_run_cache(self):
        from test_node_plan_semantics import load_nodes

        with TemporaryDirectory() as directory:
            nodes, _ = load_nodes(Path(directory))
            setter, getter = nodes.ScenePromptSetter(), nodes.ScenePromptGetter()
            self.assertEqual(tuple(setter.INPUT_TYPES()["required"]), ("scene_prompt", "name"))
            self.assertEqual(tuple(setter.INPUT_TYPES()["optional"]), ("input_scene_prompt",))
            self.assertEqual(setter.RETURN_NAMES, ("scene_prompt",))
            self.assertEqual(getter.RETURN_NAMES, ("scene_prompt", "saved_scene_prompt"))
            scene = nodes.make_plan([{"row": nodes.empty_row(), "count": 1}])
            bound = setter.set_scene_prompt("value", scene, unique_id="node1")[0]
            passthrough, saved = getter.get_scene_prompt("value", bound, unique_id="node2")
            self.assertEqual(variable_scope(passthrough), variable_scope(saved))
            gate_off = nodes.ScenePromptGate().gate(scene_prompt=bound, enabled=False)[0]
            self.assertEqual(getter.get_scene_prompt("unregistered", gate_off), (gate_off, gate_off))
            self.assertIsNone(variable_scope(nodes._scene_run_plan("", passthrough, "expand")))


if __name__ == "__main__":
    unittest.main()
