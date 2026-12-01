# Zigbee2MQTT Universal Light Effects

A TypeScript Zigbee2MQTT external extension providing a consistent, device-independent lighting effects interface with dynamic capability discovery, firmware compatibility overrides, optimized Zigbee group execution, and logical effect state normalization.

## Features

- **Universal Effects Interface**: Exposes the same 15 effects (`cosmos`, `underwater`, `sunbeam`, `enchant`, `sunset`, `sunrise`, `candle`, `fireplace`, `sparkle`, `opal`, `glisten`, `colorloop`, `blink`, `breathe`, and `okay`) to Home Assistant for every supported light and light group, alongside any effects the device already exposes.
- **Dynamic Capability Discovery & Firmware Overrides**: Inspects Zigbee2MQTT exposes and metadata dynamically, with narrow version-aware overrides (including Philips Hue `9290012573A` firmware `< 1.122.2`).
- **6-Tier Effect Resolution**: Resolves each request in priority order: native effect → compatible native substitute → static RGB → tunable-white color temperature → brightness-only → on/off-only.
- **User Parameter Precedence**: Explicit user colors (RGB, XY, HS, hex, and color temperature), brightness, and transition always override effect defaults and disable random palette selection for that request.
- **Group Optimization & Deduplication**: Partitions mixed groups into compatible execution sets, uses native Zigbee groupcast commands whenever safe, keeps random palette selection group-consistent by default, and eliminates redundant commands without breaking explicit restarts.
- **Logical Effect State Normalization**: Preserves the user's requested logical effect in Home Assistant via Zigbee2MQTT's `adjustMessageBeforePublish` hook without mutating internal physical device state or causing MQTT loops.
- **Zero Software Animations**: No timers, no periodic color/brightness updates, and no repeated on/off flickering.

## Architecture & API Investigation

See [docs/z2m-api-investigation.md](./docs/z2m-api-investigation.md) for the full Zigbee2MQTT 2.x external extension API analysis, hook usage, and documented limitations.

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

Zigbee2MQTT only republishes a discovery config when its payload changes, so a config that was
published before the extension was installed would never be patched. On start the extension
subscribes to the retained `homeassistant/light/+/+/config` topics and republishes each light config
with the patched payload, so an existing install activates on the first restart and no retained
topics need clearing.

### Which topic Home Assistant uses

Effects are accepted on both command topics, so an effect request never degrades into a plain
"turn on":

- `<base_topic>/<entity>[/<endpoint>]/universal_effect` — the clean path. Once the retained discovery
  config is patched, Home Assistant publishes here, and the extension sends exactly one translated
  command per compatible target.
- `<base_topic>/<entity>[/<endpoint>]/set` — Zigbee2MQTT's standard command topic. An effect request
  here is resolved the same way, but Zigbee2MQTT itself also processes the raw payload first, so the
  light can briefly receive an `effect` value its converter does not implement before the translated
  command arrives.

The patched discovery config rewrites the light's `command_topic` to the `universal_effect` topic, so
Home Assistant normally uses the clean path. To see which one your entity is using, read the retained
config that Home Assistant consumed:

```bash
mosquitto_sub -v -t 'homeassistant/light/+/+/config' -W 2 | grep command_topic
```

The line for your light ends in `/universal_effect` when it is patched, and in `/set` when Home
Assistant is still holding a config published before the extension was installed. On every start the
extension checks the retained light configs and republishes only the ones that still need patching,
and it patches outgoing ones as Zigbee2MQTT builds them, so restarting Zigbee2MQTT is enough to move
an existing entity across. Until then, effects keep working through the `/set` fallback above.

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
