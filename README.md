# Zigbee2MQTT Universal Light Effects

A TypeScript Zigbee2MQTT external extension providing a consistent, device-independent lighting effects interface with dynamic capability discovery, firmware compatibility overrides, optimized Zigbee group execution, and logical effect state normalization.

## Features

- **Universal Effects Interface**: Exposes the same 19 effects (`cosmos`, `underwater`, `sunbeam`, `enchant`, `sunset`, `sunrise`, `candle`, `fireplace`, `sparkle`, `opal`, `glisten`, `colorloop`, `blink`, `breathe`, `okay`, `christmas`, `halloween`, `patriotic`, and `prism`) to Home Assistant for every supported light and light group, alongside any effects the device already exposes.
- **Dynamic Capability Discovery & Firmware Overrides**: Inspects Zigbee2MQTT exposes and metadata dynamically, with narrow version-aware overrides (including Philips Hue `9290012573A` firmware `< 1.122.2`).
- **6-Tier Effect Resolution**: Resolves each request in priority order: native effect → compatible native substitute → static RGB → tunable-white color temperature → brightness-only → on/off-only.
- **User Parameter Precedence**: Explicit user colors (RGB, XY, HS, hex, and color temperature), brightness, and transition always override effect defaults and disable random palette selection for that request.
- **Group Optimization & Deduplication**: Partitions mixed groups into compatible execution sets, uses native Zigbee groupcast commands whenever safe, keeps random palette selection group-consistent by default, and eliminates redundant commands without breaking explicit restarts.
- **Logical Effect State Normalization**: Preserves the user's requested logical effect in Home Assistant via Zigbee2MQTT's `adjustMessageBeforePublish` hook without mutating internal physical device state or causing MQTT loops.
- **Animated Palettes, Nothing Else**: Every effect is a single static command except `christmas`, `halloween`, `patriotic`, and `prism`, which cycle each bulb through a palette on its own random 1–30 minute schedule. `effect_color`, `effect_speed`, and `effect_mode` let an automation supply any colour scheme at any pace. No flickering, and no periodic colour or brightness updates for any other effect.

## Architecture & API Investigation

See [docs/z2m-api-investigation.md](./docs/z2m-api-investigation.md) for the full Zigbee2MQTT 2.x external extension API analysis, hook usage, and documented limitations.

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

### Animated palette effects (`christmas`, `halloween`, `patriotic`, `prism`)

Four effects cycle their palette instead of sending a single static command. A request gives each
bulb a random colour from the palette, then lets it wait a random 1–30 minutes before fading to
another colour from that palette over a 15–30 second `transition`, and repeats indefinitely. The
next colour is always a palette colour other than the one the bulb is showing, so `christmas` (two
colours) simply alternates, `halloween` and `patriotic` never repeat a colour back to back, and
`prism` cycles the complete 12-hue pure colour wheel by default.

| Effect | Palette |
| --- | --- |
| `christmas` | red, green |
| `halloween` | slime green, purple, orange |
| `patriotic` | red, white, blue |
| `prism` | 12 pure hues — red, orange, yellow, chartreuse, green, spring green, cyan, azure, blue, violet, magenta, rose — or the request's `effect_color` |

```bash
mosquitto_pub -t 'zigbee2mqtt/Christmas Tree/universal_effect' -m '{"effect": "christmas"}'
mosquitto_pub -t 'zigbee2mqtt/Porch Light/universal_effect' -m '{"effect": "halloween"}'
mosquitto_pub -t 'zigbee2mqtt/TV Lamp/universal_effect' \
  -m '{"effect": "prism", "effect_speed": 0.8, "effect_color": ["#ff2d55", [40, 90, 255], "#ffe066"]}'
```

Every animated effect accepts the same three settings, so an automation can steer a built-in palette
as easily as `prism`:

| Setting | Meaning |
| --- | --- |
| `effect_color` | 2–16 colours replacing the palette, each `[r, g, b]`, `{"r": 40, "g": 90, "b": 255}`, or a `#rrggbb` hex string. |
| `effect_speed` | Hue-style speed (`0`–`1`, default `0.5`): `0` is slowest, `1` is fastest. It scales the dwell and the fade — `0.5` keeps the 1–30 minute dwell and 15–30 second fade, `0` stretches them to a quarter speed, `1` runs them four times faster. Out-of-range numbers are clamped. On a native or substituted Hue effect it is also sent to the bulb as `effect_speed`, so the bulb's own animation keeps pace. |
| `effect_mode` | `random` (default) picks any palette colour other than the current one; `sequence` walks the palette in order and wraps. |

A malformed setting is logged and the request sends nothing, so a broken automation can never leave
the bulbs on a half-applied scheme. These keys are consumed by the extension and never forwarded to
the bulb as light command properties.

- Every bulb keeps its own start colour and its own schedule, so a group does not flip in lockstep.
  Group-consistent palette selection does not apply to animated palettes.
- Every animated palette defaults to 100% brightness. Pass `brightness` (0–254) or
  `brightness_pct` (0–100) with the request to dim it; the override survives every cycle step, on a
  static colour or a native Hue effect alike.
- On Philips Hue the bulb's own dynamic effect supplies the motion while the extension supplies the
  colour. `prism` runs the bulb's native `prism` effect on current firmware; legacy `9290012573A`
  firmware cannot tint `prism`, so it substitutes a native `opal` through the firmware override.
  `christmas` and `patriotic` run a native `sparkle`, `halloween` a native `fireplace`, and each new
  palette colour re-tints that effect. Bulbs without a colour-modifiable native effect keep the
  static-colour cycle. Enable the device's `hue_native_control` option so the effect, colour, and
  `effect_speed` arrive as one atomic command; `effect_color_mode` can stay at its default `stop`
  because the extension re-sends the effect with every colour.
-   The Hue names are easy to confuse. Zigbee2MQTT's `effect_color_mode` is a **per-device option**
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
- Adding another palette effect is one entry in `EFFECT_PALETTES`, one description, and one name in
  `ANIMATED_EFFECT_NAMES` (`src/constants/index.ts`).

### Optional Configuration

Place `universal_effects.json` inside your Zigbee2MQTT data directory (or set `Z2M_UNIVERSAL_EFFECTS_CONFIG=/path/to/config.json`) so Zigbee2MQTT's strict `configuration.yaml` schema validator stays happy:

```json
{
  "enabled": true,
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
          {"strategy": "static_rgb", "outcome": "rejected", "reason": "The device has no color capability, so no static color can be set."},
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
