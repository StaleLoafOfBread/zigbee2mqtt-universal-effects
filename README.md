# Zigbee2MQTT Universal Light Effects

A TypeScript Zigbee2MQTT external extension providing a consistent, device-independent lighting effects interface with dynamic capability discovery, firmware compatibility overrides, optimized Zigbee group execution, and logical effect state normalization.

## Features

- **Universal Effects Interface**: Exposes the same 27 effects (`cosmos`, `underwater`, `sunbeam`, `enchant`, `sunset`, `sunrise`, `candle`, `fireplace`, `sparkle`, `opal`, `glisten`, `colorloop`, `blink`, `breathe`, `okay`, `christmas`, `hanukkah`, `halloween`, `patriotic`, `easter`, `juneteenth`, `marine_corps`, `new_years`, `st_patricks`, `thanksgiving`, `valentines`, and `prism`) to Home Assistant for every supported light and light group, alongside any effects the device already exposes.
- **Dynamic Capability Discovery & Firmware Overrides**: Inspects Zigbee2MQTT exposes and metadata dynamically, with narrow version-aware overrides (including Philips Hue `9290012573A` firmware `< 1.122.2`).
- **6-Tier Effect Resolution**: Resolves each request in priority order: native effect → compatible native substitute → basic RGB → tunable-white color temperature → brightness-only → on/off-only.
- **User Parameter Precedence**: Explicit user colors (RGB, XY, HS, hex, and color temperature), brightness, and transition always override effect defaults and disable random palette selection for that request.
- **Group Optimization & Deduplication**: Partitions mixed groups into compatible execution sets, uses native Zigbee groupcast commands whenever safe, keeps random palette selection group-consistent by default, and eliminates redundant commands without breaking explicit restarts.
- **Logical Effect State Normalization**: Preserves the user's requested logical effect in Home Assistant via Zigbee2MQTT's `adjustMessageBeforePublish` hook without mutating internal physical device state or causing MQTT loops.
- **Animated Palettes, Nothing Else**: Every effect is a single static command except the twelve holiday and spectrum palettes (`christmas`, `hanukkah`, `halloween`, `patriotic`, `easter`, `juneteenth`, `marine_corps`, `new_years`, `st_patricks`, `thanksgiving`, `valentines`, and `prism`), which cycle each bulb through a palette on its own random 1–30 minute schedule. `effect_color`, `effect_palette_mode`, `effect_speed`, and `effect_mode` let an automation supply any colour scheme at any pace, and `effect_overlay` layers a colour-modifiable native effect over a cycle (`hanukkah` defaults to `glisten` for its candle shimmer). No flickering, and no periodic colour or brightness updates for any other effect.

## Architecture & API Investigation

See [docs/z2m-api-investigation.md](./docs/z2m-api-investigation.md) for the full Zigbee2MQTT 2.x external extension API analysis, hook usage, and documented limitations, and [docs/design-notes.md](./docs/design-notes.md) for the invariants the implementation relies on.

## Effect Mapping

See [docs/effect-mapping.md](./docs/effect-mapping.md) for every effect's default palette rendered as
swatches, its fallback colour temperature, and the tiers it maps through on bulbs with weaker
capabilities. It is generated from the built bundle by `npm run docs:effects`; do not edit it by hand.

## Build & Installation

### Install from a release

Every version tag (`v*.*.*`) publishes the prebuilt bundle, so you can install the extension without cloning or building:

