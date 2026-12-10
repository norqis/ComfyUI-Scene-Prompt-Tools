"""Run-local Scene Prompt bindings attached to a plan, outside its wire format."""

from __future__ import annotations

from copy import copy
from dataclasses import dataclass, field, replace

@dataclass(frozen=True, eq=False)
class _Binding:
    name: str
    value: object
    previous: object


@dataclass(frozen=True, eq=False)
class _QueueScope:
    inputs: tuple
    mode: str
    block: int
    count_mode: str
    boundary: bool
    locked: object
    marker: object = field(default_factory=object)


@dataclass(frozen=True, eq=False)
class _MergeScope:
    left: object
    right: object


@dataclass(frozen=True, eq=False)
class _MatrixScope:
    parent: object


_MISSING = object()


def variable_scope(plan):
    """Return the opaque, hashable identity of this route's environment."""
    return getattr(plan, "_variable_scope", None)


def _attach(plan, scope):
    if variable_scope(plan) is scope:
        return plan
    result = copy(plan)
    result._variable_scope = scope
    return result


def inherit_variable_scope(target, source):
    return _attach(target, variable_scope(source))


def inherit_matrix_variable_scope(target, source):
    scope = variable_scope(source)
    return _attach(target, _MatrixScope(scope) if scope is not None else None)


def finish_matrix_variable_scope(target, left, right):
    inherited, scope = variable_scope(left), variable_scope(right)
    if inherited is None or scope is None:
        return _attach(target, scope)

    memo = {}

    def release(scope):
        if scope in memo:
            return memo[scope]
        result = scope
        if isinstance(scope, _MatrixScope) and scope.parent is inherited:
            result = inherited
        elif isinstance(scope, _Binding):
            previous = release(scope.previous)
            if previous is not scope.previous:
                result = replace(scope, previous=previous)
        elif isinstance(scope, _QueueScope):
            arms = tuple((release(arm), guards, empty) for arm, guards, empty in scope.inputs)
            if all(arm is inherited or empty is not None for arm, _, empty in arms):
                result = inherited
            elif any(before[0] is not after[0] for before, after in zip(scope.inputs, arms)):
                result = replace(scope, inputs=arms)
        elif isinstance(scope, _MergeScope):
            first, second = release(scope.left), release(scope.right)
            if first is second:
                result = first
            elif first is not scope.left or second is not scope.right:
                result = _MergeScope(first, second)
        memo[scope] = result
        return result

    return _attach(target, release(scope))


def without_variable_scope(plan):
    return _attach(plan, None)


def queue_variable_scope(inputs, mode, block, count_mode, boundary, *, locked=None):
    if not any(variable_scope(plan) is not None for plan in inputs):
        return None
    arms = tuple((variable_scope(plan), plan["random_guards"], None)
                 if plan["stats"]["total_batches"] != 0 else
                 (None, plan["random_guards"], without_variable_scope(plan))
                 for plan in inputs if plan["random_guards"] or plan["stats"]["total_batches"] != 0)
    if not any(scope is not None for scope, _, _ in arms):
        return None
    return _QueueScope(arms, mode, block, count_mode, boundary, locked)


def attach_variable_scope(plan, scope):
    return _attach(plan, scope)


def _map_scope(scope, replace_scope, memo):
    """Rewrite a binding DAG without copying the immutable saved plans."""
    if scope is None or scope in memo:
        return memo.get(scope)
    changed = replace_scope(scope)
    if changed is not scope:
        memo[scope] = changed
        return changed
    mapped = scope
    if isinstance(scope, _Binding):
        previous = _map_scope(scope.previous, replace_scope, memo)
        if previous is not scope.previous:
            mapped = replace(scope, previous=previous)
    elif isinstance(scope, _QueueScope):
        arms = tuple((_map_scope(arm, replace_scope, memo), guards, empty) for arm, guards, empty in scope.inputs)
        if any(a[0] is not b[0] for a, b in zip(arms, scope.inputs)):
            mapped = replace(scope, inputs=arms)
    elif isinstance(scope, _MergeScope):
        left = _map_scope(scope.left, replace_scope, memo)
        right = _map_scope(scope.right, replace_scope, memo)
        if left is None or right is None or left is right:
            mapped = left if left is not None else right
        elif left is not scope.left or right is not scope.right:
            mapped = _MergeScope(left, right)
    elif isinstance(scope, _MatrixScope):
        parent = _map_scope(scope.parent, replace_scope, memo)
        if parent is not scope.parent:
            mapped = _MatrixScope(parent) if parent is not None else None
    memo[scope] = mapped
    return mapped


def project_queue_scope(scope, marker, arm):
    return _map_scope(scope, lambda item: item.inputs[arm][0]
                      if isinstance(item, _QueueScope) and item.marker is marker else item, {})


