# Design notes

The rules below are easy to break by accident: each one is a deliberate choice, not an incidental
consequence of the current code. The code remains the source of truth — where a limit is named, it
lives in `src/constants/index.ts`.

## Rendering tiers

- Tiers are attempted in order: `native` → `native_substitution` → `basic_rgb` → `tunable_white` →
  `brightness_only` → `on_off` (`RESOLUTION_TIERS`). The first that applies wins, and every earlier
  rejection is recorded with its reason, so a fallback can always be explained rather than just
  observed.
- `basic_rgb` is the tier name for "one plain colour plus brightness". There is no separate static
  mode: the bulb receives no `effect` property at this tier, except a stop value for an animated
  palette.
- User parameters win over effect defaults. An explicit colour replaces palette selection, and it
  disables random palette choice for that request.
- A colour the chosen native effect cannot tint is reported through `unsupportedUserColor` instead of
  being silently replaced by the effect's own colours.
- A native substitute is skipped when the bulb can show colour but that substitute would ignore an
  explicit user colour, and skipped when the substitution relies on tinting the bulb cannot do.
- `colorloop`, `blink`, `breathe` and `okay` never receive a palette colour; they ignore one.

## Palette colours

- Every coloured palette entry is at full HSL saturation — the picker's saturation ring — while
  keeping its hue and lightness: vivid colours are fully saturated, deep effects stay deep, and the
  soft palettes (`breathe`, `sparkle`, `glisten`, `opal`) stay light pastels instead of neon. HSV
  saturation is the wrong measure: a light pastel is fully saturated in HSL and still looks soft,
  while maximising HSV saturation raises lightness to full and flattens every warm palette into the
  same bright orange.
- The holiday palettes are the legacy Home Assistant theme palettes
  (`docs/ha-legacy-themes/apply_color_theme_effect.json`) re-created as effects. Those hues and
  lightnesses are the reference for the ten legacy themes, and they already sit on the HSL ring;
  re-saturating them in HSV would have moved their lightness and lost the theme. Three legacy
  entries were slightly inside the ring and are saturated at the same lightness and hue: the Marine
  scarlet `#dc0f0f` became `#eb0000`, the New Year violet `#8a2be2` became `#8b0eff`, and the
  Thanksgiving ember `#c8190a` became `#d21100`. Only `blink`'s
  white skips saturation; the `patriotic` stripe is the legacy off-white `#ebf0ff`, which is still
  fully saturated in HSL.
- The catalog palettes never name one colour twice. Accent mode deliberately repeats accent slots at
  runtime. `glisten`'s two golds are an amber and a yellow-gold; the legacy `st_patricks` and
  `valentines` tones stay as their source wrote them.
- Effects keep the brightness named by their default percentage: the palette colour is not dimmed to
  make an effect quiet, and the soft effects are soft through their light palette, not a dimmer
  colour.
- `test/color.test.ts` enforces all of it: saturation near 1 at each entry's own lightness, whites
  only for `blink`, every channel of the soft palettes above 120, and distinct entries.
- Measured through Home Assistant on a ChromaSync Hue `LCA014` (Kitchen Table 01), an older Hue
  `LCA009` (Bed Headboard) and an IKEA TRADFRI GU10 CWS (Laundry Room Ceiling 01): both `glisten`
  golds reached the lights unchanged and were reported back exactly — `#ffdc96` at 40° and `#ffeb82`
  at 50.4° — so the split keeps two visibly different golds on both new and old bulbs. Sending a
  plain colour while a native effect runs updates the colour but leaves the effect running, which is
  why an animated palette stops a running effect first.

## Animated palettes

- Only the holiday and spectrum palettes (`christmas`, `hanukkah`, `halloween`, `patriotic`, `easter`,
  `juneteenth`, `marine_corps`, `new_years`, `st_patricks`, `thanksgiving`, `valentines`, `prism` —
  `ANIMATED_EFFECT_NAMES`) change over time. Every other effect is exactly one command.
- They are always `basic_rgb`: resolution never activates a native effect of the effect's own,
  because a native effect brings its own colours and timing and would replace the palette. An effect
  already running is stopped first, using the first stop value the bulb advertises, unless the
  request names a colour-modifiable `effect_overlay` — or the effect defaults to one, as `hanukkah`
  does with `glisten` — which then plays its motion over the palette colours.
- Each step rebuilds its payload from the plan's payload, so brightness, passthrough properties and
  the effect stop survive every step; only the colour and colour temperature are replaced.
