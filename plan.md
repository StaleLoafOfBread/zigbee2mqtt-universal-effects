# Project: Zigbee2MQTT Universal Light Effects

## 1. Overview

Create a Zigbee2MQTT external extension that provides a consistent, device-independent effects interface for supported Zigbee lights.

The extension exposes a universal list of lighting effects regardless of the underlying bulb manufacturer or capabilities. When a user requests an effect, the extension determines the best way to reproduce it using the device's actual capabilities.

The goal is to let Home Assistant users request the same effect across different manufacturers without needing to know which effects each individual bulb supports.

For example:

```yaml
action: light.turn_on
target:
    entity_id: light.living_room
data:
    effect: cosmos
```

The user should be able to use `cosmos` regardless of whether the target is a newer Philips Hue bulb, an older Hue bulb, an IKEA bulb, or another supported Zigbee light.

The extension handles compatibility and translation internally.

### Primary goals

- Expose a consistent universal effects list.
- Prefer native effects whenever possible.
- Detect device capabilities dynamically.
- Handle known firmware-specific compatibility issues.
- Translate unsupported effects into the best available approximation.
- Respect explicitly supplied user colors and other parameters.
- Minimize Zigbee traffic through group addressing and command deduplication.
- Maintain accurate logical effect state in Home Assistant.
- Avoid modifying Zigbee2MQTT core.
- Avoid requiring a device-specific compatibility matrix for every supported bulb.

### Explicit non-goals

- Implementing software-generated animations.
- Periodically sending color or brightness updates to simulate effects.
- Maintaining a separate animation engine.
- Replacing normal Zigbee2MQTT light control.
- Requiring users to configure every individual bulb manually.

The extension must not generate software-based flickering, color cycling, brightness oscillation, or other periodic lighting effects.

---

## 2. Architecture

### Preferred implementation

Implement the functionality as a Zigbee2MQTT external extension.

The extension should operate as close to Zigbee2MQTT's device-control and state-reporting layers as the supported extension API allows.

Do not fork Zigbee2MQTT core.

### API investigation requirement

Before implementing the actual functionality, investigate the current Zigbee2MQTT external extension API and determine whether it supports:

1. Receiving or intercepting light control requests.
2. Modifying or translating effect commands before they reach a device.
3. Sending native Zigbee group commands.
4. Accessing device metadata, exposes, and converter capabilities.
5. Observing device state reports.
6. Normalizing state before normal MQTT state publication.
7. Exposing a universal effects list to Home Assistant.
8. Maintaining separate logical state without interfering with normal device state.

Do not assume these capabilities exist simply because they would be convenient.

Document the API limitations and identify the supported implementation mechanism for each requirement.

### Companion integration

If the external extension cannot expose the universal effect list directly to Home Assistant, investigate the supported alternatives.

Potential approaches include:

- An external converter that exposes the universal effects.
- A supported Zigbee2MQTT integration mechanism.
- A companion Home Assistant integration, if necessary.

The preferred result is still a single user-facing effect interface that works naturally with standard Home Assistant light actions.

Avoid introducing a separate MQTT middleware service unless the supported extension mechanisms make it unavoidable.

### Preserve normal light functionality

The extension must not indiscriminately intercept or replace ordinary light commands.

Normal operations must continue working:

- On/off.
- Brightness.
- RGB color.
- XY color.
- HS color.
- Color temperature.
- Transition.
- Other supported light properties.

Only translate effect-related behavior and the parameters necessary to implement the selected effect.

---

## 3. Universal Effects Interface

Expose the same universal effects list for every supported light.

The initial list is:

```text
cosmos
underwater
sunbeam
enchant
sunset
sunrise
candle
fireplace
sparkle
opal
glisten
colorloop
blink
breathe
okay
```

The universal effects list should not be restricted based on the native capabilities of an individual bulb.

Instead, the extension resolves each requested effect into the best available device-specific implementation.

The user should not need to know whether the requested effect is native, substituted, or approximated.

### Effect request format

The intended user-facing interface is:

```yaml
action: light.turn_on
target:
    entity_id: light.living_room
data:
    effect: cosmos
```