def update_route_scopes(scope, updates):
    if not updates:
        return scope

    def rewrite(scope, path):
        def replace_arms(item):
            if not isinstance(item, _QueueScope):
                return item
            arms = []
            for index, (arm, guards, empty) in enumerate(item.inputs):
                branch = (*path, (item.marker, index))
                changed = updates.get(branch, arm)
                if changed is arm:
                    changed = rewrite(arm, branch)
                arms.append((changed, guards, empty))
            return replace(item, inputs=tuple(arms)) if any(a[0] is not b[0] for a, b in zip(arms, item.inputs)) else item

        return _map_scope(scope, replace_arms, {})

    return rewrite(scope, ())


def merged_variable_scope(target, left, right):
    left_scope, right_scope = variable_scope(left), variable_scope(right)
    if left_scope is None or right_scope is None or left_scope is right_scope:
        scope = left_scope if left_scope is not None else right_scope
    else:
        scope = _MergeScope(left_scope, right_scope)
    return _attach(target, scope)


def _name(name, node_name):
    if not isinstance(name, str) or not name.strip():
        from .plan import ScenePlanError

        raise ScenePlanError(f"{node_name} の変数名を入力してください。")
    return name.strip()


def set_variable(plan, name, node_id="", node_name="", *, input_scene_prompt=None):
    from .schedule import ScenePlanError, normalize_plan, with_source_node

    plan = normalize_plan(plan)
    if plan["stats"]["total_batches"] == 0:
        return plan
    display_name = node_name or "Scene Prompt Setter"
    name = _name(name, display_name)
    saved = plan if input_scene_prompt is None else normalize_plan(input_scene_prompt)
    guards = saved["random_guards"]
    if guards != plan["random_guards"][:len(guards)]:
        raise ScenePlanError(f"{display_name} の変数「{name}」に別の Random Route 分岐を保存できません。")
    tagged = with_source_node(plan, node_id, node_name)
    saved = tagged if saved is plan else with_source_node(saved, node_id, node_name)
    previous = variable_scope(plan)
    if isinstance(previous, _Binding) and previous.name == name:
        previous = previous.previous
    return _attach(tagged, _Binding(name, without_variable_scope(saved), previous))


def _rebind_guards(plan, guards):
    if plan["random_guards"] == guards:
        return plan
    from .schedule import _plan

    return _plan(plan["units"], plan["sources"], plan["contains_queue_boundary"], guards)


def _missing_error(name, node_name):
    from .plan import UnboundSceneVariableError

    return UnboundSceneVariableError(f"{node_name} の変数「{name}」はこの生成経路で未登録です。")


def _lookup(scope, name, node_name, memo, through_matrix=False):
    from .schedule import ScenePlanError, queue

    key = (scope, through_matrix)
    if key in memo:
        return memo[key]
    cursor = scope
    while isinstance(cursor, _Binding) and cursor.name != name:
        cursor = cursor.previous
    cursor_key = (cursor, through_matrix)
    if cursor_key in memo:
        value = memo[cursor_key]
    elif cursor is None:
        value = _MISSING
    elif isinstance(cursor, _Binding):
        value = cursor.value
    elif isinstance(cursor, _MatrixScope):
        value = _lookup(cursor.parent, name, node_name, memo, through_matrix=True)
    elif isinstance(cursor, _MergeScope):
        left = _lookup(cursor.left, name, node_name, memo, through_matrix)
        right = _lookup(cursor.right, name, node_name, memo, through_matrix)
        if left is _MISSING:
            value = right
        elif right is _MISSING or left["change_key"] == right["change_key"]:
            value = left
        else:
            raise ScenePlanError(f"{node_name} の変数「{name}」は合流した経路で異なる値が登録されています。")
    else:
        if through_matrix and sum(empty is None for _, _, empty in cursor.inputs) > 1:
            raise ScenePlanError(
                f"{node_name} の変数「{name}」は Matrix の上流の Queue に複数の生成経路があります。"
                "各経路に Matrix を置き、変数を取得してから Queue で合流してください。"
            )
        values = []
        for arm, guards, empty in cursor.inputs:
            if empty is not None:
                values.append(empty)
                continue
            saved = _lookup(arm, name, node_name, memo, through_matrix)
            if saved is _MISSING:
                raise _missing_error(name, node_name)
            values.append(_rebind_guards(saved, guards))
        value = without_variable_scope(queue(values, order_mode=cursor.mode, alternate_block_size=cursor.block,
                                             downstream_count_mode=cursor.count_mode, queue_boundary=cursor.boundary,
                                             _locked=cursor.locked, _binding_origin=cursor))
    memo[cursor_key] = memo[key] = value
    return value


def get_variable(plan, name, node_id="", node_name=""):
    from .schedule import normalize_plan, with_source_node

    plan = normalize_plan(plan)
    if plan["stats"]["total_batches"] == 0:
        return plan, plan
    display_name = node_name or "Scene Prompt Getter"
    name = _name(name, display_name)
    saved = _lookup(variable_scope(plan), name, display_name, {})
    if saved is _MISSING:
        raise _missing_error(name, display_name)
    saved = _rebind_guards(saved, plan["random_guards"])
    return with_source_node(plan, node_id, node_name), inherit_variable_scope(
        with_source_node(saved, node_id, node_name), plan)