- The project's only timers live in `src/execution/palette-cycle.ts`: one per device, or one per
  group under `group_common`; `unref`'d; identity-checked after every step so a cancelled cycle
  cannot command anything or re-arm itself; cancelled on a new request, manual control, off,
  offline, removal and `stop()`. A failing step is logged and retried on the next dwell instead of
  escaping the callback.
- `effect_mode` chooses the next colour: `sequence` walks the palette in order, while `random` (the
  default) shows the palette colour the fewest bulbs in the room are currently showing, breaking
  ties at random. Occupancy is read from the group's live colours on every step, never from a
  history, so a bulb that has shown white a hundred times still takes white when white is what the
  fewest bulbs show now; a bulb running alone is its own room, so every colour but the one showing
  is an equal tie. Neither mode ever repeats the colour already showing, so a two-colour palette
  alternates rather than sometimes appearing to do nothing for a whole dwell, and a group larger
  than its palette must reuse colours. A failed step neither advances the cycle nor enters the
  occupancy: the bulb is still on its old colour, so the same step is retried from there.
- `effect_speed` from 0 to 1 scales both the dwell and the fade; above 1 it is a literal dwell in
  minutes and the fade stays at its fastest.
- `effect_palette_mode` is `pure` (default) or `accent`. Accent mode keeps existing white/gold slots
  or adds the effect's accent (`christmas` gold, default white), then repeats accent slots at the
  end until they equal the non-accent slots combined. So `patriotic` becomes red, blue, white, white
  and `christmas` becomes red, green, gold, gold. In `sequence` mode each repeated slot gets its own
  dwell without sending a no-op colour command.

## Group execution

- `group_common` resolves once against the capabilities every member shares and sends one Zigbee
  group command. It needs group commands enabled and cannot carry an endpoint; otherwise it falls
  back to per-device resolution with a warning. Animated palettes then cycle as one group command.
- `group_best` resolves per bulb and uses a groupcast only for a partition whose payloads are already
  identical and whose members outside the partition are unavailable.
- `individual_distinct` commands every member individually, and animated palettes keep members on
  distinct colours while a palette colour is free, so a duplicate only appears once the group is
  larger than the palette. A non-animated effect falls back to `group_best`, because one colour per
  bulb leaves nothing to coordinate.
- A request may name its own mode with `effect_group_mode`, which wins over the configured one for
  that request only. An automation uses it to keep a multi-bulb fixture in sync with one
  `group_common` call and then address the rest of the room separately.
- Deduplication removes a property only when every member of the batch already satisfies it, and
  never strips anything when turning a bulb on from off. `transition` is kept only when a meaningful
  change remains, and an explicit `restart` is never deduplicated away.

## State and Home Assistant

- Logical state starts empty on every extension start: an unconfirmed effect is never restored.
- An unavailable device never reports an active effect.
- Echo versus external change: internal `/set` publishes are tracked and consumed; a pending
  command's expected state is compared using `STATE_TOLERANCES`; only a comparable value that
  contradicts the expectation after the echo grace window clears the effect. Brightness never
  invalidates a logical effect, and an animated palette's colour changes are expected.
- Home Assistant sees the requested effect through `adjustMessageBeforePublish`, which never mutates
  Zigbee2MQTT's cached physical state and must not throw.
- Discovery patching is additive: vendor effects stay in `effect_list`. The patched payload is
  republished one microtask later, because Zigbee2MQTT emits `mqttMessagePublished` before it hands
  the payload to the client — publishing inline would let the original overwrite the patch.

## Hue brightness

- Hue resets brightness when an effect activates, and Zigbee2MQTT applies its light converter before
  its effect converter, so brightness sent alongside the effect is lost. It is queued instead and
  sent as its own command once the bulb reports the effect; the window that keeps it eligible is
  bounded, so a report that never arrives cannot leave a stale follow-up pending forever.

## Failure containment and caching

- Nothing thrown inside a Zigbee2MQTT hook escapes: every EventBus listener and the publish hook run
  through `runEventHandler`, and a failure becomes one diagnostic line naming the topic or entity.
- The capability cache is invalidated by lifecycle events (rename, exposes change, leave, removal,
  group membership) and, for builds that never emit them, also expires after
  `CAPABILITY_CACHE_TTL_MS`. The TTL is compared on read; it is never scheduled.

## Module boundary

- `src/core/` is pure translation: no timers, MQTT, Zigbee2MQTT state or logging, and it may not
  import `execution`, `state`, `extension` or `diagnostics`. `test/modules.test.ts` enforces the
  direction, and `test/extension.test.ts` enforces the single timer owner.
