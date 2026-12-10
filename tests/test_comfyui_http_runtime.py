"""Isolated HTTP runtime smoke against a pinned real ComfyUI checkout."""

from __future__ import annotations

import asyncio
import copy
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.error
import urllib.request
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Event, Lock, Thread


ROOT = Path(__file__).resolve().parents[1]
SCENE_RUN_NODE_CLASSES = {
    "ScenePrompter",
    "SceneMatrix",
    "ScenePath",
    "ScenePresetReference",
    "ScenePrompterExpand",
    "ScenePromptToText",
}


def _source_root():
    if os.environ.get("RUN_REAL_COMFYUI_HTTP_SMOKE") != "1":
        raise unittest.SkipTest("The isolated ComfyUI HTTP smoke runs only when explicitly requested.")
    source = Path(os.environ["COMFYUI_SOURCE"]).resolve()
    if not (source / "main.py").is_file():
        raise RuntimeError("COMFYUI_SOURCE is not a ComfyUI source checkout.")
    return source


def _free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
        listener.bind(("127.0.0.1", 0))
        return listener.getsockname()[1]


class _CallbackReceiver:
    """A loopback-only callback endpoint used by the isolated CPU harness."""

    def __enter__(self):
        receiver = self

        class Handler(BaseHTTPRequestHandler):
            def _record(self):
                length = int(self.headers.get("Content-Length", "0"))
                body = self.rfile.read(length) if length else b""
                with receiver._lock:
                    receiver.requests.append({
                        "method": self.command,
                        "path": self.path,
                        "headers": dict(self.headers.items()),
                        "body": body,
                        "received_at": time.time(),
                    })
                self.send_response(204)
                self.end_headers()

            do_GET = _record
            do_POST = _record

            def log_message(self, _format, *_args):
                pass

        self._lock = Lock()
        self.requests = []
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        self.thread = Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        return self

    def __exit__(self, *_exc_info):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=5)

    @property
    def url(self):
        host, port = self.server.server_address
        return f"http://{host}:{port}/callback"

    def wait_for(self, count, timeout=10):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            with self._lock:
                if len(self.requests) >= count:
                    return list(self.requests)
            time.sleep(0.02)
        with self._lock:
            return list(self.requests)


class _DesktopCallbackClient:
    """A loopback WebSocket client standing in for one ComfyUI browser tab."""

    def __init__(self, port, client_id, event_type="scene_prompt_desktop_notification"):
        self.port = port
        self.client_id = client_id
        self.event_type = event_type
        self._lock = Lock()
        self._connected = Event()
        self._loop = None
        self._session = None
        self._socket = None
        self._thread = None
        self._error = None
        self.notifications = []

    def __enter__(self):
        self._thread = Thread(target=self._run, daemon=True)
        self._thread.start()
        if not self._connected.wait(10):
            raise RuntimeError(f"Desktop callback WebSocket did not connect: {self._error}")
        if self._error:
            raise RuntimeError(f"Desktop callback WebSocket failed: {self._error}")
        return self

    def __exit__(self, *_exc_info):
        if self._loop and self._socket and not self._socket.closed:
            future = asyncio.run_coroutine_threadsafe(self._socket.close(), self._loop)
            future.result(timeout=10)
        if self._thread:
            self._thread.join(timeout=10)

    def _run(self):
        try:
            asyncio.run(self._listen())
        except Exception as exc:  # surfaced synchronously by __enter__ or wait_for
            self._error = exc
            self._connected.set()

    async def _listen(self):
        import aiohttp

        self._loop = asyncio.get_running_loop()
        self._session = aiohttp.ClientSession()
        try:
            self._socket = await self._session.ws_connect(
                f"ws://127.0.0.1:{self.port}/ws?clientId={self.client_id}",
                timeout=10,
            )
            self._connected.set()
            async for message in self._socket:
                if message.type != aiohttp.WSMsgType.TEXT:
                    continue
                payload = json.loads(message.data)
                if payload.get("type") != self.event_type:
                    continue
                with self._lock:
                    self.notifications.append({
                        **payload["data"],
                        "received_at": time.time(),
                    })
        finally:
            await self._session.close()

    def wait_for(self, count, timeout=10):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            with self._lock:
                if len(self.notifications) >= count:
                    return list(self.notifications)
            if self._error:
                raise RuntimeError(f"Desktop callback WebSocket failed: {self._error}")
            time.sleep(0.02)
        with self._lock:
            return list(self.notifications)


class _GpuProvider:
    """A deterministic loopback provider; never calls a real local LLM."""
    def __enter__(self):
        fixture = self
        self.loaded = True
        self.false_success = False
        self.busy = False
        self.calls = []
        self.marker = None
        class Handler(BaseHTTPRequestHandler):
            def _json(self, data, status=200):
                body = json.dumps(data).encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            def do_GET(self):
                fixture.calls.append(self.path)
                if self.path == "/v1/status":
                    self._json({"service": "strata", "loaded": fixture.loaded,
                        "model": "gpu-fixture", "activity": {"in_flight": int(fixture.busy)}})
                elif self.path == "/v1/models":
                    self._json({"data": [{"id": "gpu-fixture"}]})
                else:
                    self._json({}, 404)
            def do_POST(self):
                fixture.calls.append(self.path)
                self.rfile.read(int(self.headers.get("Content-Length", 0)))
                if self.path == "/v1/unload":
                    if not fixture.false_success:
                        fixture.loaded = False
                    if fixture.marker:
                        with fixture.marker.open("a", encoding="utf-8") as handle:
                            handle.write("llm-unload\n")
                    self._json({"status": "unloaded"})
                elif self.path == "/v1/chat/completions":
                    fixture.loaded = True
                    self._json({"choices": [{"finish_reason": "stop", "message": {"content": json.dumps({
                        "positive": "fixture", "negative": "", "lora_queries": []})}}]})
                else:
                    self._json({}, 404)
            def log_message(self, *_args):
                pass
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        self.thread = Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        return self
    def __exit__(self, *_exc):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=5)
    @property
    def port(self):
        return self.server.server_address[1]


def _scene_prompt_inputs():
    return {
        "prompt_name": "HTTP smoke",
        "positive_base": "test",
        "positive_json": '{"version":1,"categories":{}}',
        "negative_base": "",
        "negative_json": '{"version":1,"categories":{}}',
        "category_order": "",
        "seed": 0,
        "randomize": True,
        "run_handle": "",
    }


def _save_graph(mode, path="runtime", *, width=16, height=16, batch_size=1, expand_presets=False):
    graph = {
        "1": {"class_type": "ScenePrompter", "inputs": _scene_prompt_inputs()},
        "2": {"class_type": "ScenePromptCounter", "inputs": {"scene_prompt": ["1", 0], "count": 2}},
        "3": {
            "class_type": "SceneEmptyLatent",
            "inputs": {"scene_prompt": ["2", 0], "width": 512, "height": 512, "batch_size": 1},
        },
        "4": {
            "class_type": "ScenePrompterExpand",
            "inputs": {
                "scene_prompt": ["3", 0],
                "current_index": 0,
                "run_id": "http-smoke",
                "seed_base": 0,
                "timestamp_dir": False,
                "prefix": "",
            },
        },
        "5": {
            "class_type": "EmptyImage",
            "inputs": {"width": width, "height": height, "batch_size": batch_size, "color": 0},
        },
        "6": {
            "class_type": "SceneSaveImage",
            "inputs": {"images": ["5", 0], "path": path, "metadata_mode": mode, "scene_info": ["4", 2]},
        },
        "7": {
            "class_type": "SceneSaveImage",
            "inputs": {"images": ["5", 0], "path": path, "metadata_mode": mode, "scene_info": ["4", 2]},
        },
    }
    if expand_presets:
        graph["6"]["inputs"]["expand_preset_contents"] = True
        graph["7"]["inputs"]["expand_preset_contents"] = True
    return graph


def _callback_payload_template(marker):
    return json.dumps({
        "marker": marker,
        "current_positive": "{current_positive}",
        "current_negative": "{current_negative}",
        "all_positive": "{all_positive}",
        "all_negative": "{all_negative}",
        "current_node_names": "{current_node_names}",
        "all_node_names": "{all_node_names}",
        "exec_current_count": "{exec_current_count}",
        "exec_total_count": "{exec_total_count}",
        "exec_model": "{exec_model}",
        "exec_replace_underscores": "{exec_replace_underscores}",
        "exec_anima_weights": "{exec_anima_weights}",
        "exec_seed": "{exec_seed}",
    }, ensure_ascii=False)


def _callback_graph(receiver_url, path="callbacks", *, batch_size=2, count=2, expand_presets=False):
    """A no-inference graph whose callbacks bracket later plan contributions."""
    graph = {
        "1": {
            "class_type": "ScenePrompter",
            "inputs": {
                **_scene_prompt_inputs(),
                "positive_base": "before",
                "negative_base": "before-negative",
                "source_node_name": "Callback source",
            },
        },
        "2": {
            "class_type": "ScenePromptCallbackRequest",
            "inputs": {
                "method": "POST",
                "url": receiver_url,
                "text": _callback_payload_template("every"),
                "body_type": "json",
                "headers_json": '{"X-Callback-Test":"{exec_current_count}"}',
            },
        },
        "3": {
            "class_type": "ScenePromptCallback",
            "inputs": {
                "scene_prompt": ["1", 0],
                "callback": ["2", 0],
                "frequency": "毎回",
                "timeout_seconds": 10,
                "failure_mode": "停止",
            },
        },
        "4": {
            "class_type": "ScenePromptCallbackRequest",
            "inputs": {
                "method": "POST",
                "url": receiver_url,
                "text": _callback_payload_template("first"),
                "body_type": "json",
                "headers_json": "{}",
            },
        },
        "5": {
            "class_type": "ScenePromptCallback",
            "inputs": {
                "scene_prompt": ["3", 0],
                "callback": ["4", 0],
                "frequency": "初回",
                "timeout_seconds": 10,
                "failure_mode": "停止",
            },
        },
        "6": {
            "class_type": "ScenePrompter",
            "inputs": {
                **_scene_prompt_inputs(),
                "scene_prompt": ["5", 0],
                "positive_base": "after",
                "negative_base": "after-negative",
                "source_node_name": "Later source",
            },
        },
        "7": {
            "class_type": "ScenePrompterQueue",
            "inputs": {
                "scene_prompt1": ["6", 0],
                "source_node_name": "Selected queue",
            },
        },
        "8": {
            "class_type": "ScenePromptCounter",
            "inputs": {"scene_prompt": ["7", 0], "count": count, "source_node_name": "Selected count"},
        },
        "9": {
            "class_type": "SceneEmptyLatent",
            "inputs": {
                "scene_prompt": ["8", 0],
                "width": 16,
                "height": 16,
                "batch_size": batch_size,
                "source_node_name": "Selected latent",
            },
        },
        "10": {
            "class_type": "ScenePrompterExpand",
            "inputs": {
                "scene_prompt": ["15", 0],
                "current_index": 0,
                "run_id": "callback-http",
                "seed_base": 41,
                "timestamp_dir": False,
                "prefix": "",
            },
        },
        "11": {
            "class_type": "EmptyImage",
            "inputs": {"width": 16, "height": 16, "batch_size": batch_size, "color": 0},
        },
        "12": {
            "class_type": "SceneSaveImage",
            "inputs": {
                "images": ["11", 0],
                "path": path,
                "metadata_mode": "生成経路ノードのみ",
                "scene_info": ["10", 2],
                "expand_preset_contents": expand_presets,
            },
        },
        "13": {
            "class_type": "ScenePrompter",
            "inputs": {
                **_scene_prompt_inputs(),
                "positive_base": "unconnected",
                "source_node_name": "Unconnected branch",
            },
        },
        "14": {
            "class_type": "ScenePromptCallbackRequest",
            "inputs": {
                "method": "POST",
                "url": "http://127.0.0.1:1/unreachable",
                "text": "must stay isolated",
                "body_type": "text",
                "headers_json": "{}",
            },
        },
        "15": {
            "class_type": "ScenePromptCallback",
            "inputs": {
                "scene_prompt": ["9", 0],
                "frequency": "毎回",
                "timeout_seconds": 10,
                "failure_mode": "停止",
            },
        },
        "16": {
            "class_type": "ScenePrompter",
            "inputs": {
                **_scene_prompt_inputs(),
                "positive_base": "other queue",
                "source_node_name": "Other queue source",
            },
        },
        "17": {
            "class_type": "ScenePrompterQueue",
            "inputs": {"scene_prompt1": ["16", 0], "source_node_name": "Other queue"},
        },
        "18": {
            "class_type": "SceneEmptyLatent",
            "inputs": {"scene_prompt": ["17", 0], "width": 16, "height": 16, "batch_size": 1},
        },
        "19": {
            "class_type": "ScenePrompterExpand",
            "inputs": {
                "scene_prompt": ["18", 0],
                "current_index": 0,
                "run_id": "other-expand",
                "seed_base": 0,
                "timestamp_dir": False,
            },
        },
    }
    return graph


def _expand_lifecycle_graph(receiver_url, path="expand-lifecycle", *, count=2):
    def producer(marker):
        return {
            "class_type": "ScenePromptCallbackRequest",
            "inputs": {
                "method": "POST",
                "url": receiver_url,
                "text": _callback_payload_template(marker),
                "body_type": "json",
                "headers_json": "{}",
            },
        }

    return {
        "1": {
            "class_type": "ScenePrompter",
            "inputs": {
                **_scene_prompt_inputs(),
                "positive_base": "lifecycle",
                "negative_base": "lifecycle-negative",
                "source_node_name": "Lifecycle source",
            },
        },
        "2": producer("first"),
        "3": producer("each"),
        "4": producer("pathA"),
        "5": {
            "class_type": "ScenePromptCallback",
            "inputs": {
                "scene_prompt": ["1", 0],
                "callback": ["4", 0],
                "frequency": "毎回",
                "timeout_seconds": 10,
                "failure_mode": "停止",
            },
        },
        "6": producer("pathB"),
        "7": {
            "class_type": "ScenePromptCallback",
            "inputs": {
                "scene_prompt": ["5", 0],
                "callback": ["6", 0],
                "frequency": "毎回",
                "timeout_seconds": 10,
                "failure_mode": "停止",
            },
        },
        "8": {
            "class_type": "ScenePromptCounter",
            "inputs": {"scene_prompt": ["7", 0], "count": count, "source_node_name": "Lifecycle count"},
        },
        "9": {
            "class_type": "SceneEmptyLatent",
            "inputs": {
                "scene_prompt": ["8", 0],
                "width": 16,
                "height": 16,
                "batch_size": 1,
                "source_node_name": "Lifecycle latent",
            },
        },
        "10": {
            "class_type": "ScenePrompterExpand",
            "inputs": {
                "scene_prompt": ["9", 0],
                "current_index": 0,
                "run_id": "expand-lifecycle",
                "seed_base": 101,
                "timestamp_dir": False,
                "prefix": "",
                "callback_first": ["2", 0],
                "callback_each": ["3", 0],
                "callback_last": ["11", 0],
                "callback_timeout_seconds": 10,
                "callback_failure_mode": "停止",
            },
        },
        "11": producer("last"),
        "12": {"class_type": "EmptyImage", "inputs": {"width": 16, "height": 16, "batch_size": 1, "color": 0}},
        "13": {
            "class_type": "SceneSaveImage",
            "inputs": {
                "images": ["12", 0],
                "path": path,
                "metadata_mode": "生成経路ノードのみ",
                "scene_info": ["10", 2],
            },
        },
    }


def _desktop_callback_graph(path="desktop-callback", *, count=2, failure_mode="停止", timeout_seconds=10):
    """Use the lifecycle graph with desktop producers and no external notification target."""
    graph = _expand_lifecycle_graph("", path, count=count)
    for node_id, marker in (("2", "first"), ("3", "each"), ("4", "pathA"), ("6", "pathB"), ("11", "last")):
        graph[node_id] = {
            "class_type": "ScenePromptCallbackDesktop",
            "inputs": {"title": f"Desktop {marker}", "text": f"{marker} {{exec_seed}}"},
        }
    graph["10"]["inputs"]["callback_timeout_seconds"] = timeout_seconds
    graph["10"]["inputs"]["callback_failure_mode"] = failure_mode
    graph["5"]["inputs"]["failure_mode"] = failure_mode
    graph["7"]["inputs"]["failure_mode"] = failure_mode
    return graph


def _renumber_graph(graph, offset):
    """Make a disjoint prompt graph that can share a single run handle."""
    mapping = {str(node_id): str(int(node_id) + offset) for node_id in graph}
    result = {}
    for node_id, node in graph.items():
        copied = copy.deepcopy(node)
        for value in copied.get("inputs", {}).values():
            if isinstance(value, list) and len(value) == 2 and str(value[0]) in mapping:
                value[0] = mapping[str(value[0])]
        result[mapping[str(node_id)]] = copied
    return result


def _workflow_for_graph(graph, *, version=None):
    nodes = []
    links = []
    link_id = 1
    for index, (node_id, node) in enumerate(graph.items()):
        inputs = []
        for name, value in node.get("inputs", {}).items():
            inputs.append({"name": name, "type": "*", "link": None})
        outputs = [{"name": "output", "type": "*", "links": []}]
        if node["class_type"] == "ScenePresetInput":
            outputs = [{"name": "scene_prompt", "type": "SCENE_PROMPT", "links": []},
                *[{"name": f"switch_{slot}", "type": "BOOLEAN", "links": []} for slot in range(1, 11)],
                {"name": "switches", "type": "SCENE_SWITCHES", "links": []}]
        nodes.append({
            "id": int(node_id),
            "type": node["class_type"],
            "pos": [index * 180, 40],
            "inputs": inputs,
            "outputs": outputs,
            "widgets_values": [node.get("inputs", {}).get("preset_id", "")] if node["class_type"] == "ScenePresetReference" else [],
        })
        if version is not None:
            nodes[-1].update(size=[180, 100], flags={}, order=index, mode=0, properties={})
    by_id = {str(node["id"]): node for node in nodes}
    for target_id, target in graph.items():
        for target_slot, (_name, value) in enumerate(target.get("inputs", {}).items()):
            if not isinstance(value, list) or len(value) != 2:
                continue
            source_id, source_slot = str(value[0]), value[1]
            outputs = by_id[source_id]["outputs"]
            while len(outputs) <= source_slot:
                outputs.append({"name": f"output_{len(outputs)}", "type": "*", "links": []})
            outputs[source_slot]["links"].append(link_id)
            by_id[str(target_id)]["inputs"][target_slot]["link"] = link_id
            links.append([link_id, int(source_id), source_slot, int(target_id), target_slot, "*"])
            link_id += 1
    last_node_id = max(int(node_id) for node_id in graph)
    if version == 1:
        fields = ("id", "origin_id", "origin_slot", "target_id", "target_slot", "type")
        return {"version": version, "nodes": nodes, "links": [dict(zip(fields, link)) for link in links],
                "groups": [], "state": {"lastNodeId": last_node_id, "lastLinkId": link_id - 1}}
    return {"version": version if version is not None else 1, "nodes": nodes, "links": links, "groups": [],
            "last_node_id": last_node_id, "last_link_id": link_id - 1}


def _switch_workflow_for_graph(graph):
    workflow = _workflow_for_graph(graph)
    for node in workflow["nodes"]:
        values = graph[str(node["id"])]["inputs"]
        if node["type"] == "ScenePresetInput":
            node["widgets_values"] = [values.get("switch_names_json", "[]"), values.get("switch_ids_json", "[]")]
            node["widgets_values_named"] = {"switch_names_json": values.get("switch_names_json", "[]"), "switch_ids_json": values.get("switch_ids_json", "[]")}
            if "switch_values" in values:
                node["properties"] = {"scene_switch_values": copy.deepcopy(values["switch_values"])}
        elif node["type"] == "ScenePromptMakeSwitch":
            fields = ["switch_names_json", "switch_values_json", "switch_ids_json"]
            node["widgets_values_named"] = {name: values.get(name, "[]") for name in fields}
            node["widgets_values"] = [node["widgets_values_named"][name] for name in fields]
            node["outputs"][0].update(name="switches", type="SCENE_SWITCHES")
        elif node["type"] == "ScenePresetReference":
            node["widgets_values_named"] = {"preset_id": values["preset_id"],
                "switch_settings_json": values.get("switch_settings_json", "[]")}
    return workflow


def _apply_run_handle(graph, handle):
    for node in graph.values():
        if node.get("class_type") not in SCENE_RUN_NODE_CLASSES:
            continue
        node.setdefault("inputs", {})["run_handle"] = handle


def _large_extra_pnginfo():
    """Use realistic workflow metadata without adding model inference to CPU CI."""
    workflow_nodes = [
        {
            "id": index,
            "type": "ScenePrompter",
            "title": f"Scene {index:03d}",
            "widgets_values": ["metadata-check", "x" * 256],
        }
        for index in range(180)
    ]
    return {
        "workflow": {"version": 1, "nodes": workflow_nodes, "groups": []},
        "custom": {"source": "http-runtime-smoke", "notes": "metadata-" * 12000},
    }


class RealComfyUIHttpRuntimeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.source = _source_root()
        cls.temp = tempfile.TemporaryDirectory()
        cls.base = Path(cls.temp.name)
        cls.port = _free_port()
        cls.node_dir = cls.base / "custom_nodes" / "scene-prompt-tools-http-smoke"
        cls.lazy_test_node_dir = cls.base / "custom_nodes" / "scene-prompt-lazy-test"
        (cls.base / "custom_nodes").mkdir()
        shutil.rmtree(cls.node_dir, ignore_errors=True)
        shutil.copytree(ROOT, cls.node_dir, ignore=shutil.ignore_patterns(".git", "__pycache__", ".pytest_cache", "*.pyc", ".venv*", "node_modules"))
        cls.lazy_test_node_dir.mkdir()
        (cls.lazy_test_node_dir / "__init__.py").write_text(
            '''from pathlib import Path
import json
import folder_paths
import nodes as comfy_nodes

test_lora_dir = Path(__file__).parent / "loras"
test_lora_dir.mkdir()
for name in ("anima.safetensors", "illustrious.safetensors"):
    (test_lora_dir / name).touch()
folder_paths.add_model_folder_path("loras", str(test_lora_dir))

class TestSceneModelBundle:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"label": ("STRING",), "log_path": ("STRING",)}}
    RETURN_TYPES = ("MODEL", "CLIP", "VAE")
    FUNCTION = "load"
    CATEGORY = "test"
    def load(self, label, log_path):
        with Path(log_path).open("a", encoding="utf-8") as handle:
            handle.write(label + "\\n")
        value = {"label": label, "log_path": log_path}
        return value, value, value

class TestSceneLoraLoader:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"model": ("MODEL",), "clip": ("CLIP",), "lora_name": ("STRING",),
            "strength_model": ("FLOAT",), "strength_clip": ("FLOAT",)}}
    RETURN_TYPES = ("MODEL", "CLIP")
    FUNCTION = "load_lora"
    CATEGORY = "test"
    def load_lora(self, model, clip, lora_name, strength_model, strength_clip):
        with Path(model["log_path"]).open("a", encoding="utf-8") as handle:
            handle.write("lora:" + lora_name + "\\n")
        return model, clip

class TestSceneTextImage:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"image": ("IMAGE",), "positive": ("STRING",), "negative": ("STRING",), "log_path": ("STRING",)}}
    RETURN_TYPES = ("IMAGE",)
    FUNCTION = "consume"
    CATEGORY = "test"
    def consume(self, image, positive, negative, log_path):
        Path(log_path).write_text(json.dumps([positive, negative]), encoding="utf-8")
        return (image,)

class TestSceneIntList:
    @classmethod
    def INPUT_TYPES(cls): return {"required": {"values": ("STRING",)}}
    RETURN_TYPES = ("INT",)
    OUTPUT_IS_LIST = (True,)
    FUNCTION = "run"
    def run(self, values): return (json.loads(values),)

class TestScenePlanList:
    @classmethod
    def INPUT_TYPES(cls): return {"required": {"a": ("SCENE_PROMPT",), "b": ("SCENE_PROMPT",)}}
    RETURN_TYPES = ("SCENE_PROMPT",)
    OUTPUT_IS_LIST = (True,)
    FUNCTION = "run"
    def run(self, a, b): return ([a, b],)

class TestSceneTextPixels:
    @classmethod
    def INPUT_TYPES(cls): return {"required": {"image": ("IMAGE",), "positive": ("STRING",), "negative": ("STRING",)}}
    RETURN_TYPES = ("IMAGE",)
    FUNCTION = "run"
    def run(self, image, positive, negative):
        result = image.clone().fill_(0)
        result[..., 0] = 0.1 if positive == "A" else 0.9
        result[..., 1] = 0.25 if negative == "A" else 0.75
        return (result,)

class TestSceneModelSink:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"model": ("MODEL",), "clip": ("CLIP",), "vae": ("VAE",)}}
    RETURN_TYPES = ()
    FUNCTION = "consume"
    OUTPUT_NODE = True
    CATEGORY = "test"
    def consume(self, model, clip, vae):
        return ()

class TestSceneModelImage(TestSceneModelSink):
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {**super().INPUT_TYPES()["required"], "image": ("IMAGE",)}}
    RETURN_TYPES = ("IMAGE",)
    OUTPUT_NODE = False
    def consume(self, model, clip, vae, image):
        return (image,)

class TestSceneGPUImage:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"log_path": ("STRING",), "label": ("STRING",), "hold_path": ("STRING",)}}
    RETURN_TYPES = ()
    FUNCTION = "execute"
    OUTPUT_NODE = True
    CATEGORY = "test"
    def execute(self, log_path, label, hold_path):
        import time
        with Path(log_path).open("a", encoding="utf-8") as handle:
            handle.write(label + "-start\\n")
        while hold_path and Path(hold_path).exists():
            comfy_nodes.before_node_execution()
            time.sleep(0.01)
        with Path(log_path).open("a", encoding="utf-8") as handle:
            handle.write(label + "-done\\n")
        return ()

# These markers instrument only the isolated CPU process. They prove cache
# release order at the real worker boundary without inspecting the live GPU.
import execution as comfy_execution
import comfy.model_management as management
import gc
gpu_marker = Path(__file__).parent.parent.parent / "gpu-worker.log"
def gpu_record(label):
    with gpu_marker.open("a", encoding="utf-8") as handle:
        handle.write(label + "\\n")
original_reset = comfy_execution.PromptExecutor.reset
def gpu_reset(self):
    gpu_record("comfy-reset")
    return original_reset(self)
comfy_execution.PromptExecutor.reset = gpu_reset
original_unload = management.unload_all_models
def gpu_unload():
    gpu_record("comfy-unload")
    return original_unload()
management.unload_all_models = gpu_unload
original_empty = management.soft_empty_cache
def gpu_empty(*args, **kwargs):
    gpu_record("comfy-empty")
    return original_empty(*args, **kwargs)
management.soft_empty_cache = gpu_empty
original_collect = gc.collect
def gpu_collect(*args, **kwargs):
    gpu_record("comfy-gc")
    return original_collect(*args, **kwargs)
gc.collect = gpu_collect
original_task_done = comfy_execution.PromptQueue.task_done
def gpu_task_done(self, *args, **kwargs):
    result = original_task_done(self, *args, **kwargs)
    gpu_record("task-done")
    return result
comfy_execution.PromptQueue.task_done = gpu_task_done

# Built-in names are excluded from custom-node registration. Replace this one
# only inside the isolated CPU harness to record scheduling without model files.
comfy_nodes.NODE_CLASS_MAPPINGS["LoraLoader"] = TestSceneLoraLoader

NODE_CLASS_MAPPINGS = {
    "TestSceneModelBundle": TestSceneModelBundle,
    "TestSceneModelSink": TestSceneModelSink,
    "TestSceneModelImage": TestSceneModelImage,
    "TestSceneTextImage": TestSceneTextImage,
    "TestSceneIntList": TestSceneIntList,
    "TestScenePlanList": TestScenePlanList,
    "TestSceneTextPixels": TestSceneTextPixels,
    "TestSceneGPUImage": TestSceneGPUImage,
}
''',
            encoding="utf-8",
        )
        cls.log_path = cls.base / "comfyui-http-smoke.log"
        cls.log = cls.log_path.open("w", encoding="utf-8")
        cls.process = subprocess.Popen(
            [
                os.environ.get("COMFYUI_PYTHON", sys.executable),
                "main.py",
                "--cpu",
                "--listen",
                "127.0.0.1",
                "--port",
                str(cls.port),
                "--disable-auto-launch",
                "--base-directory",
                str(cls.base),
                "--database-url",
                "sqlite:///:memory:",
            ],
            cwd=cls.source,
            stdout=cls.log,
            stderr=subprocess.STDOUT,
        )
        deadline = time.monotonic() + 90
        while time.monotonic() < deadline:
            try:
                object_info = cls._request("/object_info")
                if "ScenePrompter" in object_info and "SceneSaveImage" in object_info and "TestSceneModelBundle" in object_info:
                    return
            except (OSError, urllib.error.URLError, urllib.error.HTTPError, json.JSONDecodeError):
                pass
            if cls.process.poll() is not None:
                break
            time.sleep(0.25)
        log = cls.log_path.read_text(encoding="utf-8", errors="replace") if cls.log_path.exists() else ""
        if cls.process.poll() is None:
            cls.process.terminate()
            cls.process.wait(timeout=15)
        cls.log.close()
        shutil.rmtree(cls.node_dir, ignore_errors=True)
        cls.temp.cleanup()
        raise RuntimeError(f"ComfyUI HTTP smoke did not start.\n{log[-4000:]}")

    @classmethod
    def tearDownClass(cls):
        if getattr(cls, "process", None) is not None and cls.process.poll() is None:
            cls.process.terminate()
            try:
                cls.process.wait(timeout=15)
            except subprocess.TimeoutExpired:
                cls.process.kill()
        if getattr(cls, "log", None) is not None:
            cls.log.close()
        if getattr(cls, "node_dir", None) is not None:
            shutil.rmtree(cls.node_dir, ignore_errors=True)
        if getattr(cls, "lazy_test_node_dir", None) is not None:
            shutil.rmtree(cls.lazy_test_node_dir, ignore_errors=True)
        if getattr(cls, "temp", None) is not None:
            cls.temp.cleanup()

    @classmethod
    def _request(cls, path, payload=None):
        data = None if payload is None else json.dumps(payload).encode("utf-8")
        request = urllib.request.Request(
            f"http://127.0.0.1:{cls.port}{path}",
            data=data,
            headers={"Content-Type": "application/json"} if data else {},
            method="POST" if data else "GET",
        )
        try:
            with urllib.request.urlopen(request, timeout=20) as response:
                return json.loads(response.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode("utf-8", errors="replace")
            raise AssertionError(f"{path} returned HTTP {exc.code}: {detail}") from exc

    @classmethod
    def _request_status(cls, path, payload=None):
        data = None if payload is None else json.dumps(payload).encode("utf-8")
        request = urllib.request.Request(
            f"http://127.0.0.1:{cls.port}{path}",
            data=data,
            headers={"Content-Type": "application/json"} if data else {},
            method="POST" if data else "GET",
        )
        try:
            with urllib.request.urlopen(request, timeout=20) as response:
                body = response.read().decode("utf-8")
                return response.status, json.loads(body) if body else None
        except urllib.error.HTTPError as exc:
            return exc.code, json.loads(exc.read().decode("utf-8"))

    def _wait_for_prompt(self, prompt_id, timeout=60):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            history = self._request(f"/history/{prompt_id}")
            entry = history.get(prompt_id)
            status = entry.get("status", {}) if isinstance(entry, dict) else {}
            if status.get("completed"):
                self.assertEqual(status.get("status_str"), "success", entry)
                return entry
            if status.get("status_str") == "error":
                self.fail(json.dumps(entry, ensure_ascii=False))
            time.sleep(0.2)
        self.fail(f"Timed out waiting for prompt {prompt_id}")

    def _wait_for_prompt_error(self, prompt_id, timeout=30):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            entry = self._request(f"/history/{prompt_id}").get(prompt_id)
            status = entry.get("status", {}) if isinstance(entry, dict) else {}
            if status.get("status_str") == "error":
                return entry
            time.sleep(0.1)
        self.fail(f"Timed out waiting for failed prompt {prompt_id}")

    def _queue_and_wait(self, graph, *, extra_data=None, timeout=60):
        payload = {"prompt": graph}
        if extra_data is not None:
            payload["extra_data"] = extra_data
        return self._wait_for_prompt(self._request("/prompt", payload)["prompt_id"], timeout)

    def _gpu_graph(self, marker, label, hold_path=""):
        return {"1": {"class_type": "TestSceneGPUImage", "inputs": {
            "log_path": str(marker), "label": label, "hold_path": str(hold_path)}}}

    def _gpu_settings(self, provider):
        self._request("/scene_prompt/llm/settings", {"base_url": "http://127.0.0.1/v1",
            "port": provider.port, "model": "gpu-fixture", "api_key": "gpu-private-secret"})


    def test_gpu_free_waits_for_active_image_and_confirms_worker_cache_release(self):
        marker = self.base / "gpu-free-image.log"
        worker_marker = self.base / "gpu-worker.log"
        hold = self.base / "gpu-free.hold"
        hold.touch()
        result, errors = {}, []
        def free():
            try:
                result.update(self._request("/scene_prompt/gpu/free", {"client_id": "gpu-free-owner"}))
            except Exception as exc:
                errors.append(exc)
        with _DesktopCallbackClient(self.port, "gpu-free-owner"):
            try:
                queued = self._request("/prompt", {"prompt": self._gpu_graph(marker, "active", hold)})
                deadline = time.monotonic() + 10
                while not marker.exists() and time.monotonic() < deadline:
                    time.sleep(0.02)
                self.assertTrue(marker.exists())
                worker_marker.write_text("", encoding="utf-8")
                thread = Thread(target=free)
                thread.start()
                time.sleep(0.1)
                self.assertFalse(result)
                self.assertTrue(thread.is_alive(), "GPU free must wait through the active image")
            finally:
                hold.unlink(missing_ok=True)
            self._wait_for_prompt(queued["prompt_id"])
            thread.join(timeout=10)
            self.assertFalse(thread.is_alive())
            self.assertFalse(errors)
            self.assertEqual(result, {"freed": True})
            events = worker_marker.read_text(encoding="utf-8").splitlines()
            previous = events.index("task-done")
            for event in ("comfy-reset", "comfy-unload", "comfy-gc", "comfy-empty"):
                current = events.index(event, previous + 1)
                self.assertGreater(current, previous)
                previous = current
            self._queue_and_wait(self._gpu_graph(marker, "after"))
            self.assertIn("after-done", marker.read_text(encoding="utf-8"))
            self.assertEqual(self._request("/scene_prompt/gpu/free", {"client_id": "gpu-free-owner"}), {"freed": True})
            self.assertEqual(self._request_status("/scene_prompt/gpu/free", {"client_id": "missing"})[0], 403)

    def test_gpu_handoff_real_worker_order_external_reload_and_private_history(self):
        with _GpuProvider() as provider, _DesktopCallbackClient(self.port, "gpu-owner"):
            self._gpu_settings(provider)
            marker = provider.marker = self.base / "gpu-image.log"
            worker_marker = self.base / "gpu-worker.log"
            worker_marker.write_text("", encoding="utf-8")
            begin = self._request("/scene_prompt/llm/begin", {"client_id": "gpu-owner"})
            release = worker_marker.read_text(encoding="utf-8").splitlines()
            reset = release.index("comfy-reset")
            unload = release.index("comfy-unload", reset + 1)
            collect = release.index("comfy-gc", unload + 1)
            self.assertGreater(release.index("comfy-empty", collect + 1), collect)
            session_id = begin["session_id"]
            self._request("/scene_prompt/llm/generate", {"client_id": "gpu-owner", "session_id": session_id,
                "description": "fixture", "model_mode": "Illustrious"})
            self.assertTrue(provider.loaded)
            queued = self._request("/prompt", {"prompt": self._gpu_graph(marker, "blocked")})
            time.sleep(0.1)
            self.assertFalse(marker.exists(), "An OFF image must wait until the controlled LLM operation ends")
            self._request("/scene_prompt/llm/end", {"client_id": "gpu-owner", "session_id": session_id})
            self._wait_for_prompt(queued["prompt_id"])
            marker.write_text("", encoding="utf-8")
            policy_id = self._request("/scene_prompt/gpu/prepare", {"client_id": "gpu-owner", "continuous": True})["policy_id"]
            # Change saved settings after preparation; queued policy retains its
            # original connection, model and key rather than rereading globals.
            self._request("/scene_prompt/llm/settings", {"model": "changed-model"})
            for label in ("first", "second"):
                queued = self._request("/prompt", {"client_id": "gpu-owner", "prompt": self._gpu_graph(marker, label),
                    "extra_data": {"scene_gpu_policy": policy_id}})
                history = self._wait_for_prompt(queued["prompt_id"])
                self.assertNotIn(policy_id, json.dumps(history))
                self.assertNotIn("gpu-private-secret", json.dumps(history))
            self.assertEqual(provider.calls.count("/v1/unload"), 1)
            self.assertEqual(marker.read_text(encoding="utf-8").splitlines(),
                ["llm-unload", "first-start", "first-done", "second-start", "second-done"])
            # Simulate a different UI loading the LLM. No Scene Prompt request
            # announces this change; the next image must read provider state.
            provider.loaded = True
            queued = self._request("/prompt", {"client_id": "gpu-owner", "prompt": self._gpu_graph(marker, "third"),
                "extra_data": {"scene_gpu_policy": policy_id}})
            self._wait_for_prompt(queued["prompt_id"])
            self.assertEqual(provider.calls.count("/v1/unload"), 2)
            self.assertTrue(self._request("/scene_prompt/gpu/release", {"policy_id": policy_id, "client_id": "gpu-owner"})["released"])


    def test_gpu_release_failure_stops_nodes_and_native_worker_accepts_next_job(self):
        with _GpuProvider() as provider, _DesktopCallbackClient(self.port, "gpu-failure"):
            self._gpu_settings(provider)
            marker = provider.marker = self.base / "gpu-failure.log"
            for false_success in (True, False):
                provider.false_success = false_success
                provider.busy = not false_success
                provider.loaded = True
                policy_id = self._request("/scene_prompt/gpu/prepare", {"client_id": "gpu-failure"})["policy_id"]
                queued = self._request("/prompt", {"client_id": "gpu-failure", "prompt": self._gpu_graph(marker, "forbidden"),
                    "extra_data": {"scene_gpu_policy": policy_id}})
                history = self._wait_for_prompt_error(queued["prompt_id"])
                self.assertTrue(any(message[0] == "execution_error" for message in history["status"]["messages"]))
                self.assertNotIn("forbidden-start", marker.read_text(encoding="utf-8") if marker.exists() else "")
                self.assertNotIn(policy_id, json.dumps(history))
            history = self._queue_and_wait(self._gpu_graph(marker, "next"))
            self.assertEqual(history["status"]["status_str"], "success")
            self.assertIn("next-done", marker.read_text(encoding="utf-8"))


    def test_gpu_begin_waits_active_image_and_disconnect_releases_blocked_images(self):
        with _GpuProvider() as provider:
            self._gpu_settings(provider)
            marker = self.base / "gpu-active.log"
            worker_marker = self.base / "gpu-worker.log"
            worker_marker.write_text("", encoding="utf-8")
            hold = self.base / "gpu-active.hold"
            hold.touch()
            queued = self._request("/prompt", {"prompt": self._gpu_graph(marker, "active", hold)})
            deadline = time.monotonic() + 10
            while not marker.exists() and time.monotonic() < deadline:
                time.sleep(0.02)
            self.assertTrue(marker.exists())
            # Native /free is flag-only and may consume a handoff wake at the
            # end of this image. Both controls must still finish on the worker.
            self.assertEqual(self._request_status("/free", {"unload_models": True, "free_memory": True})[0], 200)
            result = {}
            def begin():
                result.update(self._request("/scene_prompt/llm/begin", {"client_id": "gpu-active"}))
            with _DesktopCallbackClient(self.port, "gpu-active"):
                thread = Thread(target=begin)
                thread.start()
                time.sleep(0.1)
                self.assertFalse(result)
                hold.unlink()
                self._wait_for_prompt(queued["prompt_id"])
                thread.join(timeout=10)
                self.assertIn("session_id", result)
                events = worker_marker.read_text(encoding="utf-8").splitlines()
                self.assertLess(events.index("task-done"), events.index("comfy-reset"))
                after = self._request("/prompt", {"prompt": self._gpu_graph(marker, "after")})
                time.sleep(0.1)
                self.assertNotIn("after-start", marker.read_text(encoding="utf-8"))
            self._wait_for_prompt(after["prompt_id"])
            self.assertIn("after-done", marker.read_text(encoding="utf-8"))

    def test_gpu_prompt_admission_queue_removal_interrupt_and_two_client_ownership(self):
        with _GpuProvider() as provider, \
                _DesktopCallbackClient(self.port, "gpu-tab-a", "scene_prompt_queue_removed") as tab_a, \
                _DesktopCallbackClient(self.port, "gpu-tab-b", "scene_prompt_queue_removed") as tab_b:
            self._gpu_settings(provider)
            marker = provider.marker = self.base / "gpu-ownership.log"
            session_id = self._request("/scene_prompt/llm/begin", {"client_id": "gpu-tab-a"})["session_id"]
            blocker = self._request("/prompt", {"prompt": self._gpu_graph(marker, "blocked")})
            deadline = time.monotonic() + 5
            while time.monotonic() < deadline:
                if self._request("/queue")["queue_running"]:
                    break
                time.sleep(0.02)
            policy_id = self._request("/scene_prompt/gpu/prepare", {"client_id": "gpu-tab-b", "continuous": True})["policy_id"]
            status, _ = self._request_status("/prompt", {"client_id": "gpu-tab-a", "prompt": self._gpu_graph(marker, "foreign"),
                "extra_data": {"scene_gpu_policy": policy_id}})
            self.assertEqual(status, 403)
            status, _ = self._request_status("/prompt", {"client_id": "gpu-tab-b", "prompt": self._gpu_graph(marker, "missing"),
                "extra_data": {"scene_gpu_policy": "missing"}})
            self.assertEqual(status, 404)
            prompt_id = str(uuid.uuid4())
            self._request("/prompt", {"client_id": "gpu-tab-b", "prompt_id": prompt_id,
                "prompt": self._gpu_graph(marker, "deleted"), "extra_data": {"scene_gpu_policy": policy_id}})
            self.assertNotIn(policy_id, json.dumps(self._request("/queue")))
            # An OFF client must not pick up another item's private policy by
            # deliberately reusing the caller-supplied native UUID.
            status, _ = self._request_status("/prompt", {"prompt_id": prompt_id, "prompt": self._gpu_graph(marker, "duplicate")})
            self.assertEqual(status, 409)
            self.assertEqual(self._request_status("/queue", {"delete": [prompt_id]})[0], 200)
            self.assertEqual([item["prompt_id"] for item in tab_b.wait_for(1)], [prompt_id])
            self.assertEqual(tab_a.notifications, [])
            self.assertFalse(self._request("/scene_prompt/gpu/release", {"client_id": "gpu-tab-b", "policy_id": policy_id})["released"])
            wiped_policy = self._request("/scene_prompt/gpu/prepare", {"client_id": "gpu-tab-b"})["policy_id"]
            wiped = self._request("/prompt", {"client_id": "gpu-tab-b", "prompt": self._gpu_graph(marker, "wiped"),
                "extra_data": {"scene_gpu_policy": wiped_policy}})
            self.assertEqual(self._request_status("/queue", {"clear": True})[0], 200)
            self.assertEqual([item["prompt_id"] for item in tab_b.wait_for(2)], [prompt_id, wiped["prompt_id"]])
            self.assertEqual(tab_a.notifications, [])
            self.assertEqual(self._request("/queue")["queue_running"][0][1], blocker["prompt_id"])
            self.assertFalse(self._request("/scene_prompt/gpu/release", {"client_id": "gpu-tab-b", "policy_id": wiped_policy})["released"])
            invalid_policy = self._request("/scene_prompt/gpu/prepare", {"client_id": "gpu-tab-b"})["policy_id"]
            status, _ = self._request_status("/prompt", {"client_id": "gpu-tab-b", "prompt": {},
                "extra_data": {"scene_gpu_policy": invalid_policy}})
            self.assertEqual(status, 400)
            self.assertFalse(self._request("/scene_prompt/gpu/release", {"client_id": "gpu-tab-b", "policy_id": invalid_policy})["released"])
            self.assertEqual(self._request_status("/interrupt", {})[0], 200)
            interrupted = self._wait_for_prompt_error(blocker["prompt_id"])
            self.assertTrue(any(message[0] == "execution_interrupted" for message in interrupted["status"]["messages"]))
            self.assertFalse(marker.exists())
            self._request("/scene_prompt/llm/end", {"client_id": "gpu-tab-a", "session_id": session_id})
            self._queue_and_wait(self._gpu_graph(marker, "next"))
            self.assertEqual(marker.read_text(encoding="utf-8").splitlines(), ["next-start", "next-done"])


    def test_queue_v7_alternating_count_modes_execute_in_final_order(self):
        """Run real Queue -> Count -> Expand contracts in this isolated CPU server."""
        for count_mode, expected in (
            ("multiply", ["alpha", "beta"] * 3),
            ("fixed", ["alpha", "beta"]),
        ):
            for index, prompt_text in enumerate(expected):
                with self.subTest(count_mode=count_mode, index=index):
                    marker = self.base / f"queue-v7-{count_mode}-{index}.json"
                    first = {**_scene_prompt_inputs(), "positive_base": "alpha"}
                    second = {**_scene_prompt_inputs(), "positive_base": "beta"}
                    graph = {
                        "1": {"class_type": "ScenePrompter", "inputs": first},
                        "2": {"class_type": "ScenePrompter", "inputs": second},
                        "3": {"class_type": "ScenePrompterQueue", "inputs": {
                            "scene_prompt1": ["1", 0], "scene_prompt2": ["2", 0],
                            "order_mode": "alternate", "alternate_block_size": 1,
                            "input_repeats_json": "{}", "downstream_count_mode": count_mode,
                        }},
                        "4": {"class_type": "ScenePromptCounter", "inputs": {"scene_prompt": ["3", 0], "count": 3}},
                        "5": {"class_type": "ScenePrompterExpand", "inputs": {
                            "scene_prompt": ["4", 0], "current_index": index, "seed_base": 1,
                            "run_id": "", "timestamp_dir": False, "prefix": "",
                        }},
                        "6": {"class_type": "EmptyImage", "inputs": {
                            "width": 16, "height": 16, "batch_size": 1, "color": 0,
                        }},
                        "7": {"class_type": "TestSceneTextImage", "inputs": {
                            "image": ["6", 0], "positive": ["5", 0], "negative": ["5", 1],
                            "log_path": str(marker),
                        }},
                        "8": {"class_type": "SceneSaveImage", "inputs": {
                            "images": ["7", 0], "path": f"queue-v7-{count_mode}-{index}",
                            "metadata_mode": "ワークフロー全体", "scene_info": ["5", 2],
                        }},
                    }
                    self._queue_and_wait(graph)
                    self.assertEqual(json.loads(marker.read_text(encoding="utf-8"))[0], prompt_text)

    def test_compact_matrix_merge_counts_and_selected_png_replay(self):
        from PIL import Image
        marker = self.base / "compact-row-results.json"
        graph = {}
        for node_id, name, count in ((1, "alpha", 2), (3, "beta", 3), (7, "gamma", 2), (9, "delta", 1)):
            graph[str(node_id)] = {"class_type": "ScenePrompter", "inputs": {**_scene_prompt_inputs(), "positive_base": name}}
            graph[str(node_id + 1)] = {"class_type": "ScenePromptCounter", "inputs": {"scene_prompt": [str(node_id), 0], "count": count}}
        for node_id, first, second in ((5, 2, 4), (11, 8, 10)):
            graph[str(node_id)] = {"class_type": "ScenePrompterQueue", "inputs": {"scene_prompt1": [str(first), 0], "scene_prompt2": [str(second), 0]}}
        for node_id, upstream, names in ((6, 5, ("x", "y")), (13, 12, ("u", "v"))):
            graph[str(node_id)] = {"class_type": "SceneMatrix", "inputs": {"scene_prompt": [str(upstream), 0], "run_handle": "",
                "matrix_json": json.dumps({"version": 1, "sets": [{"row_id": name, "name": name, "path_label": name, "positive_base": name} for name in names]})}}
        graph.update({
            "12": {"class_type": "ScenePrompterMerge", "inputs": {"scene_prompt1": ["6", 0], "scene_prompt2": ["11", 0]}},
            "14": {"class_type": "ScenePromptCounter", "inputs": {"scene_prompt": ["13", 0], "count": 2}},
            "15": {"class_type": "ScenePrompterExpand", "inputs": {"scene_prompt": ["14", 0], "current_index": 0, "run_id": "compact-rows", "seed_base": 123, "timestamp_dir": False}},
            "16": {"class_type": "EmptyImage", "inputs": {"width": 16, "height": 16, "batch_size": 1, "color": 0}},
            "17": {"class_type": "TestSceneTextImage", "inputs": {"image": ["16", 0], "positive": ["15", 0], "negative": ["15", 1], "log_path": str(marker)}},
            "18": {"class_type": "SceneSaveImage", "inputs": {"images": ["17", 0], "scene_info": ["15", 2], "path": "compact-rows", "metadata_mode": "生成経路ノードのみ"}},
        })
        expected = [f"{first}, {x}, {second}, {y}" for first, a_count in (("alpha", 2), ("beta", 3))
                    for x in ("x", "y") for second, b_count in (("gamma", 2), ("delta", 1))
                    for y in ("u", "v") for _ in range(a_count * b_count * 2)]
        self.assertEqual(len(expected), 120)
        prepared = self._request("/scene_prompt/runs/prepare", {"api_graph": {"output": graph}, "expand_node_id": "15"})
        self.assertEqual(prepared["total_batches"], len(expected))
        self._request("/scene_prompt/runs/release", {"run_handle": prepared["run_handle"]})
        handle, workflow = self._prepare_callback_run(graph, "15")
        try:
            for index in (0, 7, 49, 119):
                with self.subTest(index=index):
                    graph["15"]["inputs"]["current_index"] = index
                    self._queue_callback_graph(graph, handle, workflow, claim_run=index == 0)
                    self.assertEqual(json.loads(marker.read_text(encoding="utf-8"))[0], expected[index])
                    selected = max((self.base / "output" / "compact-rows").glob("*.png"), key=lambda path: path.stat().st_mtime_ns)
                    with Image.open(selected) as image:
                        replay, replay_workflow = json.loads(image.text["prompt"]), json.loads(image.text["workflow"])
                    replay["18"]["inputs"]["path"] = "compact-rows-replay"
                    replay_handle, replay_workflow = self._prepare_callback_run(replay, "15", replay_workflow)
                    try:
                        self._queue_callback_graph(replay, replay_handle, replay_workflow, claim_run=True)
                        self.assertEqual(json.loads(marker.read_text(encoding="utf-8"))[0], expected[index])
                    finally:
                        self._request("/scene_prompt/runs/release", {"run_handle": replay_handle})
        finally:
            self._request("/scene_prompt/runs/release", {"run_handle": handle})

    def test_count_path_policy_native_order_preflight_and_selected_png_replay(self):
        from PIL import Image
        marker = self.base / "count-policy-results.json"
        graph = {
            "1": {"class_type": "ScenePrompter", "inputs": {**_scene_prompt_inputs(), "prompt_name": "A", "positive_base": "alpha"}},
            "2": {"class_type": "ScenePrompter", "inputs": {**_scene_prompt_inputs(), "prompt_name": "B", "positive_base": "beta"}},
            "3": {"class_type": "ScenePromptCounter", "inputs": {"scene_prompt": ["1", 0], "count": 3, "enable_downstream_count": False}},
            "4": {"class_type": "ScenePromptCounter", "inputs": {"scene_prompt": ["2", 0], "count": 2}},
            "5": {"class_type": "ScenePrompterQueue", "inputs": {"scene_prompt1": ["11", 0], "scene_prompt2": ["3", 0], "scene_prompt3": ["4", 0]}},
            "6": {"class_type": "ScenePromptCounter", "inputs": {"scene_prompt": ["5", 0], "count": 10}},
            "7": {"class_type": "ScenePrompterExpand", "inputs": {"scene_prompt": ["6", 0], "current_index": 0, "seed_base": 123, "run_id": "count-policy", "timestamp_dir": False}},
            "8": {"class_type": "EmptyImage", "inputs": {"width": 16, "height": 16, "batch_size": 1, "color": 0}},
            "9": {"class_type": "TestSceneTextImage", "inputs": {"image": ["8", 0], "positive": ["7", 0], "negative": ["7", 1], "log_path": str(marker)}},
            "10": {"class_type": "SceneSaveImage", "inputs": {"images": ["9", 0], "scene_info": ["7", 2], "path": "count-policy-native", "metadata_mode": "生成経路ノードのみ"}},
            "11": {"class_type": "ScenePrompter", "inputs": {**_scene_prompt_inputs(), "prompt_name": "C", "positive_base": "gamma"}},
        }
        workflow = _workflow_for_graph(graph)
        for node in workflow["nodes"]:
            if node["type"] == "ScenePromptCounter":
                inputs = graph[str(node["id"])]["inputs"]
                node["widgets_values"] = [inputs["count"], inputs.get("enable_downstream_count", True)]
                node["widgets_values_named"] = {"count": inputs["count"], "enable_downstream_count": inputs.get("enable_downstream_count", True)}
        handle, workflow = self._prepare_callback_run(graph, "7", workflow)
        try:
            observed = []
            for index in range(33):
                graph["7"]["inputs"]["current_index"] = index
                self._queue_callback_graph(graph, handle, workflow, claim_run=index == 0)
                observed.append(json.loads(marker.read_text(encoding="utf-8"))[0])
            self.assertEqual(observed, ["gamma"] * 10 + ["alpha"] * 3 + ["beta"] * 20)
            files = sorted((self.base / "output" / "count-policy-native").glob("*.png"), key=lambda path: path.stat().st_mtime_ns)
            self.assertEqual(len(files), 33)
            for selected, expected, rank in ((files[9], "gamma", 9), (files[12], "alpha", 2), (files[-1], "beta", 19)):
                with Image.open(selected) as image:
                    replay, replay_workflow = json.loads(image.text["prompt"]), json.loads(image.text["workflow"])
                self.assertEqual(replay["7"]["inputs"]["current_index"], rank)
                if expected == "alpha":
                    self.assertIs(replay["3"]["inputs"]["enable_downstream_count"], False)
                    visual = next(node for node in replay_workflow["nodes"] if node["id"] == 3)
                    self.assertIs(visual["widgets_values_named"]["enable_downstream_count"], False)
                    self.assertNotIn("2", replay)
                else:
                    self.assertNotIn("1", replay)
                replay["10"]["inputs"]["path"] = "count-policy-replay-" + expected
                replay_handle, replay_workflow = self._prepare_callback_run(replay, "7", replay_workflow)
                try:
                    self._queue_callback_graph(replay, replay_handle, replay_workflow, claim_run=True)
                    self.assertEqual(json.loads(marker.read_text(encoding="utf-8"))[0], expected)
                finally:
                    self._request("/scene_prompt/runs/release", {"run_handle": replay_handle})
        finally:
            self._request("/scene_prompt/runs/release", {"run_handle": handle})
        graph["6"]["inputs"]["count"] = 0
        prepared = self._request("/scene_prompt/runs/prepare", {"api_graph": {"output": graph}, "expand_node_id": "7"})
        self.assertEqual(prepared["total_batches"], 3)
        self._request("/scene_prompt/runs/release", {"run_handle": prepared["run_handle"]})

    def test_count_nested_preset_expanded_png_replay_keeps_protection(self):
        from PIL import Image
        child = {
            "1": {"class_type": "ScenePresetInput", "inputs": {}},
            "2": {"class_type": "ScenePrompter", "inputs": {**_scene_prompt_inputs(), "scene_prompt": ["1", 0], "positive_base": "nested_count"}},
            "3": {"class_type": "ScenePromptCounter", "inputs": {"scene_prompt": ["2", 0], "count": 3, "enable_downstream_count": False}},
            "4": {"class_type": "ScenePresetOutput", "inputs": {"scene_prompt": ["3", 0]}},
        }
        outer = {
            "1": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "count-native-child", "scene_prompt": ["4", 0]}},
            "2": {"class_type": "ScenePromptCounter", "inputs": {"scene_prompt": ["1", 0], "count": 2}},
            "3": {"class_type": "ScenePresetOutput", "inputs": {"scene_prompt": ["2", 0]}},
            "4": {"class_type": "ScenePresetInput", "inputs": {}},
        }
        for name, nodes, output_id in (("count-native-child", child, "4"), ("count-native-outer", outer, "3")):
            self._request("/scene_presets/save", {"preset_id": name, "name": name, "output_node_id": output_id,
                "api_graph": {"output": nodes}, "workflow": _workflow_for_graph(nodes)})
        marker = self.base / "count-nested-results.json"
        graph = {
            "1": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "count-native-outer"}},
            "2": {"class_type": "ScenePromptCounter", "inputs": {"scene_prompt": ["1", 0], "count": 10}},
            "3": {"class_type": "ScenePrompterExpand", "inputs": {"scene_prompt": ["2", 0], "current_index": 2, "seed_base": 5, "timestamp_dir": False, "run_id": "count-nested"}},
            "4": {"class_type": "EmptyImage", "inputs": {"width": 16, "height": 16, "batch_size": 1, "color": 0}},
            "5": {"class_type": "TestSceneTextImage", "inputs": {"image": ["4", 0], "positive": ["3", 0], "negative": ["3", 1], "log_path": str(marker)}},
            "6": {"class_type": "SceneSaveImage", "inputs": {"images": ["5", 0], "scene_info": ["3", 2], "path": "count-nested-native", "metadata_mode": "生成経路ノードのみ", "expand_preset_contents": True}},
        }
        prepared = self._request("/scene_prompt/runs/prepare", {"api_graph": {"output": graph}, "expand_node_id": "3", "workflow": _workflow_for_graph(graph)})
        self.assertEqual(prepared["total_batches"], 3)
        handle = prepared["run_handle"]; _apply_run_handle(graph, handle)
        try:
            self._queue_callback_graph(graph, handle, _workflow_for_graph(graph), claim_run=True)
            self.assertEqual(json.loads(marker.read_text(encoding="utf-8"))[0], "nested_count")
            files = list((self.base / "output" / "count-nested-native").glob("*.png")); self.assertEqual(len(files), 1)
            with Image.open(files[0]) as image:
                replay, visual = json.loads(image.text["prompt"]), json.loads(image.text["workflow"])
            self.assertNotIn("ScenePresetReference", {node["class_type"] for node in replay.values()})
            self.assertTrue(any(node["class_type"] == "ScenePromptCounter" and node["inputs"].get("enable_downstream_count") is False for node in replay.values()))
            replay["6"]["inputs"]["path"] = "count-nested-replay"
            replay_handle, visual = self._prepare_callback_run(replay, "3", visual)
            try:
                self._queue_callback_graph(replay, replay_handle, visual, claim_run=True)
                self.assertEqual(json.loads(marker.read_text(encoding="utf-8"))[0], "nested_count")
            finally:
                self._request("/scene_prompt/runs/release", {"run_handle": replay_handle})
        finally:
            self._request("/scene_prompt/runs/release", {"run_handle": handle})

    def test_model_route_executes_only_the_selected_lazy_loader(self):
        marker = self.base / "selected-model-loaders.txt"
        graph = {
            "1": {"class_type": "TestSceneModelBundle", "inputs": {"label": "selected", "log_path": str(marker)}},
            "2": {"class_type": "TestSceneModelBundle", "inputs": {"label": "unselected", "log_path": str(marker)}},
            "3": {"class_type": "SceneApplyModel", "inputs": {
                "model": ["1", 0], "clip": ["1", 1], "vae": ["1", 2],
            }},
            "4": {"class_type": "SceneApplyModel", "inputs": {
                "model": ["2", 0], "clip": ["2", 1], "vae": ["2", 2],
            }},
            "5": {"class_type": "ScenePrompterQueue", "inputs": {
                "scene_prompt1": ["3", 0], "scene_prompt2": ["4", 0],
            }},
            "6": {"class_type": "ScenePrompterExpand", "inputs": {
                "scene_prompt": ["5", 0], "current_index": 0, "seed_base": 1,
                "run_id": "", "timestamp_dir": False, "prefix": "",
            }},
            "7": {"class_type": "TestSceneModelSink", "inputs": {
                "model": ["6", 5], "clip": ["6", 6], "vae": ["6", 7],
            }},
        }
        self._queue_and_wait(graph)
        self.assertEqual(marker.read_text(encoding="utf-8").splitlines(), ["selected"])

    def test_selected_png_keeps_overwritten_model_and_switch_without_loading_inactive_models(self):
        from PIL import Image

        folder = "selected-authored-model"
        marker = self.base / f"{folder}.log"
        replay_marker = self.base / f"{folder}-replay.log"
        graph = {}
        for loader_id, label in (("1", "earlier"), ("2", "effective"), ("3", "inactive")):
            graph[loader_id] = {"class_type": "TestSceneModelBundle", "inputs": {"label": label, "log_path": str(marker)}}
        for node_id, loader_id, upstream in (("4", "1", None), ("5", "2", ["4", 0]), ("6", "3", None)):
            graph[node_id] = {"class_type": "SceneApplyModel", "inputs": {
                "model": [loader_id, 0], "clip": [loader_id, 1], "vae": [loader_id, 2],
                **({"scene_prompt": upstream} if upstream else {}),
            }}
        graph.update({
            "7": {"class_type": "ComfySwitchNode", "inputs": {"switch": True, "on_true": ["5", 0], "on_false": ["6", 0]}},
            "8": {"class_type": "ScenePrompterExpand", "inputs": {"scene_prompt": ["7", 0], "seed_base": 42,
                "timestamp_dir": False, "current_index": 0, "run_id": ""}},
            "9": {"class_type": "EmptyImage", "inputs": {"width": 16, "height": 16, "batch_size": 1, "color": 0}},
            "10": {"class_type": "TestSceneModelImage", "inputs": {"image": ["9", 0], "model": ["8", 5], "clip": ["8", 6], "vae": ["8", 7]}},
            "11": {"class_type": "SceneSaveImage", "inputs": {"images": ["10", 0], "scene_info": ["8", 2], "path": folder,
                "metadata_mode": "生成経路ノードのみ", "expand_preset_contents": True}},
        })
        workflow = _workflow_for_graph(graph, version=1)
        titles = {4: "Early model", 5: "Effective model", 7: "Selected model switch"}
        for item in workflow["nodes"]:
            if item["id"] in titles:
                item["title"] = titles[item["id"]]
        handle, workflow = self._prepare_callback_run(graph, "8", workflow)
        try:
            self._queue_callback_graph(graph, handle, workflow, claim_run=True)
        finally:
            self._request("/scene_prompt/runs/release", {"run_handle": handle})
        self.assertEqual(marker.read_text(encoding="utf-8").splitlines(), ["effective"])
        output = next((self.base / "output" / folder).glob("*.png"))
        with Image.open(output) as image:
            replay, visual = json.loads(image.text["prompt"]), json.loads(image.text["workflow"])
        for node_id in ("4", "5"):
            self.assertEqual(replay[node_id]["class_type"], "SceneApplyModel")
            self.assertEqual(replay[node_id]["inputs"], graph[node_id]["inputs"])
        self.assertEqual(replay["7"]["inputs"], {"switch": True, "on_true": ["5", 0]})
        self.assertTrue({"3", "6"}.isdisjoint(replay))
        self.assertEqual({item["id"]: item["title"] for item in visual["nodes"] if item["id"] in titles}, titles)
        self.assertTrue(any(edge["origin_id"] == 4 and edge["target_id"] == 5 for edge in visual["links"]))
        for loader_id in ("1", "2"):
            replay[loader_id]["inputs"]["log_path"] = str(replay_marker)
        replay["11"]["inputs"]["path"] = folder + "-replay"
        replay_handle, visual = self._prepare_callback_run(replay, "8", visual)
        try:
            self._queue_callback_graph(replay, replay_handle, visual, claim_run=True)
        finally:
            self._request("/scene_prompt/runs/release", {"run_handle": replay_handle})
        self.assertEqual(replay_marker.read_text(encoding="utf-8").splitlines(), ["effective"])

    def test_http_mapped_nested_switch_snapshot_selected_callbacks_and_expanded_png_replay(self):
        from PIL import Image

        with _CallbackReceiver() as receiver:
            leaf = {
                "1": {"class_type": "ScenePresetInput", "inputs": {"switch_names_json": '["子1", "同名", "同名"]', "switch_ids_json": '["","","choice"]'}},
                "2": {"class_type": "ScenePrompter", "inputs": {**_scene_prompt_inputs(), "scene_prompt": ["1", 0], "positive_base": "switch_false", "randomize": False}},
                "3": {"class_type": "ScenePrompter", "inputs": {**_scene_prompt_inputs(), "scene_prompt": ["1", 0], "positive_base": "switch_true", "randomize": False}},
                "4": {"class_type": "ScenePromptCallbackRequest", "inputs": {"method": "POST", "url": receiver.url,
                    "text": json.dumps({"side": "false"}), "body_type": "json", "headers_json": "{}"}},
                "5": {"class_type": "ScenePromptCallbackRequest", "inputs": {"method": "POST", "url": receiver.url,
                    "text": json.dumps({"side": "true"}), "body_type": "json", "headers_json": "{}"}},
                "6": {"class_type": "ScenePromptCallback", "inputs": {"scene_prompt": ["2", 0], "callback": ["4", 0], "frequency": "毎回", "timeout_seconds": 10, "failure_mode": "停止"}},
                "7": {"class_type": "ScenePromptCallback", "inputs": {"scene_prompt": ["3", 0], "callback": ["5", 0], "frequency": "毎回", "timeout_seconds": 10, "failure_mode": "停止"}},
                "8": {"class_type": "ScenePromptCounter", "inputs": {"scene_prompt": ["6", 0], "count": 2}},
                "9": {"class_type": "ScenePromptCounter", "inputs": {"scene_prompt": ["7", 0], "count": 3}},
                "10": {"class_type": "ComfySwitchNode", "inputs": {"switch": ["1", 3], "on_false": ["8", 0], "on_true": ["9", 0]}},
                "11": {"class_type": "ScenePresetOutput", "inputs": {"scene_prompt": ["10", 0]}},
            }
            middle = {
                "1": {"class_type": "ScenePresetInput", "inputs": {"switch_names_json": '["中1", "中2"]'}},
                "2": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "http-switch-leaf", "switches": ["1", 11],
                    "switch_settings_json": json.dumps([None] * 10)}},
                "3": {"class_type": "ScenePresetOutput", "inputs": {"scene_prompt": ["2", 0]}},
            }
            outer = {
                "1": {"class_type": "ScenePresetInput", "inputs": {"switch_names_json": '["親1", "親2"]', "switch_ids_json": '["choice"]'}},
                "2": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "http-switch-middle", "switches": ["1", 11],
                    "switch_settings_json": json.dumps([None] * 10)}},
                "3": {"class_type": "ScenePresetOutput", "inputs": {"scene_prompt": ["2", 0]}},
            }
            for preset_id, definition, output_id in (("http-switch-leaf", leaf, "11"), ("http-switch-middle", middle, "3"), ("http-switch-outer", outer, "3")):
                self._request("/scene_presets/save", {"preset_id": preset_id, "name": preset_id, "output_node_id": output_id,
                    "api_graph": {"output": definition}, "workflow": _switch_workflow_for_graph(definition)})
            marker = self.base / "switch-mapped-results.json"
            graph = {
                "1": {"class_type": "ScenePresetInput", "inputs": {"switch_names_json": '["外部1", "外部2"]',
                    "switch_values": {"values": [True, False, False, False, False, False, False, False, False, False], "by_id":{"choice":True}}}},
                "2": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "http-switch-outer", "switches": ["1", 11], "switch_settings_json": json.dumps([False] * 10)}},
                "3": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "http-switch-outer", "switches": ["1", 11], "switch_settings_json": json.dumps([None] * 10)}},
                "4": {"class_type": "ScenePrompterQueue", "inputs": {"scene_prompt1": ["2", 0], "scene_prompt2": ["3", 0]}},
                "5": {"class_type": "ScenePromptCounter", "inputs": {"scene_prompt": ["4", 0], "count": 1}},
                "6": {"class_type": "ScenePrompterExpand", "inputs": {"scene_prompt": ["5", 0], "current_index": 0, "seed_base": 19, "run_id": "http-switch", "timestamp_dir": False}},
                "7": {"class_type": "EmptyImage", "inputs": {"width": 16, "height": 16, "batch_size": 1, "color": 0}},
                "8": {"class_type": "TestSceneTextImage", "inputs": {"image": ["7", 0], "positive": ["6", 0], "negative": ["6", 1], "log_path": str(marker)}},
                "9": {"class_type": "SceneSaveImage", "inputs": {"images": ["8", 0], "scene_info": ["6", 2], "path": "mapped-switch-native", "metadata_mode": "生成経路ノードのみ", "expand_preset_contents": True}},
                "10": {"class_type": "SceneSaveImage", "inputs": {"images": ["8", 0], "scene_info": ["6", 2], "path": "mapped-switch-full", "metadata_mode": "ワークフロー全体", "expand_preset_contents": True}},
            }
            workflow = _switch_workflow_for_graph(graph)
            self.assertTrue(any(link[2] == 11 for link in workflow["links"]), "fixture contains real nonzero bundle output links")
            prepared = self._request("/scene_prompt/runs/prepare", {"api_graph": {"output": graph}, "workflow": workflow, "expand_node_id": "6"})
            self.assertEqual(prepared["total_batches"], 5)
            self.assertEqual(receiver.requests, [], "preflight cannot send either branch's callbacks")
            handle = prepared["run_handle"]; _apply_run_handle(graph, handle)
            try:
                observed = []
                for index in range(5):
                    graph["6"]["inputs"]["current_index"] = index
                    self._queue_callback_graph(graph, handle, workflow, claim_run=index == 0)
                    observed.append(json.loads(marker.read_text(encoding="utf-8"))[0])
                    if index == 0:
                        graph["1"]["inputs"]["switch_values"] = {"values": [False] * 10,"by_id":{"choice":False}}
                        graph["2"]["inputs"]["switch_settings_json"] = json.dumps([True] * 10)
                        graph["3"]["inputs"]["switch_settings_json"] = json.dumps([False] * 10)
                self.assertEqual(observed, ["switch_false"] * 2 + ["switch_true"] * 3,
                    "an active run keeps its occurrence vectors despite later live input/settings changes")
                callbacks = receiver.wait_for(5)
                self.assertEqual([json.loads(item["body"])["side"] for item in callbacks], ["false"] * 2 + ["true"] * 3)
            finally:
                self._request("/scene_prompt/runs/release", {"run_handle": handle})

            # The same native worker/cache must honor new mappings even with identical totals.
            graph["6"]["inputs"]["current_index"] = 0
            changed = self._request("/scene_prompt/runs/prepare", {"api_graph": {"output": graph}, "workflow": _switch_workflow_for_graph(graph), "expand_node_id": "6"})
            self.assertEqual(changed["total_batches"], 5)
            changed_handle = changed["run_handle"]; _apply_run_handle(graph, changed_handle)
            try:
                self._queue_callback_graph(graph, changed_handle, _switch_workflow_for_graph(graph), claim_run=True)
                self.assertEqual(json.loads(marker.read_text(encoding="utf-8"))[0], "switch_true")
            finally:
                self._request("/scene_prompt/runs/release", {"run_handle": changed_handle})

            for mode, path in (("selected", "mapped-switch-native"), ("full", "mapped-switch-full")):
                files = sorted((self.base / "output" / path).glob("*.png"), key=lambda path: path.stat().st_mtime_ns)
                self.assertEqual(len(files), 6)
                for selected, expected in ((files[1], "switch_false"), (files[4], "switch_true")):
                    with self.subTest(mode=mode, side=expected), Image.open(selected) as image:
                        replay, visual = json.loads(image.text["prompt"]), json.loads(image.text["workflow"])
                    classes = {node["class_type"] for node in replay.values()}
                    self.assertNotIn("ScenePresetReference", classes)
                    if mode == "full":
                        self.assertIn("ComfySwitchNode", classes)
                        prompts = {node["inputs"].get("positive_base") for node in replay.values() if node["class_type"] == "ScenePrompter"}
                        self.assertTrue({"switch_false", "switch_true"}.issubset(prompts), "full PNG keeps both connected branches")
                        controls = [node["inputs"]["switch"] for node in replay.values() if node["class_type"] == "ComfySwitchNode"]
                        self.assertTrue(any(isinstance(control, list) and control[1] == 3 for control in controls), "Boolean output slot survives expansion")
                        boundary_nodes = [node for node in visual["nodes"] if node["type"] == "ScenePresetInput"]
                        self.assertTrue(boundary_nodes)
                        for node in boundary_nodes:
                            self.assertEqual(node["outputs"][11]["name"], "switches")
                            self.assertEqual(node["outputs"][11]["type"], "SCENE_SWITCHES")
                            if str(node["id"]) == "1":
                                continue  # The live parent becomes unused after both References are inlined.
                            binding = replay[str(node["id"])]["inputs"]["switch_values"]
                            self.assertEqual(node["properties"]["scene_switch_values"], binding,
                                "inlined bundle edges become child occurrence bindings with the same frozen values")
                            self.assertEqual(len(binding["values"]), 10)
                            self.assertTrue(all(isinstance(value, bool) for value in binding["values"]))
                            self.assertIn("choice",binding["by_id"],"unknown IDs survive ID-less intermediate Presets")
                        leaf_inputs = [node["inputs"] for node in replay.values() if node["class_type"] == "ScenePresetInput"
                            and node["inputs"].get("switch_names_json") == '["子1", "同名", "同名"]']
                        self.assertEqual(len(leaf_inputs), 2)
                        self.assertEqual(sorted(inputs["switch_values"]["values"][2] for inputs in leaf_inputs), [False, True])
                    for save_id in ("9", "10"):
                        if save_id in replay:
                            replay[save_id]["inputs"]["path"] = f"mapped-switch-replay-{mode}-{expected}-{save_id}"
                    replay_handle, visual = self._prepare_callback_run(replay, "6", visual)
                    try:
                        self._queue_callback_graph(replay, replay_handle, visual, claim_run=True)
                        self.assertEqual(json.loads(marker.read_text(encoding="utf-8"))[0], expected,
                            "expanded PNG preserves the selected Scene and remains valid to the real executor")
                        if mode == "selected":
                            switches = [node["inputs"] for node in replay.values() if node["class_type"] == "ComfySwitchNode"]
                            self.assertTrue(switches, "selected-only PNG keeps the switches it passed through")
                            self.assertTrue(all(len({"on_true", "on_false"}.intersection(inputs)) == 1 for inputs in switches))
                    finally:
                        self._request("/scene_prompt/runs/release", {"run_handle": replay_handle})

    def test_literal_switch_scene_input_preparation_matches_native_execution(self):
        for selected, on_true, on_false in ((True, "TRUE_TAG", "FALSE_TAG"),
                                            (False, "TRUE_TAG", "FALSE_TAG"),
                                            (True, "", "UNUSED"), (False, "UNUSED", "")):
            with self.subTest(selected=selected, on_true=on_true, on_false=on_false):
                graph = {
                    "1": {"class_type": "ScenePrompter", "inputs": {
                        **_scene_prompt_inputs(), "positive_base": ["2", 0]}},
                    "2": {"class_type": "ComfySwitchNode", "inputs": {
                        "switch": selected, "on_true": on_true, "on_false": on_false}},
                    "3": {"class_type": "ScenePrompterExpand", "inputs": {
                        "scene_prompt": ["1", 0], "seed_base": 123, "current_index": 0, "run_id": "", "timestamp_dir": False}},
                    "4": {"class_type": "PreviewAny", "inputs": {"source": ["3", 0]}},
                }
                expected = [on_true if selected else on_false]
                ordinary = self._queue_and_wait(graph)
                self.assertEqual(ordinary["outputs"]["4"]["text"], expected)
                handle, workflow = self._prepare_callback_run(graph, "3")
                try:
                    prepared = self._queue_callback_graph(graph, handle, workflow, claim_run=True)
                    self.assertEqual(prepared["outputs"]["4"]["text"], expected)
                finally:
                    self._request("/scene_prompt/runs/release", {"run_handle": handle})

    def test_generic_switch_selected_png_skips_inactive_text_and_replays(self):
        import itertools
        from PIL import Image
        for mode, literal_data in itertools.product(('ワークフロー全体', '生成経路ノードのみ'), (False, True)):
            for selected in (True, False):
                with self.subTest(mode=mode, selected=selected, literal_data=literal_data):
                    folder = f'generic-switch-{mode}-{selected}-{literal_data}'
                    graph = _save_graph(mode)
                    graph.pop('7')
                    graph['4']['inputs'].update(seed_base=123, current_index=1)
                    graph['1']['inputs'].update(positive_base='A', negative_base=folder)
                    graph['2'] = {'class_type': 'ScenePrompterQueue', 'inputs': {'scene_prompt1': ['1', 0], 'scene_prompt2': ['8', 0]}}
                    marker = self.base / f'{folder}.json'
                    graph['14'] = graph['5']
                    graph['5'] = {'class_type': 'TestSceneTextImage', 'inputs': {'image': ['14', 0], 'positive': ['4', 0], 'negative': ['4', 1], 'log_path': str(marker)}}
                    graph['3']['inputs'].update(width=16, height=16)
                    graph.update({
                        '8': {'class_type': 'ScenePrompter', 'inputs': {**_scene_prompt_inputs(), 'positive_base': 'B', 'negative_base': folder}},
                        '9': {'class_type': 'ScenePromptToText', 'inputs': {'scene_prompt': ['2', 0], 'scope': '全てのノード', 'seed_base': 123}},
                        '10': {'class_type': 'PrimitiveString', 'inputs': {'value': folder}},
                        '11': {'class_type': 'ComfySwitchNode', 'inputs': {'switch': ['12', 0], 'on_true': ['10', 0], 'on_false': ['9', 1]}},
                        '12': {'class_type': 'PrimitiveBoolean', 'inputs': {'value': selected}},
                        '13': {'class_type': 'ComfySwitchNode', 'inputs': {'switch': False, 'on_true': ['11', 0], 'on_false': ['11', 0]}},
                    })
                    if literal_data:
                        graph['11']['inputs']['on_true'] = folder
                    graph['6']['inputs']['path'] = ['13', 0]
                    handle, workflow = self._prepare_callback_run(graph, '4')
                    try:
                        self._queue_callback_graph(graph, handle, workflow, claim_run=True)
                        self.assertEqual(json.loads(marker.read_text(encoding='utf-8'))[0], 'B')
                    finally:
                        self._request('/scene_prompt/runs/release', {'run_handle': handle})
                    files = list((self.base / 'output' / folder).glob('*.png'))
                    self.assertEqual(len(files), 1)
                    with Image.open(files[0]) as image:
                        replay, visual = json.loads(image.text['prompt']), json.loads(image.text['workflow'])
                    if mode == '生成経路ノードのみ':
                        self.assertEqual(replay['6']['inputs']['path'], ['13', 0])
                        branch = 'on_true' if selected else 'on_false'
                        self.assertEqual(replay['11']['inputs'], {'switch': ['12', 0], branch: graph['11']['inputs'][branch]})
                        self.assertEqual(replay['13']['inputs'], {'switch': False, 'on_false': ['11', 0]})
                        self.assertEqual('9' in replay, not selected)
                    else:
                        self.assertIn('9', replay)
                        self.assertIn('11', replay)
                    # Requeue the actual embedded graph with its own saved workflow.
                    replay_handle, visual = self._prepare_callback_run(replay, '4', visual)
                    try:
                        self._queue_callback_graph(replay, replay_handle, visual, claim_run=True)
                        self.assertEqual(json.loads(marker.read_text(encoding='utf-8'))[0], 'B')
                    finally:
                        self._request('/scene_prompt/runs/release', {'run_handle': replay_handle})
                    self.assertEqual(len(list((self.base / 'output' / folder).glob('*.png'))), 2)

    def test_conflicting_random_consumers_replay_with_unused_model_arm(self):
        from PIL import Image
        for join in ('ScenePromptRandomRouteOutput', 'ScenePrompterQueue'):
            with self.subTest(join=join):
                marker = self.base / f'conflicting-{join}.json'
                loader_marker = self.base / f'unused-model-{join}.log'
                weights = [3333, 3333, 3334] + [0] * 7
                graph = {
                    '1': {'class_type': 'ScenePromptRandomRoute', 'inputs': {'weights_json': json.dumps(weights)}},
                    '5': {'class_type': join, 'inputs': {'scene_prompt1': ['2', 0], 'scene_prompt2': ['3', 0], 'scene_prompt3': ['12', 0]}},
                    '6': {'class_type': 'ScenePrompterExpand', 'inputs': {'scene_prompt': ['5', 0], 'seed_base': 1, 'current_index': 0, 'timestamp_dir': False, 'run_id': ''}},
                    '7': {'class_type': 'ScenePromptToText', 'inputs': {'scene_prompt': ['5', 0], 'scope': '全てのノード', 'seed_base': 2, 'current_index': 0}},
                    '8': {'class_type': 'EmptyImage', 'inputs': {'width': 16, 'height': 16, 'batch_size': 1, 'color': 0}},
                    '9': {'class_type': 'TestSceneTextImage', 'inputs': {'image': ['8', 0], 'positive': ['6', 0], 'negative': ['7', 0], 'log_path': str(marker)}},
                    '10': {'class_type': 'SceneSaveImage', 'inputs': {'images': ['9', 0], 'scene_info': ['6', 2], 'path': f'conflict-{join}', 'metadata_mode': '生成経路ノードのみ'}},
                    '11': {'class_type': 'TestSceneModelBundle', 'inputs': {'label': 'unused-model', 'log_path': str(loader_marker)}},
                    '12': {'class_type': 'SceneApplyModel', 'inputs': {'scene_prompt': ['4', 0], 'model': ['11', 0], 'clip': ['11', 1], 'vae': ['11', 2]}},
                }
                for arm, node_id in enumerate(('2', '3', '4')):
                    graph[node_id] = {'class_type': 'ScenePrompter', 'inputs': {**_scene_prompt_inputs(), 'positive_base': chr(65 + arm), 'scene_prompt': ['1', arm]}}
                handle, workflow = self._prepare_callback_run(graph, '6')
                try:
                    self._queue_callback_graph(graph, handle, workflow, claim_run=True)
                    self.assertEqual(json.loads(marker.read_text(encoding='utf-8')), ['A', 'B'])
                finally:
                    self._request('/scene_prompt/runs/release', {'run_handle': handle})
                file = next((self.base / 'output' / f'conflict-{join}').glob('*.png'))
                with Image.open(file) as image:
                    replay, visual = json.loads(image.text['prompt']), json.loads(image.text['workflow'])
                self.assertTrue({'2', '3', '4', '11', '12'}.issubset(replay))
                self.assertEqual(json.loads(replay['1']['inputs']['weights_json']), weights)
                replay_handle, visual = self._prepare_callback_run(replay, '6', visual)
                try:
                    self._queue_callback_graph(replay, replay_handle, visual, claim_run=True)
                    self.assertEqual(json.loads(marker.read_text(encoding='utf-8')), ['A', 'B'])
                finally:
                    self._request('/scene_prompt/runs/release', {'run_handle': replay_handle})
                self.assertFalse(loader_marker.exists(), 'retaining an unused arm must not load its model')

    def test_selected_png_uses_executed_linked_index_seed_and_auto_seed(self):
        from PIL import Image
        for kind, metadata in (('ScenePromptToText', False), ('ScenePrompterExpand', False), ('ScenePrompterExpand', True)):
            for literal in (False, True):
                with self.subTest(kind=kind, metadata=metadata, literal=literal):
                    folder = f'linked-replay-{kind}-{metadata}-{literal}'
                    marker = self.base / f'{folder}.json'
                    graph = {
                        '1': {'class_type': 'ScenePrompter', 'inputs': {**_scene_prompt_inputs(), 'positive_base': 'A'}},
                        '11': {'class_type': 'ScenePrompter', 'inputs': {**_scene_prompt_inputs(), 'positive_base': 'B, {red|blue|green}'}},
                        '12': {'class_type': 'ScenePrompterQueue', 'inputs': {'scene_prompt1': ['1', 0], 'scene_prompt2': ['11', 0]}},
                        '2': {'class_type': kind, 'inputs': {'scene_prompt': ['12', 0], 'seed_base': ['3', 0], 'current_index': ['13', 0], 'seed_base_literal': ['14', 0]}},
                        '3': {'class_type': 'PrimitiveInt', 'inputs': {'value': 0}},
                        '13': {'class_type': 'PrimitiveInt', 'inputs': {'value': 1}},
                        '14': {'class_type': 'PrimitiveBoolean', 'inputs': {'value': literal}},
                        '4': {'class_type': 'EmptyImage', 'inputs': {'width': 16, 'height': 16, 'batch_size': 1, 'color': ['3', 0]}},
                        '5': {'class_type': 'TestSceneTextImage', 'inputs': {'image': ['4', 0], 'positive': ['2', 0], 'negative': ['2', 1], 'log_path': str(marker)}},
                        '6': {'class_type': 'SceneSaveImage', 'inputs': {'images': ['5', 0], 'path': folder, 'metadata_mode': '生成経路ノードのみ'}},
                    }
                    graph['2']['inputs'].update({'scope': '全てのノード'} if kind == 'ScenePromptToText' else {'run_id': '', 'timestamp_dir': False})
                    if metadata:
                        graph['6']['inputs']['scene_info'] = ['2', 2]
                    expand_id = '2' if kind == 'ScenePrompterExpand' else None
                    handle, workflow = self._prepare_callback_run(graph, expand_id)
                    try:
                        self._queue_callback_graph(graph, handle, workflow, claim_run=True)
                        expected = json.loads(marker.read_text(encoding='utf-8'))
                        self.assertTrue(expected[0].startswith('B, '))
                    finally:
                        self._request('/scene_prompt/runs/release', {'run_handle': handle})
                    file = next((self.base / 'output' / folder).rglob('*.png'))
                    with Image.open(file) as image:
                        replay, visual = json.loads(image.text['prompt']), json.loads(image.text['workflow'])
                    self.assertNotIn('1', replay)
                    self.assertEqual(replay['2']['inputs']['current_index'], 0)
                    self.assertEqual(type(replay['2']['inputs']['seed_base']), int)
                    self.assertEqual(replay['4']['inputs']['color'], ['3', 0])
                    self.assertEqual(replay['3']['inputs']['value'], 0)
                    if kind == 'ScenePromptToText':
                        text_visual = next(node for node in visual['nodes'] if str(node['id']) == '2')
                        controls = [slot for slot in text_visual['inputs'] if slot['name'] in {'current_index', 'seed_base', 'seed_base_literal'}]
                        self.assertEqual(len(controls), 3)
                        self.assertTrue(all(slot['link'] is None for slot in controls))
                        image_visual = next(node for node in visual['nodes'] if str(node['id']) == '4')
                        self.assertIsNotNone(next(slot['link'] for slot in image_visual['inputs'] if slot['name'] == 'color'))
                    replay_handle, visual = self._prepare_callback_run(replay, expand_id, visual)
                    try:
                        self._queue_callback_graph(replay, replay_handle, visual, claim_run=True)
                        self.assertEqual(json.loads(marker.read_text(encoding='utf-8')), expected)
                    finally:
                        self._request('/scene_prompt/runs/release', {'run_handle': replay_handle})

    def test_mapped_consumers_preserve_pixels_and_required_scene_list_inputs(self):
        from PIL import Image
        for mapped_plan in (False, True):
            for kind, metadata in (('ScenePromptToText', False), ('ScenePrompterExpand', False), ('ScenePrompterExpand', True)):
                with self.subTest(mapped_plan=mapped_plan, kind=kind, metadata=metadata):
                    folder = f'mapped-{mapped_plan}-{kind}-{metadata}'
                    graph = {
                        '1': {'class_type': 'ScenePrompter', 'inputs': {**_scene_prompt_inputs(), 'positive_base': 'A'}},
                        '2': {'class_type': 'ScenePrompter', 'inputs': {**_scene_prompt_inputs(), 'positive_base': 'B'}},
                        '3': {'class_type': 'ScenePrompterQueue', 'inputs': {'scene_prompt1': ['1', 0], 'scene_prompt2': ['2', 0]}},
                        '4': {'class_type': kind, 'inputs': {'scene_prompt': ['3', 0], 'current_index': ['5', 0], 'seed_base': ['9', 0]}},
                        '5': {'class_type': 'TestSceneIntList', 'inputs': {'values': '[0,1]'}},
                        '6': {'class_type': 'EmptyImage', 'inputs': {'width': 16, 'height': 16, 'batch_size': 1, 'color': ['10', 0]}},
                        '7': {'class_type': 'TestSceneTextPixels', 'inputs': {'image': ['6', 0], 'positive': ['4', 0], 'negative': ['14', 0]}},
                        '8': {'class_type': 'SceneSaveImage', 'inputs': {'images': ['7', 0], 'path': folder, 'metadata_mode': '生成経路ノードのみ'}},
                        '9': {'class_type': 'TestSceneIntList', 'inputs': {'values': '[100,200]'}},
                        '10': {'class_type': 'TestSceneIntList', 'inputs': {'values': '[0,1,2]'}},
                        '14': {'class_type': 'ScenePromptToText', 'inputs': {'scene_prompt': ['3', 0], 'scope': '全てのノード', 'current_index': 1, 'seed_base': 700}},
                    }
                    graph['4']['inputs'].update({'scope': '全てのノード'} if kind == 'ScenePromptToText' else {'run_id': '', 'timestamp_dir': False})
                    if metadata:
                        graph['8']['inputs']['scene_info'] = ['4', 2]
                    if mapped_plan:
                        graph['3'] = {'class_type': 'TestScenePlanList', 'inputs': {'a': ['1', 0], 'b': ['2', 0]}}
                        graph['4']['inputs'].update(current_index=0, seed_base=100)
                        graph['6']['inputs']['color'] = 0
                        graph['7']['inputs']['negative'] = ''
                        del graph['14']
                    # Unknown providers use native execution, not Scene's static count planner.
                    expand_id = '4' if kind == 'ScenePrompterExpand' and not mapped_plan else None
                    handle, workflow = self._prepare_callback_run(graph, expand_id)
                    try:
                        self._queue_callback_graph(graph, handle, workflow, claim_run=True)
                    finally:
                        self._request('/scene_prompt/runs/release', {'run_handle': handle})
                    files = sorted((self.base / 'output' / folder).rglob('*.png'))
                    self.assertEqual(len(files), 2 if mapped_plan else 3)
                    originals = []
                    for file in files:
                        with Image.open(file) as image:
                            originals.append(image.getpixel((0, 0)))
                    self.assertEqual([pixel[0] for pixel in originals], [25, 229] if mapped_plan else [25, 229, 229])
                    for index, file in enumerate(files):
                        with Image.open(file) as image:
                            replay, visual = json.loads(image.text['prompt']), json.loads(image.text['workflow'])
                        replay_folder = f'{folder}-replay-{index}'
                        replay['8']['inputs']['path'] = replay_folder
                        if mapped_plan:
                            # An opaque provider retains its native list and both required inputs.
                            self.assertEqual(replay['3']['inputs'], {'a': ['1', 0], 'b': ['2', 0]})
                        else:
                            self.assertEqual(replay['4']['inputs']['seed_base'] + replay['4']['inputs']['current_index'], 100 if index == 0 else 201)
                            self.assertEqual(replay['14']['inputs']['seed_base'] + replay['14']['inputs']['current_index'], 701)
                        replay_handle, visual = self._prepare_callback_run(replay, expand_id, visual)
                        try:
                            self._queue_callback_graph(replay, replay_handle, visual, claim_run=True)
                        finally:
                            self._request('/scene_prompt/runs/release', {'run_handle': replay_handle})
                        pixels = []
                        for png in sorted((self.base / 'output' / replay_folder).rglob('*.png')):
                            with Image.open(png) as image:
                                pixels.append(image.getpixel((0, 0)))
                        self.assertEqual(pixels, originals if mapped_plan else [originals[index]] * 3)

    def test_model_specific_loras_execute_only_matching_loaders(self):
        for mode, include_illustrious, expected in (("Anima", True, ["lora:anima.safetensors"]),
                ("Illustrious", True, ["lora:illustrious.safetensors"]), ("Illustrious", False, [])):
            with self.subTest(mode=mode, include_illustrious=include_illustrious):
                marker = self.base / f"lora-{mode}-{include_illustrious}.log"
                graph = {
                    "1": {"class_type": "TestSceneModelBundle", "inputs": {"label": "model", "log_path": str(marker)}},
                    "2": {"class_type": "SceneApplyModel", "inputs": {"model": ["1", 0], "clip": ["1", 1], "vae": ["1", 2]}},
                    "3": {"class_type": "SceneApplyLora", "inputs": {"scene_prompt": ["2", 0], "lora_name": "anima.safetensors", "strength_model": 0.8, "strength_clip": 0.7, "model_mode": "Anima"}},
                    "4": {"class_type": "SceneApplyLora", "inputs": {"scene_prompt": ["3", 0], "lora_name": "illustrious.safetensors", "strength_model": 0.6, "strength_clip": 0.5, "model_mode": "Illustrious"}},
                    "5": {"class_type": "ScenePrompterExpand", "inputs": {"scene_prompt": ["4" if include_illustrious else "3", 0], "current_index": 0, "seed_base": 7, "run_id": "", "timestamp_dir": False, "model_mode": mode}},
                    "6": {"class_type": "TestSceneModelSink", "inputs": {"model": ["5", 5], "clip": ["5", 6], "vae": ["5", 7]}},
                }
                self._queue_and_wait(graph)
                self.assertEqual(marker.read_text(encoding="utf-8").splitlines(), ["model", *expected])

    def test_model_route_before_scene_prompt_reaches_expand(self):
        marker = self.base / "model-before-prompt.txt"
        graph = {
            "1": {"class_type": "TestSceneModelBundle", "inputs": {"label": "before-prompt", "log_path": str(marker)}},
            "2": {"class_type": "SceneApplyModel", "inputs": {
                "model": ["1", 0], "clip": ["1", 1], "vae": ["1", 2],
            }},
            "3": {"class_type": "ScenePrompter", "inputs": {
                **_scene_prompt_inputs(), "scene_prompt": ["2", 0],
            }},
            "4": {"class_type": "ScenePrompterExpand", "inputs": {
                "scene_prompt": ["3", 0], "current_index": 0, "seed_base": 1,
                "run_id": "", "timestamp_dir": False, "prefix": "",
            }},
            "5": {"class_type": "TestSceneModelSink", "inputs": {
                "model": ["4", 5], "clip": ["4", 6], "vae": ["4", 7],
            }},
        }
        self._queue_and_wait(graph)
        self.assertEqual(marker.read_text(encoding="utf-8").splitlines(), ["before-prompt"])

    def test_nested_preset_missing_model_error_names_third_route_before_loading_models(self):
        child_id, outer_id = 'error-route-child', 'error-route-outer'
        child = {
            '353': {'class_type': 'ScenePresetInput', 'inputs': {}},
            '354': {'class_type': 'ScenePrompter', 'inputs': {**_scene_prompt_inputs(), 'scene_prompt': ['353', 0]}},
            '355': {'class_type': 'ScenePrompter', 'inputs': {**_scene_prompt_inputs(), 'scene_prompt': ['353', 0]}},
            '359': {'class_type': 'SceneMatrix', '_meta': {'title': '表情差分'}, 'inputs': {'matrix_json': json.dumps({
                'version': 1, 'sets': [{'row_id': 'expression', 'name': '表情', 'path_label': '表情'}]})}},
            '358': {'class_type': 'ScenePrompterQueue', 'inputs': {
                'scene_prompt1': ['354', 0], 'scene_prompt2': ['355', 0], 'scene_prompt3': ['359', 0]}},
            '360': {'class_type': 'ScenePresetOutput', 'inputs': {'scene_prompt': ['358', 0]}},
        }
        outer = {
            '353': {'class_type': 'ScenePresetInput', 'inputs': {}},
            '379': {'class_type': 'ScenePresetReference', 'inputs': {'preset_id': child_id, 'scene_prompt': ['353', 0]}},
            '360': {'class_type': 'ScenePresetOutput', 'inputs': {'scene_prompt': ['379', 0]}},
        }
        for preset_id, name, nodes in [(child_id, 'FANZA_999アへ_差分', child), (outer_id, '外側のセット', outer)]:
            self._request('/scene_presets/save', {'preset_id': preset_id, 'name': name, 'output_node_id': '360',
                'api_graph': {'output': nodes}, 'workflow': {'nodes': []}})
        marker = self.base / 'named-model-error-loader.log'
        graph = {
            '1': {'class_type': 'TestSceneModelBundle', 'inputs': {'label': 'good-model', 'log_path': str(marker)}},
            '2': {'class_type': 'SceneApplyModel', 'inputs': {'model': ['1', 0], 'clip': ['1', 1], 'vae': ['1', 2]}},
            '383': {'class_type': 'ScenePresetReference', 'inputs': {'preset_id': outer_id, 'scene_prompt': ['2', 0]}},
            '400': {'class_type': 'ScenePrompterExpand', 'inputs': {'scene_prompt': ['383', 0], 'seed_base': 7, 'current_index': 0,
                'run_id': '', 'timestamp_dir': False}},
            '401': {'class_type': 'TestSceneModelSink', 'inputs': {'model': ['400', 5], 'clip': ['400', 6], 'vae': ['400', 7]}},
        }
        handle, workflow = self._prepare_callback_run(graph, '400')
        try:
            for index in (0, 1):
                graph['400']['inputs']['current_index'] = index
                self._queue_callback_graph(graph, handle, workflow)
            self.assertTrue(marker.is_file())
            before = marker.read_bytes()
            graph['1']['inputs']['label'] = 'forbidden-third-loader'
            graph['400']['inputs']['current_index'] = 2
            queued = self._request('/prompt', {'prompt': graph, 'extra_data': {'extra_pnginfo': {'workflow': workflow}}})
            history = self._wait_for_prompt_error(queued['prompt_id'])
            message = next(detail['exception_message'] for kind, detail in history['status']['messages'] if kind == 'execution_error')
            for text in ('Preset「外側のセット」', 'Preset「FANZA_999アへ_差分」', '未接続のノード「表情差分」', '3/3件目', 'Preset Input', 'scene_prompt'):
                self.assertIn(text, message)
            self.assertNotIn('#359', message)
            self.assertEqual(marker.read_bytes(), before, 'the failing route stops before the model provider runs')
        finally:
            self._request('/scene_prompt/runs/release', {'run_handle': handle})

    def test_model_route_after_scene_prompt_reaches_expand(self):
        marker = self.base / "model-after-prompt.txt"
        graph = {
            "1": {"class_type": "ScenePrompter", "inputs": _scene_prompt_inputs()},
            "2": {"class_type": "TestSceneModelBundle", "inputs": {"label": "after-prompt", "log_path": str(marker)}},
            "3": {"class_type": "SceneApplyModel", "inputs": {
                "scene_prompt": ["1", 0], "model": ["2", 0], "clip": ["2", 1], "vae": ["2", 2],
            }},
            "4": {"class_type": "ScenePrompterExpand", "inputs": {
                "scene_prompt": ["3", 0], "current_index": 0, "seed_base": 1,
                "run_id": "", "timestamp_dir": False, "prefix": "",
            }},
            "5": {"class_type": "TestSceneModelSink", "inputs": {
                "model": ["4", 5], "clip": ["4", 6], "vae": ["4", 7],
            }},
        }
        self._queue_and_wait(graph)
        self.assertEqual(marker.read_text(encoding="utf-8").splitlines(), ["after-prompt"])

    def _prepare_callback_run(self, graph, expand_node_id="10", workflow=None, client_id=None):
        workflow = workflow or _workflow_for_graph(graph)
        payload = {
            "api_graph": {"output": graph},
            "expand_node_id": expand_node_id,
            "workflow": workflow,
        }
        if client_id is not None:
            payload["client_id"] = client_id
        prepared = self._request("/scene_prompt/runs/prepare", payload)
        _apply_run_handle(graph, prepared["run_handle"])
        return prepared["run_handle"], workflow

    def _queue_callback_graph(self, graph, handle, workflow, *, claim_run=False, client_id=None):
        payload = {
            "prompt": graph,
            "extra_data": {"extra_pnginfo": {"workflow": workflow}},
        }
        if client_id is not None:
            payload["client_id"] = client_id
        queued = self._request("/prompt", payload)
        if claim_run:
            claimed = self._request("/scene_prompt/runs/claim", {
                "run_handle": handle,
                "prompt_id": queued["prompt_id"],
            })
            self.assertTrue(claimed["claimed"])
        return self._wait_for_prompt(queued["prompt_id"])

    def _queue_lifecycle_graph(self, graph, handle, workflow, *, claim_run=False, client_id=None):
        payload = {
            "prompt": graph,
            "extra_data": {"extra_pnginfo": {"workflow": workflow}},
        }
        if client_id is not None:
            payload["client_id"] = client_id
        queued = self._request("/prompt", payload)
        if claim_run:
            claimed = self._request("/scene_prompt/runs/claim", {
                "run_handle": handle,
                "prompt_id": queued["prompt_id"],
            })
            self.assertTrue(claimed["claimed"])
        return queued["prompt_id"], self._wait_for_prompt(queued["prompt_id"])

    def _desktop_ack(self, notification, *, success=True, error=None):
        payload = {"request_id": notification["request_id"], "success": success}
        if error is not None:
            payload["error"] = error
        return self._request("/scene_prompt/callbacks/desktop/ack", payload)

    def _queue_desktop_graph(self, graph, handle, workflow, client_id, *, claim_run=False):
        queued = self._request("/prompt", {
            "prompt": graph,
            "client_id": client_id,
            "extra_data": {"extra_pnginfo": {"workflow": workflow}},
        })
        if claim_run:
            self.assertTrue(self._request("/scene_prompt/runs/claim", {
                "run_handle": handle,
                "prompt_id": queued["prompt_id"],
            })["claimed"])
        return queued["prompt_id"]

    def test_http_desktop_callbacks_target_one_client_and_wait_for_ack(self):
        client_id = "desktop-callback-target"
        graph = _desktop_callback_graph()
        with _DesktopCallbackClient(self.port, client_id) as target, _DesktopCallbackClient(
            self.port, "desktop-callback-observer"
        ) as observer:
            handle, workflow = self._prepare_callback_run(graph, client_id=client_id)
            try:
                first_prompt_id = self._queue_desktop_graph(
                    graph, handle, workflow, client_id, claim_run=True
                )
                expected = (("first", "101"), ("each", "101"), ("pathA", "101"), ("pathB", "101"))
                for index, (marker, seed) in enumerate(expected, start=1):
                    notifications = target.wait_for(index)
                    self.assertEqual(len(notifications), index)
                    notification = notifications[-1]
                    self.assertEqual(notification["title"], f"Desktop {marker}")
                    self.assertEqual(notification["text"], f"{marker} {seed}")
                    self.assertEqual(notification["timeout_seconds"], 10)
                    self.assertTrue(notification["request_id"])
                    self.assertEqual(observer.wait_for(1, timeout=0.1), [])
                    if index == 1:
                        self.assertEqual(target.wait_for(2, timeout=0.2), [notification])
                        self.assertEqual(list((self.base / "output" / "desktop-callback").glob("*.png")), [])
                    self.assertTrue(self._desktop_ack(notification)["acknowledged"])
                first_entry = self._wait_for_prompt(first_prompt_id)
                self.assertIn("13", first_entry["outputs"])
                first_files = sorted((self.base / "output" / "desktop-callback").glob("*.png"))
                self.assertEqual(len(first_files), 1)

                cached = copy.deepcopy({node_id: graph[node_id] for node_id in ("2", "3", "10", "11", "12", "13")})
                del cached["10"]["inputs"]["scene_prompt"]
                cached["10"]["inputs"]["current_index"] = 1
                second_prompt_id = self._queue_desktop_graph(cached, handle, workflow, client_id)
                expected = (("each", "102"), ("pathA", "102"), ("pathB", "102"))
                for index, (marker, seed) in enumerate(expected, start=5):
                    notification = target.wait_for(index)[-1]
                    self.assertEqual(notification["title"], f"Desktop {marker}")
                    self.assertEqual(notification["text"], f"{marker} {seed}")
                    self.assertTrue(self._desktop_ack(notification)["acknowledged"])
                self._wait_for_prompt(second_prompt_id)
                all_files = sorted((self.base / "output" / "desktop-callback").glob("*.png"))
                self.assertEqual(len(all_files), 2)

                finalized = {}
                finalize_error = []

                def finalize():
                    try:
                        finalized.update(self._request("/scene_prompt/runs/finalize", {
                            "run_handle": handle,
                            "expand_node_id": "10",
                            "prompt_id": second_prompt_id,
                        }))
                    except Exception as exc:
                        finalize_error.append(exc)

                final_thread = Thread(target=finalize)
                final_thread.start()
                last = target.wait_for(8)[-1]
                self.assertEqual(last["title"], "Desktop last")
                self.assertEqual(last["text"], "last 102")
                self.assertGreaterEqual(last["received_at"], max(file_path.stat().st_mtime for file_path in all_files))
                self.assertTrue(self._desktop_ack(last)["acknowledged"])
                final_thread.join(timeout=15)
                self.assertFalse(final_thread.is_alive())
                if finalize_error:
                    raise finalize_error[0]
                self.assertEqual(finalized["state"], "finalized")
                self.assertEqual(observer.wait_for(1, timeout=0.1), [])
            finally:
                self.assertTrue(self._request("/scene_prompt/runs/release", {"run_handle": handle})["released"])

    def test_http_desktop_callback_ack_failure_policies_and_timeout(self):
        def queue_first(client, graph, client_id):
            handle, workflow = self._prepare_callback_run(graph, client_id=client_id)
            prompt_id = self._queue_desktop_graph(graph, handle, workflow, client_id, claim_run=True)
            return handle, prompt_id

        with _DesktopCallbackClient(self.port, "desktop-callback-continue") as client:
            graph = _desktop_callback_graph("desktop-callback-continue", count=1, failure_mode="続行")
            handle, prompt_id = queue_first(client, graph, client.client_id)
            try:
                first = client.wait_for(1)[-1]
                self.assertTrue(self._desktop_ack(first, success=False, error="permission_denied")["acknowledged"])
                for index in range(2, 5):
                    self.assertTrue(self._desktop_ack(client.wait_for(index)[-1])["acknowledged"])
                self._wait_for_prompt(prompt_id)
                self.assertEqual(len(list((self.base / "output" / "desktop-callback-continue").glob("*.png"))), 1)
            finally:
                self.assertTrue(self._request("/scene_prompt/runs/release", {"run_handle": handle})["released"])

        with _DesktopCallbackClient(self.port, "desktop-callback-stop") as client:
            graph = _desktop_callback_graph("desktop-callback-stop", count=1, failure_mode="停止")
            handle, prompt_id = queue_first(client, graph, client.client_id)
            try:
                first = client.wait_for(1)[-1]
                self.assertTrue(self._desktop_ack(first, success=False, error="permission_denied")["acknowledged"])
                self._wait_for_prompt_error(prompt_id)
                self.assertEqual(len(client.wait_for(2, timeout=0.2)), 1)
                self.assertEqual(list((self.base / "output" / "desktop-callback-stop").glob("*.png")), [])
            finally:
                self.assertTrue(self._request("/scene_prompt/runs/release", {"run_handle": handle})["released"])

        with _DesktopCallbackClient(self.port, "desktop-callback-timeout") as client:
            graph = _desktop_callback_graph(
                "desktop-callback-timeout", count=1, failure_mode="続行", timeout_seconds=1
            )
            handle, prompt_id = queue_first(client, graph, client.client_id)
            try:
                timed_out = client.wait_for(1)[-1]
                self.assertEqual(timed_out["timeout_seconds"], 10)
                self.assertEqual(client.wait_for(2, timeout=15)[-1]["title"], "Desktop each")
                status, _late_ack = self._request_status("/scene_prompt/callbacks/desktop/ack", {
                    "request_id": timed_out["request_id"], "success": True,
                })
                self.assertEqual(status, 404)
                for index in range(2, 5):
                    self.assertTrue(self._desktop_ack(client.wait_for(index)[-1])["acknowledged"])
                self._wait_for_prompt(prompt_id)
            finally:
                self.assertTrue(self._request("/scene_prompt/runs/release", {"run_handle": handle})["released"])

    def test_http_old_expand_timeout_values_validate_and_send_with_fixed_ten_seconds(self):
        schema = self._request("/object_info/ScenePrompterExpand")["ScenePrompterExpand"]["input"]
        self.assertNotIn("callback_timeout_seconds", schema["optional"])
        for legacy_timeout in (0, 13):
            with self.subTest(legacy_timeout=legacy_timeout), _DesktopCallbackClient(
                self.port, f"old-expand-timeout-{legacy_timeout}"
            ) as client:
                graph = _desktop_callback_graph(f"old-expand-timeout-{legacy_timeout}", count=1, timeout_seconds=legacy_timeout)
                graph["5"]["inputs"]["timeout_seconds"] = 3
                graph["7"]["inputs"]["timeout_seconds"] = 3
                handle, workflow = self._prepare_callback_run(graph, client_id=client.client_id)
                try:
                    prompt_id = self._queue_desktop_graph(graph, handle, workflow, client.client_id, claim_run=True)
                    for index, (marker, timeout) in enumerate((("first", 10), ("each", 10), ("pathA", 3), ("pathB", 3)), start=1):
                        notification = client.wait_for(index)[-1]
                        self.assertEqual(notification["title"], f"Desktop {marker}")
                        self.assertEqual(notification["timeout_seconds"], timeout)
                        self.assertTrue(self._desktop_ack(notification)["acknowledged"])
                    self._wait_for_prompt(prompt_id)
                    finalized = {}

                    def finalize():
                        finalized.update(self._request("/scene_prompt/runs/finalize", {
                            "run_handle": handle, "expand_node_id": "10", "prompt_id": prompt_id,
                        }))

                    final_thread = Thread(target=finalize)
                    final_thread.start()
                    last = client.wait_for(5)[-1]
                    self.assertEqual(last["title"], "Desktop last")
                    self.assertEqual(last["timeout_seconds"], 10)
                    self.assertTrue(self._desktop_ack(last)["acknowledged"])
                    final_thread.join(timeout=15)
                    self.assertFalse(final_thread.is_alive())
                    self.assertEqual(finalized["state"], "finalized")
                finally:
                    self.assertTrue(self._request("/scene_prompt/runs/release", {"run_handle": handle})["released"])

    def test_http_expand_callback_lifecycle_finalizes_after_last_saved_image(self):
        with _CallbackReceiver() as receiver:
            graph = _expand_lifecycle_graph(receiver.url)
            handle, workflow = self._prepare_callback_run(graph)
            try:
                first_prompt_id, _first = self._queue_lifecycle_graph(graph, handle, workflow, claim_run=True)
                received = receiver.wait_for(4)
                self.assertEqual(len(received), 4)
                first_files = sorted((self.base / "output" / "expand-lifecycle").glob("*.png"))
                self.assertEqual(len(first_files), 1)
                self.assertLessEqual(
                    max(request["received_at"] for request in received),
                    first_files[0].stat().st_mtime + 0.02,
                )

                cached = copy.deepcopy({node_id: graph[node_id] for node_id in ("2", "3", "10", "11", "12", "13")})
                del cached["10"]["inputs"]["scene_prompt"]
                cached["10"]["inputs"]["current_index"] = 1
                second_prompt_id, _second = self._queue_lifecycle_graph(cached, handle, workflow)
                received = receiver.wait_for(7)
                self.assertEqual(len(received), 7)
                all_files = sorted((self.base / "output" / "expand-lifecycle").glob("*.png"))
                self.assertEqual(len(all_files), 2)
                new_files = [file_path for file_path in all_files if file_path not in first_files]
                self.assertEqual(len(new_files), 1)
                self.assertLessEqual(
                    max(request["received_at"] for request in received[4:]),
                    new_files[0].stat().st_mtime + 0.02,
                )

                pending_status, pending = self._request_status("/scene_prompt/runs/finalize", {
                    "run_handle": handle,
                    "expand_node_id": "10",
                    "prompt_id": f"{second_prompt_id}-not-finished",
                })
                self.assertEqual(pending_status, 202)
                self.assertEqual(pending["state"], "pending")
                self.assertEqual(len(receiver.wait_for(7, timeout=0.1)), 7)

                wrong_status, wrong = self._request_status("/scene_prompt/runs/finalize", {
                    "run_handle": handle,
                    "expand_node_id": "10",
                    "prompt_id": first_prompt_id,
                })
                self.assertEqual(wrong_status, 409)
                self.assertEqual(wrong["state"], "wrong_prompt")
                self.assertEqual(len(receiver.wait_for(7, timeout=0.1)), 7)

                finalized = self._request("/scene_prompt/runs/finalize", {
                    "run_handle": handle,
                    "expand_node_id": "10",
                    "prompt_id": second_prompt_id,
                })
                self.assertEqual(finalized["state"], "finalized")
                received = receiver.wait_for(8)
                self.assertEqual(len(received), 8)
                self.assertGreaterEqual(received[-1]["received_at"], max(file_path.stat().st_mtime for file_path in all_files))

                duplicate_status, duplicate = self._request_status("/scene_prompt/runs/finalize", {
                    "run_handle": handle,
                    "expand_node_id": "10",
                    "prompt_id": second_prompt_id,
                })
                self.assertEqual(duplicate_status, 200)
                self.assertEqual(duplicate["state"], "finalized")
                self.assertEqual(len(receiver.wait_for(8, timeout=0.1)), 8)

                a_received = list(received)
                second_expand = _renumber_graph(
                    _expand_lifecycle_graph(receiver.url, "expand-lifecycle-second", count=1),
                    100,
                )
                second_expand["110"]["inputs"]["run_id"] = "expand-lifecycle-second"
                _apply_run_handle(second_expand, handle)
                second_prompt_id, _second_expand = self._queue_lifecycle_graph(
                    second_expand, handle, _workflow_for_graph(second_expand)
                )
                second_received = receiver.wait_for(12)
                self.assertEqual(len(second_received), 12)
                self.assertEqual(
                    [json.loads(request["body"].decode("utf-8"))["marker"] for request in second_received[-4:]],
                    ["first", "each", "pathA", "pathB"],
                )
                self.assertEqual(self._request("/scene_prompt/runs/finalize", {
                    "run_handle": handle,
                    "expand_node_id": "110",
                    "prompt_id": second_prompt_id,
                })["state"], "finalized")
                second_received = receiver.wait_for(13)
                self.assertEqual(len(second_received), 13)
                self.assertEqual(json.loads(second_received[-1]["body"].decode("utf-8"))["marker"], "last")
            finally:
                self.assertTrue(self._request("/scene_prompt/runs/release", {"run_handle": handle})["released"])

            payloads = [json.loads(request["body"].decode("utf-8")) for request in a_received]
            self.assertEqual(
                [payload["marker"] for payload in payloads],
                ["first", "each", "pathA", "pathB", "each", "pathA", "pathB", "last"],
            )
            for payload in payloads:
                self.assertEqual(payload["current_positive"], payload["all_positive"])
                self.assertEqual(payload["current_negative"], payload["all_negative"])
                self.assertEqual(payload["current_positive"], "lifecycle")
                self.assertEqual(payload["current_negative"], "lifecycle-negative")
                self.assertEqual(payload["exec_total_count"], "2")
            self.assertEqual(payloads[0]["exec_current_count"], "1")
            self.assertEqual(payloads[0]["exec_seed"], "101")
            self.assertEqual(payloads[-1]["exec_current_count"], "2")
            self.assertEqual(payloads[-1]["exec_seed"], "102")
            for payload in payloads:
                if payload["marker"] in {"first", "each", "last"}:
                    self.assertEqual(payload["current_node_names"], payload["all_node_names"])
                    self.assertEqual(
                        payload["all_node_names"],
                        "Lifecycle source_Lifecycle count_Lifecycle latent",
                    )

            reset_graph = _expand_lifecycle_graph(receiver.url, "expand-lifecycle-reset", count=1)
            reset_handle, reset_workflow = self._prepare_callback_run(reset_graph)
            try:
                reset_prompt_id, _reset = self._queue_lifecycle_graph(
                    reset_graph, reset_handle, reset_workflow, claim_run=True
                )
                self.assertEqual(len(receiver.wait_for(17)), 17)
                self.assertEqual(self._request("/scene_prompt/runs/finalize", {
                    "run_handle": reset_handle,
                    "expand_node_id": "10",
                    "prompt_id": reset_prompt_id,
                })["state"], "finalized")
                reset_received = receiver.wait_for(18)
                self.assertEqual(len(reset_received), 18)
            finally:
                self.assertTrue(self._request("/scene_prompt/runs/release", {"run_handle": reset_handle})["released"])
            self.assertEqual(
                [json.loads(request["body"].decode("utf-8"))["marker"] for request in reset_received[-5:]],
                ["first", "each", "pathA", "pathB", "last"],
            )

            blocked = self.base / "output" / "expand-lifecycle-failed"
            blocked.parent.mkdir(parents=True, exist_ok=True)
            blocked.write_text("not a directory", encoding="utf-8")
            failed_graph = _expand_lifecycle_graph(receiver.url, "expand-lifecycle-failed", count=1)
            failed_handle, failed_workflow = self._prepare_callback_run(failed_graph)
            try:
                queued = self._request("/prompt", {
                    "prompt": failed_graph,
                    "extra_data": {"extra_pnginfo": {"workflow": failed_workflow}},
                })
                self.assertTrue(self._request("/scene_prompt/runs/claim", {
                    "run_handle": failed_handle,
                    "prompt_id": queued["prompt_id"],
                })["claimed"])
                self._wait_for_prompt_error(queued["prompt_id"])
                self.assertEqual(len(receiver.wait_for(22)), 22)
                status_code, failed_finalize = self._request_status("/scene_prompt/runs/finalize", {
                    "run_handle": failed_handle,
                    "expand_node_id": "10",
                    "prompt_id": queued["prompt_id"],
                })
                self.assertEqual(status_code, 409)
                self.assertEqual(failed_finalize["state"], "not_success")
                self.assertEqual(len(receiver.wait_for(22, timeout=0.1)), 22)
            finally:
                self._request("/scene_prompt/runs/release", {"run_handle": failed_handle})

    def test_http_anima_mode_keeps_conversion_options_independent(self):
        cases = (
            ("anima-independent", {"model_mode": "Anima"}, "false", "false", "before_tag, (before_weight:1.4)"),
            ("legacy-anima-off", {"model_mode": "Anima", "replace_underscores": False, "convert_anima_weights": False}, "false", "false", "before_tag, (before_weight:1.4)"),
        )
        with _CallbackReceiver() as receiver:
            for path, expand_inputs, expected_underscores, expected_weights, expected_current in cases:
                received_count = len(receiver.requests)
                graph = _callback_graph(receiver.url, path, batch_size=1, count=1)
                graph["1"]["inputs"]["positive_base"] = "before_tag, (before_weight:1.4)"
                graph["6"]["inputs"]["positive_base"] = "after_tag, (after_weight:1.2)"
                graph["10"]["inputs"].update(expand_inputs)
                handle, workflow = self._prepare_callback_run(graph)
                try:
                    self._queue_callback_graph(graph, handle, workflow, claim_run=True)
                    payloads = [json.loads(request["body"]) for request in receiver.wait_for(received_count + 2)][received_count:]
                    self.assertEqual(len(payloads), 2)
                    for payload in payloads:
                        self.assertEqual(payload["exec_model"], "Anima")
                        self.assertEqual(payload["current_positive"], expected_current)
                        self.assertEqual(payload["exec_replace_underscores"], expected_underscores)
                        self.assertEqual(payload["exec_anima_weights"], expected_weights)
                finally:
                    self.assertTrue(self._request("/scene_prompt/runs/release", {"run_handle": handle})["released"])

    def test_http_callbacks_dispatch_final_values_once_per_run_and_reuse_cached_plan(self):
        with _CallbackReceiver() as receiver:
            graph = _callback_graph(receiver.url, "callback-runtime")
            handle, workflow = self._prepare_callback_run(graph)
            self.assertEqual(receiver.requests, [], "Preparing or previewing a run must not dispatch callbacks.")
            try:
                first = self._queue_callback_graph(graph, handle, workflow, claim_run=True)
                self.assertIn("12", first["outputs"])
                received = receiver.wait_for(2)
                self.assertEqual(len(received), 2)
                first_files = sorted((self.base / "output" / "callback-runtime").glob("*.png"))
                self.assertEqual(len(first_files), 2)
                self.assertLessEqual(
                    max(request["received_at"] for request in received),
                    min(file_path.stat().st_mtime for file_path in first_files) + 0.02,
                )

                cached = copy.deepcopy({node_id: graph[node_id] for node_id in ("10", "11", "12")})
                del cached["10"]["inputs"]["scene_prompt"]
                cached["10"]["inputs"]["current_index"] = 1
                cached["10"]["inputs"]["seed_base"] = 41
                self._queue_callback_graph(cached, handle, workflow)
                received = receiver.wait_for(3)
                self.assertEqual(len(received), 3)
                second_files = sorted((self.base / "output" / "callback-runtime").glob("*.png"))
                self.assertEqual(len(second_files), 4)
                new_files = [file_path for file_path in second_files if file_path not in first_files]
                self.assertEqual(len(new_files), 2)
                self.assertLessEqual(
                    received[-1]["received_at"],
                    min(file_path.stat().st_mtime for file_path in new_files) + 0.02,
                )
            finally:
                self.assertTrue(self._request("/scene_prompt/runs/release", {"run_handle": handle})["released"])

            original_received = list(received)
            from PIL import Image
            with Image.open(new_files[0]) as image:
                replay_prompt = json.loads(image.text["prompt"])
                replay_png_workflow = json.loads(image.text["workflow"])
            self.assertEqual(replay_prompt["10"]["inputs"]["current_index"], 1)
            self.assertEqual(replay_prompt["10"]["inputs"]["seed_base"], 41)
            replay_prompt["12"]["inputs"]["path"] = "callback-runtime-replay"

            replay_handle, replay_workflow = self._prepare_callback_run(
                replay_prompt, "10", replay_png_workflow
            )
            try:
                self._queue_callback_graph(replay_prompt, replay_handle, replay_workflow, claim_run=True)
                replay_received = receiver.wait_for(5)
                self.assertEqual(len(replay_received), 5)
            finally:
                self.assertTrue(self._request("/scene_prompt/runs/release", {"run_handle": replay_handle})["released"])

            reset_graph = _callback_graph(receiver.url, "callback-reset", batch_size=1, count=1)
            reset_handle, reset_workflow = self._prepare_callback_run(reset_graph)
            try:
                self._queue_callback_graph(reset_graph, reset_handle, reset_workflow, claim_run=True)
                reset_received = receiver.wait_for(7)
                self.assertEqual(len(reset_received), 7)
            finally:
                self.assertTrue(self._request("/scene_prompt/runs/release", {"run_handle": reset_handle})["released"])

        payloads = [json.loads(request["body"].decode("utf-8")) for request in original_received]
        replay_payloads = [json.loads(request["body"].decode("utf-8")) for request in replay_received[-2:]]
        reset_payloads = [json.loads(request["body"].decode("utf-8")) for request in reset_received[-2:]]
        self.assertEqual({payload["marker"] for payload in reset_payloads}, {"every", "first"})
        self.assertEqual([payload["marker"] for payload in payloads], ["every", "first", "every"])
        self.assertEqual([payload["marker"] for payload in replay_payloads], ["every", "first"])
        every = [payload for payload in payloads if payload["marker"] == "every"]
        first_only = [payload for payload in payloads if payload["marker"] == "first"]
        self.assertEqual(len(every), 2)
        self.assertEqual(len(first_only), 1)
        self.assertEqual([payload["exec_current_count"] for payload in every], ["1", "2"])
        self.assertEqual([payload["exec_seed"] for payload in every], ["41", "42"])
        original_second = payloads[-1]
        for payload in replay_payloads:
            self.assertEqual(payload["current_positive"], original_second["current_positive"])
            self.assertEqual(payload["all_positive"], original_second["all_positive"])
            self.assertEqual(payload["current_negative"], original_second["current_negative"])
            self.assertEqual(payload["all_negative"], original_second["all_negative"])
            self.assertEqual(payload["exec_seed"], original_second["exec_seed"])
            self.assertEqual(payload["exec_current_count"], "2")
            self.assertEqual(payload["exec_total_count"], "2")
        for payload in payloads:
            self.assertEqual(payload["current_positive"], "before")
            self.assertEqual(payload["current_negative"], "before-negative")
            self.assertEqual(payload["all_positive"], "before, after")
            self.assertEqual(payload["all_negative"], "before-negative, after-negative")
            self.assertEqual(payload["exec_total_count"], "2")
            self.assertEqual(payload["exec_model"], "Illustrious")
            self.assertEqual(payload["exec_replace_underscores"], "false")
            self.assertEqual(payload["exec_anima_weights"], "false")
            self.assertEqual(payload["current_node_names"], "Callback source")
            self.assertEqual(
                payload["all_node_names"],
                "Callback source_Later source_Selected queue_Selected count_Selected latent",
            )

        self.assertEqual(received[0]["headers"]["X-Callback-Test"], "1")
        files = sorted((self.base / "output" / "callback-runtime").glob("*.png"))
        self.assertEqual(len(files), 4, "Two batches with batch_size=2 must save four images.")
        for file_path in files:
            with Image.open(file_path) as image:
                saved_prompt = json.loads(image.text["prompt"])
            self.assertIn("2", saved_prompt)
            self.assertIn("3", saved_prompt)
            self.assertIn("4", saved_prompt)
            self.assertIn("5", saved_prompt)
            self.assertIn("15", saved_prompt)
            self.assertNotIn("13", saved_prompt)
            self.assertNotIn("14", saved_prompt)
            self.assertNotIn("16", saved_prompt)
            self.assertNotIn("17", saved_prompt)
            self.assertNotIn("18", saved_prompt)
            self.assertNotIn("19", saved_prompt)

    def test_http_preset_callbacks_expand_into_execution_metadata_and_replay(self):
        client_id = "desktop-callback-preset"
        with _CallbackReceiver() as receiver, _DesktopCallbackClient(self.port, client_id) as desktop:
            preset_graph = {
                "output": {
                    "1": {"class_type": "ScenePresetInput", "inputs": {}},
                    "2": {
                        "class_type": "ScenePrompter",
                        "inputs": {
                            **_scene_prompt_inputs(),
                            "scene_prompt": ["1", 0],
                            "positive_base": "preset-positive",
                            "source_node_name": "Preset source",
                        },
                    },
                    "3": {
                        "class_type": "ScenePromptCallbackRequest",
                        "inputs": {
                            "method": "POST",
                            "url": receiver.url,
                            "text": _callback_payload_template("preset"),
                            "body_type": "json",
                            "headers_json": "{}",
                        },
                    },
                    "4": {
                        "class_type": "ScenePromptCallback",
                        "inputs": {
                            "scene_prompt": ["2", 0],
                            "callback": ["3", 0],
                            "frequency": "初回",
                            "timeout_seconds": 10,
                            "failure_mode": "停止",
                        },
                    },
                    "5": {
                        "class_type": "ScenePromptCallbackDesktop",
                        "inputs": {"title": "Desktop preset", "text": "preset {exec_seed}"},
                    },
                    "6": {
                        "class_type": "ScenePromptCallback",
                        "inputs": {
                            "scene_prompt": ["4", 0],
                            "callback": ["5", 0],
                            "frequency": "初回",
                            "timeout_seconds": 10,
                            "failure_mode": "停止",
                        },
                    },
                    "7": {
                        "class_type": "ScenePresetOutput",
                        "inputs": {
                            "preset_id": "callback-preset",
                            "preset_name": "Callback preset",
                            "scene_prompt": ["6", 0],
                        },
                    },
                },
            }
            self._request("/scene_presets/save", {
                "preset_id": "callback-preset",
                "name": "Callback preset",
                "output_node_id": "7",
                "api_graph": preset_graph,
                "workflow": _workflow_for_graph(preset_graph["output"]),
            })
            wrapper_graph = {
                "output": {
                    "1": {"class_type": "ScenePresetInput", "inputs": {}},
                    "2": {
                        "class_type": "ScenePresetReference",
                        "inputs": {"preset_id": "callback-preset", "scene_prompt": ["1", 0], "source_node_name": "Nested reference"},
                    },
                    "3": {
                        "class_type": "ScenePresetOutput",
                        "inputs": {
                            "preset_id": "callback-wrapper",
                            "preset_name": "Callback wrapper",
                            "scene_prompt": ["2", 0],
                        },
                    },
                },
            }
            self._request("/scene_presets/save", {
                "preset_id": "callback-wrapper",
                "name": "Callback wrapper",
                "output_node_id": "3",
                "api_graph": wrapper_graph,
                "workflow": _workflow_for_graph(wrapper_graph["output"]),
            })
            graph = {
                "1": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "callback-preset", "source_node_name": "First reference"}},
                "2": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "callback-wrapper", "source_node_name": "Wrapper reference"}},
                "3": {
                    "class_type": "ScenePrompterQueue",
                    "inputs": {
                        "scene_prompt1": ["1", 0],
                        "scene_prompt2": ["2", 0],
                        "source_node_name": "Preset queue",
                    },
                },
                "4": {
                    "class_type": "SceneEmptyLatent",
                    "inputs": {"scene_prompt": ["3", 0], "width": 16, "height": 16, "batch_size": 1},
                },
                "6": {
                    "class_type": "ScenePrompterExpand",
                    "inputs": {
                        "scene_prompt": ["4", 0],
                        "current_index": 0,
                        "run_id": "preset-callback-http",
                        "seed_base": 7,
                        "timestamp_dir": False,
                        "prefix": "",
                    },
                },
                "7": {"class_type": "EmptyImage", "inputs": {"width": 16, "height": 16, "batch_size": 1, "color": 0}},
                "8": {
                    "class_type": "SceneSaveImage",
                    "inputs": {
                        "images": ["7", 0],
                        "path": "preset-callback-off",
                        "metadata_mode": "生成経路ノードのみ",
                        "scene_info": ["6", 2],
                        "expand_preset_contents": False,
                    },
                },
                "9": {
                    "class_type": "SceneSaveImage",
                    "inputs": {
                        "images": ["7", 0],
                        "path": "preset-callback-on",
                        "metadata_mode": "生成経路ノードのみ",
                        "scene_info": ["6", 2],
                        "expand_preset_contents": True,
                    },
                },
            }
            handle, workflow = self._prepare_callback_run(graph, "6", client_id=client_id)
            try:
                first_prompt_id = self._queue_desktop_graph(graph, handle, workflow, client_id, claim_run=True)
                self.assertEqual(desktop.wait_for(1)[-1]["text"], "preset 7")
                self.assertTrue(self._desktop_ack(desktop.notifications[-1])["acknowledged"])
                self._wait_for_prompt(first_prompt_id)
                cached = copy.deepcopy({node_id: graph[node_id] for node_id in ("6", "7", "8", "9")})
                del cached["6"]["inputs"]["scene_prompt"]
                cached["6"]["inputs"]["current_index"] = 1
                second_prompt_id = self._queue_desktop_graph(cached, handle, workflow, client_id)
                self.assertEqual(desktop.wait_for(2)[-1]["text"], "preset 8")
                self.assertTrue(self._desktop_ack(desktop.notifications[-1])["acknowledged"])
                self._wait_for_prompt(second_prompt_id)
                received = receiver.wait_for(2)
                self.assertEqual(len(received), 2)
                self.assertEqual(
                    [json.loads(request["body"].decode("utf-8"))["exec_current_count"] for request in received],
                    ["1", "2"],
                )
                for request in received:
                    names = json.loads(request["body"].decode("utf-8"))["all_node_names"].split("_")
                    self.assertEqual(names, list(dict.fromkeys(names)))
                self.assertEqual(json.loads(received[0]["body"])["all_node_names"], "Preset source_First reference_Preset queue")
                self.assertEqual(json.loads(received[1]["body"])["all_node_names"], "Preset source_Nested reference_Wrapper reference_Preset queue")
            finally:
                self.assertTrue(self._request("/scene_prompt/runs/release", {"run_handle": handle})["released"])

            from PIL import Image
            off_pngs = sorted((self.base / "output" / "preset-callback-off").glob("*.png"))
            on_pngs = sorted((self.base / "output" / "preset-callback-on").glob("*.png"))
            self.assertEqual(len(off_pngs), 2)
            self.assertEqual(len(on_pngs), 2)
            saved_replays = {}
            for file_path in off_pngs:
                with Image.open(file_path) as image:
                    off_prompt = json.loads(image.text["prompt"])
                    off_workflow = json.loads(image.text["workflow"])
                self.assertIn("ScenePresetReference", {node["class_type"] for node in off_prompt.values()})
                saved_replays.setdefault("off", []).append((off_prompt, off_workflow))
            for file_path in on_pngs:
                with Image.open(file_path) as image:
                    on_prompt = json.loads(image.text["prompt"])
                    on_workflow = json.loads(image.text["workflow"])
                self.assertNotIn("ScenePresetReference", {node["class_type"] for node in on_prompt.values()})
                self.assertIn("ScenePromptCallback", {node["class_type"] for node in on_prompt.values()})
                self.assertIn("ScenePromptCallbackRequest", {node["class_type"] for node in on_prompt.values()})
                self.assertIn("ScenePromptCallbackDesktop", {node["class_type"] for node in on_prompt.values()})
                callback_sources = {
                    on_prompt[str(node["inputs"]["callback"][0])]["class_type"]
                    for node in on_prompt.values()
                    if node["class_type"] == "ScenePromptCallback" and isinstance(node["inputs"].get("callback"), list)
                }
                self.assertEqual(callback_sources, {"ScenePromptCallbackRequest", "ScenePromptCallbackDesktop"})
                self.assertIn("ScenePromptCallback", {node["type"] for node in on_workflow["nodes"]})
                self.assertIn("ScenePromptCallbackDesktop", {node["type"] for node in on_workflow["nodes"]})
                saved_replays.setdefault("on", []).append((on_prompt, on_workflow))

            original_second = json.loads(received[1]["body"].decode("utf-8"))
            replay_payloads = []
            for mode in ("off", "on"):
                replay_prompt, replay_png_workflow = saved_replays[mode][1]
                self.assertEqual(replay_prompt["6"]["inputs"]["current_index"], 0)
                self.assertEqual(replay_prompt["6"]["inputs"]["seed_base"], int(original_second["exec_seed"]))
                replay_handle, replay_workflow = self._prepare_callback_run(
                    replay_prompt, "6", replay_png_workflow, client_id=client_id
                )
                try:
                    replay_prompt_id = self._queue_desktop_graph(
                        replay_prompt, replay_handle, replay_workflow, client_id, claim_run=True
                    )
                    self.assertEqual(desktop.wait_for(3 + len(replay_payloads))[-1]["text"], "preset 8")
                    self.assertTrue(self._desktop_ack(desktop.notifications[-1])["acknowledged"])
                    self._wait_for_prompt(replay_prompt_id)
                    replay_received = receiver.wait_for(3 + len(replay_payloads))
                    self.assertEqual(len(replay_received), 3 + len(replay_payloads))
                    replay_payloads.append(json.loads(replay_received[-1]["body"].decode("utf-8")))
                finally:
                    self.assertTrue(self._request("/scene_prompt/runs/release", {"run_handle": replay_handle})["released"])

        self.assertEqual(
            [payload["marker"] for payload in replay_payloads],
            ["preset", "preset"],
        )
        for payload in replay_payloads:
            self.assertEqual(payload["current_positive"], original_second["current_positive"])
            self.assertEqual(payload["all_positive"], original_second["all_positive"])
            self.assertEqual(payload["current_negative"], original_second["current_negative"])
            self.assertEqual(payload["all_negative"], original_second["all_negative"])
            self.assertEqual(payload["exec_seed"], original_second["exec_seed"])
            self.assertEqual(payload["exec_current_count"], "1")
            self.assertEqual(payload["exec_total_count"], "1")

    def test_http_path_folder_modes_preserve_one_context_timestamp(self):
        for index, (mode, expected) in enumerate([(None, "てすと"), ("ノード名", "てすと"),
                                                ("ノード名+タイムスタンプ", "てすと2026_1117_235959"),
                                                ("タイムスタンプ", "2026_1117_235959")]):
            with self.subTest(mode=mode):
                base = f"path-folder-mode-{index}"
                graph = _save_graph("ワークフロー全体", base)
                graph.pop("7")
                graph["8"] = {"class_type": "ScenePath", "inputs": {
                    "path_name": "てすと", "path_mode": "フォルダに分ける", "scene_prompt": ["3", 0]}}
                if mode is not None:
                    graph["8"]["inputs"]["folder_name_mode"] = mode
                graph["4"]["inputs"]["scene_prompt"] = ["8", 0]
                workflow = _workflow_for_graph(graph)
                prepared = self._request("/scene_prompt/runs/prepare", {
                    "api_graph": {"output": graph}, "workflow": workflow, "expand_node_id": "4",
                    "path_timestamp": "2026_1117_235959"})
                handle = prepared["run_handle"]
                _apply_run_handle(graph, handle)
                try:
                    for current in range(2):
                        graph["4"]["inputs"]["current_index"] = current
                        self._queue_callback_graph(graph, handle, workflow, claim_run=current == 0)
                    destination = self.base / "output" / base / expected
                    self.assertEqual(len(list(destination.glob("*.png"))), 2)
                finally:
                    self._request("/scene_prompt/runs/release", {"run_handle": handle})

    def test_http_linked_queue_controls_match_preset_execution_order(self):
        marker = self.base / "linked-queue-text.json"
        for in_preset in (False, True):
            for mode, expected in (("multiply", ["A"] * 3 + ["B"] * 3), ("fixed", ["A"] * 3 + ["B"] * 3)):
                expected = expected * (3 if mode == "multiply" else 1)
                with self.subTest(preset=in_preset, mode=mode):
                    path = f"linked-queue-{in_preset}-{mode}"
                    inner = {
                        "100": {"class_type": "ScenePresetInput", "inputs": {}},
                        "101": {"class_type": "ScenePrompter", "inputs": {**_scene_prompt_inputs(), "scene_prompt": ["100", 0], "positive_base": ["105", 0]}},
                        "102": {"class_type": "ScenePrompter", "inputs": {**_scene_prompt_inputs(), "scene_prompt": ["100", 0], "positive_base": "B"}},
                        "103": {"class_type": "ScenePrompterQueue", "inputs": {
                            "scene_prompt1": ["101", 0], "scene_prompt2": ["102", 0], "order_mode": "alternate",
                            "alternate_block_size": ["104", 0], "downstream_count_mode": mode}},
                        "104": {"class_type": "PrimitiveInt", "inputs": {"value": 3}},
                        "105": {"class_type": "PrimitiveStringMultiline", "inputs": {"value": "A"}},
                        "106": {"class_type": "ScenePresetOutput", "inputs": {"scene_prompt": ["103", 0], "preset_id": path, "preset_name": path}},
                    }
                    graph = _save_graph("ワークフロー全体", path)
                    graph.pop("7")
                    if in_preset:
                        self._request("/scene_presets/save", {"preset_id": path, "name": path, "output_node_id": "106",
                            "api_graph": {"output": inner}, "workflow": _workflow_for_graph(inner)})
                        graph["1"] = {"class_type": "ScenePresetReference", "inputs": {"preset_id": path}}
                    else:
                        graph.pop("1")
                        inner.pop("106")
                        graph.update(inner)
                        graph["2"]["inputs"]["scene_prompt"] = ["103", 0]
                    graph["2"]["inputs"].update(count=3, enable_downstream_count=False)
                    graph["20"] = {"class_type": "ScenePromptCounter", "inputs": {"scene_prompt": ["2", 0], "count": 10}}
                    graph["3"]["inputs"]["scene_prompt"] = ["20", 0]
                    graph["21"] = {"class_type": "TestSceneTextImage", "inputs": {
                        "image": ["5", 0], "positive": ["4", 0], "negative": ["4", 1], "log_path": str(marker)}}
                    graph["6"]["inputs"]["images"] = ["21", 0]
                    workflow = _workflow_for_graph(graph)
                    prepared = self._request("/scene_prompt/runs/prepare", {
                        "api_graph": {"output": graph}, "workflow": workflow, "expand_node_id": "4"})
                    self.assertEqual(prepared["total_batches"], len(expected))
                    handle = prepared["run_handle"]
                    _apply_run_handle(graph, handle)
                    try:
                        for index, positive in enumerate(expected):
                            graph["4"]["inputs"]["current_index"] = index
                            self._queue_callback_graph(graph, handle, workflow, claim_run=index == 0)
                            self.assertEqual(json.loads(marker.read_text(encoding="utf-8"))[0], positive)
                        self.assertEqual(len(list((self.base / "output" / path).glob("*.png"))), len(expected))
                    finally:
                        self._request("/scene_prompt/runs/release", {"run_handle": handle})

    def test_http_make_switch_top_level_and_nested_native_execution(self):
        child = {
            "100": {"class_type": "ScenePresetInput", "inputs": {"switch_ids_json":'["choice"]'}},
            "101": {"class_type": "ScenePrompter", "inputs": {**_scene_prompt_inputs(), "scene_prompt": ["100", 0], "positive_base": "maker_off"}},
            "102": {"class_type": "ScenePrompter", "inputs": {**_scene_prompt_inputs(), "scene_prompt": ["100", 0], "positive_base": "maker_on"}},
            "103": {"class_type": "ScenePromptCounter", "inputs": {"scene_prompt": ["101", 0], "count": 3}},
            "104": {"class_type": "ScenePromptCounter", "inputs": {"scene_prompt": ["102", 0], "count": 7}},
            "105": {"class_type": "ComfySwitchNode", "inputs": {"switch": ["100", 1], "on_false": ["103", 0], "on_true": ["104", 0]}},
            "106": {"class_type": "ScenePresetOutput", "inputs": {"scene_prompt": ["105", 0], "preset_id": "maker-child", "preset_name": "Maker child"}},
        }
        self._request("/scene_presets/save", {"preset_id": "maker-child", "output_node_id": "106",
            "api_graph": {"output": child}, "workflow": _switch_workflow_for_graph(child)})
        marker = self.base / "maker-text.json"
        for nested in (False, True):
            for enabled, total, positive in ((False, 3, "maker_off"), (True, 7, "maker_on")):
                with self.subTest(nested=nested, enabled=enabled):
                    maker = {"class_type": "ScenePromptMakeSwitch", "inputs": {
                        "switch_names_json": '["Branch"]', "switch_ids_json": '["choice"]', "switch_values_json": json.dumps([enabled] + [False] * 9)}}
                    parent = {
                        "100": {"class_type": "ScenePresetInput", "inputs": {}}, "108": maker,
                        "107": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "maker-child", "scene_prompt": ["100", 0], "switches": ["108", 0]}},
                        "106": {"class_type": "ScenePresetOutput", "inputs": {"scene_prompt": ["107", 0], "preset_id": "maker-parent", "preset_name": "Maker parent"}},
                    }
                    graph = _save_graph("ワークフロー全体", f"maker-{nested}-{enabled}", expand_presets=True)
                    graph.pop("7"); graph["2"]["inputs"]["count"] = 1
                    graph["1"] = {"class_type": "ScenePresetReference", "inputs": {"preset_id": "maker-parent" if nested else "maker-child"}}
                    if nested:
                        self._request("/scene_presets/save", {"preset_id": "maker-parent", "output_node_id": "106",
                            "api_graph": {"output": parent}, "workflow": _switch_workflow_for_graph(parent)})
                    else:
                        graph["10"] = maker; graph["1"]["inputs"]["switches"] = ["10", 0]
                    graph["21"] = {"class_type": "TestSceneTextImage", "inputs": {
                        "image": ["5", 0], "positive": ["4", 0], "negative": ["4", 1], "log_path": str(marker)}}
                    graph["6"]["inputs"]["images"] = ["21", 0]
                    workflow = _switch_workflow_for_graph(graph)
                    prepared = self._request("/scene_prompt/runs/prepare", {"api_graph": {"output": graph}, "workflow": workflow, "expand_node_id": "4"})
                    self.assertEqual(prepared["total_batches"], total)
                    handle = prepared["run_handle"]; _apply_run_handle(graph, handle)
                    try:
                        self._queue_callback_graph(graph, handle, workflow, claim_run=True)
                        self.assertEqual(json.loads(marker.read_text(encoding="utf-8"))[0], positive)
                        if not nested:
                            graph["10"]["inputs"]["switch_values_json"] = json.dumps([not enabled] + [False] * 9)
                        graph["4"]["inputs"]["current_index"] = 1
                        self._queue_callback_graph(graph, handle, workflow)
                        self.assertEqual(json.loads(marker.read_text(encoding="utf-8"))[0], positive,
                                         "prepared switch values remain fixed during native execution")
                    finally:
                        self._request("/scene_prompt/runs/release", {"run_handle": handle})

    def test_http_prepare_resolves_to_text_into_delete(self):
        from PIL import Image
        marker = self.base / "text-delete-cycle.json"
        graph = {
            "1": {"class_type": "ScenePrompter", "inputs": {
                **_scene_prompt_inputs(), "positive_base": "bald, hair", "negative_base": "bad, worse",
            }},
            "2": {"class_type": "ScenePrompter", "inputs": {
                **_scene_prompt_inputs(), "positive_base": "bald", "negative_base": "bad",
            }},
            "3": {"class_type": "ScenePromptToText", "inputs": {
                "scene_prompt": ["2", 0], "scope": "全てのノード", "seed_base": 123,
            }},
            "4": {"class_type": "ScenePromptDelete", "inputs": {
                "scene_prompt": ["1", 0], "positive": ["3", 0], "negative": ["3", 1],
            }},
            "5": {"class_type": "ScenePromptCounter", "inputs": {"scene_prompt": ["4", 0], "count": 2}},
            "6": {"class_type": "ScenePrompterExpand", "inputs": {
                "scene_prompt": ["5", 0], "current_index": 0, "seed_base": 123,
                "run_id": "text-delete-cycle", "timestamp_dir": False,
            }},
            "7": {"class_type": "EmptyImage", "inputs": {"width": 16, "height": 16, "batch_size": 1, "color": 0}},
            "8": {"class_type": "TestSceneTextImage", "inputs": {
                "image": ["7", 0], "positive": ["6", 0], "negative": ["6", 1], "log_path": str(marker),
            }},
            "9": {"class_type": "SceneSaveImage", "inputs": {
                "images": ["8", 0], "scene_info": ["6", 2], "path": "text-delete-cycle",
                "metadata_mode": "生成経路ノードのみ",
            }},
        }
        handle, workflow = self._prepare_callback_run(graph, "6")
        try:
            self._queue_callback_graph(graph, handle, workflow, claim_run=True)
            self.assertEqual(json.loads(marker.read_text(encoding="utf-8")), ["hair", "worse"])
            cached = copy.deepcopy(graph)
            cached["3"]["inputs"].pop("scene_prompt")
            cached["3"]["inputs"]["current_index"] = 1
            cached["6"]["inputs"]["current_index"] = 1
            self._queue_callback_graph(cached, handle, workflow)
            self.assertEqual(json.loads(marker.read_text(encoding="utf-8")), ["hair", "worse"])
            files = list((self.base / "output" / "text-delete-cycle").glob("*.png"))
            self.assertEqual(len(files), 2)
            with Image.open(max(files, key=lambda path: path.stat().st_mtime_ns)) as image:
                replay = json.loads(image.text["prompt"])
                replay_workflow = json.loads(image.text["workflow"])
            self.assertIn("2", replay, "The To Text source is required to replay Delete")
            self.assertEqual(replay["3"]["inputs"].get("scene_prompt"), ["2", 0])
            self.assertEqual(replay["4"]["inputs"].get("positive"), ["3", 0])
            self.assertEqual(replay["3"]["inputs"]["current_index"], 0)
            replay["9"]["inputs"]["path"] = "text-delete-cycle-replay"
            replay_handle, replay_workflow = self._prepare_callback_run(replay, "6", replay_workflow)
            try:
                self._queue_callback_graph(replay, replay_handle, replay_workflow, claim_run=True)
                self.assertEqual(json.loads(marker.read_text(encoding="utf-8")), ["hair", "worse"])
            finally:
                self._request("/scene_prompt/runs/release", {"run_handle": replay_handle})
        finally:
            self._request("/scene_prompt/runs/release", {"run_handle": handle})

    def test_http_random_route_redraws_each_count_event_and_replays_selected_png(self):
        self._assert_random_route_count_and_png("ScenePrompterQueue")

    def test_http_random_output_nested_hundred_percent_count_and_png_replay(self):
        self._assert_random_route_count_and_png("ScenePromptRandomRouteOutput")

    def test_http_linked_random_controls_prepare_and_replay_selected_png(self):
        self._assert_random_route_count_and_png("ScenePromptRandomRouteOutput", linked=True)

    def _assert_random_route_count_and_png(self, join_type, linked=False):
        from PIL import Image
        import hashlib
        image_path = "random-output" if join_type == "ScenePromptRandomRouteOutput" else "random-route"
        if linked:
            image_path += "-linked"
        marker = self.base / (image_path + "-result.json")
        graph = {
            "1": {"class_type": "ScenePrompter", "inputs": {**_scene_prompt_inputs(), "positive_base": "base"}},
            "2": {"class_type": "ScenePromptRandomRoute", "inputs": {"scene_prompt": ["1", 0], "weights_json": json.dumps([5000, 5000] + [0] * 8)}},
            "3": {"class_type": "ScenePrompter", "inputs": {**_scene_prompt_inputs(), "scene_prompt": ["2", 0], "positive_base": "route_A"}},
            "4": {"class_type": "ScenePrompter", "inputs": {**_scene_prompt_inputs(), "scene_prompt": ["2", 1], "positive_base": "route_B"}},
            "11": {"class_type": "ScenePrompter", "inputs": {**_scene_prompt_inputs(), "scene_prompt": ["2", 2], "positive_base": "never_route"}},
            "5": {"class_type": join_type, "inputs": {"scene_prompt1": ["3", 0], "scene_prompt2": ["4", 0], "scene_prompt3": ["11", 0],
                "order_mode": "alternate", "alternate_block_size": 9, "downstream_count_mode": "fixed"}},
            "6": {"class_type": "ScenePromptCounter", "inputs": {"scene_prompt": ["5", 0], "count": 10}},
            "7": {"class_type": "ScenePrompterExpand", "inputs": {"scene_prompt": ["6", 0], "current_index": 0, "seed_base": 123, "run_id": "random-route", "timestamp_dir": False}},
            "8": {"class_type": "EmptyImage", "inputs": {"width": 16, "height": 16, "batch_size": 1, "color": 0}},
            "9": {"class_type": "TestSceneTextImage", "inputs": {"image": ["8", 0], "positive": ["7", 0], "negative": ["7", 1], "log_path": str(marker)}},
            "10": {"class_type": "SceneSaveImage", "inputs": {"images": ["9", 0], "scene_info": ["7", 2], "path": image_path, "metadata_mode": "生成経路ノードのみ"}},
        }
        if join_type == "ScenePromptRandomRouteOutput":
            for name in ("order_mode", "alternate_block_size", "downstream_count_mode"):
                graph["5"]["inputs"].pop(name)
            graph["2"]["inputs"]["preserve_join"] = True
            graph["12"] = {"class_type": "ScenePromptRandomRoute", "inputs": {
                "scene_prompt": ["2", 0], "weights_json": json.dumps([10000] + [0] * 9), "preserve_join": True}}
            graph["13"] = {"class_type": "ScenePromptRandomRouteOutput", "inputs": {"scene_prompt1": ["12", 0]}}
            graph["3"]["inputs"]["scene_prompt"] = ["13", 0]
        if linked:
            graph["14"] = {"class_type": "PrimitiveString", "inputs": {"value": graph["2"]["inputs"]["weights_json"]}}
            graph["15"] = {"class_type": "PrimitiveBoolean", "inputs": {"value": False}}
            graph["2"]["inputs"].update(weights_json=["14", 0], preserve_join=["15", 0])
        workflow = _workflow_for_graph(graph)
        next(node for node in workflow["nodes"] if node["id"] == 2)["widgets_values"] = [graph["2"]["inputs"]["weights_json"]] + ([True] if join_type == "ScenePromptRandomRouteOutput" else [])
        handle, workflow = self._prepare_callback_run(graph, "7", workflow)
        labels = []
        try:
            for index in range(10):
                graph["7"]["inputs"]["current_index"] = index
                self._queue_callback_graph(graph, handle, workflow, claim_run=index == 0)
                prompt = json.loads(marker.read_text(encoding="utf-8"))[0]
                payload = json.dumps([123 + index, "2"], ensure_ascii=False, separators=(",", ":"))
                draw = int.from_bytes(hashlib.blake2b(payload.encode("utf-8"), digest_size=8).digest(), "big") % 10000
                expected = "route_A" if draw < 5000 else "route_B"
                self.assertIn(expected, prompt)
                self.assertNotIn("route_B" if expected == "route_A" else "route_A", prompt)
                self.assertNotIn("never_route", prompt)
                labels.append(expected)
            self.assertIn("route_A", labels)
            self.assertIn("route_B", labels)
            files = sorted((self.base / "output" / image_path).glob("*.png"))
            self.assertEqual(len(files), 10)
            with Image.open(files[-1]) as image:
                replay = json.loads(image.text["prompt"])
                replay_workflow = json.loads(image.text["workflow"])
            weights = json.loads(replay["2"]["inputs"]["weights_json"])
            self.assertEqual(weights.count(10000), 1)
            self.assertEqual(sum(weights), 10000)
            self.assertTrue(replay["2"]["inputs"]["preserve_join"])
            self.assertEqual(replay["5"]["class_type"], join_type)
            if join_type == "ScenePromptRandomRouteOutput":
                self.assertEqual("13" in replay, labels[-1] == "route_A", "Only the selected inner Output remains in the PNG route")
            route_visual = next(node for node in replay_workflow["nodes"] if node["id"] == 2)
            self.assertEqual(route_visual["widgets_values"], [replay["2"]["inputs"]["weights_json"], True])
            if linked:
                self.assertTrue(all(slot["link"] is None for slot in route_visual["inputs"]
                                    if slot["name"] in {"weights_json", "preserve_join"}))
            replay["10"]["inputs"]["path"] = image_path + "-replay"
            replay_handle, replay_workflow = self._prepare_callback_run(replay, "7", replay_workflow)
            try:
                self._queue_callback_graph(replay, replay_handle, replay_workflow, claim_run=True)
                self.assertIn(labels[-1], json.loads(marker.read_text(encoding="utf-8"))[0])
            finally:
                self._request("/scene_prompt/runs/release", {"run_handle": replay_handle})
        finally:
            self._request("/scene_prompt/runs/release", {"run_handle": handle})

        missing = copy.deepcopy(graph)
        missing["5"]["inputs"].pop("scene_prompt2")
        status, error = self._request_status("/scene_prompt/runs/prepare", {
            "run_id": "random-route-missing", "api_graph": {"output": missing}, "expand_node_id": "7",
        })
        self.assertGreaterEqual(status, 400, error)
        self.assertIn("出力2", json.dumps(error, ensure_ascii=False))

    def test_http_random_route_inside_preset_expands_dynamic_edges(self):
        self._assert_random_route_preset("ScenePrompterQueue")

    def test_http_random_output_inside_preset_expands_dynamic_edges(self):
        self._assert_random_route_preset("ScenePromptRandomRouteOutput")

    def _assert_random_route_preset(self, join_type):
        from PIL import Image
        import hashlib
        def chosen(seed):
            payload = json.dumps([seed, "1/2"], ensure_ascii=False, separators=(",", ":"))
            return int.from_bytes(hashlib.blake2b(payload.encode("utf-8"), digest_size=8).digest(), "big") % 10000 < 5000
        text_seed = next(seed for seed in range(124, 1000) if chosen(seed) != chosen(123))
        image_path = "random-output-preset" if join_type == "ScenePromptRandomRouteOutput" else "random-preset"
        marker = self.base / (image_path + "-result.json")
        preset_graph = {"output": {
            "1": {"class_type": "ScenePresetInput", "inputs": {}},
            "2": {"class_type": "ScenePromptRandomRoute", "inputs": {
                "scene_prompt": ["1", 0], "weights_json": json.dumps([5000, 5000] + [0] * 8),
            }},
            "3": {"class_type": "ScenePrompter", "inputs": {**_scene_prompt_inputs(), "scene_prompt": ["2", 0], "positive_base": "route_A"}},
            "4": {"class_type": "ScenePrompter", "inputs": {**_scene_prompt_inputs(), "scene_prompt": ["2", 1], "positive_base": "route_B"}},
            "5": {"class_type": join_type, "inputs": {"scene_prompt1": ["3", 0], "scene_prompt2": ["4", 0]}},
            "6": {"class_type": "ScenePresetOutput", "inputs": {"scene_prompt": ["5", 0]}},
        }}
        self._request("/scene_presets/save", {
            "preset_id": "random_preset", "name": "Random Preset", "output_node_id": "6",
            "api_graph": preset_graph, "workflow": _workflow_for_graph(preset_graph["output"]),
        })
        graph = {
            "1": {"class_type": "ScenePresetReference", "inputs": {"preset_id": "random_preset"}},
            "6": {"class_type": "ScenePromptCounter", "inputs": {"scene_prompt": ["1", 0], "count": 2}},
            "7": {"class_type": "ScenePrompterExpand", "inputs": {"scene_prompt": ["6", 0], "current_index": 0, "seed_base": 123, "run_id": "random-preset", "timestamp_dir": False}},
            "8": {"class_type": "EmptyImage", "inputs": {"width": 16, "height": 16, "batch_size": 1, "color": 0}},
            "12": {"class_type": "ScenePromptToText", "inputs": {"scene_prompt": ["1", 0], "scope": "全てのノード", "current_index": 0, "seed_base": text_seed}},
            "9": {"class_type": "TestSceneTextImage", "inputs": {"image": ["8", 0], "positive": ["7", 0], "negative": ["12", 0], "log_path": str(marker)}},
            "10": {"class_type": "SceneSaveImage", "inputs": {"images": ["9", 0], "scene_info": ["7", 2], "path": "random-preset", "metadata_mode": "生成経路ノードのみ"}},
        }
        for expand_contents in (False, True):
            for with_text in (False, True):
                key = f"{expand_contents}-{with_text}"
                graph["9"]["inputs"]["negative"] = ["12", 0] if with_text else ["7", 1]
                graph["10"]["inputs"]["expand_preset_contents"] = expand_contents
                graph["10"]["inputs"]["path"] = f"{image_path}-{key}"
                graph["7"]["inputs"]["current_index"] = 0
                handle, workflow = self._prepare_callback_run(graph, "7")
                try:
                    self._queue_callback_graph(graph, handle, workflow, claim_run=True)
                    pair = json.loads(marker.read_text(encoding="utf-8"))
                    positive, text_value = pair
                    self.assertEqual(sum(label in positive for label in ("route_A", "route_B")), 1)
                    if with_text:
                        self.assertEqual(sum(label in text_value for label in ("route_A", "route_B")), 1)
                        self.assertNotEqual("route_A" in positive, "route_A" in text_value)
                    files = list((self.base / "output" / f"{image_path}-{key}").glob("*.png"))
                    self.assertEqual(len(files), 1)
                    with Image.open(files[0]) as image:
                        replay = json.loads(image.text["prompt"])
                        replay_workflow = json.loads(image.text["workflow"])
                    self.assertNotIn("ScenePresetReference", {node["class_type"] for node in replay.values()})
                    self.assertIn(join_type, {node["class_type"] for node in replay.values()})
                    routes = [node for node in replay.values() if node["class_type"] == "ScenePromptRandomRoute"]
                    self.assertEqual(len(routes), 1)
                    weights = json.loads(routes[0]["inputs"]["weights_json"])
                    if with_text:
                        self.assertEqual(weights, [5000, 5000] + [0] * 8)
                    else:
                        self.assertEqual(weights.count(10000), 1)
                        self.assertTrue(routes[0]["inputs"]["preserve_join"])
                    replay["10"]["inputs"]["path"] = f"{image_path}-replay-{key}"
                    replay_handle, replay_workflow = self._prepare_callback_run(replay, "7", replay_workflow)
                    try:
                        self._queue_callback_graph(replay, replay_handle, replay_workflow, claim_run=True)
                        self.assertEqual(json.loads(marker.read_text(encoding="utf-8")), pair)
                    finally:
                        self._request("/scene_prompt/runs/release", {"run_handle": replay_handle})
                finally:
                    self._request("/scene_prompt/runs/release", {"run_handle": handle})

    def test_http_preset_inside_random_arm_executes_and_expanded_png_replays(self):
        from PIL import Image
        child = {"1": {"class_type": "ScenePresetInput", "inputs": {}},
            "2": {"class_type": "ScenePrompter", "inputs": {**_scene_prompt_inputs(), "scene_prompt": ["1", 0], "positive_base": "inside_branch"}},
            "3": {"class_type": "ScenePresetOutput", "inputs": {"scene_prompt": ["2", 0]}}}
        self._request("/scene_presets/save", {"preset_id": "arm_child", "name": "Arm child", "output_node_id": "3",
            "api_graph": {"output": child}, "workflow": _workflow_for_graph(child)})
        parent = copy.deepcopy(child)
        parent["2"] = {"class_type": "ScenePresetReference", "inputs": {"scene_prompt": ["1", 0], "preset_id": "arm_child"}}
        self._request("/scene_presets/save", {"preset_id": "arm_parent", "name": "Arm parent", "output_node_id": "3",
            "api_graph": {"output": parent}, "workflow": _workflow_for_graph(parent)})
        marker = self.base / "preset-arm-result.json"
        for join_type in ("ScenePrompterQueue", "ScenePromptRandomRouteOutput"):
            for preset_id in ("arm_child", "arm_parent"):
                graph = {
                    "1": {"class_type": "ScenePromptRandomRoute", "inputs": {"weights_json": json.dumps([5000, 5000] + [0] * 8)}},
                    "2": {"class_type": "ScenePresetReference", "inputs": {"scene_prompt": ["1", 0], "preset_id": preset_id}},
                    "3": {"class_type": "ScenePrompter", "inputs": {**_scene_prompt_inputs(), "scene_prompt": ["1", 1], "positive_base": "other_branch"}},
                    "4": {"class_type": join_type, "inputs": {"scene_prompt1": ["2", 0], "scene_prompt2": ["3", 0]}},
                    "5": {"class_type": "ScenePromptCounter", "inputs": {"scene_prompt": ["4", 0], "count": 2}},
                    "6": {"class_type": "ScenePrompterExpand", "inputs": {"scene_prompt": ["5", 0], "seed_base": 123, "run_id": "preset-arm", "timestamp_dir": False}},
                    "7": {"class_type": "EmptyImage", "inputs": {"width": 16, "height": 16, "batch_size": 1, "color": 0}},
                    "8": {"class_type": "TestSceneTextImage", "inputs": {"image": ["7", 0], "positive": ["6", 0], "negative": ["6", 1], "log_path": str(marker)}},
                    "9": {"class_type": "SceneSaveImage", "inputs": {"images": ["8", 0], "scene_info": ["6", 2],
                        "path": f"preset-arm-{join_type}-{preset_id}", "expand_preset_contents": True, "metadata_mode": "ワークフロー全体"}},
                }
                handle, workflow = self._prepare_callback_run(graph, "6")
                try:
                    for index in range(2):
                        graph["6"]["inputs"]["current_index"] = index
                        self._queue_callback_graph(graph, handle, workflow, claim_run=index == 0)
                        expected = json.loads(marker.read_text(encoding="utf-8"))
                        self.assertIn(expected[0], ("inside_branch", "other_branch"))
                        path = max((self.base / "output" / graph["9"]["inputs"]["path"]).glob("*.png"), key=lambda entry: entry.stat().st_mtime_ns)
                        with Image.open(path) as image:
                            replay, replay_workflow = json.loads(image.text["prompt"]), json.loads(image.text["workflow"])
                        replay["9"]["inputs"]["path"] = "preset-arm-replay"
                        replay_handle, replay_workflow = self._prepare_callback_run(replay, "6", replay_workflow)
                        try:
                            self._queue_callback_graph(replay, replay_handle, replay_workflow, claim_run=True)
                            self.assertEqual(json.loads(marker.read_text(encoding="utf-8")), expected)
                        finally:
                            self._request("/scene_prompt/runs/release", {"run_handle": replay_handle})
                finally:
                    self._request("/scene_prompt/runs/release", {"run_handle": handle})

    def test_http_to_text_delete_cached_plan_and_execution_png_replay(self):
        from PIL import Image
        for metadata_connected in (False, True):
            for mode in ("ワークフロー全体", "生成経路ノードのみ"):
                with self.subTest(metadata=metadata_connected, mode=mode):
                    case = f"cached-text-{int(metadata_connected)}-{int(mode == '生成経路ノードのみ')}"
                    marker = self.base / f"{case}.json"
                    graph = {
                        "1": {"class_type": "ScenePrompter", "inputs": {**_scene_prompt_inputs(), "positive_base": "{bald|hair}, coat", "negative_base": "{coat|bad}"}},
                        "2": {"class_type": "ScenePromptDelete", "inputs": {"scene_prompt": ["1", 0], "positive": "bald", "negative": ""}},
                        "3": {"class_type": "ScenePromptCounter", "inputs": {"scene_prompt": ["2", 0], "count": 4}},
                        "4": {"class_type": "ScenePrompterExpand", "inputs": {"scene_prompt": ["3", 0], "current_index": 3, "run_id": "", "seed_base": 100, "timestamp_dir": False}},
                        "5": {"class_type": "ScenePromptToText", "inputs": {"scene_prompt": ["3", 0], "scope": "全てのノード", "current_index": 2, "seed_base": 100}},
                        "6": {"class_type": "EmptyImage", "inputs": {"width": 16, "height": 16, "batch_size": 1, "color": 0}},
                        "7": {"class_type": "TestSceneTextImage", "inputs": {"image": ["6", 0], "positive": ["4", 0], "negative": ["5", 1], "log_path": str(marker)}},
                        "8": {"class_type": "SceneSaveImage", "inputs": {"images": ["7", 0], "path": case, "metadata_mode": mode}},
                    }
                    if metadata_connected:
                        graph["8"]["inputs"]["scene_info"] = ["4", 2]
                    handle, workflow = self._prepare_callback_run(graph, "4")
                    try:
                        self._queue_callback_graph(graph, handle, workflow, claim_run=True)
                        expected = [json.loads(marker.read_text(encoding="utf-8"))]
                        cached = copy.deepcopy(graph)
                        for node_id in ("1", "2", "3"):
                            del cached[node_id]
                        for node_id in ("4", "5"):
                            cached[node_id]["inputs"].pop("scene_prompt")
                            cached[node_id]["inputs"]["seed_base"] = 200
                        self._queue_callback_graph(cached, handle, workflow)
                        expected.append(json.loads(marker.read_text(encoding="utf-8")))
                        files = sorted((self.base / "output" / case).rglob("*.png"), key=lambda path: path.stat().st_mtime_ns)
                        self.assertEqual(len(files), 2)
                        for index, file in enumerate(files):
                            self.assertNotIn("bald", expected[index][0])
                            with Image.open(file) as image:
                                replay = json.loads(image.text["prompt"])
                                replay_workflow = json.loads(image.text["workflow"])
                            self.assertIn("2", replay, "cached PNG restores the Delete ancestor")
                            self.assertEqual(replay["4"]["inputs"]["scene_prompt"], ["3", 0])
                            self.assertEqual(replay["5"]["inputs"]["scene_prompt"], ["3", 0])
                            self.assertEqual(replay["5"]["inputs"]["current_index"], 2)
                            self.assertEqual(replay["5"]["inputs"]["seed_base"], 100 + 100 * index)
                            replay["8"]["inputs"]["path"] = f"{case}-replay-{index}"
                            replay_handle, replay_workflow = self._prepare_callback_run(replay, "4", replay_workflow)
                            try:
                                self._queue_callback_graph(replay, replay_handle, replay_workflow, claim_run=True)
                                self.assertEqual(json.loads(marker.read_text(encoding="utf-8")), expected[index])
                            finally:
                                self._request("/scene_prompt/runs/release", {"run_handle": replay_handle})
                    finally:
                        self._request("/scene_prompt/runs/release", {"run_handle": handle})

    def test_http_to_text_only_save_and_preset_expansion_replay(self):
        from PIL import Image
        inner = {
            "11": {"class_type": "ScenePresetInput", "inputs": {}},
            "12": {"class_type": "ScenePrompter", "inputs": {
                **_scene_prompt_inputs(), "scene_prompt": ["11", 0],
                "positive_base": "{red|blue}, coat", "negative_base": "{bad|worse}",
            }},
            "13": {"class_type": "ScenePromptCounter", "inputs": {"scene_prompt": ["12", 0], "count": 4}},
            "14": {"class_type": "ScenePresetOutput", "inputs": {"scene_prompt": ["13", 0]}},
        }
        self._request("/scene_presets/save", {
            "preset_id": "text-only-save", "name": "text-only-save", "output_node_id": "14",
            "api_graph": {"output": inner}, "workflow": _workflow_for_graph(inner),
        })
        for in_preset in (False, True):
            for expand_contents in (False, True):
                for mode in ("ワークフロー全体", "生成経路ノードのみ"):
                    with self.subTest(preset=in_preset, expand=expand_contents, mode=mode):
                        case = f"text-only-{int(in_preset)}-{int(expand_contents)}-{int(mode == '生成経路ノードのみ')}"
                        marker = self.base / f"{case}.json"
                        graph = {
                            "0": {"class_type": "ScenePrompter", "inputs": {
                                **_scene_prompt_inputs(), "positive_base": "{red|blue}, coat", "negative_base": "{bad|worse}",
                            }},
                            "1": {"class_type": "ScenePromptCounter", "inputs": {"scene_prompt": ["0", 0], "count": 4}},
                            "2": {"class_type": "ScenePromptToText", "inputs": {
                                "scene_prompt": ["1", 0], "scope": "全てのノード", "current_index": 2, "seed_base": 100,
                            }},
                            "3": {"class_type": "EmptyImage", "inputs": {"width": 16, "height": 16, "batch_size": 1, "color": 0}},
                            "4": {"class_type": "TestSceneTextImage", "inputs": {
                                "image": ["3", 0], "positive": ["2", 0], "negative": ["2", 1], "log_path": str(marker),
                            }},
                            "5": {"class_type": "SceneSaveImage", "inputs": {
                                "images": ["4", 0], "path": case, "metadata_mode": mode, "expand_preset_contents": expand_contents,
                            }},
                        }
                        if in_preset:
                            del graph["0"]
                            graph["1"] = {"class_type": "ScenePresetReference", "inputs": {"preset_id": "text-only-save"}}
                        handle, workflow = self._prepare_callback_run(graph, None)
                        try:
                            self._queue_callback_graph(graph, handle, workflow, claim_run=True)
                            expected = json.loads(marker.read_text(encoding="utf-8"))
                            self.assertIn("coat", expected[0])
                            self.assertIn(expected[1], ("bad", "worse"))
                            files = list((self.base / "output" / case).rglob("*.png"))
                            self.assertEqual(len(files), 1)
                            with Image.open(files[0]) as image:
                                replay = json.loads(image.text["prompt"])
                                replay_workflow = json.loads(image.text["workflow"])
                            kinds = {node["class_type"] for node in replay.values()}
                            self.assertNotIn("ScenePrompterExpand", kinds)
                            self.assertEqual("ScenePresetReference" in kinds, in_preset and not expand_contents)
                            replay["5"]["inputs"]["path"] = f"{case}-replay"
                            replay_handle, replay_workflow = self._prepare_callback_run(replay, None, replay_workflow)
                            try:
                                self._queue_callback_graph(replay, replay_handle, replay_workflow, claim_run=True)
                                self.assertEqual(json.loads(marker.read_text(encoding="utf-8")), expected)
                                self.assertEqual(len(list((self.base / "output" / f"{case}-replay").rglob("*.png"))), 1)
                            finally:
                                self._request("/scene_prompt/runs/release", {"run_handle": replay_handle})
                        finally:
                            self._request("/scene_prompt/runs/release", {"run_handle": handle})

    def test_http_prompt_history_two_outputs_and_metadata_modes(self):
        for index, mode in enumerate(("ワークフロー全体", "生成経路ノードのみ", "プロンプトのみ"), start=1):
            entry = self._queue_and_wait(_save_graph(mode, f"metadata-{index}"))
            outputs = entry["outputs"]
            self.assertEqual(set(outputs).intersection({"6", "7"}), {"6", "7"})
            files = sorted((self.base / "output" / f"metadata-{index}").glob("*.png"))
            self.assertEqual(len(files), 2)
            from PIL import Image
            with Image.open(files[0]) as image:
                metadata = dict(image.text)
            if mode == "プロンプトのみ":
                self.assertNotIn("prompt", metadata)
            else:
                self.assertIn("prompt", metadata)

    def test_http_save_places_prefix_counter_before_scene_filename_suffix(self):
        graph = _save_graph("ワークフロー全体", "filename-prefix")
        graph["1"]["inputs"].update({"prompt_name": "PromptA", "filename_enabled": True})
        graph["4"]["inputs"]["prefix"] = "run_"
        graph["4"]["inputs"]["counter_position"] = "先頭"
        self._queue_and_wait(graph)
        files = sorted((self.base / "output" / "filename-prefix").glob("*.png"))
        self.assertEqual([path.name for path in files], ["run_00001PromptA.png", "run_00002PromptA.png"])
        from PIL import Image
        with Image.open(files[0]) as image:
            scene_info = json.loads(image.text["scene_info"])
        self.assertEqual(scene_info["filename_prefix"], "run_")
        self.assertEqual(scene_info["filename_suffix"], "PromptA")

    def test_http_large_batch_multiple_saves_preserve_workflow_metadata(self):
        graph = _save_graph(
            "ワークフロー全体",
            "large-batch",
            width=832,
            height=1216,
            batch_size=3,
        )
        extra_pnginfo = _large_extra_pnginfo()
        self.assertGreater(len(json.dumps(extra_pnginfo)), 100_000)

        started = time.monotonic()
        entry = self._queue_and_wait(
            graph,
            extra_data={"extra_pnginfo": extra_pnginfo},
            timeout=90,
        )
        self.assertLess(time.monotonic() - started, 90)
        self.assertEqual(set(entry["outputs"]).intersection({"6", "7"}), {"6", "7"})

        files = sorted((self.base / "output" / "large-batch").glob("*.png"))
        self.assertEqual(len(files), 6)
        from PIL import Image

        for file_path in files:
            with Image.open(file_path) as image:
                self.assertEqual(image.size, (832, 1216))
                image.verify()
            with Image.open(file_path) as image:
                metadata = dict(image.text)
            saved_prompt = json.loads(metadata["prompt"])
            self.assertEqual(set(saved_prompt), set(graph))
            self.assertEqual(json.loads(metadata["workflow"]), extra_pnginfo["workflow"])
            self.assertEqual(json.loads(metadata["custom"]), extra_pnginfo["custom"])

    def test_http_expanded_preset_metadata_reloads_and_queues(self):
        preset_graph = {
            "output": {
                "1": {"class_type": "ScenePresetInput", "inputs": {}},
                "2": {"class_type": "ScenePrompter", "inputs": {**_scene_prompt_inputs(), "scene_prompt": ["1", 0]}},
                "3": {"class_type": "ScenePresetOutput", "inputs": {"preset_id": "expanded", "preset_name": "Expanded", "scene_prompt": ["2", 0]}},
            }
        }
        self._request("/scene_presets/save", {
            "preset_id": "expanded",
            "name": "Expanded",
            "output_node_id": "3",
            "api_graph": preset_graph,
            "workflow": _workflow_for_graph(preset_graph["output"]),
        })
        graph = _save_graph("ワークフロー全体", "preset-expanded", expand_presets=True)
        graph["1"] = {"class_type": "ScenePresetReference", "inputs": {"preset_id": "expanded"}}
        graph["2"] = {"class_type": "ScenePromptCounter", "inputs": {"scene_prompt": ["1", 0], "count": 2}}
        workflow = _workflow_for_graph(graph)
        prepared = self._request("/scene_prompt/runs/prepare", {
            "api_graph": {"output": graph},
            "expand_node_id": "4",
            "workflow": workflow,
        })
        handle = prepared["run_handle"]
        _apply_run_handle(graph, handle)
        queued = self._request("/prompt", {"prompt": graph, "extra_data": {"extra_pnginfo": {"workflow": workflow}}})
        self._request("/scene_prompt/runs/claim", {"run_handle": handle, "prompt_id": queued["prompt_id"]})
        first = self._wait_for_prompt(queued["prompt_id"])
        self.assertEqual(set(first["outputs"]).intersection({"6", "7"}), {"6", "7"})

        from PIL import Image
        files = sorted((self.base / "output" / "preset-expanded").glob("*.png"))
        self.assertEqual(len(files), 2)
        with Image.open(files[0]) as image:
            metadata = dict(image.text)
        reloaded_prompt = json.loads(metadata["prompt"])
        reloaded_workflow = json.loads(metadata["workflow"])
        self.assertNotIn("ScenePresetReference", {node["class_type"] for node in reloaded_prompt.values()})
        self.assertNotIn("ScenePresetReference", {node["type"] for node in reloaded_workflow["nodes"]})
        self.assertIn("ScenePresetInput", {node["type"] for node in reloaded_workflow["nodes"]})
        self.assertNotIn("ScenePresetOutput", {node["type"] for node in reloaded_workflow["nodes"]})

        self.assertTrue(self._request("/scene_prompt/runs/release", {"run_handle": handle})["released"])
        replay_prepared = self._request("/scene_prompt/runs/prepare", {
            "api_graph": {"output": reloaded_prompt},
            "expand_node_id": "4",
            "workflow": reloaded_workflow,
        })
        replay_handle = replay_prepared["run_handle"]
        _apply_run_handle(reloaded_prompt, replay_handle)
        replay_queued = self._request("/prompt", {
            "prompt": reloaded_prompt,
            "extra_data": {"extra_pnginfo": {"workflow": reloaded_workflow}},
        })
        self._request("/scene_prompt/runs/claim", {
            "run_handle": replay_handle,
            "prompt_id": replay_queued["prompt_id"],
        })
        replay = self._wait_for_prompt(replay_queued["prompt_id"])
        self.assertEqual(set(replay["outputs"]).intersection({"6", "7"}), {"6", "7"})
        self.assertTrue(self._request("/scene_prompt/runs/release", {"run_handle": replay_handle})["released"])

    def test_starting_passthrough_and_required_preset_save_and_png_replay(self):
        from PIL import Image
        for kind, version in (("pass", 0.4), ("required", 0.4), ("bypass", 0.4), ("bypass", 1)):
            preset_id = f"seed-{kind}" + ("-v1" if version == 1 else "")
            preset_nodes = {
                "1": {"class_type": "ScenePresetInput", "inputs": {}},
                "2": {"class_type": "ScenePromptReverse", "inputs": {"scene_prompt": ["1", 0], "reverse_scope": "全てのノード"}},
                "3": {"class_type": "ScenePresetOutput", "inputs": {"preset_id": preset_id, "preset_name": preset_id, "scene_prompt": ["2", 0]}},
            }
            preset_workflow = _workflow_for_graph(preset_nodes, version=version)
            if kind != "required":
                preset_nodes.pop("2")
                preset_nodes["3"]["inputs"]["scene_prompt"] = ["1", 0]
                if kind == "pass":
                    preset_workflow = _workflow_for_graph(preset_nodes, version=version)
                else:
                    next(node for node in preset_workflow["nodes"] if node["id"] == 2)["mode"] = 4
            self._request("/scene_presets/save", {"preset_id": preset_id, "name": preset_id, "output_node_id": "3",
                "api_graph": {"output": preset_nodes}, "workflow": preset_workflow})
            for mode in ("ワークフロー全体", "生成経路ノードのみ"):
                with self.subTest(kind=kind, version=version, mode=mode):
                    path = f"{preset_id}-{mode}"
                    graph = _save_graph(mode, path, expand_presets=True)
                    graph["1"] = {"class_type": "ScenePresetReference", "inputs": {"preset_id": preset_id}}
                    graph["2"] = {"class_type": "ScenePromptReverse", "inputs": {"scene_prompt": ["1", 0], "reverse_scope": "全てのノード"}}
                    handle, workflow = self._prepare_callback_run(graph, "4", _workflow_for_graph(graph, version=version))
                    try:
                        self._queue_callback_graph(graph, handle, workflow, claim_run=True)
                        files = list((self.base / "output" / path).glob("*.png"))
                        self.assertEqual(len(files), 2)
                        with Image.open(files[0]) as image:
                            replay, replay_workflow = json.loads(image.text["prompt"]), json.loads(image.text["workflow"])
                        self.assertIn("ScenePresetInput", {node["class_type"] for node in replay.values()})
                        self.assertNotIn("ScenePresetReference", {node["class_type"] for node in replay.values()})
                        self.assertEqual(replay_workflow["version"], version)
                        if kind == "bypass":
                            bypass = next(node for node in replay_workflow["nodes"] if node.get("mode") == 4)
                            links = replay_workflow["links"]
                            if version == 1:
                                self.assertTrue(all(isinstance(link, dict) for link in links))
                                edges = [(link["origin_id"], link["target_id"]) for link in links]
                            else:
                                self.assertTrue(all(isinstance(link, list) for link in links))
                                edges = [(link[1], link[3]) for link in links]
                            self.assertIn(bypass["id"], [target for _source, target in edges])
                            self.assertIn(bypass["id"], [source for source, _target in edges])
                        for node in replay.values():
                            if node["class_type"] == "SceneSaveImage":
                                node["inputs"]["path"] = path + "-replay"
                        replay_handle, replay_workflow = self._prepare_callback_run(replay, "4", replay_workflow)
                        try:
                            self._queue_callback_graph(replay, replay_handle, replay_workflow, claim_run=True)
                            self.assertEqual(len(list((self.base / "output" / (path + "-replay")).glob("*.png"))),
                                1 if mode == "生成経路ノードのみ" else 2)
                        finally:
                            self._request("/scene_prompt/runs/release", {"run_handle": replay_handle})
                    finally:
                        self._request("/scene_prompt/runs/release", {"run_handle": handle})

    def test_preset_http_lifecycle_and_save_failure_recovery(self):
        preset_graph = {
            "output": {
                "1": {"class_type": "ScenePresetInput", "inputs": {}},
                "2": {"class_type": "ScenePrompter", "inputs": {**_scene_prompt_inputs(), "scene_prompt": ["1", 0]}},
                "3": {"class_type": "ScenePresetOutput", "inputs": {"preset_id": "http", "preset_name": "HTTP", "scene_prompt": ["2", 0]}},
            }
        }
        saved = self._request("/scene_presets/save", {"preset_id": "http", "name": "HTTP", "output_node_id": "3", "api_graph": preset_graph, "workflow": {"version": 1, "nodes": []}})
        self.assertEqual(saved["metadata"]["preset_id"], "http")
        listed = self._request("/scene_presets/list")
        self.assertIn("http", [entry["metadata"]["preset_id"] for entry in listed["presets"]])
        loaded = self._request("/scene_presets/load?preset_id=http")
        self.assertSetEqual(set(loaded), {"metadata", "workflow"})
        self.assertEqual(loaded["metadata"]["preset_id"], "http")

        graph = _save_graph("ワークフロー全体", "preset-output")
        graph["1"] = {"class_type": "ScenePresetReference", "inputs": {"preset_id": "http"}}
        graph["2"] = {"class_type": "ScenePromptCounter", "inputs": {"scene_prompt": ["1", 0], "count": 2}}
        prepared = self._request("/scene_prompt/runs/prepare", {"api_graph": {"output": graph}, "expand_node_id": "4"})
        handle = prepared["run_handle"]
        graph["1"]["inputs"]["run_handle"] = handle
        graph["4"]["inputs"]["run_handle"] = handle
        queued = self._request("/prompt", {"prompt": graph})
        self._request("/scene_prompt/runs/claim", {"run_handle": handle, "prompt_id": queued["prompt_id"]})
        preset_entry = self._wait_for_prompt(queued["prompt_id"])
        self.assertEqual(set(preset_entry["outputs"]).intersection({"6", "7"}), {"6", "7"})
        released = self._request("/scene_prompt/runs/release", {"run_handle": handle})
        self.assertTrue(released["released"])

        blocked = self.base / "output" / "blocked"
        blocked.parent.mkdir(parents=True, exist_ok=True)
        blocked.write_text("not a directory", encoding="utf-8")
        queued = self._request("/prompt", {"prompt": _save_graph("ワークフロー全体", "blocked")})
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline:
            entry = self._request(f"/history/{queued['prompt_id']}").get(queued["prompt_id"])
            if entry and entry.get("status", {}).get("status_str") == "error":
                break
            time.sleep(0.2)
        else:
            self.fail("The intentionally blocked save did not fail.")
        self.assertEqual(list((self.base / "output").glob("**/.scene-save-*.png")), [])
        self._queue_and_wait(_save_graph("ワークフロー全体", "after-failure"))


if __name__ == "__main__":
    unittest.main()
