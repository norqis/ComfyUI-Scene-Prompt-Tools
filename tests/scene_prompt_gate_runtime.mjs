import assert from "node:assert/strict";

export async function verifyScenePromptGates(page) {
    const build = nested => page.evaluate(async nested => {
        const app = window.app;
        app.graph.clear();
        const add = type => {
            const node = window.LiteGraph.createNode(type);
            if (!node) throw new Error(`Cannot create ${type}`);
            app.graph.add(node);
            return node;
        };
        const set = (node, name, value) => { node.widgets.find(widget => widget.name === name).value = value; };
        const link = (from, to, name = "scene_prompt", slot = 0) => {
            let index = to.inputs.findIndex(input => input.name === name);
            if (index < 0 && name === "enabled") {
                to.addInput(name, "BOOLEAN", { widget: { name } });
                index = to.inputs.length - 1;
            }
            if (index < 0 || !from.connect(slot, to, index)) throw new Error(`Cannot connect ${from.type} to ${to.type}.${name}`);
        };
        const refresh = node => window.__sceneSeedRuntimeTest.refreshPresetReference(node);
        const entry = nested ? add("ScenePresetInput") : null;
        const configureSwitches = node => {
            set(node, "switch_names_json", '["A","B"]');
            set(node, "switch_ids_json", '["gate-a","gate-b"]');
        };
        if (entry) configureSwitches(entry);
        const queue = add("ScenePrompterQueue");
        set(queue, "order_mode", "alternate");
        const branches = ["A", "B"].map((name, index) => {
            const prompt = add("ScenePrompter"), gate = add("ScenePromptGate");
            set(prompt, "positive_base", name);
            if (entry) {
                link(entry, prompt);
                link(entry, gate, "enabled", index + 1);
            }
            link(prompt, gate);
            link(gate, queue, `scene_prompt${index + 1}`);
            return gate.id;
        });
        const savePreset = async (id, scene) => {
            const output = add("ScenePresetOutput");
            set(output, "preset_id", id);
            link(scene, output);
            const graph = await app.graphToPrompt();
            const response = await fetch("/scene_presets/save", { method: "POST", headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ preset_id: id, name: id, output_node_id: String(output.id), api_graph: graph, workflow: graph.workflow }) });
            if (!response.ok) throw new Error(await response.text());
        };
        let source = queue;
        if (nested) {
            await savePreset("test-gate-child", queue);
            app.graph.clear();
            const parentInput = add("ScenePresetInput"), child = add("ScenePresetReference");
            configureSwitches(parentInput);
            set(child, "preset_id", "test-gate-child");
            await refresh(child);
            link(parentInput, child);
            link(parentInput, child, "switches", 11);
            await savePreset("test-gate-parent", child);
            app.graph.clear();
            source = add("ScenePresetReference");
            set(source, "preset_id", "test-gate-parent");
            await refresh(source);
        }
        const count = add("ScenePromptCounter"), expand = add("ScenePrompterExpand");
        const image = add("TestSceneTextImage"), save = add("SceneSaveImage");
        set(count, "count", 2);
        set(expand, "prefix", "GATE_TEST");
        link(source, count); link(count, expand);
        link(expand, image, "positive"); link(expand, image, "negative", 1);
        link(image, save, "images"); link(expand, save, "scene_info", 2);
        const ids = { expand: expand.id, image: image.id, reference: nested ? source.id : null, branches };
        await app.loadGraphData(app.graph.serialize(), true, true, app.extensionManager.workflow.activeWorkflow);
        if (nested) await refresh(app.graph.getNodeById(ids.reference));
        return ids;
    }, nested);
    const check = async (ids, expected) => {
        await page.waitForFunction(({ id, count }) => {
            const widget = window.app.graph.getNodeById(id)?.widgets.find(widget => widget.sceneRole === "expand_total_count");
            return widget?.sceneTotalCount === count && widget.value === `${count}回`;
        }, { id: ids.expand, count: expected.length });
        const result = await page.evaluate(async ({ ids, count }) => {
            const app = window.app, { api } = await import("/scripts/api.js");
            const request = async (path, body) => {
                const response = await fetch(path, body === undefined ? undefined : { method: "POST",
                    headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
                if (!response.ok) throw new Error(await response.text());
                return response.json();
            };
            const graph = await app.graphToPrompt();
            const prepared = await request("/scene_prompt/runs/prepare", {
                api_graph: graph, workflow: graph.workflow, expand_node_id: String(ids.expand),
            });
            await request("/scene_prompt/runs/release", { run_handle: prepared.run_handle });
            if (prepared.total_batches !== count) throw new Error(`Expected ${count} batches, prepared ${prepared.total_batches}`);
            const outputs = [];
            for (let index = 0; index < count; index++) {
                const expand = app.graph.getNodeById(ids.expand);
                expand.widgets.find(widget => widget.name === "current_index").value = index;
                const queued = await api.queuePrompt(0, await app.graphToPrompt());
                const deadline = Date.now() + 20_000;
                let history;
                while (Date.now() < deadline) {
                    history = (await request(`/history/${queued.prompt_id}`))[queued.prompt_id];
                    if (history?.status) break;
                    await new Promise(resolve => setTimeout(resolve, 50));
                }
                if (history?.status?.status_str !== "success") throw new Error(JSON.stringify(history?.status) || "Gate execution did not complete");
                outputs.push(history.outputs[String(ids.image)].text[0]);
            }
            return outputs;
        }, { ids, count: expected.length });
        assert.deepEqual(result, expected);
    };

    const direct = await build(false);
    await check(direct, ["A", "B", "A", "B"]);
    for (const [index, value, expected] of [[1, false, ["A", "A"]], [0, false, []], [1, true, ["B", "B"]]]) {
        await page.evaluate(({ id, value }) => {
            const widget = window.app.graph.getNodeById(id).widgets.find(widget => widget.name === "enabled");
            widget.value = value;
            widget.callback?.(value);
        }, { id: direct.branches[index], value });
        await check(direct, expected);
    }

    const nested = await build(true);
    await check(nested, []);
    await page.evaluate(id => window.app.graph.getNodeById(id).widgets
        .find(widget => widget.sceneRole === "preset_switch_settings").callback(), nested.reference);
    const settings = page.locator('[data-scene-preset-switch-modal="settings"]');
    const select = (index, value) => settings.locator(`[data-scene-switch-index="${index}"]`).selectOption(value);
    for (const [index, value, expected] of [[1, "true", ["A", "A"]], [2, "true", ["A", "B", "A", "B"]], [1, "false", ["B", "B"]], [2, "false", []]]) {
        await select(index, value);
        await check(nested, expected);
    }
    await settings.getByRole("button", { name: "閉じる", exact: true }).click();
    await page.evaluate(() => window.app.graph.clear());
    console.log("real ComfyUI Gate: direct and nested Preset Switch/Queue/Count display, prepare and CPU output agree; OFF emits zero");
}
