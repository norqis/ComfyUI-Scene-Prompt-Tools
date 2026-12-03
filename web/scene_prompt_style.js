export function injectStyle() {
    const style = document.getElementById("scene-prompt-style") || document.createElement("style");
    style.id = "scene-prompt-style";
    style.textContent = `
        .pc-lora-dialog.pc-civitai-dialog { width: min(860px, calc(100vw - 32px)); max-height: calc(100vh - 32px); overflow: auto; }
        .pc-lora-dialog.pc-civitai-search-dialog { width: calc(100vw - 32px); display: flex; flex-direction: column; overflow: hidden; }
        .pc-lora-dialog.pc-civitai-detail-dialog { display: flex; flex-direction: column; overflow: hidden; }
        .pc-civitai-search-dialog > .pc-lora-head, .pc-civitai-detail-dialog > .pc-lora-head { flex-shrink: 0; }
        .pc-civitai-controls { display: flex; flex-wrap: nowrap; flex-shrink: 0; gap: 8px; padding: 8px 0; overflow-x: auto; align-items: stretch; }
        .pc-civitai-controls > * { flex-shrink: 0; }
        .pc-civitai-controls input[type=search] { flex: 1 0 160px; width: auto; }
        .pc-civitai-dialog input, .pc-civitai-dialog select { color: #eee; background: #292d35; border: 1px solid #59616d; border-radius: 4px; padding: 6px; box-sizing: border-box; min-width: 0; }
        .pc-civitai-dialog a { color: #a5c8ff; }
        .pc-civitai-results { display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); gap: 12px; overflow: auto; min-height: 0; }
        .pc-civitai-card { display: flex; flex-direction: column; gap: 5px; padding: 7px; border: 1px solid #555; border-radius: 6px; cursor: pointer; min-width: 0; box-sizing: border-box; font-size: 14px; }
        .pc-civitai-card strong, .pc-civitai-card span { overflow-wrap: anywhere; }
        .pc-civitai-card:focus-visible { outline: 2px solid #a5c8ff; outline-offset: -3px; }
        .pc-civitai-card.pc-lora-selected { border: 2px solid #60d082; background: #193c28; }
        .pc-civitai-card img { width: 100%; max-height: 60vh; aspect-ratio: 4 / 3; object-fit: contain; }
        .pc-civitai-no-preview { width: 100%; aspect-ratio: 4 / 3; }
        .pc-civitai-card-footer { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: end; justify-content: space-between; gap: 8px; margin-top: auto; padding-top: 10px; }
        .pc-civitai-card-preview { position: relative; min-width: 0; }
        .pc-civitai-card-title { font-size: 16px; min-width: 0; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
        .pc-civitai-card-author { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .pc-civitai-card-summary { display: flex; flex-direction: column; align-items: flex-end; gap: 4px; }
        .pc-civitai-card-updated { color: #bbc4d2; font-size: 14px; text-align: right; }
        .pc-civitai-card-stats { display: flex; justify-content: flex-end; flex-wrap: nowrap; gap: 6px; flex-shrink: 0; }
        .pc-civitai-card-labels { position: absolute; inset: 0 0 auto; display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: start; gap: 4px; }
        .pc-civitai-card-base, .pc-civitai-card-owned { max-width: 100%; box-sizing: border-box; padding: 4px 6px; background: #000b; color: #fff; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .pc-civitai-card-owned { background: #174f2e; font-weight: 700; }
        .pc-civitai-card-base { justify-self: start; }
        .pc-civitai-card-stats span { white-space: nowrap; color: #bbc4d2; }
        .pc-civitai-no-preview { display: grid; place-items: center; color: #aeb7c5; background: #292d35; }
        .pc-civitai-status:empty { display: none; }
        .pc-civitai-status { flex-shrink: 0; }
        .pc-civitai-search-dialog > .pc-civitai-pagination { display: flex; align-items: center; justify-content: center; gap: 12px; flex-shrink: 0; padding: 4px 0 8px; }
        .pc-civitai-detail { overflow: auto; min-height: 0; }
        .pc-civitai-gallery { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
        .pc-civitai-gallery img { width: 100%; max-height: 48vh; object-fit: contain; }
        .pc-civitai-image-button { padding: 0; min-width: 0; border: 1px solid #59616d; border-radius: 6px; background: #14171c; cursor: pointer; }
        .pc-lora-dialog.pc-civitai-image-dialog { width: min(1400px, calc(100vw - 32px)); display: flex; flex-direction: column; overflow: hidden; }
        .pc-civitai-image-layout { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); min-height: 0; gap: 20px; margin-top: 12px; }
        .pc-civitai-image-layout > img { width: 100%; max-height: calc(100vh - 110px); object-fit: contain; }
        .pc-civitai-generation-data { overflow: auto; min-height: 0; }
        .pc-civitai-generation-data h2 { margin-top: 0; }
        .pc-civitai-prompt { padding: 12px; background: #14171c; border: 1px solid #454c58; border-radius: 5px; }
        .pc-civitai-tags { display: flex; flex-wrap: wrap; gap: 6px; }
        .pc-civitai-tag { display: inline-block; padding: 4px 8px; border-radius: 12px; background: #35404f; overflow-wrap: anywhere; }
        .pc-civitai-data-text, .pc-civitai-generation-data pre { white-space: pre-wrap; overflow-wrap: anywhere; }
        .pc-civitai-resource { display: flex; flex-direction: column; gap: 4px; margin-bottom: 10px; }
        .pc-civitai-pages, .pc-civitai-detail-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; margin: 12px 0; }
        .pc-civitai-metadata { display: flex; flex-direction: column; }
        .pc-civitai-metadata-row { display: grid; grid-template-columns: minmax(100px, 140px) minmax(0, 1fr); gap: 10px; padding: 10px; color: #eee; }
        .pc-civitai-metadata-row:nth-child(odd) { background: #25282e; }
        .pc-civitai-metadata-row:nth-child(even) { background: #353941; }
        .pc-civitai-metadata dt { font-weight: bold; }
        .pc-civitai-metadata dd { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
        .pc-civitai-search-dialog [hidden], .pc-civitai-detail-dialog [hidden] { display: none; }
        .pc-civitai-directory { display: grid; grid-template-columns: minmax(0, 1fr) auto; flex: 1; min-width: 0; }
        .pc-civitai-dialog label.pc-civitai-directory-label { align-items: flex-start; }
        .pc-civitai-dialog label .pc-civitai-directory input:not([type=checkbox]) { width: 100%; }
        .pc-civitai-directory-list { grid-column: 1 / -1; max-height: min(280px, 35vh); overflow: auto; background: #242932; border: 1px solid #59616d; }
        .pc-civitai-directory-list[hidden] { display: none; }
        .pc-civitai-directory-option { padding: 6px 10px; white-space: pre; cursor: pointer; }
        .pc-civitai-directory-option:hover, .pc-civitai-directory-option[aria-selected=true] { background: #354f70; }
        .pc-civitai-dialog .pc-civitai-filename-label { margin-bottom: 4px; justify-content: flex-start; gap: 4px; }
        .pc-civitai-dialog input[name=filename] { width: 100%; min-width: 0; box-sizing: border-box; }
        .pc-civitai-filename-error { color: #ff8585; }
        .pc-civitai-dialog input[name=filename][aria-invalid=true] { border-color: #ff8585; }
        .pc-civitai-download-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 10px; margin-top: 20px; }
        .pc-civitai-error { color: #ffb0a7; }
        .pc-button.pc-civitai-delete { color: #ffb0a7; border-color: #ba4d47; }
        .pc-civitai-dialog form { display: flex; flex-direction: column; gap: 10px; }
        .pc-civitai-dialog label { display: flex; justify-content: space-between; align-items: center; gap: 12px; }
        .pc-civitai-dialog label input:not([type=checkbox]), .pc-civitai-dialog label select { width: 65%; }
        .pc-civitai-dialog .pc-connection-settings { padding-top: 20px; }
        .pc-required-star { color: #ff5b5b; }
        .pc-connection-help { color: #bbc4d2; line-height: 1.5; }
        .pc-connection-actions { display: flex; flex-wrap: wrap; gap: 8px; }
        .pc-connection-settings button[aria-pressed=true] { color: #fff; background: #863b35; border-color: #ff8175; }
        @media (max-width: 520px) { .pc-connection-settings label { align-items: stretch; flex-direction: column; gap: 5px; } .pc-civitai-dialog .pc-connection-settings label input { width: 100%; } }
        @media (max-width: 520px) { .pc-civitai-metadata-row { grid-template-columns: minmax(0, 1fr); gap: 5px; } }
        @media (max-width: 1399px) { .pc-civitai-results { grid-template-columns: repeat(4, minmax(0, 1fr)); } }
        @media (max-width: 959px) { .pc-civitai-results { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
        @media (max-width: 519px) { .pc-civitai-results { grid-template-columns: minmax(0, 1fr); } }
        @media (max-width: 520px) { .pc-civitai-image-layout, .pc-civitai-gallery { grid-template-columns: minmax(0, 1fr); } .pc-civitai-image-layout { overflow: auto; } .pc-civitai-image-layout > img { max-height: 50vh; } .pc-civitai-generation-data { overflow: visible; } }
        .pc-popup {
            position: fixed;
            z-index: 99999;
            box-sizing: border-box;
            min-width: 420px;
            min-height: 180px;
            max-width: calc(100vw - 24px);
            max-height: calc(100vh - 24px);
            display: flex;
            flex-direction: column;
            gap: 8px;
            overflow: hidden;
            resize: both;
            padding: 8px;
            border: 1px solid #4a505b;
            border-radius: 7px;
            background: #202329;
            color: #e7e7e7;
            box-shadow: 0 14px 36px rgba(0, 0, 0, .55);
            font: 12px/1.38 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        }
        .pysssss-autocomplete.pc-matrix-autocomplete {
            z-index: 100001;
        }
        .pc-popup-head {
            display: grid;
            grid-template-columns: auto minmax(0, 1fr) auto;
            align-items: center;
            gap: 7px;
            min-width: 0;
            padding-bottom: 3px;
            border-bottom: 1px solid #303640;
            cursor: move;
            user-select: none;
        }
        .pc-popup-grip {
            color: #9aa4b5;
            font-size: 14px;
            line-height: 1;
        }
        .pc-popup-title {
            min-width: 0;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
            font-weight: 700;
            color: #fff;
        }
        .pc-popup-actions {
            display: flex;
            align-items: center;
            gap: 6px;
            min-width: 0;
        }
        .pc-toolbar {
            display: flex;
            align-items: center;
            flex-wrap: wrap;
            gap: 6px;
            min-width: 0;
        }
        .pc-button {
            border: 1px solid #454b55;
            border-radius: 4px;
            background: #2c3038;
            color: #e7e7e7;
            cursor: pointer;
            font-size: 12px;
            line-height: 1.15;
            padding: 5px 9px;
            white-space: nowrap;
        }
        .pc-button:hover {
            background: #373d47;
        }
        .pc-lora-dialog .pc-button:disabled, .pc-lora-dialog .pc-button:disabled:hover,
        .pc-civitai-directory input:disabled, .pc-civitai-dialog input[name=filename]:disabled {
            background: #303238; border-color: #4a4d53; color: #858993; cursor: default; opacity: .65;
        }
        .pc-button.pc-danger {
            background: #4a2026;
            border-color: #a34e5a;
            color: #ffebee;
        }
        .pc-button.pc-danger:hover {
            background: #682a34;
            border-color: #ed6677;
            color: #fff7f8;
        }
        .pc-button.pc-on {
            background: #244832;
            border-color: #4d9b63;
            color: #effff3;
        }
        .pc-popup[data-scene-preset-switch-modal] { min-width: min(420px, calc(100vw - 24px)); }
        .pc-switch-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 12px; padding: 6px 2px; }
        .pc-switch-identity { display: grid; gap: 6px; min-width: 0; }
        .pc-switch-identity label { display: grid; grid-template-columns: 72px minmax(0, 1fr); align-items: center; gap: 8px; min-width: 0; }
        .pc-switch-identity input { width: 100%; box-sizing: border-box; min-width: 0; }
        .pc-button.pc-switch-toggle { display: inline-flex; align-items: center; justify-content: center; gap: 8px; min-height: 34px; padding: 6px 10px; border: 0; background: transparent; color: #b8c0cc; }
        .pc-switch-toggle:focus-visible { outline: none; }
        .pc-switch-toggle:focus-visible .pc-switch-track { outline: 2px solid #9dbfff; outline-offset: 2px; }
        .pc-switch-state { width: 25px; text-align: center; font-weight: 600; }
        .pc-switch-track { position: relative; width: 34px; height: 20px; border-radius: 10px; background: #505969; }
        .pc-switch-track::after { content: ""; position: absolute; top: 3px; left: 3px; width: 14px; height: 14px; border-radius: 50%; background: #e7ecf4; }
        .pc-switch-toggle[aria-checked=true] { color: #b1edc0; }
        .pc-switch-toggle[aria-checked=true] .pc-switch-track { background: #4d9b63; }
        .pc-switch-toggle[aria-checked=true] .pc-switch-track::after { transform: translateX(14px); background: #fff; }
        .pc-button.pc-back-button {
            width: 100%;
            margin-bottom: 8px;
            border-color: #555b66;
            background: #30343b;
            color: #e2e4ea;
            text-align: left;
        }
        .pc-button.pc-back-button:hover {
            background: #3a3f48;
        }
        .pc-searchbox {
            box-sizing: border-box;
            width: 100%;
            min-width: 0;
            border: 1px solid #454b55;
            border-radius: 4px;
            background: #15171c;
            color: #f0f0f0;
            font-size: 12px;
            padding: 7px 9px;
            outline: none;
        }
        .pc-searchbox:focus {
            border-color: #6e90d8;
        }
        .pc-popup-list {
            box-sizing: border-box;
            flex: 1 1 0;
            min-height: 0;
            overflow: auto;
            border: 1px solid #363c46;
            border-radius: 5px;
            background: #181b20;
            padding: 8px;
        }
        .pc-popup.pc-fit-content .pc-popup-list {
            flex: 0 1 auto;
            max-height: calc(100vh - 178px);
        }
        .pc-popup-category-list {
            display: grid;
            grid-template-columns: minmax(0, 1fr);
            grid-auto-rows: min-content;
            align-content: start;
            gap: 7px;
        }
        .pc-popup-category-list .pc-button {
            width: 100%;
            min-height: 27px;
            text-align: left;
            white-space: normal;
            overflow-wrap: anywhere;
        }
        .pc-scene-notification {
            position: fixed;
            z-index: 100000;
            right: 18px;
            bottom: 18px;
            max-width: min(460px, calc(100vw - 36px));
            padding: 9px 12px;
            border: 1px solid #4d9b63;
            border-radius: 5px;
            background: #183a26;
            color: #effff3;
            box-shadow: 0 10px 24px rgba(0, 0, 0, .42);
            font: 12px/1.4 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        }
        .pc-empty {
            color: #aab3c4;
            padding: 7px 4px;
        }
        .pc-selected-heading {
            margin: 8px 2px 5px;
            color: #dfe8f5;
            font-weight: 700;
        }
        .pc-selected-heading:first-child {
            margin-top: 2px;
        }
        .pc-saved-heading {
            margin: 2px 2px 6px;
            color: #e7d6ff;
            font-weight: 800;
        }
        .pc-saved-prompt {
            box-sizing: border-box;
            width: 100%;
            display: block;
            margin-bottom: 5px;
            padding: 7px 8px;
            border: 1px solid #7c5ab8;
            border-radius: 5px;
            background: #382750;
            color: #f3ecff;
            text-align: left;
            cursor: pointer;
        }
        .pc-saved-prompt:hover {
            background: #473165;
        }
        .pc-saved-prompt.pc-on {
            background: #53357a;
            border-color: #a481e5;
        }
        .pc-saved-title {
            font-weight: 700;
            overflow-wrap: anywhere;
        }
        .pc-saved-desc {
            margin-top: 3px;
            color: #cdbce8;
            font-size: 11.5px;
            overflow-wrap: anywhere;
        }
        .pc-chip-list {
            display: flex;
            flex-wrap: wrap;
            align-items: flex-start;
            gap: 5px;
            margin: 3px 0 3px;
            min-width: 0;
        }
        .pc-selected-chip {
            display: inline-flex;
            align-items: center;
            gap: 5px;
            max-width: 100%;
            padding: 5px 8px;
            border: 1px solid #4d9b63;
            border-radius: 5px;
            background: #244832;
            color: #effff3;
            cursor: pointer;
            line-height: 1.2;
            white-space: nowrap;
        }
        .pc-selected-chip:hover {
            background: #2e5d3f;
        }
        .pc-selected-chip.pc-off {
            border-color: #4a505b;
            background: #252932;
            color: #d8dce7;
        }
        .pc-selected-chip input {
            margin: 0;
        }
        .pc-selected-chip span {
            overflow: hidden;
            text-overflow: ellipsis;
        }
        .pc-weight-control {
            display: inline-flex;
            align-items: center;
            gap: 4px;
            min-width: 0;
        }
        .pc-weight-label {
            color: #b8c2d4;
            font-size: 11px;
            line-height: 1;
            white-space: nowrap;
        }
        .pc-weight-input {
            box-sizing: border-box;
            width: 56px;
            min-width: 56px;
            height: 22px;
            border: 1px solid #4b5360;
            border-radius: 4px;
            background: #15181d;
            color: #f3f3f3;
            padding: 2px 4px;
            font: 12px/1.2 Consolas, "Cascadia Mono", monospace;
        }
        .pc-weight-input:disabled {
            opacity: .45;
            cursor: not-allowed;
        }
        .pc-candidate-weight {
            margin-top: 6px;
        }
        .pc-selected-chip .pc-weight-label {
            color: #c8f2d3;
        }
        .pc-selected-chip.pc-off .pc-weight-label {
            color: #aab3c4;
        }
        .pc-selected-chip .pc-weight-input {
            width: 50px;
            min-width: 50px;
            height: 20px;
        }
        .pc-preview-chip {
            display: inline-flex;
            align-items: center;
            gap: 5px;
            max-width: 100%;
            padding: 5px 8px;
            border: 1px solid #405f92;
            border-radius: 5px;
            background: #22324c;
            color: #edf4ff;
            line-height: 1.2;
            white-space: nowrap;
        }
        .pc-preview-chip span {
            overflow: hidden;
            text-overflow: ellipsis;
        }
        .pc-form {
            display: grid;
            gap: 8px;
            min-width: 0;
        }
        .pc-form label {
            display: grid;
            gap: 4px;
            color: #d8dce7;
            font-weight: 600;
        }
        .pc-form input,
        .pc-form select,
        .pc-form textarea {
            box-sizing: border-box;
            width: 100%;
            min-width: 0;
            border: 1px solid #3f4652;
            border-radius: 5px;
            background: #15181d;
            color: #f3f3f3;
            padding: 7px 8px;
            font: 13px/1.38 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        }
        .pc-form select {
            cursor: pointer;
        }
        .pc-form input[list]::-webkit-calendar-picker-indicator {
            opacity: .75;
        }
        .pc-form textarea {
            min-height: 90px;
            resize: vertical;
        }
        .pc-form-note {
            color: #aab3c4;
            font-size: 12px;
        }
        .pc-error {
            color: #ffb2b2;
            min-height: 16px;
        }
        .pc-error:empty {
            display: none;
        }
        .pc-candidate {
            box-sizing: border-box;
            width: 100%;
            display: grid;
            grid-template-columns: auto minmax(0, 1fr);
            gap: 5px 8px;
            margin-bottom: 8px;
            padding: 8px 9px;
            border: 1px solid #303640;
            border-radius: 5px;
            background: #252932;
            cursor: pointer;
            min-width: 0;
        }
        .pc-candidate:hover {
            background: #303641;
        }
        .pc-candidate.pc-selected-item {
            background: #244832;
            border-color: #4d9b63;
        }
        .pc-candidate.pc-selected-item:hover {
            background: #2e5d3f;
        }
        .pc-candidate input {
            margin-top: 2px;
        }
        .pc-candidate-main {
            min-width: 0;
        }
        .pc-candidate-header {
            display: flex;
            align-items: flex-start;
            gap: 8px;
        }
        .pc-candidate-header .pc-candidate-title {
            flex: 1;
            min-width: 0;
        }
        .pc-favorite {
            flex: 0 0 auto;
            padding: 1px 6px;
            color: #ffd56b;
            font-size: 18px;
            line-height: 22px;
        }
        .pc-favorites-status {
            flex-basis: 100%;
            overflow-wrap: anywhere;
        }
        .pc-candidate-title {
            color: #f3f3f3;
            font-weight: 600;
            overflow-wrap: anywhere;
        }
        .pc-candidate-path {
            margin-top: 2px;
            color: #9db8ec;
            font-size: 11px;
            overflow-wrap: anywhere;
        }
        .pc-candidate-prompt {
            margin-top: 3px;
            color: #d8dce7;
            font: 11px/1.35 Consolas, "Cascadia Mono", monospace;
            overflow-wrap: anywhere;
            word-break: break-word;
        }
        .pc-candidate-desc {
            margin-top: 3px;
            color: #aeb6c3;
            font-size: 11.5px;
            overflow-wrap: anywhere;
        }
        .pc-candidate-actions {
            margin-top: 6px;
            display: flex;
            align-items: center;
            flex-wrap: wrap;
            gap: 6px;
        }
        .pc-part-row {
            box-sizing: border-box;
            display: grid;
            grid-template-columns: auto minmax(0, 1fr) auto;
            align-items: center;
            gap: 7px;
            margin-bottom: 6px;
            padding: 7px 8px;
            border: 1px solid #303640;
            border-radius: 5px;
            background: #252932;
        }
        .pc-part-row.pc-on {
            background: #244832;
            border-color: #4d9b63;
        }
        .pc-part-text {
            min-width: 0;
            overflow-wrap: anywhere;
            font: 12px/1.35 Consolas, "Cascadia Mono", monospace;
            color: #edf4ff;
        }
        .pc-part-actions {
            display: flex;
            flex-wrap: wrap;
            gap: 6px;
            margin: 0 0 8px;
        }
        .pc-search-heading {
            margin: 10px 2px 6px;
            color: #dfe8f5;
            font-weight: 800;
        }
        .pc-search-heading:first-child {
            margin-top: 2px;
        }
        .pc-button.pc-search-path {
            box-sizing: border-box;
            display: block;
            width: 100%;
            margin-bottom: 7px;
            text-align: left;
            white-space: normal;
        }
        .pc-search-path-title {
            color: #f3f3f3;
            font-weight: 700;
            overflow-wrap: anywhere;
        }
        .pc-search-path-meta {
            margin-top: 3px;
            color: #9db8ec;
            font-size: 11px;
            overflow-wrap: anywhere;
        }
        .scene-prompt-owned-widget:has(textarea[placeholder="category_order"]) {
            display: none !important;
            pointer-events: none !important;
            visibility: hidden !important;
        }
        .pc-lora-overlay {
            position: fixed;
            inset: 0;
            z-index: 100002;
            display: grid;
            place-items: center;
            background: rgba(0, 0, 0, .55);
        }
        .pc-lora-dialog {
            box-sizing: border-box;
            width: min(480px, calc(100vw - 24px));
            max-height: calc(100vh - 24px);
            overflow: auto;
            padding: 14px;
            border: 1px solid #4a505b;
            border-radius: 7px;
            background: #202329;
            color: #e7e7e7;
            box-shadow: 0 14px 36px rgba(0, 0, 0, .55);
            font: 12px/1.4 system-ui, sans-serif;
        }
        .pc-lora-head, .pc-lora-word {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 12px;
        }
        .pc-lora-content {
            display: grid;
            grid-template-columns: minmax(0, 1fr);
            gap: 10px;
            margin-top: 14px;
        }
        .pc-lora-word span { overflow-wrap: anywhere; }
        .pc-lora-civitai-link { justify-self: start; }
        .pc-lora-code-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 12px; }
        .pc-lora-code-row > pre { margin: 0; min-width: 0; }
        .pc-lora-content > *, .pc-lora-descriptions > * { min-width: 0; }
        .pc-lora-descriptions { display: grid; gap: 8px; margin-top: 8px; }
        .pc-civitai-description { min-width: 0; max-width: 100%; overflow-wrap: anywhere; white-space: pre-wrap; }
        .pc-civitai-description > :first-child { margin-top: 0; }
        .pc-civitai-description > :last-child { margin-bottom: 0; }
        .pc-civitai-description pre, .pc-civitai-description code { max-width: 100%; white-space: pre-wrap; overflow-wrap: anywhere; font-family: ui-monospace, monospace; background: #14171c; border-radius: 4px; }
        .pc-civitai-description pre { box-sizing: border-box; padding: 10px; }
        .pc-civitai-description :not(pre) > code { padding: 1px 4px; }
        .pc-civitai-description blockquote { margin-left: 0; padding-left: 12px; border-left: 3px solid #59616e; }
        .pc-lora-dialog a { color: #9db8ec; }
        .pc-random-dialog { width: min(430px, calc(100vw - 24px)); }
        .pc-random-fields { display: grid; gap: 6px; margin-top: 14px; }
        .pc-random-row { display: grid; grid-template-columns: 1fr 90px auto; align-items: center; gap: 8px; }
        .pc-random-row input { box-sizing: border-box; width: 100%; padding: 5px 7px; color: #e7e7e7; background: #171a20; border: 1px solid #59616e; border-radius: 4px; }
        .pc-random-total { margin-top: 12px; padding: 7px 9px; border-radius: 4px; background: #263b30; color: #adf0be; }
        .pc-random-invalid { color: #ff8f8f !important; border-color: #e24c4c !important; background: #3c2529 !important; }
        .pc-resource-dialog { width: min(720px, calc(100vw - 24px)); }
        .pc-resource-section { display: grid; gap: 7px; }
        .pc-resource-section > strong { padding-bottom: 3px; border-bottom: 1px solid #4a505b; }
        .pc-resource-mode { color: #bfd7fb; }
        .pc-resource-card { display: grid; gap: 6px; min-width: 0; padding: 9px 11px; border: 1px solid #3c4553; border-radius: 5px; background: #292f38; }
        .pc-resource-name { overflow-wrap: anywhere; font-weight: 600; }
        .pc-resource-detail { color: #bbc7d7; overflow-wrap: anywhere; }
        .pc-resource-unapplied { color: #90969f; background: #24282e; }
        .pc-resource-card.pc-resource-unapplied { border-color: #343940; }
        .pc-resource-card.pc-resource-unapplied .pc-resource-name { color: #90969f; }
        .pc-resource-card.pc-resource-unapplied .pc-button, .pc-resource-card.pc-resource-unapplied a { color: #aab1bb; }
        .pc-resource-card .pc-button { justify-self: start; }
        .pc-lora-picker { width: min(660px, calc(100vw - 24px)); display: flex; flex-direction: column; }
        .pc-lora-filters { display: flex; gap: 8px; margin: 12px 0 8px; min-width: 0; }
        .pc-lora-search, .pc-lora-model-filter {
            box-sizing: border-box; min-width: 0; padding: 9px 11px;
            border: 1px solid #596271; border-radius: 5px; background: #151a21; color: #f3f5f9;
            font: inherit;
        }
        .pc-lora-search { flex: 1; }
        .pc-lora-model-filter { max-width: 45%; }
        .pc-lora-list { min-height: 80px; overflow-y: auto; display: grid; align-content: start; gap: 5px; }
        .pc-lora-row {
            display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 3px 12px; align-items: center;
            width: 100%; box-sizing: border-box; padding: 9px 11px; text-align: left;
            border: 1px solid #3c4553; border-radius: 5px; background: #292f38; color: #edf1f8;
            font: inherit; cursor: pointer;
        }
        .pc-lora-row:hover, .pc-lora-row:focus-within { border-color: #8db5ef; background: #334052; }
        .pc-lora-row.pc-lora-selected, .pc-lora-row.pc-lora-selected:hover, .pc-lora-row.pc-lora-selected:focus-within { border-color: #63bd83; background: #254333; }
        .pc-lora-select { display: grid; gap: 3px; min-width: 0; padding: 0; border: 0; background: transparent; color: inherit; text-align: left; font: inherit; cursor: pointer; }
        .pc-lora-select:focus-visible, .pc-lora-source:focus-visible { outline: 2px solid #a6d8b6; outline-offset: 3px; }
        .pc-lora-selected-marker { color: #a6e0b8; font-size: 12px; }
        .pc-lora-path { grid-column: 1 / -1; color: #b8c7d9; overflow-wrap: anywhere; }
        .pc-lora-title { min-width: 0; overflow-wrap: anywhere; font-size: 13px; }
        .pc-lora-source { border: 1px solid #667e9b; font: inherit; cursor: pointer; align-self: center; padding: 2px 6px; border-radius: 3px; background: #455366; color: #dceaff; white-space: nowrap; }
        .pc-lora-metadata { display: flex; flex-direction: column; align-items: stretch; gap: 4px; max-width: 150px; }
        .pc-lora-base-model { border: 1px solid #667e9b; border-radius: 3px; padding: 2px 6px; background: #343941; color: #c5cbd5; font: inherit; text-align: center; overflow-wrap: anywhere; }
        .pc-civitai-download-progress { margin-top: 4px; }
        .pc-civitai-dialog > progress { width: 100%; }
        .pc-lora-source.pc-lora-local { cursor: default; background: #343941; color: #c5cbd5; }
        .pc-lora-head-actions { display: flex; gap: 8px; margin-left: auto; flex-shrink: 0; }
        .pc-lora-head > strong { min-width: 0; overflow-wrap: anywhere; }
    `;
    if (!style.parentNode) {
        document.head.appendChild(style);
    }
}