A request may also include additional light properties:

```yaml
action: light.turn_on
target:
    entity_id: light.living_room
data:
    effect: cosmos
    rgb_color: [255, 0, 0]
    brightness_pct: 75
    transition: 2
```

The extension must preserve and correctly interpret these additional parameters.

---

## 4. Dynamic Device Capability Discovery

The extension must discover device capabilities dynamically rather than relying on a comprehensive hardcoded compatibility matrix.

Use Zigbee2MQTT's existing device and converter information wherever possible.

Relevant information includes:

- Manufacturer.
- Model ID.
- Firmware version.
- Supported exposes.
- Supported effect values.
- Supported color modes.
- RGB/XY/HS capabilities.
- Color-temperature range.
- Brightness support.
- Device and group membership.
- Relevant converter metadata.

### Native effect discovery

Use the original converter's effect exposes to determine which native effects a device claims to support.

Do not replace or discard the original effect information.

The extension should retain the distinction between:

- Effects advertised by the converter.
- Effects known to work on the actual device.
- Effects known to be unsupported or broken on particular firmware.

### Compatibility overrides

Some devices advertise effects that their firmware cannot actually execute.

A narrow compatibility override mechanism is required for these cases.

Overrides should be keyed by relevant attributes, such as:

- Manufacturer.
- Model.
- Firmware version.
- Effect name.

Avoid creating a large manually maintained device matrix when capability discovery can provide the same information.

Overrides should only correct known discrepancies between advertised and actual behavior.

### Example: Legacy Philips Hue

Older Philips Hue bulbs using model `9290012573A` and firmware earlier than `1.122.2` advertise a larger effect list than they can reliably execute.

Known unsupported effects include:

- `cosmos`
- `underwater`
- `sunbeam`
- `enchant`
- `sunset`
- `sunrise`

These effects may be silently ignored by the bulb.

The compatibility layer should recognize this specific limitation and avoid attempting the unsupported native effect.

The device's genuinely supported native effects include:

- `candle`
- `fireplace`
- `sparkle`
- `opal`
- `glisten`
- `colorloop`

The override mechanism must be version-aware so newer firmware is not unnecessarily restricted.

---

## 5. Effect Resolution

When an effect is requested, resolve it using the following priority order.

### Resolution priority

1. Native requested effect.
2. Compatible alternate native effect.
3. Static RGB color and brightness.
4. Tunable-white color temperature and brightness.
5. Brightness-only approximation.
6. On/off-only approximation.

No software-generated animation fallback is permitted.

### 5.1 Native requested effect

If the device genuinely supports the requested effect and it is not known to be broken, use it directly.

Preserve any additional user-supplied parameters the device supports.

### 5.2 Alternate native effect

If the requested effect is unavailable, identify a suitable native substitute.

A substitute should approximate the intended appearance of the requested effect.

If the device supports changing color while a native effect is running, apply the appropriate palette color or explicitly supplied user color.

Do not assume every native effect supports color modification. Verify actual device behavior.

### 5.3 Static RGB fallback

If no suitable native effect is available, use a static RGB color and brightness approximation.

The extension may select one color from the effect's palette.

Selection modes:

- `random`: Select one palette color per effect request.
- `first`: Always select the first palette color.

Do not implement cycling or periodic color changes.

### 5.4 Tunable-white fallback

If RGB color is unavailable, use the effect's configured color temperature and brightness approximation.

Clamp the requested temperature to the device's supported range.

Convert Kelvin to the units expected by the Zigbee2MQTT converter.

### 5.5 Brightness-only fallback

If color temperature and color are unavailable, use the effect's configured brightness approximation.

### 5.6 On/off-only fallback

If brightness is also unavailable, use the best possible on/off approximation.

Do not generate repeated on/off commands to simulate an animation.

---

## 6. User-Supplied Parameter Precedence

Effect definitions provide defaults, not restrictions.

Explicit user-supplied parameters must always take precedence over effect defaults.

This is particularly important for color.

### Color selection priority

Resolve color in the following order:

