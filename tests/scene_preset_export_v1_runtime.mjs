import assert from "node:assert/strict";

export async function verifyScenePresetExportV1(page) {
    const replayFilename = "expanded-preset-v1-fixture.png";
    const queueRequest = () => page.waitForRequest(request => request.method() === "POST" && new URL(request.url()).pathname.replace(/^\/api/u, "") === "/prompt");
    const historyFor = async request => {
        const response = await request.response();
        const body = await response.json();
        assert(body.prompt_id, JSON.stringify(body));
        const deadline = Date.now() + 15_000;
        while (Date.now() < deadline) {
            const status = await page.request.get(new URL(`/history/${body.prompt_id}`, request.url()).href);
            const history = (await status.json())[body.prompt_id];
            if (history?.status) {
                assert.equal(history.status.status_str, "success", JSON.stringify(history.status));
                return history.outputs;
            }
            await new Promise(resolve => setTimeout(resolve, 50));
        }
        throw new Error("ComfyUI did not finish the workflow v1 test prompt");
    };
    const [ids, request] = await Promise.all([page.evaluate(async () => {
        const app = window.app;
        const add = (type, title) => {
            const node = window.LiteGraph.createNode(type);
            app.graph.add(node);
            if (title) node.title = title;
            return node;
        };
        const set = (node, name, value) => { node.widgets.find(widget => widget.name === name).value = value; };
        const link = (source, target, input, output = 0) => {
            const slot = target.inputs.findIndex(item => item.name === input);
            if (slot < 0 || !source.connect(output, target, slot)) throw new Error(`Could not connect ${target.type}.${input}`);
        };
        app.graph.clear();
        const input = add("ScenePresetInput"), scene = add("ScenePrompter", "Authored interior"), bypass = add("ScenePrompter", "Keep bypassed node"), output = add("ScenePresetOutput", "Authored output");
        set(scene, "positive_base", "inside");
        set(bypass, "positive_base", "must remain bypassed");
        set(output, "preset_id", "native-v1-preset");
        bypass.mode = 4;
        link(input, scene, "scene_prompt");
        link(scene, bypass, "scene_prompt");
        link(bypass, output, "scene_prompt");
        const toV1 = ({ last_node_id, last_link_id, links, ...workflow }) => workflow.version === 1 ?
            { ...workflow, links } : {
                ...workflow, version: 1, state: { lastNodeId: last_node_id, lastLinkId: last_link_id },
                links: links.map(([id, origin_id, origin_slot, target_id, target_slot, type]) =>
                    ({ id, origin_id, origin_slot, target_id, target_slot, type })),
            };
        const graph = await app.graphToPrompt();
        const response = await fetch("/scene_presets/save", { method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ preset_id: "native-v1-preset", output_node_id: String(output.id), api_graph: graph, workflow: toV1(graph.workflow) }) });
        if (!response.ok) throw new Error(await response.text());
        app.graph.clear();
        const before = add("ScenePrompter"), reference = add("ScenePresetReference", "Calling reference"), expand = add("ScenePrompterExpand");
        const image = add("TestSceneTextImage"), save = add("SceneSaveImage");
        set(before, "positive_base", "outside");
        set(reference, "preset_id", "native-v1-preset");
        await window.__sceneSeedRuntimeTest.refreshPresetReference(reference);
        set(save, "metadata_mode", "ワークフロー全体");
        set(save, "expand_preset_contents", true);
        link(before, reference, "scene_prompt");
        link(reference, expand, "scene_prompt");
        link(expand, image, "positive");
        link(expand, image, "negative", 1);
        link(image, save, "images");
        link(expand, save, "scene_info", 2);
        // Submit the version 1 variant through ComfyUI's actual queue/save path.
        const original = app.graphToPrompt;
        app.graphToPrompt = async function (...args) {
            const prompt = await original.apply(this, args);
            return { ...prompt, workflow: toV1(prompt.workflow) };
        };
        try { await app.queuePrompt(0, 1); }
        finally { app.graphToPrompt = original; }
        return { image: image.id, save: save.id };
    }), queueRequest()]);
    assert.equal(request.postDataJSON().extra_data.extra_pnginfo.workflow.version, 1);
    const outputs = await historyFor(request);
    assert.equal(outputs[ids.image].text[0], "outside, inside");
    const replayTab = page.getByRole("tab", { name: /expanded-preset-v1-fixture/u });
    try {
        const saved = await page.evaluate(async ({ image, replayFilename }) => {
            const app = window.app;
            const blob = await (await fetch(`/view?${new URLSearchParams(image)}`)).blob();
            let workflow;
            const load = app.loadGraphData;
            app.loadGraphData = async function (data, ...args) {
                workflow = structuredClone(data);
                return load.call(this, data, ...args);
            };
            try { await app.handleFile(new File([blob], replayFilename, { type: "image/png" })); }
            finally { app.loadGraphData = load; }
            return { workflow, nodes: app.graph.serialize().nodes };
        }, { image: outputs[ids.save].images[0], replayFilename });
        assert.equal(saved.workflow.version, 1);
        assert(saved.workflow.links.every(link => !Array.isArray(link) && typeof link.target_id === "number"));
        assert(!saved.nodes.some(node => node.type === "ScenePresetReference"));
        assert(saved.nodes.some(node => node.type === "ScenePrompter" && node.title === "Authored interior"));
        const boundary = saved.nodes.find(node => node.properties?.scene_preset_source_name != null);
        assert.deepEqual([boundary?.type, boundary?.title, boundary?.properties.scene_preset_source_name],
            ["ScenePromptCounter", "Authored output", "Calling reference"]);
        const bypass = saved.nodes.find(node => node.title === "Keep bypassed node");
        assert.equal(bypass?.mode, 4);
        assert(bypass.inputs[0].link != null && bypass.outputs[0].links.length === 1);
        const [replay] = await Promise.all([queueRequest(), page.evaluate(() => window.app.queuePrompt(0, 1))]);
        const replayBoundary = replay.postDataJSON().prompt[String(boundary.id)];
        assert.equal(replayBoundary.inputs.source_node_name, "Calling reference");
        assert.equal((await historyFor(replay))[ids.image].text[0], "outside, inside");
    } finally {
        if (await replayTab.count()) {
            await replayTab.click({ button: "middle", modifiers: ["Shift"] });
            await replayTab.waitFor({ state: "detached" });
        }
        await page.evaluate(() => window.app.graph.clear());
    }
    console.log("real ComfyUI version-1 expanded Preset PNG opens and replays with its bypass intact");
}
