# Zigbee2MQTT Universal Light Effects

A TypeScript Zigbee2MQTT external extension providing a consistent, device-independent lighting effects interface with dynamic capability discovery, firmware compatibility overrides, optimized Zigbee group execution, and logical effect state normalization.

## Features

- **Universal Effects Interface**: Exposes the same 15 effects (`cosmos`, `underwater`, `sunbeam`, `enchant`, `sunset`, `sunrise`, `candle`, `fireplace`, `sparkle`, `opal`, `glisten`, `colorloop`, `blink`, `breathe`, and `okay`) to Home Assistant for every supported light and light group.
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

## Development

```bash
npm run typecheck
npm test
npm run build
```