1. Explicit user-supplied color.
2. Effect-specific default palette.
3. Random selection from the effect's palette, if configured.
4. Device-specific approximation if the requested color cannot be reproduced.

### Example

The user requests:

```yaml
action: light.turn_on
target:
    entity_id: light.living_room
data:
    effect: cosmos
    rgb_color: [255, 0, 0]
```

The default `cosmos` palette contains purple and blue.

However, the bulb must use red because the user explicitly supplied it.

The extension must not replace the user's red with a default purple or blue.

### Supported color representations

Respect the color representations supported by the existing Zigbee2MQTT interface:

- RGB.
- XY.
- HS.
- Hexadecimal, if supported by the integration interface.
- Color temperature, where applicable.

Use existing Zigbee2MQTT color conversion functionality wherever possible.

Avoid implementing competing color conversion logic unnecessarily.

### Native effects and substitutions

When using a native effect or alternate native effect:

- Apply the explicitly supplied color if the device supports changing color alongside that effect.
- Never apply the effect's default palette when the user explicitly supplied a color.
- If the native effect cannot accept the requested color, determine whether another rendering strategy can honor it.
- Prefer honoring the user's explicit color over using a native substitute that ignores it.

### Static fallbacks

For static RGB fallbacks, use the exact requested color when supported.

For tunable-white devices, RGB cannot be reproduced. Use the best available temperature and brightness approximation.

Do not silently claim that an unsupported RGB color was applied.

### Random selection

Random palette selection must only occur when the user did not explicitly supply a color.

An explicit user color disables random palette selection for that request.

### Color persistence

A user-supplied color applies to the current effect request only.

It must not permanently overwrite the effect's configured default palette.

A subsequent request without an explicit color should return to the configured palette and selection strategy.

### Other user-supplied parameters

The same general precedence principle applies to other supported parameters.

For example:

- Explicit brightness overrides the effect's default brightness.
- Explicit color temperature overrides the effect's default temperature when applicable.
- Explicit transition overrides a configured default transition.

Do not discard user parameters simply because the request also includes an effect.

---

## 7. Effect Definitions and Palettes

Effect definitions should be data-driven rather than scattered throughout the implementation.

Each effect should define:

- Its default palette.
- Default brightness.
- Default color temperature.
- Preferred native substitutions.
- Optional selection strategy.
- Relevant metadata for diagnostics.

### 7.1 Native substitutions

Initial preferred substitutions for legacy Hue devices:

| Requested effect | Native substitute | Intended palette |
|---|---|---|
| cosmos | candle | Purple, blue, violet |
| underwater | glisten | Cyan, deep blue, teal |
| sunbeam | candle | Gold, amber, warm white |
| enchant | opal | Purple, magenta, violet |
| sunset | fireplace | Orange, red, amber |
| sunrise | candle | Peach, gold, warm orange |

These are preferences, not guarantees.

Verify that the substitute is supported and can accept color changes when required.

If it cannot, use the next available fallback.

### 7.2 Static RGB palettes

RGB values use the range 0–255.

| Effect | Colors | Default brightness |
|---|---|---:|
| cosmos | `[55,20,145]`, `[110,25,190]`, `[30,50,175]` | 70% |
| underwater | `[0,110,255]`, `[0,190,210]`, `[0,70,200]` | 75% |
| sunbeam | `[255,195,75]`, `[255,165,45]`, `[255,220,120]` | 90% |
| enchant | `[175,45,235]`, `[235,65,175]`, `[95,55,225]` | 75% |
| sunset | `[255,85,25]`, `[255,120,40]`, `[220,50,45]` | 65% |
| sunrise | `[255,145,55]`, `[255,185,95]`, `[255,115,45]` | 80% |
| candle | `[255,147,41]`, `[255,125,25]` | 55% |
| fireplace | `[255,72,12]`, `[255,105,20]`, `[230,45,8]` | 65% |
| sparkle | `[255,230,180]`, `[220,235,255]`, `[255,210,145]` | 85% |
| opal | `[150,225,255]`, `[215,165,255]`, `[255,185,220]` | 80% |
| glisten | `[255,220,150]`, `[200,230,255]`, `[255,235,195]` | 85% |

