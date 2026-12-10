import assert from "node:assert/strict";
import { createMatrixLine } from "../web/scene_prompt_state.js";

export async function verifyScenePromptVariables(page) {
    const replayTab = page.getByRole("tab", { name: /scene-variables/u });
    const build = async mode => page.evaluate(async ({ mode, matrixRow }) => {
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
            link(entry, getter);
            await savePreset("test-var-child", getter, 1);
            app.graph.clear();
            const parentInput = add("ScenePresetInput"), child = await reference("test-var-child");
            link(parentInput, child);
            await savePreset("test-var-parent", child, 0);
            app.graph.clear();
        }

        const expand = add("ScenePrompterExpand"), image = add("TestSceneTextImage"), save = add("SceneSaveImage");
        set(expand, "prefix", mode === "nested" ? "VARIABLE_NESTED" : "VARIABLE_DIRECT");
        const setters = [], refs = [];
        let gateId = null;
        if (mode === "nested") {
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
    }, { mode, matrixRow: { ...createMatrixLine("Variable preset"), row_kind: "preset", preset_id: "test-var-parent" } });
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
        const [matrixOutput] = await run(matrix, matrixExpected, true);
        const image = matrixOutput[String(matrix.save)].images[0];
        const replay = await page.evaluate(async image => {
            const app = window.app;
            const png = await (await fetch(`/view?${new URLSearchParams(image)}`)).blob();
            await app.handleFile(new File([png], "scene-variables.png", { type: "image/png" }));
            const { output } = await app.graphToPrompt();
            return Object.values(output);
        }, image);
        assert(replay.some(node => node.class_type === "ScenePresetInput" && Array.isArray(node.inputs.scene_variables)), "expanded Matrix PNG retains the scope-only link");
        assert(replay.some(node => node.class_type === "ScenePrompterMerge" && node.inputs.scene_scope_only_right), "expanded Matrix PNG retains its scope-only merge policy");
        await run(matrix, matrixExpected, true);
    } finally {
        page.off("request", track);
        if (await replayTab.count()) {
            await replayTab.click({ button: "middle", modifiers: ["Shift"] });
            await replayTab.waitFor({ state: "detached" });
        }
        await page.evaluate(() => window.app.graph.clear());
    }
    console.log("real ComfyUI Setter/Getter: separate save socket, pass-through and saved outputs, nested branch isolation, OFF Gate, preflight before any /prompt, and expanded Matrix PNG replay");
}