1. Download `universal-light-effects.mjs` from the [latest release](../../releases/latest).
2. Continue with [Install into Zigbee2MQTT](#install-into-zigbee2mqtt) below.

### Build from source

```bash
npm install
npm run build
```

This produces:

- `dist/universal-light-effects.mjs`: A single self-contained ESM bundle ready to place directly in Zigbee2MQTT's `data/external_extensions/` directory.
- `dist/*.js` and `dist/*.d.ts`: Modular compiled output and TypeScript declarations.

### Install into Zigbee2MQTT

1. Enable external JS in Zigbee2MQTT `configuration.yaml`:

   ```yaml
   advanced:
     enable_external_js: true
   ```

2. Copy `dist/universal-light-effects.mjs` into `<zigbee2mqtt_data>/external_extensions/universal-light-effects.mjs`.
3. Restart Zigbee2MQTT.

Zigbee2MQTT only republishes a discovery config when its payload changes, so a config published
before the extension was installed would never be patched. On start the extension subscribes to the
retained `homeassistant/light/+/+/config` topics and republishes the ones that still need patching,
and it patches new configs as Zigbee2MQTT publishes them. An existing install therefore activates on
the first restart, and no retained topics need clearing.

### Which topic Home Assistant uses

Effects are accepted on both command topics, so an effect request never degrades into a plain
"turn on":

- `<base_topic>/<entity>[/<endpoint>]/universal_effect` — the clean path. The extension sends exactly
  one translated command per compatible target.
- `<base_topic>/<entity>[/<endpoint>]/set` — Zigbee2MQTT's standard command topic. An effect request
  here is resolved the same way, but Zigbee2MQTT itself also processes the raw payload first, so the
  light can briefly receive an `effect` value its converter does not implement before the translated
  command arrives.

The patched discovery config rewrites the light's `command_topic` to the `universal_effect` topic, so
Home Assistant normally uses the clean path. To see which one your entity is using, read the retained
config that Home Assistant will use:

```bash
mosquitto_sub -v -t 'homeassistant/light/+/+/config' -W 2 | grep command_topic
```

A `command_topic` ending in `/universal_effect` is patched; one ending in `/set` is not.

### Animated palette effects (the holiday and spectrum palettes)

Twelve effects cycle their palette instead of sending a single static command. A request gives each
bulb a random colour from the palette, then lets it wait a random 1–30 minutes before fading to
another colour from that palette over a 15–30 second `transition`, and repeats indefinitely. The
next colour is always a palette colour other than the one the bulb is showing, so a two-colour
palette such as `christmas` or `marine_corps` simply alternates, the three- and five-colour ones
never repeat a colour back to back, and `prism` cycles the complete 12-hue pure colour wheel by
default. Every holiday palette the automation used to draw by hand in Home Assistant lives here now,
so a holiday theme is one effect name instead of a palette and a rotation loop.

| Effect | Palette |
| --- | --- |
| `christmas` | red, green |
| `hanukkah` | deep blue, sky blue |
| `halloween` | slime green, purple, orange |
| `patriotic` | red, white, blue |
| `easter` | violet, rose, yellow, spring green |
| `juneteenth` | red, amber, green |
| `marine_corps` | scarlet, gold |
| `new_years` | gold, blue, rose, cyan, violet |
| `st_patricks` | two greens, gold |
| `thanksgiving` | orange, amber, red |
| `valentines` | red, rose, pink |
| `prism` | 12 pure hues — red, orange, yellow, chartreuse, green, spring green, cyan, azure, blue, violet, magenta, rose — or the request's `effect_color` |

```bash
mosquitto_pub -t 'zigbee2mqtt/Christmas Tree/universal_effect' -m '{"effect": "christmas"}'
mosquitto_pub -t 'zigbee2mqtt/Porch Light/universal_effect' -m '{"effect": "halloween"}'
mosquitto_pub -t 'zigbee2mqtt/TV Lamp/universal_effect' \
  -m '{"effect": "prism", "effect_speed": 0.8, "effect_color": ["#ff2d55", [40, 90, 255], "#ffe066"]}'
```

Every animated effect accepts the same settings, so an automation can steer a built-in palette
as easily as `prism`:

| Setting | Meaning |
| --- | --- |
| `effect_color` | 2–16 colours replacing the palette, each `[r, g, b]`, `{"r": 40, "g": 90, "b": 255}`, or a `#rrggbb` hex string. |
| `effect_palette_mode` | `pure` (default) leaves the palette unchanged. `accent` adds white or gold when the palette has neither, or repeats an existing white/gold, and puts accent slots at the end until they equal all non-accent slots combined. `christmas` uses gold; other effects and custom palettes use white. For example, `patriotic` is red, white, blue in `pure` and red, blue, white, white in `accent`; `christmas` is red, green in `pure` and red, green, gold, gold in `accent`. |
| `effect_speed` | Hue-style speed (`0`–`1`, default `0.5`): `0` is slowest, `1` is fastest. It scales the dwell and the fade — `0.5` keeps the 1–30 minute dwell and 15–30 second fade, `0` stretches them to a quarter speed, `1` runs them four times faster. Above `1` it is a special mode: the value is the dwell itself, in minutes (`2` steps every two minutes, up to `60`), with the fade held at its fastest. Out-of-range numbers are clamped. It only changes the extension's schedule and is never sent to the bulb. |
| `effect_mode` | `random` (default) shows the palette colour the fewest bulbs in the room are currently showing — it counts live colours on every step, not a history, and a lone bulb's room is just itself — breaking ties randomly, so the group spreads across the palette; `sequence` walks the palette in order and wraps. Neither repeats the colour already showing. A group larger than its palette must reuse colours. |
| `effect_overlay` | A colour-modifiable native effect layered over the cycle, such as `sunbeam`, `candle`, or `glisten`. Every step re-sends it with the new palette colour, so the bulb's own shimmer or flicker keeps running while the colour changes underneath. A bulb that advertises no such effect stops any running effect instead. `none` disables an effect's built-in overlay — `hanukkah` defaults to `glisten`. |
| `effect_overlay_speed` | `0`–`1` (clamped), forwarded to the bulb as the overlay's own `effect_speed`. It is ignored when no overlay applies, and never affects the extension's dwell and fade — use `effect_speed` for that. |

A malformed setting is logged and the request sends nothing, so a broken automation can never leave
the bulbs on a half-applied scheme. These keys are consumed by the extension and never forwarded to
the bulb as light command properties.

- Every bulb keeps its own start colour and its own schedule, so a group does not flip in lockstep.
  Group-consistent palette selection does not apply to animated palettes. In `random` mode each
  step counts the colours the group is currently showing, so the bulbs spread across the palette
  even though they step at different times.
- Every animated palette defaults to 100% brightness. Pass `brightness` (0–254) or
  `brightness_pct` (0–100) with the request to dim it; the override rides with every palette colour,
  so no follow-up command is needed. A native Hue effect requested on its own (for example
  `cosmos`) resets brightness when it activates, so an explicit brightness there is sent once the
  bulb reports the effect instead.
- All twelve palettes are software colour cycles on every bulb, Hue included: the holiday and
  spectrum effects never activate a native effect (or a substitute) of their own, because a
  native effect brings its own colours and timing and would replace the palette and its schedule.
  Each request stops any effect that is running, then sets the palette colour directly, so the
  colours stay exactly as defined. The one exception is a deliberate overlay: `effect_overlay`
  (or a palette's own default, as `hanukkah` does with `glisten`) keeps a single colour-modifiable
  native effect running over those colours, and `effect_overlay: "none"` turns that off. On Philips
  Hue this needs no `hue_native_control`; that option is only for the bulb's own effects, which
  still work normally when requested by name.
- Palette cycling and native control are separate. Enabling a device's `hue_native_control` lets a
  request such as `cosmos` arrive as one atomic native-effect command; the palette effects above
  never use that path.
- The Hue names are easy to confuse. Zigbee2MQTT's `effect_color_mode` is a **per-device option**
  (`stop` or `update`) for what a manual colour change does to an active effect, not a request
  setting, and there is no Hue `effect_mode` at all — `effect_mode` here is this extension's
  random/sequence choice. The native `effect_color` input sets one base colour of the running
  effect without restarting it, whereas this extension's `effect_color` is the palette of colours to
  cycle through.
- Only bulbs that end up with a real colour animate. A bulb without colour support keeps its static
  tunable-white, brightness, or on/off result.
- The cycle runs in the extension process, one timer per bulb, and every timer is `unref`'d so a
  pending 30-minute step never delays shutdown. It is cancelled when the entity receives any other
  request, when the bulb is controlled manually (a `/set` command, or a colour/brightness report
  from the device), when it is turned off or reported offline, when it is removed, and when the
  extension stops. Restarting Zigbee2MQTT clears it, as with every other effect.
- Adding another palette effect is one entry in `EFFECT_CATALOG` (`src/core/effects/catalog.ts`)
  carrying `paletteCycle: {trigger: "always"}`; the definitions, palettes and name lists are all
  derived from that catalog. Add `defaultOverlay` to that `paletteCycle` to give the new effect a
  native overlay by default, the way `hanukkah` does with `glisten`.

### Optional Configuration

Place `universal_effects.json` inside your Zigbee2MQTT data directory (or set `Z2M_UNIVERSAL_EFFECTS_CONFIG=/path/to/config.json`) so Zigbee2MQTT's strict `configuration.yaml` schema validator stays happy:

```json
{
  "enabled": true,
  "effect_group_mode": "individual_distinct",
  "effect_source_priority": "native_first",
  "palette_selection": {
    "strategy": "random",
    "group_consistent": true
  },
  "group_optimization": {
    "enabled": true,
    "prefer_zigbee_group_commands": true,
    "deduplicate_commands": true
  },
  "state_normalization": {
    "enabled": true
  },
  "compatibility_overrides": {
    "enabled": true
  },
  "logging": {
    "level": "info"
  },
  "device_overrides": {},
  "group_overrides": {}
}
```

#### `effect_group_mode`

How a request addressed to a Zigbee group is executed. A request to a single bulb always resolves for
that bulb alone.

| Value | What reaches the bulbs |
| --- | --- |
| `group_common` | Every member is resolved against the capabilities they all share, the lowest common solution, and the group gets one Zigbee group command. A Hue bulb beside a plain RGB bulb renders the same plain colour instead of its own native effect. Animated palettes cycle as one schedule, so every step is a single group command. |
| `group_best` | Each bulb is resolved on its own and a group command is used only where the resolved payloads already match, so a member that can render a richer effect keeps it. This is how groups ran before `individual_distinct` became the default. |
| `individual_distinct` (default) | Every member is commanded individually, even where one group command would have worked, and the animated palettes keep members on distinct colours while the palette has a free one, so two bulbs only share a colour once the group is larger than the palette. Static effects such as `cosmos` keep the `group_best` behaviour, because one colour per bulb leaves nothing to coordinate. |

`group_common` needs `group_optimization.prefer_zigbee_group_commands`; with group commands disabled it
falls back to per-device resolution.

A single request can override the configured mode with `effect_group_mode` in its payload. That is
how one automation keeps a multi-bulb fixture in sync and then gives the rest of the room its own
colours as a second call:

```bash
# One group command, so every bulb in the fixture steps together.
mosquitto_pub -t 'zigbee2mqtt/Family Room/universal_effect' \
  -m '{"effect": "christmas", "effect_group_mode": "group_common"}'
# Then the bulbs outside the fixture, each on its own colour.
mosquitto_pub -t 'zigbee2mqtt/Jellyfish Lamp/universal_effect' \
  -m '{"effect": "christmas", "effect_group_mode": "individual_distinct"}'
```

#### `effect_source_priority`

Chooses which source wins when an effect has both a native version and an internal fallback copy (`paletteCycle.trigger: "fallback"`). Always-animated palette effects (`trigger: "always"`, such as `prism`) and effects without an internal fallback copy keep their normal behavior.

| Value | Priority order |
| --- | --- |
| `native_first` (default) | Native effect -> Translated native (`native_substitution`) -> Internal copy (`basic_rgb` palette cycle). |
| `internal_first` | Internal copy (`basic_rgb` palette cycle) -> Native effect -> Translated native (`native_substitution`). |

Home Assistant publishes an effect straight to the universal effect topic only when the discovery
config is patched, so a script passes this key with `mqtt.publish`; `light.turn_on` cannot carry it.

### Diagnosing a device

To see what capability discovery found for a light and why it uses the rendering strategy it does (for example why a bulb fell back to brightness-only), publish a diagnostics query to the entity's universal effect topic:

```bash
mosquitto_pub -t 'zigbee2mqtt/Living Room Lamp/universal_effect' -m '{"diagnostics": "cosmos"}'
```

The extension sends no light commands in response, and publishes the answer to `zigbee2mqtt/<entity>/diagnostics`:

```json
{
  "entity": "Living Room Lamp",
  "effect": "cosmos",
  "explanations": [
    {
      "capabilities": {
        "friendlyName": "Living Room Lamp",
        "definitionModel": "LED1623G12",
        "isLight": true,
        "supportsBrightness": true,
        "supportsColor": false,
        "supportsColorTemp": false,
        "supportedColorModes": ["brightness"],
        "advertisedEffects": [],
        "supportedNativeEffects": [],
        "unsupportedNativeEffects": [],
        "colorModifiableEffects": [],
        "appliedOverrides": []
      },
      "available": true,
      "resolution": {
        "selectedStrategy": "brightness_only",
        "steps": [
          {"strategy": "native", "outcome": "rejected", "reason": "The device exposes no native effect list."},
          {"strategy": "native_substitution", "outcome": "rejected", "reason": "No supported native effect is available to substitute."},
          {"strategy": "basic_rgb", "outcome": "rejected", "reason": "The device has no color capability, so no basic RGB color can be set."},
          {"strategy": "tunable_white", "outcome": "rejected", "reason": "The device has no color temperature capability."},
          {"strategy": "brightness_only", "outcome": "selected"}
        ]
      }
    }
  ]
}
```

`explanations` holds one entry per device: a device answers for itself, and a group answers for every member, because a mixed group can resolve the same effect differently per bulb. A query addressed to a single endpoint still answers for the whole device. Each entry reports the capabilities discovery found, `available`, and `resolution` — the strategy selected plus every stronger tier with the reason it was rejected. The real `capabilities` object also carries `deviceId`, `manufacturer`, `modelId`, `firmwareVersion`, the individual `supports*` flags, `endpoints` and `groupIds`.

`available` is what Zigbee2MQTT last reported, and a device that has never reported availability counts as available. Execution skips offline devices, so their strategy is theoretical.

`resolution` is absent for a discovery-only query: send `{"diagnostics": true}` — any value that is not a non-empty string works — to get facts without a strategy. An unknown effect name, or a device that is not a light, comes back with a `reason` instead of a strategy; at the default log level that reason appears in the `Discovered …` line as `strategy=none (…)`. A group with no members replies with an empty `explanations` list and a `reason`.

**Logging.** At the default `logging.level: info` each device produces one line, so a large group does not flood the log:

```
[universal-effects] Discovered 'Living Room Lamp': modes=[brightness], native=[], strategy=brightness only
```

Set `logging.level: debug` to get the full tier-by-tier report in place of that one-line summary.

## Development

```bash
npm run typecheck
npm test
npm run build
```

The source is two modules in one extension, with the dependency pointing one way:

- **`src/core/` — translation.** Effect definitions and palettes, capability discovery and
  overrides, palette choice, tier resolution, and batch planning/deduplication. Pure: no timers, no
  MQTT, no Zigbee2MQTT state, no logging. `src/core/index.ts` is its public surface and it can be
  tested without a runtime.
- **The runtime.** `src/execution/` (command transport, capability cache, palette cycle),
  `src/state/`, `src/extension/` and `src/diagnostics/` own Zigbee2MQTT and Home Assistant and call
  into `src/core/`, never the reverse.

Everything still ships as the single `dist/universal-light-effects.mjs` bundle; `test/modules.test.ts`
enforces the boundary.
