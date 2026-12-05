# Agent Instructions

Zigbee2MQTT external extension written in TypeScript. Published as a single bundled `.mjs`
for `data/external_extensions/`, so `src/` must stay dependency-free and bundle cleanly.

## Two modules, one extension

`src/` is split in two, and the dependency only points one way:

- **`src/core/` — translation.** Turning a universal effect request into physical Zigbee plans:
  effect definitions and palettes, capability discovery and overrides, palette choice, tier
  resolution, and batch planning/deduplication. Pure: no timers, no MQTT, no Zigbee2MQTT event bus,
  no logging. `src/core/index.ts` is the module's public surface — runtime code imports from it,
  not from a subdirectory.
- **The runtime.** `src/execution/` (command transport, capability cache, palette cycle),
  `src/state/`, `src/extension/` and `src/diagnostics/` own Zigbee2MQTT and Home Assistant. They call
  into `src/core/`; nothing in `src/core/` may import them.

Add new effects, capability rules or resolution logic to `src/core/` with a unit test that needs no
MQTT runtime; add plumbing to the runtime. `test/modules.test.ts` fails if a core file imports the
runtime or starts a timer. All of it still ships as one bundle: this is a code boundary, not a
packaging one.

## Conventions

- **Shared guards.** Validate unknown input with `isRecord` and `isFiniteNumber` from
  `src/utils/guards.ts`. Do not add local copies — there used to be five. These helpers are
  internal: they are not re-exported from `src/index.ts`.
- **No timers, except the animated palette cycle.** `setTimeout`/`setInterval` are allowed in exactly
  one module, `src/execution/palette-cycle.ts`, which drives the animated effects listed in
  `ANIMATED_EFFECT_NAMES` (`christmas`, `halloween`, `patriotic`, and `prism`, whose palette, speed,
  and colour mode can come from the request): one self-rescheduling timer per
  device, or one per group when `effect_group_mode` is `group_common`, `unref`'d, never throwing out
  of its callback, and cancelled on any new request, manual
  control, off/offline, removal, and `stop()`. Those effects always render as `basic_rgb` plain
  colours: resolution skips the native and substitution tiers for the effect's own name, so a
  native effect never replaces the palette. A colour-modifiable native effect can still be layered
  on top: the request's `effect_overlay` (with `effect_overlay_speed`), or the catalog's
  `defaultOverlay` when the request names none — `hanukkah` defaults to `glisten` — and
  `effect_overlay: "none"` turns that default off and stops any running effect instead. The
  overlay rides in the same plan payload, so it adds its motion but never its own colours or
  schedule. The cycle payload starts from the plan payload so brightness, passthrough properties
  and the effect stop survive every step. Every
  other effect is a single static command: no software animation (flicker, brightness oscillation)
  is added for them. Time windows elsewhere are
  evaluated by comparing timestamps, e.g. the echo-confirmation grace period in
  `src/state/normalization.ts`, never by scheduling a callback. `test/extension.test.ts` asserts no
  other source file contains a timer.
- **Constants in one place.** Every domain value, limit, topic marker and tolerance lives in
  `src/constants/index.ts`. No magic numbers or string literals in logic. Closed sets of
  values are `as const` arrays with the union derived from them (`RENDERING_STRATEGIES`,
  `COMMAND_STATUSES`); do not add a parallel map that duplicates the same list.
- **Nothing thrown inside a Zigbee2MQTT hook may escape.** Every EventBus registration and the
  `adjustMessageBeforePublish` publish hook run through `runEventHandler` /
  `reportHandlerFailure` in `src/extension/extension.ts`; register new hooks the same way. Z2M
  ignores the promise a listener returns and lets a synchronous throw escape its own publish
  path, so an unguarded throw becomes a vanished failure or an aborted state publication.
  Failures report through `diagnostics.error` naming the topic or entity that failed.
- **Capability cache is event-driven, with a bounded safety net.** `getCapabilities` /
  `invalidateCapabilityCache` live in `src/execution/executor.ts` and are invalidated from the
  entity lifecycle hooks in `src/extension/extension.ts` (rename, exposes change, leave, removal,
  group membership). Invalidate per device where possible; clear everything only for group-level
  changes. Because some Zigbee2MQTT builds never emit those hooks, entries also expire after
  `CAPABILITY_CACHE_TTL_MS`, compared against the request timestamp on read.

## Gate

Run all three before committing; each must exit 0:

```bash
npm run typecheck
npm test
npm run build
```

`npm run build` emits `dist/universal-light-effects.mjs` (the installable bundle) plus the
`tsc` output. `dist/` is gitignored — never commit build output.
