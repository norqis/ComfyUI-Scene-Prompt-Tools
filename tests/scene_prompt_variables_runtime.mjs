import assert from "node:assert/strict";
import { createMatrixLine } from "../web/scene_prompt_state.js";

export async function verifyScenePromptVariables(page) {
    const replayFiles = new Set();
    const build = async mode => page.evaluate(async ({ mode, matrixRow, savedRows }) => {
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
            const index = to.inputs.findIndex(input => input.name === name);
            if (index < 0 || !from.connect(slot, to, index)) throw new Error(`Cannot connect ${from.type} to ${to.type}.${name}`);
        };
        const refresh = node => window.__sceneSeedRuntimeTest.refreshPresetReference(node);
        const reference = async id => {
            const node = add("ScenePresetReference");
            set(node, "preset_id", id);
            await refresh(node);
            return node;
        };
        const savePreset = async (id, scene, slot) => {
            const output = add("ScenePresetOutput");
            if (mode === "routed") output.title = "Authored preset connector";
            set(output, "preset_id", id);
            link(scene, output, "scene_prompt", slot);
            const graph = await app.graphToPrompt();
            const result = await fetch("/scene_presets/save", { method: "POST", headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ preset_id: id, name: id, output_node_id: String(output.id), api_graph: graph, workflow: graph.workflow }) });
            if (!result.ok) throw new Error(await result.text());
        };
        const makeGetter = () => {
            const getter = add("ScenePromptGetter");
            getter.title = "Read color";
            set(getter, "name", "color");
            return getter;
        };
        if (mode === "nested") {
            const entry = add("ScenePresetInput"), getter = makeGetter();
            entry.title = "Authored child input";
            link(entry, getter);
            await savePreset("test-var-child", getter, 1);
            app.graph.clear();
            const parentInput = add("ScenePresetInput"), child = await reference("test-var-child");
            link(parentInput, child);
            await savePreset("test-var-parent", child, 0);
            app.graph.clear();
        }
        if (mode === "routed") {
            const entry = add("ScenePresetInput"), child = await reference("test-var-child"), editable = add("ScenePrompter");
            entry.title = "Authored parent input";
            editable.title = "Editable expanded row";
            set(editable, "positive_base", "original row");
            link(entry, child);
            link(child, editable);
            await savePreset("test-var-routed-parent", editable, 0);
            app.graph.clear();
        }

        const expand = add("ScenePrompterExpand"), image = add("TestSceneTextImage"), save = add("SceneSaveImage");
        set(expand, "prefix", mode === "nested" ? "VARIABLE_NESTED" : "VARIABLE_DIRECT");
        const setters = [], refs = [];
        let gateId = null;
        if (mode === "routed") {
            const queue = add("ScenePrompterQueue");
            set(queue, "order_mode", "alternate");
            for (const [index, color] of ["red", "blue"].entries()) {
                const prompt = add("ScenePrompter"), setter = add("ScenePromptSetter"), count = add("ScenePromptCounter");
                set(prompt, "positive_base", `route ${color}`);
                set(setter, "name", "color");
                set(count, "count", 2);
                const saved = add("SceneMatrix");
                set(saved, "matrix_json", JSON.stringify({ version: 1, sets: savedRows[index] }));
                link(prompt, setter);
                link(saved, setter, "input_scene_prompt");
                link(setter, count);
                link(count, queue, `scene_prompt${index + 1}`);
                setters.push(setter.id);
            }
            const matrix = add("SceneMatrix");
            set(matrix, "matrix_json", JSON.stringify({ version: 1, sets: [{ ...matrixRow, preset_id: "test-var-routed-parent" }] }));
            link(queue, matrix);
            link(matrix, expand);
            set(save, "metadata_mode", "ワークフロー全体");
            set(save, "expand_preset_contents", true);
            refs.push(matrix.id);
        } else if (mode === "nested") {
            const queue = add("ScenePrompterQueue");
            for (const [index, color] of ["red", "blue"].entries()) {
                const prompt = add("ScenePrompter"), setter = add("ScenePromptSetter"), later = add("ScenePrompter");
                set(prompt, "positive_base", color);
                set(setter, "name", "color");
                set(later, "positive_base", "not part of saved scene");
                link(prompt, setter);
                link(setter, later);
                const ref = await reference("test-var-parent");
                link(later, ref);
                if (index === 1) {
                    const gate = add("ScenePromptGate");
                    link(ref, gate);
                    link(gate, queue, `scene_prompt${index + 1}`);
                    gateId = gate.id;
                } else link(ref, queue, `scene_prompt${index + 1}`);
                setters.push(setter.id);
                refs.push(ref.id);
            }
            link(queue, expand);
        } else {
            const prompt = add("ScenePrompter"), saved = add("ScenePrompter"), setter = add("ScenePromptSetter");
            set(prompt, "positive_base", "pass through");
            set(saved, "positive_base", "different saved source");
            set(setter, "name", "color");
            link(prompt, setter);
            link(saved, setter, "input_scene_prompt");
            if (mode === "matrix") {
                const matrix = add("SceneMatrix");
                set(matrix, "matrix_json", JSON.stringify({ version: 1, sets: [matrixRow] }));
                link(setter, matrix);
                link(matrix, expand);
                set(save, "metadata_mode", "生成経路ノードのみ");
                set(save, "expand_preset_contents", true);
            } else {
                const getter = makeGetter();
                link(setter, getter);
                link(getter, expand, "scene_prompt", mode === "saved" ? 1 : 0);
            }
            setters.push(setter.id);
        }
        link(expand, image, "positive"); link(expand, image, "negative", 1);
        link(image, save, "images"); link(expand, save, "scene_info", 2);
        const ids = { expand: expand.id, image: image.id, save: save.id, setters, gateId };
        await app.loadGraphData(app.graph.serialize(), true, true, app.extensionManager.workflow.activeWorkflow);
        await Promise.all(refs.map(id => refresh(app.graph.getNodeById(id))));
        return ids;
    }, {
        mode,
        matrixRow: { ...createMatrixLine("Variable preset"), row_kind: "preset", preset_id: "test-var-parent" },
        savedRows: [["scarlet", "crimson"], ["azure"]].map(names => names.map(positive_base => ({ ...createMatrixLine(positive_base), positive_base }))),
    });
    const clickRun = async id => {
        await page.waitForFunction(id => window.app.graph.getNodeById(id)?.widgets.find(widget => widget.sceneRole === "expand_run_all")?.name === "連続生成", id);
        await page.evaluate(id => { void window.app.graph.getNodeById(id).widgets.find(widget => widget.sceneRole === "expand_run_all").callback(); }, id);
    };
    const edit = (id, name, value) => page.evaluate(({ id, name, value }) => {
        const widget = window.app.graph.getNodeById(id).widgets.find(widget => widget.name === name);
        widget.value = value;
        widget.callback?.(value);
    }, { id, name, value });
    const expectCount = (id, value) => page.waitForFunction(({ id, value }) =>
        window.app.graph.getNodeById(id)?.widgets.find(widget => widget.sceneRole === "expand_total_count")?.value === value, { id, value });
    const openReplay = (image, filename) => {
        replayFiles.add(filename);
        return page.evaluate(async ({ image, filename }) => {
            const app = window.app;
            const png = await (await fetch(`/view?${new URLSearchParams(image)}`)).blob();
            let savedWorkflow;
            const loadGraphData = app.loadGraphData;
            app.loadGraphData = async function (workflow, ...args) {
                savedWorkflow = structuredClone(workflow);
                return loadGraphData.call(this, workflow, ...args);
            };
            try { await app.handleFile(new File([png], filename, { type: "image/png" })); }
            finally { app.loadGraphData = loadGraphData; }
            const { output } = await app.graphToPrompt();
            return { prompt: output, nodes: Object.values(output), workflow: savedWorkflow,
                titles: Object.fromEntries(app.graph._nodes.map(node => [String(node.id), node.title])) };
        }, { image, filename });
    };
    const submissions = [], preparations = [];
    const track = request => {
        if (request.method() !== "POST") return;
        const path = new URL(request.url()).pathname.replace(/^\/api/u, "");
        if (path === "/prompt") submissions.push(request);
        if (path === "/scene_prompt/runs/prepare") preparations.push(request);
    };
    page.on("request", track);
    const historyFor = async request => {
        const response = await request.response();
        const body = await response.json();
        assert(body.prompt_id, JSON.stringify(body));
        const deadline = Date.now() + 20_000;
        while (Date.now() < deadline) {
            const status = await page.request.get(new URL(`/history/${body.prompt_id}`, request.url()).href);
            const history = (await status.json())[body.prompt_id];
            if (history?.status) return history;
            await new Promise(resolve => setTimeout(resolve, 50));
        }
        throw new Error(`Scene queue did not finish ${body.prompt_id}`);
    };
    const ordinaryRun = () => page.evaluate(async () => { await window.app.queuePrompt(0, 1); });
    const sendWorkflowV1 = route => {
        const body = route.request().postDataJSON();
        const pngInfo = body.extra_data.extra_pnginfo;
        const { last_node_id, last_link_id, ...workflow } = pngInfo.workflow;
        pngInfo.workflow = {
            ...workflow,
            version: 1,
            state: { lastNodeId: last_node_id ?? 0, lastLinkId: last_link_id ?? 0, ...workflow.state },
            links: workflow.links.map(link => {
                if (!Array.isArray(link)) return link;
                const [id, origin_id, origin_slot, target_id, target_slot, type] = link;
                return { id, origin_id, origin_slot, target_id, target_slot, type };
            }),
        };
        return route.continue({ postData: JSON.stringify(body) });
    };
    const run = async (ids, expected, ordinary = false) => {
        const submitted = submissions.length, prepared = preparations.length;
        await (ordinary ? ordinaryRun() : clickRun(ids.expand));
        const deadline = Date.now() + 20_000;
        while (submissions.length < submitted + expected.length && Date.now() < deadline) {
            await new Promise(resolve => setTimeout(resolve, 50));
        }
        assert.equal(submissions.length - submitted, expected.length, "exactly the expected scenes submitted to the real queue");
        assert.equal(preparations.length, prepared + 1);
        const preparedBody = await (await preparations[prepared].response()).json();
        assert.equal(preparedBody.total_batches, expected.length);
        const outputs = [];
        for (const request of submissions.slice(submitted)) {
            const history = await historyFor(request);
            assert.equal(history?.status?.status_str, "success", JSON.stringify(history?.status));
            outputs.push(history.outputs);
        }
        assert.deepEqual(outputs.map(output => output[String(ids.image)].text[0]), expected);
        await page.waitForFunction(id => window.app.graph.getNodeById(id)?.widgets.find(widget => widget.sceneRole === "expand_run_all")?.name === "連続生成", ids.expand);
        return outputs;
    };
    const expectMissing = async ids => {
        const submitted = submissions.length, prepared = preparations.length;
        await clickRun(ids.expand);
        const error = page.getByText(/変数「color」はこの生成経路で未登録/u);
        await error.waitFor();
        assert.match(await error.textContent(), /連続生成を開始できませんでした/u);
        assert.equal(submissions.length, submitted, "missing Getter variable fails before any image is submitted");
        assert.equal(preparations.length, prepared + 1, "missing Getter is validated by actual backend preflight");
        await page.keyboard.press("Escape");
        await page.evaluate(() => window.app.ui?.dialog?.close?.());
        await error.waitFor({ state: "hidden" });
    };
    try {
        const directSaved = await build("saved");
        await expectCount(directSaved.expand, "変数を解決して開始時に計算");
        await run(directSaved, ["different saved source"], true);
        const submitted = submissions.length, prepared = preparations.length;
        await edit(directSaved.setters[0], "name", "different variable");
        await ordinaryRun();
        assert.equal(preparations.length, prepared + 1);
        const missing = /変数「color」はこの生成経路で未登録/u;
        if (submissions.length > submitted) {
            const failedOrdinary = await historyFor(submissions[submitted]);
            assert.equal(failedOrdinary.status.status_str, "error", "ordinary Run cannot use the previous variable binding");
            assert.match(failedOrdinary.status.messages.flat().find(entry => entry?.exception_message)?.exception_message || "", missing);
        } else {
            const failedOrdinary = await preparations[prepared].response();
            assert(!failedOrdinary.ok());
            assert.match((await failedOrdinary.json()).error, missing);
        }
        await page.keyboard.press("Escape");
        await page.evaluate(() => window.app.ui?.dialog?.close?.());

        const directPass = await build("pass");
        await expectCount(directPass.expand, "1回");
        await run(directPass, ["pass through"]);
        await edit(directPass.setters[0], "name", "different variable");
        await expectMissing(directPass);

        const nested = await build("nested");
        await expectCount(nested.expand, "変数を解決して開始時に計算");
        await run(nested, ["red", "blue"]);
        await edit(nested.setters[1], "name", "different variable");
        await expectMissing(nested);
        await edit(nested.gateId, "enabled", false);
        await run(nested, ["red"]);

        const matrix = await build("matrix");
        const matrixExpected = ["pass through, different saved source"];
        await page.route("**/prompt", sendWorkflowV1);
        let matrixOutput;
        try { [matrixOutput] = await run(matrix, matrixExpected, true); }
        finally { await page.unroute("**/prompt", sendWorkflowV1); }
        const image = matrixOutput[String(matrix.save)].images[0];
        const replay = await openReplay(image, "scene-variables.png");
        assert.equal(replay.workflow?.version, 1, "expanded PNG preserves the submitted workflow version");
        assert(replay.workflow.links.every(link => typeof link.id === "number"), "expanded workflow v1 keeps links in object format");
        assert(replay.nodes.some(node => node.class_type === "ScenePresetInput" && Array.isArray(node.inputs.scene_variables)), "expanded Matrix PNG retains the scope-only link");
        assert(!replay.nodes.some(node => node.class_type === "ScenePresetReference"), "expanded Matrix PNG contains the preset content");
        await run(matrix, matrixExpected, true);

        const routed = await build("routed");
        await expectCount(routed.expand, "変数を解決して開始時に計算");
        const expectedRows = ["route red, scarlet", "route red, crimson", "route blue, azure"];
        const expected = [...expectedRows, ...expectedRows].map(prompt => `${prompt}, original row`);
        const fullOutputs = await run(routed, expected);
        await edit(routed.setters[1], "name", "missing color");
        await expectMissing(routed);
        await edit(routed.setters[1], "name", "color");
        await edit(routed.save, "metadata_mode", "生成経路ノードのみ");
        const selectedOutputs = await run(routed, expected);

        const full = await openReplay(fullOutputs.at(-1)[String(routed.save)].images[0], "scene-variables-full.png");
        assert(full.workflow?.nodes.every(node => node.flags && Number.isInteger(node.order)), "full expanded PNG contains valid editable workflow nodes");
        assert(!full.nodes.some(node => node.class_type === "ScenePresetReference"), "full expanded PNG has no external preset reference");
        const titled = (replay, type, title) => {
            const node = replay.workflow.nodes.find(node => node.type === type && node.title === title);
            assert(node, `expanded PNG remembers the authored title ${title}`);
            assert.equal(replay.titles[String(node.id)], title, `the canvas keeps the authored title ${title}`);
            return node;
        };
        titled(full, "ScenePromptGetter", "Read color");
        titled(full, "ScenePrompter", "Editable expanded row");
        const connector = titled(full, "ScenePromptCounter", "Authored preset connector");
        assert.equal(connector.properties.scene_preset_source_name, "Variable preset", "the connector retains its semantic row name separately");
        await expectCount(routed.expand, "変数を解決して開始時に計算");
        const fullSubmit = submissions.length;
        await run(routed, expected);
        assert.equal(submissions[fullSubmit].postDataJSON().prompt[String(connector.id)].inputs.source_node_name,
            "Variable preset", "execution still sees the original reference name");
        const editableId = await page.evaluate(() => window.app.graph._nodes.find(node =>
            node.widgets?.some(widget => widget.name === "positive_base" && widget.value === "original row"))?.id);
        assert(editableId != null, "expanded row prompt is visible and editable");
        await edit(editableId, "positive_base", "edited on replay");
        await run(routed, [...expectedRows, ...expectedRows].map(prompt => `${prompt}, edited on replay`));

        const selected = await openReplay(selectedOutputs.at(-1)[String(routed.save)].images[0], "scene-variables-selected.png");
        assert(selected.workflow?.nodes.every(node => node.flags && Number.isInteger(node.order)), "selected expanded PNG contains valid editable workflow nodes");
        assert(!selected.nodes.some(node => node.class_type === "ScenePresetReference"), "selected expanded PNG has no external preset reference");
        const parentInput = titled(selected, "ScenePresetInput", "Authored parent input");
        const childInput = titled(selected, "ScenePresetInput", "Authored child input");
        const getter = titled(selected, "ScenePromptGetter", "Read color");
        const parentSeedLink = selected.prompt[String(parentInput.id)].inputs.scene_prompt;
        assert(Array.isArray(parentSeedLink), "the loaded parent inlet keeps its upstream link");
        assert(Array.isArray(selected.prompt[String(parentSeedLink[0])].inputs.scene_variables), "the linked Matrix seed remains scope-only");
        assert.deepEqual(selected.prompt[String(childInput.id)].inputs.scene_prompt, [String(parentInput.id), 0]);
        assert.deepEqual(selected.prompt[String(getter.id)].inputs.scene_prompt, [String(childInput.id), 0]);
        titled(selected, "ScenePrompter", "Editable expanded row");
        titled(selected, "ScenePromptCounter", "Authored preset connector");
        await run(routed, [expected.at(-1)], true);
    } finally {
        page.off("request", track);
        for (const filename of replayFiles) {
            const tab = page.getByRole("tab", { name: filename.replace(/\.png$/u, ""), exact: true });
            if (await tab.count()) {
                await tab.click({ button: "middle", modifiers: ["Shift"] });
                await tab.waitFor({ state: "detached" });
            }
        }
        await page.evaluate(() => window.app.graph.clear());
    }
    console.log("real ComfyUI Setter/Getter: pass-through and saved outputs, nested branch isolation, alternating unequal Matrix routes, missing-variable preflight, and editable full/selected PNG replay with v1 links");
}