Palette selection configuration:

```yaml
palette_selection:
    strategy: random
    group_consistent: true
```

Supported strategies:

- `random`
- `first`

There must not be a `cycle` strategy.

### 7.3 Color-temperature fallbacks

| Effect | Temperature | Default brightness |
|---|---:|---:|
| cosmos | 4500K | 45% |
| underwater | 5500K | 60% |
| sunbeam | 2700K | 90% |
| enchant | 3200K | 55% |
| sunset | 2000K | 55% |
| sunrise | 2400K | 75% |
| candle | 2000K | 45% |
| fireplace | 2000K | 55% |
| sparkle | 3500K | 85% |
| opal | 4200K | 75% |
| glisten | 3800K | 80% |

Temperature values must be clamped to the device's supported range.

---

## 8. Group Execution and Zigbee Traffic Optimization

Group optimization is a core requirement, not an optional performance improvement.

The extension should minimize Zigbee traffic by using native Zigbee group addressing whenever compatible devices can share the same command.

The extension must resolve the effect for the group before deciding how to execute it.

### 8.1 Execution strategy

For each request:

1. Identify the target devices.
2. Discover their capabilities.
3. Resolve the requested effect and user parameters for each device.
4. Generate the required physical command for each device.
5. Group devices with compatible command requirements.
6. Send one group-addressed command per compatible execution set where possible.
7. Send individual commands only for exceptions.

### 8.2 Compatible command sets

Devices can share a group command when they can use the same operation and payload.

Examples:

| Situation | Execution strategy |
|---|---|
| All bulbs support the requested native effect | One native group command |
| All bulbs support the same native substitute | One substitute group command |
| All bulbs need the same static RGB fallback | One group color command |
| All bulbs need the same color-temperature fallback | One group color-temperature command |
| Some bulbs use native effects and others use static fallbacks | Partition into compatible groups |
| Some bulbs require different colors, brightness, or effect commands | Separate commands for exceptions |

Command compatibility should be based on the actual resolved command, not merely the requested universal effect.

### 8.3 User-supplied colors in groups

Explicit user-supplied colors apply to the entire group.

For example:

```yaml
action: light.turn_on
target:
    entity_id: light.living_room
data:
    effect: cosmos
    rgb_color: [255, 0, 0]
```

Every compatible bulb should use red.

The extension must not independently select random colors for individual bulbs.

If all bulbs can receive the same red command, send one group command.

If some bulbs cannot reproduce RGB, partition them into the appropriate fallback group.

### 8.4 Random palette selection in groups

When no explicit color is supplied, select one palette color per group request by default.

Reuse that selected color across compatible group members.

For example, if `cosmos` selects `[55,20,145]`, all compatible static-fallback bulbs should receive that same color.

This avoids unnecessary command variation and keeps the group visually consistent.

An optional configuration may allow per-device random selection, but the default must be group-consistent.

### 8.5 Actual Zigbee group addressing

Distinguish between:

- Zigbee groups: actual Zigbee group addressing.
- Zigbee2MQTT groups: logical groups exposed through Zigbee2MQTT.

Do not assume that sending one MQTT request to a Zigbee2MQTT group automatically results in one Zigbee group transmission.

Investigate how the supported Zigbee2MQTT API sends group-addressed commands.

Use actual Zigbee group commands whenever supported for the required operation.

If group addressing is unavailable or inappropriate, use the most efficient supported alternative.

### 8.6 Group membership and capability differences

Do not assume that every member of a Zigbee group has identical capabilities.

A group may contain:

- Newer Hue bulbs.
- Legacy Hue bulbs.
- IKEA RGB bulbs.
- Tunable-white-only bulbs.
- Other manufacturers' lights.

Partition the group into compatible execution sets.

Do not send an effect command to a bulb known to ignore it merely because another bulb in the group supports it.

### 8.7 Command deduplication

Avoid sending redundant commands when safe.

For example:

- Do not resend a brightness value that is already correct unless necessary.
- Do not send duplicate color commands to the same device.
- Avoid issuing separate commands when a single group command can achieve the same result.
- Avoid unnecessary state-changing commands when the requested state is already satisfied.

