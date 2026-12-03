# Switch ID inheritance

Switch inheritance uses an explicit ID for each switch. Display names and fixed
socket positions do not identify a switch. Unconfigured IDs, including those in
old workflows, never fall back to positional inheritance. User workflows and
Preset files are not assigned IDs automatically.

## Data and resolution

- Keep the ten Boolean sockets and existing output indexes unchanged.
- Append hidden `switch_ids_json` to the optional fields of Preset Input and
  Make Switch. Preserve every existing serialized widget position.
- IDs are trimmed, case-sensitive strings. Empty IDs are allowed; nonempty IDs
  within one definition must be unique. Display names remain independent.
- A switch bundle is `{values: [ten booleans], by_id: {id: boolean}}`.
  `values` serve local Boolean sockets; `by_id` carries named values through
  Presets that do not consume them. Old Boolean vectors and `{values}` bindings
  normalize with an empty `by_id`; they are not named inheritance sources.
- Make Switch associates its nonempty IDs with its configured Boolean values.
- Reference and Matrix Preset rows resolve against their destination Preset
  Input's IDs. Automatic inheritance uses key presence, including a false value.
  A missing or empty ID produces false at that local automatic socket, without
  publishing a new named value. Preserve unknown incoming IDs for deeper Presets.
- Reference's explicit ON/OFF settings remain local assignments. An assignment
  with a nonempty destination ID updates that ID for descendants. An empty-ID
  assignment affects only the local socket.
- Replace the numeric mapping choices with `IDで引き継ぐ`, `ON`, and `OFF`.
  Serialize automatic as JSON null. Read old integers 1..10 as automatic, never
  as positional mappings; distinguish Python booleans before integers.
- Preset Input only normalizes an already resolved bundle, outputs its values,
  and passes the complete bundle through socket 11. It never synthesizes IDs
  from its own Boolean vector or performs a second resolution.

## Ownership and integration

Use the same contract in Python execution/preflight, JavaScript counts and
previews, nested/instance-local Presets, Matrix rows, LLM selection, resource
inspection, run snapshots, and saved workflow/API/PNG replay. Frozen data retains
the complete bundle. No production model execution is needed for control lookup.

Use operation-local resolution and existing memoization. Cache keys include local
values, sorted named values, destination IDs, and existing settings/Preset
revision dependencies. ID-only edits must invalidate live counts and execution
plans. Do not retain a history of bundles or copy them for every generation row.
There is no new capacity limit, polling loop, global store, or bound-state flag.
JavaScript dictionaries use null prototypes and own-key checks; identifiers such
as `__proto__` and `constructor` remain ordinary IDs.

## Editing

Keep an ID field row above each display-name field row, both in Preset Input's
name settings and Make Switch settings. Place each visible label to the left of
its input, including on narrow screens. Persist edits immediately using
existing change/history and IME handling. Disable spelling/capitalization changes
for ID inputs. Keep the existing modal framework, scope checks, fixed ports,
Boolean connections, bypass, and Reroute support. Reference/Matrix settings show
the destination name and ID; no numeric source mapping remains.

## Verification and release

Cover reordered slots, inherited false, unknown-ID transit through an intermediate
Preset, empty/absent IDs and old numeric configurations, explicit local values,
renaming versus ID edits, duplicate IDs, special property names, independent
references, embedded Presets, Matrix rows, live count/backend parity, snapshots,
and native workflow/API/PNG reload. Update obsolete positional test fixtures to
the new contract without weakening unrelated assertions.

The root agent investigates and reviews; implementation is delegated. The
designated Sol 5.6 medium reviewer approved the design and reviews the final
implementation. Verify frontend/Python/public-package checks and isolated native
ComfyUI behavior, then exact-head CI. Publish v0.12.0 with English change-only
notes and verify the public archive and installed files. Do not restart ComfyUI,
operate the production browser, unload models, or change active queues/workflows.

References:
- https://json-schema.org/understanding-json-schema/reference/object
- https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Object/hasOwn
