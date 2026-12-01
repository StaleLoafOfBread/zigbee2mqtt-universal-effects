# Agent Instructions

Zigbee2MQTT external extension written in TypeScript. Published as a single bundled `.mjs`
for `data/external_extensions/`, so `src/` must stay dependency-free and bundle cleanly.

## Conventions

- **Shared guards.** Validate unknown input with `isRecord` and `isFiniteNumber` from
  `src/utils/guards.ts`. Do not add local copies — there used to be five. These helpers are
  internal: they are not re-exported from `src/index.ts`.
- **No timers, except the animated palette cycle.** `setTimeout`/`setInterval` are allowed in exactly
  one module, `src/execution/palette-cycle.ts`, which drives the animated effects listed in
  `ANIMATED_EFFECT_NAMES` (`christmas`, `halloween`, `patriotic`, and `prism`, whose palette, speed,
  and colour mode can come from the request): one self-rescheduling timer per
  device, `unref`'d, never throwing out of its callback, and cancelled on any new request, manual
  control, off/offline,   removal, and `stop()`. Animated plans may keep a colour-modifiable native effect (`prism`,
  `sparkle`, `fireplace`, `opal`, or a substitution) running and only change its tint, so they can
  render as `native` or `native_substitution`, not just `static_rgb`; the cycle payload starts from
  the plan payload so the native effect survives every step. Every other effect is a single static
  command: no software animation (flicker, brightness oscillation) is added for them. Time windows elsewhere are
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