Deduplication must not interfere with effect restart semantics. If the user explicitly requests restarting an effect, the extension must be able to execute that request.

### 8.8 Individual state tracking

Even when a single group command controls multiple bulbs, maintain logical state separately for every device.

A bulb may be:

- Unavailable.
- Unresponsive.
- Running a different physical effect.
- Using a different fallback.
- Manually controlled after the group command.

A successful group command must not automatically imply that every member is confirmed to be running the requested effect.

---

## 9. Logical Effect State Normalization

The extension must distinguish between the effect the user requested and the physical effect the bulb is actually executing.

This is essential for compatibility substitutions.

For example:

- User requests `cosmos`.
- Legacy Hue cannot execute `cosmos`.
- Extension starts the native `candle` effect.
- Bulb reports `candle`.
- Home Assistant should continue displaying `cosmos`.

The user's requested logical effect must remain visible even when the device reports a different physical effect.

### 9.1 Separate logical and physical state

Track at least:

```text
requested_effect
physical_effect
rendering_strategy
selected_color
selected_brightness
selected_color_temperature
command_status
```

Definitions:

- `requested_effect`: The universal effect requested by the user.
- `physical_effect`: The native effect actually running on the device, if any.
- `rendering_strategy`: Native, native substitution, static RGB, color temperature, brightness-only, or on/off.
- `selected_color`: The color used by the resolved command, if applicable.
- `selected_brightness`: The resolved brightness.
- `selected_color_temperature`: The resolved temperature, if applicable.
- `command_status`: Pending, sent, confirmed, failed, or unknown.

### 9.2 Normalize device-reported effects

When a device reports its physical effect, the extension should preserve the logical requested effect in the Home Assistant-facing state.

Example:

```text
Requested: cosmos
Physical: candle
Reported to Home Assistant: cosmos
```

This normalization should happen before normal Zigbee2MQTT state MQTT publication if the supported API permits it.

### 9.3 Do not overwrite actual device state

Logical effect state and physical device state must remain distinct internally.

Do not falsify the internal physical state merely to make Home Assistant display the requested effect.

The extension should be able to diagnose both values.

### 9.4 Distinguishing command echoes from manual commands

The extension must distinguish reports caused by its own commands from genuine external changes.

Internal command echoes must not clear the logical effect.

However, a user manually changing the bulb through another interface should update or clear the logical effect as appropriate.

Do not rely exclusively on a simple timing window to identify command echoes.

Use the best available combination of:

- Expected command values.
- Device reports.
- Command tracking.
- State comparisons.
- Supported Zigbee2MQTT event information.

If the extension API does not provide enough information to reliably distinguish these cases, document the limitation and implement the safest supported behavior.

### 9.5 Manual commands

A manual change to a relevant physical property should update the logical effect state.

For example:

- A user selects another native effect.
- A user manually changes the color.
- A user turns the bulb off.
- A user changes the brightness independently.

The extension should not continue reporting an effect that is no longer meaningfully active.

Do not clear the logical effect merely because the device reports the physical substitute effect started by the extension itself.

### 9.6 State publication API limitations

Verify whether the extension API supports state normalization before normal MQTT publication.

If it does not, investigate a separate logical-state reporting mechanism.

Do not blindly overwrite the normal Zigbee2MQTT state topic.

Do not create MQTT feedback loops.

The implementation must preserve a clear distinction between:

- Device-reported physical state.
- Extension-maintained logical effect state.
- Home Assistant-facing effect state.

### 9.7 Restart and availability

Do not assume an effect remains active after an extension or Zigbee2MQTT restart.

If the physical state cannot be confirmed, report the logical effect as unknown or inactive rather than claiming it is running.

When a device becomes unavailable, do not report it as actively executing an effect.

Restore logical state only when it can be reconciled with actual device state or a documented persistence mechanism.

### 9.8 State normalization tests

Test:

