import unittest
import copy
import json
import subprocess
import sys

from scene_prompt_tools.plan import (
    MAX_SAFE_INTEGER, ScenePlanError, append_callback, empty_row, item_for_index, make_plan, matrix_product,
    merge, multiply_count, normalize_plan, queue, replay_index_for_event, transform,
    with_source_node, random_route, random_replay_source_ids,
)


def branch(name, count=1):
    row = {**empty_row(), "labels": [name], "positive_parts": [name]}
    return with_source_node(make_plan([{"row": row, "count": count}]), name, name)


def labels(plan):
    return [item_for_index(plan, index)["label"] for index in range(plan["stats"]["total_batches"])]


class LazyScheduleTests(unittest.TestCase):
    def test_trace_operations_return_owned_canonical_rows_with_one_full_clone(self):
        import tempfile
        from pathlib import Path
        from unittest.mock import patch
        from test_node_plan_semantics import load_nodes
        from scene_prompt_tools import plan as old, schedule

        with tempfile.TemporaryDirectory() as directory:
            nodes, _prompt = load_nodes(Path(directory))
        descriptor = {"name": "style", "strength_model": 1.0, "strength_clip": 0.5, "model_mode": "Anima",
                      "positive_parts": ["trigger"], "negative_parts": ["avoid"]}
        row = {**empty_row(), "labels": ["base"], "positive_parts": ["base"], "negative_parts": ["bad"],
               "display_label_groups": [["group"]], "loras": [copy.deepcopy(descriptor)],
               "model_links": {key: ["loader", index] for index, key in enumerate(("model", "clip", "vae"))},
               "latent": {"width": 512, "height": 512, "batch_size": 1}}
        row["callbacks"] = [{"callback_node_id": "callback", "config": {"nested": {"items": ["config"]}},
            "frequency": "毎回", "timeout_seconds": 10, "failure_mode": "続行",
            "current_positive_parts": ["callback"], "current_negative_parts": [], "current_source_node_ids": ["source"],
            "current_loras": [copy.deepcopy(descriptor)]}]
        added = {**copy.deepcopy(descriptor), "name": "added", "strength_model": 1, "strength_clip": 0}
        cases = {"prompt_add": ["tail", ["tail"], ["excluded"], True], "reverse": "全てのノード",
                 "lora_add": added, "prompt_passthrough": None, "prompt_whole": None}
        original = copy.deepcopy(row)
        with patch.dict(sys.modules, {"scene_prompt_tools.nodes": nodes}):
            for kind, payload in cases.items():
                with self.subTest(kind=kind):
                    operation = {"kind": kind, "payload": payload}
                    expected = copy.deepcopy(row)
                    trace = {"kind": "delta", "lora_index": None,
                        "before_positive_parts": ["base"], "before_negative_parts": ["bad"],
                        "added_positive_parts": [], "added_negative_parts": []}
                    if kind == "prompt_add":
                        expected.update(labels=["base", "tail"], positive_parts=["base", "tail"],
                                        negative_parts=["bad", "excluded"], filename_parts=["tail"])
                        trace.update(added_positive_parts=["tail"], added_negative_parts=["excluded"])
                    elif kind == "reverse":
                        expected.update(positive_parts=["bad"], negative_parts=["base"])
                        expected["loras"][0].update(positive_parts=["avoid"], negative_parts=["trigger"])
                        trace.update(kind="whole", added_positive_parts=["bad"], added_negative_parts=["base"])
                    elif kind == "lora_add":
                        expected["loras"].append({**copy.deepcopy(added), "strength_model": 1.0, "strength_clip": 0.0})
                        trace.update(lora_index=1, added_positive_parts=["trigger"], added_negative_parts=["avoid"])
                    elif kind == "prompt_whole":
                        trace.update(kind="whole", before_positive_parts=[], before_negative_parts=[],
                                     added_positive_parts=["base"], added_negative_parts=["bad"])
                    else:
                        trace["kind"] = "passthrough"
                    expected["prompt_trace"] = trace
                    with patch.object(old, "_clone_row", wraps=old._clone_row) as clone:
                        result = schedule._apply_operation(row, operation)
                    self.assertEqual(clone.call_count, 1)
                    self.assertEqual(result, expected)
                    self.assertEqual(old._clone_row(result), result)
                    sibling = schedule._apply_operation(row, operation)
                    self.assertTrue(all(type(lora["strength_model"]) is float for lora in result["loras"]))
                    result["callbacks"][0]["config"]["nested"]["items"].append("mutated")
                    result["callbacks"][0]["current_positive_parts"].append("mutated")
                    result["callbacks"][0]["current_loras"][0]["positive_parts"].append("mutated")
                    result["model_links"]["model"][0] = "mutated"
                    result["latent"]["width"] = 1024
                    result["display_label_groups"][0].append("mutated")
                    result["loras"][0]["negative_parts"].append("mutated")
                    result["loras"][-1]["positive_parts"].append("mutated")
                    self.assertEqual(row, original)
                    self.assertEqual(sibling, expected)
                    self.assertEqual(added["positive_parts"], ["trigger"])
                    row["callbacks"][0]["config"]["nested"]["items"].append("input-change")
                    row["loras"][0]["positive_parts"].append("input-change")
                    self.assertEqual(sibling, expected)
                    row = copy.deepcopy(original)

    def test_trace_selection_keeps_previous_reverse_delete_and_model_modes_isolated(self):
        import tempfile
        from pathlib import Path
        from unittest.mock import patch
        from test_node_plan_semantics import load_nodes
        from scene_prompt_tools import schedule

        with tempfile.TemporaryDirectory() as directory:
            nodes, _prompt = load_nodes(Path(directory))
        with patch.dict(sys.modules, {"scene_prompt_tools.nodes": nodes}):
            plan = queue([branch("a"), branch("b")], order_mode="alternate")
            lora = {"name": "style", "strength_model": 1, "strength_clip": 0, "model_mode": "Anima",
                    "positive_parts": ["trigger"], "negative_parts": ["avoid"], "source_node_id": "lora"}
            for kind, payload in (("prompt_add", ["tail", ["tail"], ["excluded"], False]),
                                  ("reverse", "直前のノード"), ("delete", ["excluded", "tail"]),
                                  ("lora_add", lora), ("reverse", "直前のノード"),
                                  ("model_prompt_add", ["Anima", ["mode", ["anima"], [], False], "", ""])):
                plan = transform(plan, operation={"kind": kind, "payload": payload})
            before = copy.deepcopy(plan)
            for mode in ("Anima", "Illustrious"):
                for index, label in enumerate(("a", "b")):
                    selected = schedule.item_for_normalized_plan(plan, index, model_mode=mode)
                    row = selected["row"]
                    self.assertEqual(row["positive_parts"], [label, *(["anima"] if mode == "Anima" else [])])
                    self.assertEqual(row["negative_parts"], [])
                    self.assertEqual(row["loras"], [{**lora, "strength_model": 1.0, "strength_clip": 0.0,
                                                     "positive_parts": ["avoid"], "negative_parts": ["trigger"]}])
                    self.assertEqual(row["prompt_trace"], {"kind": "delta" if mode == "Anima" else "passthrough",
                        "lora_index": None, "before_positive_parts": [label], "before_negative_parts": [],
                        "added_positive_parts": ["anima"] if mode == "Anima" else [], "added_negative_parts": []})
                    snapshot = copy.deepcopy(selected)
                    row["prompt_trace"]["before_positive_parts"].append("mutated")
                    row["positive_parts"].append("mutated")
                    self.assertEqual(schedule.item_for_normalized_plan(plan, index, model_mode=mode), snapshot)
            self.assertEqual(plan, before)

    def test_operation_fingerprints_preserve_v7_and_serialized_event_results(self):
        import hashlib
        import tempfile
        from pathlib import Path
        from unittest.mock import patch
        from test_node_plan_semantics import load_nodes
        from scene_prompt_tools import schedule

        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        nodes, _prompt = load_nodes(Path(directory.name))
        module_patch = patch.dict(sys.modules, {"scene_prompt_tools.nodes": nodes})
        module_patch.start()
        self.addCleanup(module_patch.stop)

        # The v7 encoding before operation sharing; persisted plans must still
        # validate against exactly the same change_key, including nested config.
        def old_public(value, root=False):
            if isinstance(value, schedule.ScheduleUnit) and not root:
                return {"unit_digest": value.digest}
            if isinstance(value, schedule.ScenePlan) and not root:
                return {"plan_change_key": value["change_key"]}
            if isinstance(value, dict):
                return {key: old_public(item) for key, item in value.items() if key != "change_key"}
            if isinstance(value, (list, tuple)):
                return [old_public(item) for item in value]
            return value

        payloads = {
            "prompt_add": ["tail", ["(test:1.4)"], ["excluded"], True],
            "model_prompt_add": ["Anima", ["tail", ["(test:1.4)"], ["excluded"], True], "tail", "末尾"],
            "path_add": ("部屋", "フォルダに分ける"),
            "reverse": "直前のノード", "delete": ("a", "excluded"),
            "model_set": {key: ["loader", index] for index, key in enumerate(("model", "clip", "vae"))},
            "lora_add": {"name": "test.safetensors", "model_mode": "Illustrious", "strength_model": 1.0,
                         "strength_clip": 0.5, "positive_parts": ["trigger"], "negative_parts": []},
            "prompt_passthrough": None, "prompt_whole": None, "source_node": ("tail", "末尾"),
            "callback": ["cb", {"type": "request", "nested": {"change_key": "ignored", "text": ("日本語",)}},
                         "毎回", 10, "続行"],
            "latent_set": {"width": 512, "height": 512, "batch_size": 2},
            "filename_add": "参照名",
        }
        self.assertEqual(set(payloads), schedule.OPERATION_KINDS)
        base = queue([branch("a"), branch("b")], order_mode="alternate")
        for kind, payload in payloads.items():
            with self.subTest(kind=kind):
                plan = transform(base, operation={"kind": kind, "payload": payload})
                unit = plan["units"][0]
                encoded = json.dumps(old_public(unit, root=True), ensure_ascii=False, sort_keys=True, separators=(",", ":"))
                self.assertEqual(unit.digest, "scene-prompt:v7:" + hashlib.blake2b(encoded.encode(), digest_size=16).hexdigest())
                restored = normalize_plan(json.loads(json.dumps(plan)))
                self.assertEqual(plan["change_key"], restored["change_key"])
                # JSON turns callback config tuples into lists in both versions.
                for index in range(2):
                    self.assertEqual(json.loads(json.dumps(item_for_index(plan, index))),
                                     json.loads(json.dumps(item_for_index(restored, index))))

        plan = transform(base, operation={"kind": "prompt_add", "payload": payloads["prompt_add"]})
        plan = append_callback(plan, "cb", {"type": "request", "url": "https://example.com",
                               "nested": {"change_key": "private", "text": "ok"}}, "毎回", 10, "続行")
        self.assertEqual(plan["change_key"], "scene-prompt:v7:dd856971bcb6e0e14449b6de0580e4a9")

    def test_long_operation_chains_share_owned_payloads_and_release_them(self):
        import gc
        import weakref
        from unittest.mock import patch
        from scene_prompt_tools import schedule

        base = queue([branch("a"), branch("b")], order_mode="alternate")
        original = json.dumps(base)
        payload = ["tail", [f"tag{index}" for index in range(100)], [], False]
        first = transform(base, operation={"kind": "prompt_add", "payload": payload})
        operation = first["units"][0]["operations"][-1]
        reference = weakref.ref(operation)
        payload[1].append("outside-change")
        plan = first
        with patch.object(schedule, "_validate_operation", wraps=schedule._validate_operation) as validate:
            for index in range(40):
                plan = with_source_node(plan, str(index), f"Node {index}")
            self.assertLessEqual(validate.call_count, 80, "Validation must grow linearly instead of revisiting the entire operation chain")
        self.assertIs(plan["units"][0]["operations"][len(first["units"][0]["operations"]) - 1], operation)
        self.assertIsNot(plan["units"][0]["operations"], first["units"][0]["operations"])
        self.assertEqual(json.dumps(base), original)
        self.assertNotIn("outside-change", item_for_index(plan, 0)["row"]["positive_parts"])
        self.assertEqual(item_for_index(first, 0)["row"]["source_node_ids"], ["a"])
        selected = item_for_index(plan, 0)
        selected["row"]["positive_parts"].append("selected-change")
        self.assertNotIn("selected-change", item_for_index(plan, 0)["row"]["positive_parts"])
        del operation, plan, first
        gc.collect()
        self.assertIsNone(reference(), "No global cache may retain discarded operations")

    def test_random_replay_sources_stay_scoped_and_do_not_retain_large_shared_plans(self):
        import gc
        import weakref
        arms = random_route(branch('upstream'), [3333, 3333, 3334] + [0] * 7, 'gate')
        random = queue([with_source_node(arm, name) for arm, name in zip(arms, 'ABC')])
        plan = random
        for _ in range(35):
            plan = merge(plan, plan)
        plan = multiply_count(queue([plan, branch('unrelated')]), 10**12)
        # Both the shared DAG and trillion-event counts remain compact.
        reference = weakref.ref(plan)
        self.assertEqual(random_replay_source_ids([plan], {'gate'}), {'upstream', 'A', 'B', 'C'})
        self.assertEqual(random_replay_source_ids([plan], set()), set())
        del plan
        gc.collect()
        self.assertIsNone(reference())

    def test_target_mixed_queue_composition_and_locked_controls(self):
        alternate = queue([branch("b1"), branch("b2")], order_mode="alternate")
        ordinary = queue([branch("b3"), branch("b4")])
        combined = queue([alternate, ordinary], order_mode="alternate", alternate_block_size=7,
                         input_repeats_json='{"scene_prompt1":9}', downstream_count_mode="fixed")
        self.assertEqual(labels(combined), ["b1", "b2", "b3", "b4"])
        self.assertEqual(labels(multiply_count(combined, 3)), ["b1", "b2"] * 3 + ["b3"] * 3 + ["b4"] * 3)

    def test_default_queue_keeps_legacy_row_metadata(self):
        result = multiply_count(queue([branch("a", 2), branch("b", 3)]), 2)
        self.assertEqual(labels(result), ["a"] * 4 + ["b"] * 6)
        items = [item_for_index(result, index) for index in range(10)]
        self.assertEqual([item["row_index"] for item in items], [0] * 4 + [1] * 6)
        self.assertEqual([item["repeat_index"] for item in items], list(range(1, 5)) + list(range(1, 7)))
        self.assertEqual([item["start_index"] for item in items], [0] * 4 + [4] * 6)

    def test_row_repeats_and_downstream_count_modes(self):
        left, right = branch("A"), branch("B")
        settings = '{"scene_prompt1":3,"scene_prompt2":2}'
        for mode in ("input_order", "alternate"):
            for count_mode in ("multiply", "fixed"):
                result = queue([left, right], order_mode=mode, alternate_block_size=2,
                               input_repeats_json=settings, downstream_count_mode=count_mode)
                with self.subTest(mode=mode, count_mode=count_mode):
                    self.assertEqual(labels(result), list("AABB"))
                    expected = list("AABB") * (10 if count_mode == "multiply" else 1)
                    self.assertEqual(labels(multiply_count(result, 10)), expected)
                    self.assertEqual(result["stats"]["row_count"], 2)
        self.assertEqual(labels(queue([left, right], input_repeats_json=settings)), list("AB"))
        self.assertEqual(labels(queue([left, right], input_repeats_json="malformed")), list("AB"))
        self.assertEqual(queue([left, right], input_repeats_json=settings)["change_key"],
                         queue([left, right])["change_key"])

    def test_multirow_repeats_each_event_and_count_repeats_cycle(self):
        multi = make_plan([{"row": {**empty_row(), "labels": [name]}, "count": 1} for name in ("a1", "a2")])
        result = queue([multi, branch("b")], order_mode="alternate", alternate_block_size=2)
        self.assertEqual(labels(result), ["a1", "a1", "b", "b", "a2", "a2"])
        self.assertEqual(labels(multiply_count(result, 2)), labels(result) * 2)
        ordered = queue([multi, branch("b")], alternate_block_size=2)
        self.assertEqual(labels(ordered), ["a1", "a1", "a2", "a2", "b", "b"])
        self.assertEqual(labels(multiply_count(ordered, 2)), labels(ordered) * 2)

    def test_three_matrix_rows_alternate_across_two_prompt_branches(self):
        matrix_rows = [{**empty_row(), "name": name, "enabled": True} for name in "ABC"]
        matrix = matrix_product(make_plan([{"row": empty_row(), "count": 1}]), matrix_rows, True)
        def prompt_branch(name):
            return transform(matrix, operation={
                "kind": "prompt_add", "payload": [f"Prompt{name}", [name], [], False],
            })
        branches = [prompt_branch("A"), prompt_branch("B")]
        one_cycle = [f"{row} / Prompt{prompt}" for row in "ABC" for prompt in "AB"]
        for factor in (1, 2):
            with self.subTest(factor=factor):
                result = queue(branches, order_mode="alternate", alternate_block_size=factor)
                expected = [label for label in one_cycle for _ in range(factor)]
                self.assertEqual(labels(result), expected)
                self.assertEqual(labels(multiply_count(result, 10)), expected * 10)
                self.assertEqual(result["stats"]["row_count"], 6)

    def test_count_placement_and_uneven_streams(self):
        source = queue([branch("a", 2), branch("b", 3)], order_mode="alternate")
        self.assertEqual(labels(source), ["a", "b", "a", "b", "b"])
        self.assertEqual(labels(multiply_count(source, 2)), ["a", "b", "a", "b", "b"] * 2)
        before = queue([multiply_count(branch("a"), 2), branch("b")], order_mode="alternate")
        self.assertEqual(labels(before), ["a", "b", "a"])

    def test_fixed_count_and_locked_queue_inherits_protection(self):
        fixed = queue([branch("f")], downstream_count_mode="fixed")
        self.assertEqual(labels(multiply_count(fixed, 100)), ["f"])
        combined = queue([fixed, branch("b")], downstream_count_mode="fixed",
                         input_repeats_json='{"scene_prompt1":3}')
        self.assertEqual(labels(multiply_count(combined, 3)), ["f", "b", "b", "b"])
        self.assertEqual(multiply_count(fixed, 0)["stats"]["total_batches"], 0)
        self.assertEqual(labels(multiply_count(queue([], downstream_count_mode="fixed"), 3)), ["Scene"])
        self.assertEqual(labels(multiply_count(multiply_count(fixed, 2), 3)), ["f"])
        through_prompt = transform(fixed, operation={"kind": "prompt_add", "payload": ["after", ["word"], [], False]})
        self.assertEqual(labels(multiply_count(queue([through_prompt, branch("b")]), 3)),
                         ["f / after", "b", "b", "b"])

    def test_empty_queue_still_locks_downstream(self):
        empty = queue([multiply_count(branch("a"), 0)])
        self.assertTrue(empty["contains_queue_boundary"])
        downstream = queue([empty, branch("b")], order_mode="alternate",
                           input_repeats_json='{"scene_prompt2":5}', downstream_count_mode="fixed")
        self.assertEqual(labels(multiply_count(downstream, 3)), ["b", "b", "b"])

    def test_matrix_mixed_runs_and_alternate(self):
        mixed = queue([queue([branch("b1"), branch("b2")], order_mode="alternate"), branch("b3", 2)])
        rows = [{**empty_row(), "name": name, "enabled": True} for name in ("x", "y")]
        mapped = matrix_product(mixed, rows, True)
        self.assertEqual(labels(multiply_count(mapped, 2)),
                         ["b1 / x", "b1 / y", "b2 / x", "b2 / y"] * 2 +
                         ["b3 / x"] * 4 + ["b3 / y"] * 4)

    def test_product_uses_right_preferred_latent(self):
        def latent(name, size=None):
            row = {**empty_row(), "labels": [name]}
            if size:
                row["latent"] = {"width": 512, "height": 512, "batch_size": size}
            return row
        left = queue([make_plan([{"row": latent("a", 2), "count": 1}]),
                      make_plan([{"row": latent("b", 3), "count": 1}])], order_mode="alternate")
        right = make_plan([{"row": latent("x"), "count": 1}, {"row": latent("y", 4), "count": 1}])
        product = merge(left, right)
        self.assertEqual(labels(product), ["a / x", "a / y", "b / x", "b / y"])
        self.assertEqual(product["stats"]["total_images"], 13)
        self.assertEqual(product["stats"]["unset_batches"], 0)

    def test_latent_setting_on_alternate_updates_exact_image_totals(self):
        plan = queue([branch("a", 2), branch("b", 3)], order_mode="alternate")
        latent = {"width": 512, "height": 512, "batch_size": 4}
        updated = transform(plan, latent=latent)
        self.assertEqual(updated["stats"]["total_batches"], 5)
        self.assertEqual(updated["stats"]["total_images"], 20)
        self.assertEqual(updated["stats"]["unset_batches"], 0)
        self.assertEqual(item_for_index(updated, 4)["row"]["latent"], latent)

    def test_callback_snapshots_follow_selected_path(self):
        first = append_callback(branch("a"), "callback-a", {"text": "{current_positive}"}, "毎回", 10, "続行")
        second = append_callback(branch("b"), "callback-b", {"text": "{current_positive}"}, "毎回", 10, "続行")
        plan = queue([first, second], order_mode="alternate")
        left = item_for_index(plan, 0)["row"]
        right = item_for_index(plan, 1)["row"]
        self.assertEqual([callback["callback_node_id"] for callback in left["callbacks"]], ["callback-a"])
        self.assertEqual([callback["callback_node_id"] for callback in right["callbacks"]], ["callback-b"])
        self.assertEqual(left["callbacks"][0]["current_positive_parts"], ["a"])
        self.assertEqual(right["callbacks"][0]["current_source_node_ids"], ["b"])

    def test_replay_ranks_selected_branch_after_pruning(self):
        result = queue([branch("a"), branch("b")], order_mode="alternate")
        selected = item_for_index(result, 1)
        self.assertEqual(replay_index_for_event(result, selected["event_ref"], {"b"}, {"a", "b"}), 0)
        duplicate = queue([branch("a"), branch("a")], order_mode="alternate")
        selected = item_for_index(duplicate, 1)
        self.assertEqual(replay_index_for_event(duplicate, selected["event_ref"], {"a"}, {"a"}), 1)

    def test_closed_operations_are_serializable_and_hash_stable(self):
        result = transform(queue([branch("a"), branch("b")], order_mode="alternate"), operation={
            "kind": "prompt_add", "payload": ["tail", ["foo"], [], False],
        })
        self.assertEqual(normalize_plan(json.loads(json.dumps(result)))["change_key"], result["change_key"])
        code = ("import json; from scene_prompt_tools.plan import *; "
                "r=lambda x:make_plan([{'row':{**empty_row(),'labels':[x]},'count':1}]); "
                "p=transform(queue([r('a'),r('b')],order_mode='alternate'),"
                "operation={'kind':'prompt_add','payload':['tail',['foo'],[],False]}); "
                "print(p['change_key'])")
        first = subprocess.check_output([sys.executable, "-c", code], text=True).strip()
        second = subprocess.check_output([sys.executable, "-c", code], text=True).strip()
        self.assertEqual(first, second)
        broken = json.loads(json.dumps(result))
        broken["units"][0]["operations"][0]["kind"] = "arbitrary"
        with self.assertRaises(ScenePlanError):
            normalize_plan(broken)

    def test_huge_alternate_is_lazy(self):
        result = multiply_count(queue([branch("a"), branch("b")], order_mode="alternate"), 100_000_000)
        self.assertLess(len(result["units"]), 4)
        self.assertEqual(result["stats"]["total_batches"], 200_000_000)
        self.assertEqual(item_for_index(result, 199_999_999)["label"], "b")

    def test_huge_row_repeat_is_lazy_and_preserves_occurrences(self):
        result = queue([branch("a"), branch("b")], order_mode="alternate",
                       alternate_block_size=100_000_000)
        self.assertEqual(len(result["units"]), 1)
        self.assertEqual(result["stats"]["total_batches"], 200_000_000)
        self.assertEqual(result["stats"]["row_count"], 2)
        for index, label, repeat in ((0, "a", 1), (99_999_999, "a", 100_000_000),
                                     (100_000_000, "b", 1), (199_999_999, "b", 100_000_000)):
            item = item_for_index(result, index)
            self.assertEqual((item["label"], item["repeat_index"], item["count"]),
                             (label, repeat, 100_000_000))

    def test_row_repeat_replay_survives_pruning_and_serialization(self):
        result = queue([branch("a"), branch("b")], order_mode="alternate", alternate_block_size=2)
        restored = normalize_plan(json.loads(json.dumps(result)))
        self.assertEqual(restored["change_key"], result["change_key"])
        for index, expected in ((2, 0), (3, 1)):
            event = item_for_index(restored, index)
            self.assertEqual(replay_index_for_event(restored, event["event_ref"], {"b"}, {"a", "b"}), expected)
        rows = [{**empty_row(), "name": name, "enabled": True} for name in ("x", "y")]
        mapped = matrix_product(result, rows, True)
        self.assertEqual(labels(mapped), ["a / x", "a / y", "a / x", "a / y",
                                          "b / x", "b / y", "b / x", "b / y"])
        event = item_for_index(mapped, 5)
        self.assertEqual(replay_index_for_event(mapped, event["event_ref"], {"b"}, {"a", "b"}), 1)

    def test_empty_queue_row_repeats_and_fixed_count(self):
        for count_mode in ("multiply", "fixed"):
            result = queue([], alternate_block_size=2, downstream_count_mode=count_mode)
            expected = ["Scene"] * (20 if count_mode == "multiply" else 2)
            self.assertEqual(labels(multiply_count(result, 10)), expected)

    def test_schedule_depth_limit_accepts_256_and_rejects_257(self):
        from scene_prompt_tools.schedule import _plan, _unit
        unit = _unit("run", row=empty_row(), count=1)
        for _ in range(255):
            unit = _unit("count_fixed", unit=unit)
        accepted = _plan([unit])
        self.assertEqual(accepted.depth, 256)
        with self.assertRaises(ScenePlanError):
            _plan([_unit("count_fixed", unit=unit)])

    def test_controls_validate_even_if_locked(self):
        locked_input = queue([branch("a")])
        with self.assertRaises(ScenePlanError):
            queue([locked_input], order_mode="bogus")
        for old_value in ('[]', '{"scene_prompt1":true}', '{"scene_prompt1":-1}', '{"scene_prompt11":2}', 'broken'):
            with self.subTest(old_value=old_value):
                self.assertEqual(labels(queue([branch("a")], input_repeats_json=old_value)), ["a"])
        with self.assertRaises(ScenePlanError):
            queue([branch("a")], alternate_block_size=0)
        with self.assertRaises(ScenePlanError):
            queue([branch("a")], downstream_count_mode="other")

    def test_ten_sockets_and_zero_length_inputs(self):
        streams = [branch(str(index), 0 if index % 3 == 0 else 1) for index in range(10)]
        plan = queue(streams, order_mode="alternate")
        self.assertEqual(labels(plan), [str(index) for index in range(10) if index % 3 != 0])
        self.assertEqual(plan["stats"]["row_count"], 10)

    def test_schema_rejects_wrong_statistics_fingerprint_and_cycles(self):
        plan = queue([branch("a"), branch("b")], order_mode="alternate")
        for broken in (
            {**json.loads(json.dumps(plan)), "stats": {**plan["stats"], "total_batches": True}},
            {**json.loads(json.dumps(plan)), "change_key": "wrong"},
            {**json.loads(json.dumps(plan)), "extra": 1},
        ):
            with self.assertRaises(ScenePlanError):
                normalize_plan(broken)
        cyclic = json.loads(json.dumps(plan))
        cyclic["units"][0]["unit"]["inputs"][0] = cyclic
        with self.assertRaises(ScenePlanError):
            normalize_plan(cyclic)

    def test_consistently_fingerprinted_malformed_lazy_payloads_are_rejected(self):
        from scene_prompt_tools.schedule import ScheduleUnit, _plan
        base = queue([branch("a"), branch("b")], order_mode="alternate")
        matrix_rows = [{**empty_row(), "name": "x", "enabled": True}]
        matrix = matrix_product(base, matrix_rows, True)
        malformed_matrix = {**matrix["units"][0], "matrix_rows": copy.deepcopy(matrix["units"][0]["matrix_rows"])}
        malformed_matrix["matrix_rows"][0]["positive_parts"] = "not a list"
        forged_matrix = _plan([ScheduleUnit(malformed_matrix)], boundary=True)
        with self.assertRaises(ScenePlanError):
            normalize_plan(json.loads(json.dumps(forged_matrix)))

        mapped = transform(base, operation={"kind": "prompt_add", "payload": ["tail", [], [], False]})
        malformed_map = {**mapped["units"][0], "operations": copy.deepcopy(mapped["units"][0]["operations"])}
        malformed_map["operations"] = [{"kind": "callback", "payload": ["cb", {}, "never", 10, "続行"]}]
        forged_map = _plan([ScheduleUnit(malformed_map)], boundary=True)
        with self.assertRaises(ScenePlanError):
            normalize_plan(json.loads(json.dumps(forged_map)))
        malformed_map["operations"][0]["payload"] = ["cb", {}, "毎回", 10, "ignore"]
        forged_map = _plan([ScheduleUnit(malformed_map)], boundary=True)
        with self.assertRaises(ScenePlanError):
            normalize_plan(json.loads(json.dumps(forged_map)))

    def test_lazy_matrix_and_operation_copy_caller_payload(self):
        base = queue([branch("a"), branch("b")], order_mode="alternate")
        rows = [{**empty_row(), "name": "x", "enabled": True, "positive_parts": ["matrix-word"]}]
        matrix = matrix_product(base, rows, True)
        rows[0]["positive_parts"][0] = "mutated"
        self.assertEqual(item_for_index(matrix, 0)["row"]["positive_parts"], ["a", "matrix-word"])

        payload = ["tail", ["original"], [], False]
        plan = transform(base, operation={"kind": "prompt_add", "payload": payload})
        payload[1][0] = "mutated"
        self.assertIn("original", item_for_index(plan, 0)["row"]["positive_parts"])
        self.assertNotIn("mutated", item_for_index(plan, 0)["row"]["positive_parts"])

    def test_small_alternating_schedules_match_eager_reference(self):
        for a_count in range(4):
            for b_count in range(4):
                for block in (1, 2, 4):
                    streams = [["a"] * a_count * block, ["b"] * b_count * block]
                    expected = []
                    position = [0, 0]
                    while any(position[index] < len(stream) for index, stream in enumerate(streams)):
                        for index, stream in enumerate(streams):
                            expected.extend(stream[position[index]:position[index] + block])
                            position[index] += block
                    plan = queue([branch("a", a_count), branch("b", b_count)], order_mode="alternate",
                                 alternate_block_size=block)
                    with self.subTest(a=a_count, b=b_count, block=block):
                        self.assertEqual(labels(plan), expected)
                        self.assertEqual(plan["stats"]["total_batches"], len(expected))
                        self.assertEqual(plan["stats"]["total_images"], len(expected))


if __name__ == "__main__":
    unittest.main()
