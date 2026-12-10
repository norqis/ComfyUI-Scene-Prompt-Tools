import json
import unittest

from scene_prompt_tools.plan import UnboundSceneVariableError, empty_row
from scene_prompt_tools import schedule
from scene_prompt_tools.variables import get_variable, inherit_matrix_variable_scope, set_variable, variable_scope


def scene(*names, count=1):
    return schedule.make_plan([{
        "row": {**empty_row(), "positive_parts": [name]}, "count": count,
    } for name in names])


def bound(route, *names, count=1):
    return set_variable(scene(route, count=count), "row", input_scene_prompt=scene(*names))


def rows_for(route):
    seed = inherit_matrix_variable_scope(schedule.seed_plan(), route)
    return get_variable(seed, "row")[1]


def prompts(plan):
    return [schedule.item_for_normalized_plan(plan, index)["row"]["positive_parts"]
            for index in range(plan["total_batches"])]


class RouteMatrixScheduleTests(unittest.TestCase):
    def test_weighted_alternate_keeps_original_event_blocks(self):
        a = bound("A", "one", "two", count=3)
        b = bound("B", "three", count=2)
        case = schedule.matrix_for_routes(schedule.queue([a, b], order_mode="alternate", alternate_block_size=2), rows_for)
        expected = [(["A", "one"], ["A", "two"]), (["B", "three"],)]
        self.assertEqual(prompts(case), [*expected[0], *expected[0], *expected[1], *expected[1],
                                         *expected[0], *expected[0], *expected[1], *expected[1],
                                         *expected[0], *expected[0]])
        self.assertEqual(prompts(schedule.normalize_plan(json.loads(json.dumps(case)))), prompts(case))

    def test_identical_v7_plans_and_nested_queues_keep_distinct_scopes(self):
        first = bound("same", "one")
        second = bound("same", "two")
        self.assertEqual(first["change_key"], second["change_key"])
        joined = schedule.queue([schedule.queue([first, second]), bound("same", "three")])
        joined = schedule.transform(joined, operation={"kind": "prompt_add", "payload": ["extra", ["extra"], [], False]})
        self.assertEqual(prompts(schedule.matrix_for_routes(joined, rows_for)),
                         [["same", "extra", "one"], ["same", "extra", "two"], ["same", "extra", "three"]])

    def test_preflight_does_not_visit_eliminated_inputs(self):
        protected = schedule.multiply_count(bound("left", "one"), 1, enable_downstream_count=False)
        free = scene("right")
        for mode in ("input_order", "alternate"):
            joined = schedule.queue([protected, free], order_mode=mode)
            with self.assertRaises(UnboundSceneVariableError):
                schedule.matrix_for_routes(joined, rows_for)
            self.assertEqual(prompts(schedule.matrix_for_routes(schedule.multiply_count(joined, 0), rows_for)), [["left", "one"]])

    def test_repeated_plan_does_not_evaluate_each_event(self):
        a = bound("A", "one")
        b = bound("B", "two", "three")
        source = schedule.multiply_count(schedule.queue([a, b], order_mode="alternate"), 1_000_000)
        scope_visits = []

        def capture(route):
            scope_visits.append(variable_scope(route))
            return rows_for(route)

        result = schedule.matrix_for_routes(source, capture)
        self.assertEqual(len(scope_visits), 2)
        self.assertEqual(result["total_batches"], 3_000_000)
        self.assertEqual(schedule.item_for_normalized_plan(result, 2_999_999)["row"]["positive_parts"], ["B", "three"])

    def test_upstream_count_does_not_see_preset_row_count_controls(self):
        a = schedule.multiply_count(bound("A", "one"), 1, enable_downstream_count=False)
        b = bound("B", "two")
        source = schedule.multiply_count(schedule.queue([a, b], order_mode="alternate"), 3)
        # The right-side hold applies only to Counts after the Matrix.
        result = schedule.matrix_for_routes(source, lambda route: schedule.multiply_count(rows_for(route), 2, False))
        self.assertEqual(prompts(result), [["A", "one"]] * 2 + [["B", "two"]] * 6)
        self.assertEqual(prompts(schedule.multiply_count(result, 10)), prompts(result))

    def test_downstream_count_keeps_free_matrix_events_in_one_stream(self):
        a = schedule.with_source_node(
            schedule.multiply_count(bound("A", "one", "two"), 1, enable_downstream_count=False), "a",
        )
        b = schedule.with_source_node(bound("B", "one", "two"), "b")
        c = schedule.with_source_node(bound("C", "one", "two"), "c")
        for free in ([b], [b, c]):
            with self.subTest(free=len(free)):
                joined = schedule.queue([a, *free])
                counted = schedule.multiply_count(schedule.matrix_for_routes(joined, rows_for), 2)
                reference = schedule.multiply_count(schedule.merge(joined, scene("one", "two")), 2)
                self.assertEqual(prompts(counted), prompts(reference))

                # Exercise ranking later repeated rows after other visible
                # routes are removed from an execution-path PNG plan.
                first_b_repeat = 2 + 2 * len(free)
                for offset in (0, 1):
                    selected = schedule.item_for_normalized_plan(counted, first_b_repeat + offset)
                    visible = {"a", "b", "c"}
                    index = schedule.replay_index_for_event(counted, selected["event_ref"], {"b"}, visible)
                    self.assertEqual(index, 2 + offset)

    def test_composite_preset_rows_also_keep_one_downstream_stream(self):
        joined = schedule.queue([bound("A", "one", "two", count=2), bound("B", "one", "two", count=2)])

        def composite_rows(route):
            return schedule.queue([rows_for(route)], order_mode="alternate")

        routed = schedule.matrix_for_routes(joined, composite_rows)
        reference = schedule.merge(joined, schedule.queue([scene("one", "two")], order_mode="alternate"))
        self.assertEqual(prompts(schedule.multiply_count(routed, 2)), prompts(schedule.multiply_count(reference, 2)))

    def test_saved_getter_output_keeps_which_arm_provided_the_binding(self):
        a = set_variable(bound("A", "one"), "first", input_scene_prompt=scene("captured A"))
        b = set_variable(bound("B", "two"), "first", input_scene_prompt=scene("captured B"))
        _, first = get_variable(schedule.queue([a, b], order_mode="alternate"), "first")
        self.assertTrue(schedule.has_split_variable_routes(first))
        result = schedule.matrix_for_routes(first, rows_for)
        self.assertEqual(prompts(result), [["captured A", "one"], ["captured B", "two"]])

    def test_nested_random_arms_use_the_actual_draw(self):
        arms = schedule.random_route(scene("base"), [5000, 5000, *([0] * 8)], "draw", preserve_join=True)
        first = set_variable(arms[0], "row", input_scene_prompt=scene("left"))
        second = set_variable(arms[1], "row", input_scene_prompt=scene("right"))
        source = schedule.queue([first, second, *arms[2:]], queue_boundary=False)
        result = schedule.matrix_for_routes(source, rows_for)
        self.assertEqual(result["total_batches"], 1)
        for seed in range(10):
            item = schedule.item_for_normalized_plan(result, 0, seed)
            expected = ["left", "right"][schedule._random_arm([5000, 5000, *([0] * 8)], "draw", seed)]
            self.assertEqual(item["row"]["positive_parts"], ["base", expected])

    def test_matrix_row_assignment_replaces_each_branch_binding(self):
        a, b = bound("A", "one"), bound("B", "two")
        joined = schedule.queue([a, b], order_mode="alternate")

        def overwrite(route):
            saved = schedule.transform(rows_for(route), operation={"kind": "prompt_add", "payload": ["updated", ["updated"], [], False]})
            return set_variable(saved, "row")

        result = schedule.matrix_for_routes(joined, overwrite)
        self.assertEqual(prompts(get_variable(result, "row")[1]), [["one", "updated"], ["two", "updated"]])
        scrubbed = schedule.transform(result, operation={"kind": "delete", "payload": ["one, two, updated", ""]})
        self.assertEqual(prompts(scrubbed), [["A"], ["B"]])
        self.assertEqual(prompts(schedule.matrix_for_routes(scrubbed, rows_for)),
                         [["A", "one", "updated"], ["B", "two", "updated"]])

    def test_unambiguous_right_routed_merge_keeps_left_prompt(self):
        joined = schedule.queue([bound("A", "one"), bound("B", "two")], order_mode="alternate")
        result = schedule.matrix_for_routes(schedule.merge(scene("common"), joined), rows_for)
        self.assertEqual(prompts(result), [["common", "A", "one"], ["common", "B", "two"]])

    def test_after_queue_setter_shadows_without_losing_earlier_route_bindings(self):
        joined = schedule.queue([bound("A", "one"), bound("B", "two")], order_mode="alternate")
        joined = set_variable(joined, "shared", input_scene_prompt=scene("new entry"))

        def read_two(route):
            local = get_variable(inherit_matrix_variable_scope(schedule.seed_plan(), route), "shared")[1]
            return schedule.merge(rows_for(route), local)

        result = schedule.matrix_for_routes(joined, read_two)
        self.assertEqual(prompts(result), [["A", "one", "new entry"], ["B", "two", "new entry"]])