- Native effect requested and reported.
- Native substitute requested and reported.
- Static RGB fallback.
- Color-temperature fallback.
- Device reports a physical effect different from the requested effect.
- Internal command echo does not clear logical state.
- External manual effect change updates logical state.
- External manual color change updates logical state.
- Device turns off.
- Device becomes unavailable.
- Zigbee2MQTT restarts.
- Extension restarts.
- Group command with different physical implementations across members.

---

## 10. Manual Commands and State Changes

The extension must preserve normal Zigbee2MQTT behavior.

When a user sends a new command that is not an effect request, process it normally.

Relevant changes may invalidate the currently active logical effect.

Examples:

- Changing color manually.
- Changing brightness manually.
- Changing color temperature manually.
- Turning the light off.
- Selecting a different native effect.

The extension should clear or update logical effect state when the new command replaces the effect's intended appearance.

However, it must not mistake its own fallback commands for manual user changes.

Use command tracking and expected state to distinguish internal execution from external control.

An explicit new effect request should always be allowed to replace the existing logical effect.

---

## 11. Configuration

Configuration should provide sensible defaults and avoid requiring users to configure individual devices.

Potential configuration:

```yaml
universal_effects:
    enabled: true

    palette_selection:
        strategy: random
        group_consistent: true

    group_optimization:
        enabled: true
        prefer_zigbee_group_commands: true
        deduplicate_commands: true

    state_normalization:
        enabled: true

    compatibility_overrides:
        enabled: true

    logging:
        level: info
```

The exact configuration format should follow Zigbee2MQTT external extension conventions.

### Optional per-device overrides

Allow narrowly scoped user overrides where necessary.

Examples:

- Force a native effect to be treated as unsupported.
- Specify a preferred native substitute.
- Override a device's color capabilities when discovery is incorrect.
- Change palette selection behavior for a particular device or group.

Do not make ordinary operation depend on these overrides.

---

## 12. Diagnostics and Logging

Provide enough diagnostic information to understand how an effect request was resolved.

For each request, log:

- Requested effect.
- Target device or group.
- Discovered capabilities.
- Compatibility overrides applied.
- Selected rendering strategy.
- Native effect or substitute selected.
- Whether user-supplied color took precedence.
- Selected palette color, if applicable.
- Group execution sets.
- Whether Zigbee group addressing was used.
- Number of commands sent.
- State normalization result.
- Command failures.

Example:

```text
Universal Effects:
    Request: cosmos
    Target: Living Room

    Devices:
        Hue Bulb A:
            Strategy: native substitution
            Physical effect: candle

        Hue Bulb B:
            Strategy: native substitution
            Physical effect: candle

        IKEA Bulb C:
            Strategy: static RGB
            Color: [55, 20, 145]

    Execution:
        Zigbee group command: 1
        Individual commands: 1

    Logical effect:
        cosmos
```

Avoid excessive logging during normal operation.

Provide a debug mode for detailed command-resolution information.

---

## 13. Suggested Project Structure

The implementation should be modular.

An initial structure could look like:

```text
universal-light-effects/
    index.js

    src/
        effects/
            definitions.js
            palettes.js
            substitutions.js

        capabilities/
            discovery.js
            overrides.js

        resolution/
            resolver.js
            color.js

        execution/
            executor.js
            grouping.js
            deduplication.js

        state/
            logical-state.js
            normalization.js

        config/
            defaults.js
            validation.js

        diagnostics/
            logger.js

    test/
        capabilities.test.js
        resolver.test.js
        color.test.js
        grouping.test.js
        execution.test.js
        state.test.js
        compatibility.test.js
```

This is a suggested organization, not a requirement to create unnecessary abstractions.

Do not create an animation manager, animation scheduler, or periodic update loop.

---

## 14. Testing Requirements

Testing should cover both effect resolution and actual command behavior.

### 14.1 Capability discovery

- Device with all requested native effects.
- Device with only a subset of native effects.
- Device with no native effects.
- Device with RGB/XY support.
- Device with color-temperature-only support.
- Device with brightness-only support.
- Device with an unsupported or unknown capability.
- Device with misleading effect exposes.
- Firmware-specific compatibility override.

### 14.2 Effect resolution

