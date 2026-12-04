import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import scene_prompt_tools.plan as plan_module

from scene_prompt_tools.plan import (
    MAX_SAFE_INTEGER,
    SCENE_PROMPT_TYPE,
    ScenePlanError,
    empty_row,
    item_for_index,
    item_for_normalized_plan,
    make_plan,
    matrix_product,
    merge,
    multiply_count,
    normalize_plan,
    queue,
    seed_plan,
    transform,
)


def prompt_plan(label, count=1):
    return make_plan([{"row": {**empty_row(), "labels": [label], "positive_parts": [label]}, "count": count}])


def prompt_row(label):
    return {**empty_row(), "labels": [label]}


class ScenePlanTests(unittest.TestCase):
    def test_prompt_trace_copies_only_used_before_parts_and_still_validates_the_current_row(self):
        before = {"positive_parts": ["before"], "negative_parts": ["excluded"], "callbacks": object()}
        current = {**empty_row(), "positive_parts": ["now"]}
        with mock.patch.object(plan_module, "_clone_row", wraps=plan_module._clone_row) as clone:
            result = plan_module.with_prompt_trace(current, before, ["added"], ["removed"])
        self.assertEqual(clone.call_count, 1)
        self.assertEqual(result["prompt_trace"], {"kind": "delta", "lora_index": None,
            "before_positive_parts": ["before"], "before_negative_parts": ["excluded"],
            "added_positive_parts": ["added"], "added_negative_parts": ["removed"]})
        before["positive_parts"].append("changed")
        current["positive_parts"].append("changed")
        self.assertEqual(result["positive_parts"], ["now"])
        self.assertEqual(result["prompt_trace"]["before_positive_parts"], ["before"])
        self.assertEqual(plan_module._clone_row(result), result)
        for invalid in ([], {}, {"positive_parts": [], "negative_parts": "bad"},
                        {"positive_parts": [1], "negative_parts": []}):
            with self.subTest(before=invalid), self.assertRaises(ScenePlanError):
                plan_module.with_prompt_trace(empty_row(), invalid)
        for key, value in (("callbacks", [None]), ("latent", {"width": 1}),
                           ("loras", [{}]), ("model_links", {}), ("display_label_groups", [1])):
            with self.subTest(current=key), self.assertRaises(ScenePlanError):
                plan_module.with_prompt_trace({**empty_row(), key: value})

    def test_lora_descriptors_require_a_known_model_mode_in_version_seven(self):
        self.assertEqual(plan_module.PLAN_VERSION, 7)
        descriptor = {"name": "lora", "strength_model": 1.0, "strength_clip": 1.0, "model_mode": "Anima", "positive_parts": [], "negative_parts": []}
        for mode in ("Illustrious", "Anima", "NoobAI", "Pony"):
            row = {**empty_row(), "loras": [{**descriptor, "model_mode": mode}]}
            self.assertEqual(make_plan([{"row": row, "count": 1}])["rows"][0]["row"]["loras"][0]["model_mode"], mode)
        for mode in (None, "Unknown", "", 1):
            with self.subTest(mode=mode), self.assertRaises(ScenePlanError):
                make_plan([{"row": {**empty_row(), "loras": [{**descriptor, "model_mode": mode}]}, "count": 1}])
        for invalid in (None, "prompt", [1]):
            with self.subTest(invalid=invalid), self.assertRaises(ScenePlanError):
                make_plan([{"row": {**empty_row(), "loras": [{**descriptor, "positive_parts": invalid}]}, "count": 1}])
        without_text = {key: value for key, value in descriptor.items() if key != "negative_parts"}
        with self.assertRaises(ScenePlanError):
            make_plan([{"row": {**empty_row(), "loras": [without_text]}, "count": 1}])
        del descriptor["model_mode"]
        with self.assertRaises(ScenePlanError):
            make_plan([{"row": {**empty_row(), "loras": [descriptor]}, "count": 1}])

    def test_unconnected_input_starts_with_one_seed_row(self):
        plan = normalize_plan(None)
        self.assertEqual(plan["total_batches"], 1)
        self.assertEqual(plan["total_images"], 1)
        self.assertEqual(len(plan["rows"]), 1)

    def test_explicit_empty_plan_stays_empty(self):
        plan = make_plan([])
        self.assertEqual(normalize_plan(plan)["total_batches"], 0)
        self.assertEqual(normalize_plan(plan)["total_images"], 0)

    def test_invalid_plan_is_rejected(self):
        with self.assertRaises(ScenePlanError):
            normalize_plan({"type": "WRONG", "version": 1, "rows": []})

    def test_plan_items_require_current_wrapper_and_integer_count(self):
        invalid_rows = (
            [{"positive_parts": ["flat"], "count": 1}],
            [{"row": {**empty_row(), "positive_parts": ["missing"]}}],
            [{"row": {**empty_row(), "positive_parts": ["bad-count"]}, "count": "bad"}],
            [{"row": {**empty_row(), "positive_parts": ["boolean-count"]}, "count": True}],
            [{"row": {**empty_row(), "positive_parts": ["negative-count"]}, "count": -1}],
            [{"row": {**empty_row(), "positive_parts": ["large-count"]}, "count": MAX_SAFE_INTEGER + 1}],
        )
        for rows in invalid_rows:
            with self.subTest(rows=rows):
                with self.assertRaises(ScenePlanError):
                    make_plan(rows)

    def test_latent_requires_complete_integer_current_schema(self):
        invalid_latents = (
            {"width": 512, "height": 512},
            {"width": "512", "height": 512, "batch_size": 1},
            {"width": True, "height": 512, "batch_size": 1},
            {"width": 510, "height": 512, "batch_size": 1},
            {"width": 512, "height": 512, "batch_size": 0},
        )
        for latent in invalid_latents:
            with self.subTest(latent=latent):
                with self.assertRaises(ScenePlanError):
                    make_plan([{"row": {**empty_row(), "latent": latent}, "count": 1}])

    def test_latent_and_callback_have_no_plugin_fixed_upper_limit(self):
        latent = {"width": 32_768, "height": 65_536, "batch_size": 8_192}
        large = make_plan([{"row": {**empty_row(), "latent": latent}, "count": 1}])
        self.assertEqual(large["rows"][0]["row"]["latent"], latent)
        callback = plan_module.append_callback(large, "callback", {}, "毎回", 3_600, "続行")
        self.assertEqual(callback["rows"][0]["row"]["callbacks"][0]["timeout_seconds"], 3_600)

    def test_count_is_multiplicative(self):
        plan = multiply_count(multiply_count(prompt_plan("A"), 10), 2)
        self.assertEqual(plan["rows"][0]["count"], 20)
        self.assertEqual(plan["total_batches"], 20)

    def test_branching_does_not_mutate_the_input_plan(self):
        base = multiply_count(prompt_plan("A"), 10)
        branch_b = multiply_count(transform(base, lambda row, _item: {**row, "labels": [*row["labels"], "B"]}), 2)
        branch_c = multiply_count(transform(base, lambda row, _item: {**row, "labels": [*row["labels"], "C"]}), 3)
        self.assertEqual(base["rows"][0]["count"], 10)
        self.assertEqual(branch_b["total_batches"], 20)
        self.assertEqual(branch_c["total_batches"], 30)
        self.assertEqual(queue([branch_b, branch_c])["total_batches"], 50)

    def test_merge_is_a_cartesian_product_with_multiplied_counts(self):
        left = make_plan([
            {"row": prompt_row("A"), "count": 10},
            {"row": prompt_row("B"), "count": 2},
        ])
        right = make_plan([
            {"row": prompt_row("C"), "count": 3},
            {"row": prompt_row("D"), "count": 4},
        ])
        combined = merge(left, right)
        self.assertEqual(len(combined["rows"]), 4)
        self.assertEqual([item["count"] for item in combined["rows"]], [30, 40, 6, 8])
        self.assertEqual(combined["total_batches"], 84)

    def test_merge_can_expand_to_six_hundred_batches(self):
        left = prompt_plan("A", 10)
        right = make_plan([
            {"row": prompt_row("B"), "count": 30},
            {"row": prompt_row("C"), "count": 30},
        ])
        self.assertEqual(merge(left, right)["total_batches"], 600)

    def test_queue_with_no_inputs_uses_the_seed_plan(self):
        self.assertEqual(queue([])["total_batches"], 1)
        self.assertEqual(queue([make_plan([])])["total_batches"], 0)

    def test_matrix_without_rows_is_identity_and_all_disabled_is_empty(self):
        base = prompt_plan("A", 2)
        self.assertEqual(matrix_product(base, [], False)["total_batches"], 2)
        self.assertEqual(matrix_product(base, [{**prompt_row("off"), "name": "off", "enabled": False}], True)["total_batches"], 0)

    def test_matrix_is_a_product_and_preserves_count(self):
        result = matrix_product(
            prompt_plan("A", 10),
            [
                {**prompt_row("B"), "name": "B", "enabled": True, "positive_parts": ["b"]},
                {**prompt_row("C"), "name": "C", "enabled": True, "positive_parts": ["c"]},
            ],
            True,
        )
        self.assertEqual(result["total_batches"], 20)
        self.assertEqual([item["count"] for item in result["rows"]], [10, 10])

    def test_transform_preserves_count_and_batch_size_affects_final_images(self):
        plan = transform(
            multiply_count(seed_plan(), 2),
            lambda row, _item: {**row, "latent": {"width": 832, "height": 1216, "batch_size": 4}},
        )
        self.assertEqual(plan["total_batches"], 2)
        self.assertEqual(plan["total_images"], 8)
        self.assertEqual(item_for_index(plan, 1)["repeat_index"], 2)
        with self.assertRaises(IndexError):
            item_for_index(plan, 2)

    def test_validated_lookup_skips_zero_count_rows_without_revalidating(self):
        plan = make_plan([
            {"row": prompt_row("first"), "count": 1},
            {"row": prompt_row("empty"), "count": 0},
            {"row": prompt_row("last"), "count": 1},
        ])
        with mock.patch.object(plan_module, "normalize_plan", side_effect=AssertionError("must not normalize")):
            self.assertEqual(item_for_normalized_plan(plan, 1)["label"], "last")

    def test_plan_type_is_current_schema_only(self):
        self.assertEqual(seed_plan()["type"], SCENE_PROMPT_TYPE)
        with self.assertRaises(ScenePlanError):
            normalize_plan({"type": SCENE_PROMPT_TYPE, "version": 0, "rows": []})

    def test_current_serialized_plan_rejects_unknown_and_missing_fields(self):
        plan = prompt_plan("A")
        with self.assertRaises(ScenePlanError):
            normalize_plan({**plan, "legacy": True})
        broken = {**plan, "rows": [{**plan["rows"][0], "row": {**plan["rows"][0]["row"], "legacy": True}}]}
        with self.assertRaises(ScenePlanError):
            normalize_plan(broken)

    def test_normalize_recomputes_unit_statistics_without_flattening_batches(self):
        row_count = 2_000
        plan = dict(make_plan([{"row": prompt_row(str(index)), "count": 1} for index in range(row_count)]))
        expected = list(range(row_count))
        normalized = normalize_plan(plan)
        self.assertEqual([item["start_index"] for item in normalized["rows"]], expected)
        self.assertEqual(normalized["stats"]["row_count"], row_count)

    def test_internal_plan_skips_revalidation(self):
        plan = make_plan([{"row": prompt_row("A"), "count": 1}])
        with mock.patch("scene_prompt_tools.schedule._validate_plan", side_effect=AssertionError("must not validate")):
            normalized = normalize_plan(plan)
        self.assertIs(normalized, plan)


if __name__ == "__main__":
    unittest.main()