- Requested native effect.
- Native substitution.
- Static RGB fallback.
- Tunable-white fallback.
- Brightness-only fallback.
- On/off-only fallback.
- Unsupported effect name.
- Device with no viable rendering capability.

### 14.3 User parameters

- Effect request without color.
- Effect request with RGB.
- Effect request with XY.
- Effect request with HS.
- Effect request with color temperature.
- User color overrides default palette.
- User color overrides random palette selection.
- User color is honored when using a native substitute.
- Unsupported RGB color on a tunable-white device.
- User brightness overrides default effect brightness.
- User transition is preserved.
- Subsequent request without color returns to default palette behavior.

### 14.4 Group optimization

- All devices support the same native effect.
- All devices use the same native substitute.
- All devices use the same static RGB fallback.
- All devices use the same color-temperature fallback.
- Mixed native and fallback devices.
- Mixed RGB and tunable-white devices.
- User-supplied color across a mixed group.
- Random palette selection happens once per group request.
- Group command is used when possible.
- Individual commands are limited to exceptions.
- Duplicate commands are eliminated where safe.
- Explicit effect restart still works.
- Logical state is tracked independently per device.
- Unavailable group members are handled correctly.

### 14.5 State normalization

- Requested effect differs from physical effect.
- Device report does not overwrite logical effect.
- Internal command echoes do not clear logical state.
- Manual commands update logical state.
- Device off clears active effect.
- Device unavailable does not appear active.
- Restart does not falsely restore an unconfirmed effect.

### 14.6 No-animation requirement

Verify that the implementation contains:

- No periodic color updates.
- No periodic brightness updates.
- No software flickering.
- No software color cycling.
- No animation timers.
- No repeated on/off commands to simulate effects.

---

## 15. Acceptance Criteria

The project is considered successful when:

1. Every supported light exposes the same universal effect list.
2. A user can request any universal effect without knowing the bulb's native capabilities.
3. Native effects are used whenever genuinely supported.
4. Known firmware compatibility issues are handled correctly.
5. Unsupported effects resolve to the best available approximation.
6. User-supplied colors always take precedence over effect palettes.
7. User-supplied brightness and other supported parameters are preserved.
8. Random palette selection happens once per request, not continuously.
9. Group requests use actual Zigbee group commands whenever compatible and supported.
10. Mixed groups are partitioned into compatible execution sets.
11. Individual commands are used only when necessary.
12. Logical effect state remains accurate even when a physical substitute is running.
13. Manual changes correctly update logical effect state.
14. Normal Zigbee2MQTT light control remains unaffected.
15. No software-generated animations or periodic updates are implemented.
16. The implementation does not require a Zigbee2MQTT core fork.

---

## 16. Development Instructions

Before implementing the resolver or command execution logic:

1. Inspect the current Zigbee2MQTT external extension API.
2. Inspect how Zigbee2MQTT exposes device effect capabilities.
3. Inspect how native light effect commands are translated into Zigbee commands.
4. Determine how actual Zigbee group commands can be issued through supported APIs.
5. Determine whether device state can be normalized before MQTT publication.
6. Determine how a universal effects list can be exposed to Home Assistant.
7. Document any limitations and select supported alternatives.

Do not invent extension hooks or assume internal APIs are stable.

Prefer public, supported interfaces.

Implement and test the smallest viable proof of concept before building the full resolver.

The proof of concept should demonstrate:

- Receiving a universal effect request.
- Discovering a device's capabilities.
- Resolving an effect.
- Sending the correct native or fallback command.
- Preserving user-supplied color.
- Using group addressing where possible.
- Maintaining the requested logical effect in reported state.

Only after these behaviors are verified should the remaining effects and compatibility rules be implemented.

## Final Design Principle

The user interacts with a universal effects interface.

The extension is responsible for translating that request into the best available physical behavior for each bulb, while preserving user intent, minimizing Zigbee traffic, and accurately reporting the logical effect.

**Effect definitions provide defaults. User parameters take precedence. Device capabilities determine execution. Group compatibility determines command delivery. Logical state preserves what the user actually requested.**

No software-generated animations are required or permitted in this initial implementation.
