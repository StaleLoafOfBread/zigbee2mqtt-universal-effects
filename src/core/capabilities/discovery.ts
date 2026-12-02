import {
    EXPOSE_NAMES,
    EXPOSE_TYPES,
    NON_COLOR_MODIFIABLE_NATIVE_EFFECT_SET,
    STOP_EFFECT_VALUE_SET,
    USER_OVERRIDE_ID_PREFIX,
    ZIGBEE_LIMITS,
} from "../../constants/index.js";
import type {ColorMode, ColorTempRange, CompatibilityOverrideRule, DeviceCapabilities} from "../../types/capabilities.js";
import type {DeviceOverrideConfig, UniversalEffectsConfig} from "../../types/config.js";
import type {Z2MDevice, Z2MExpose, Z2MGroup} from "../../types/z2m.js";
import type {DeviceIdentityForOverride} from "./overrides.js";
import {findMatchingCompatibilityOverrides, getUserDeviceOverride} from "./overrides.js";

interface ExtractedExposeCapabilities {
    isLight: boolean;
    supportsOnOff: boolean;
    supportsBrightness: boolean;
    supportsColorXY: boolean;
    supportsColorHS: boolean;
    supportsColorTemp: boolean;
    colorTempRange?: ColorTempRange;
    advertisedEffects: Set<string>;
    endpoints: Set<string>;
}

interface AppliedCapabilityOverrides {
    readonly appliedOverrides: readonly string[];
    readonly unsupportedEffects: ReadonlySet<string>;
    readonly colorModifiableEffects?: ReadonlySet<string>;
    readonly supportsColor?: boolean;
    readonly supportsColorTemp?: boolean;
    readonly supportsBrightness?: boolean;
}

function collectLightFeatures(features: readonly Z2MExpose[], acc: ExtractedExposeCapabilities): void {
    for (const feature of features) {
        if (feature.endpoint) {
            acc.endpoints.add(feature.endpoint);
        }

        switch (feature.name) {
            case EXPOSE_NAMES.STATE:
                acc.supportsOnOff = true;
                break;
            case EXPOSE_NAMES.BRIGHTNESS:
                acc.supportsBrightness = true;
                break;
            case EXPOSE_NAMES.COLOR_XY:
                acc.supportsColorXY = true;
                break;
            case EXPOSE_NAMES.COLOR_HS:
                acc.supportsColorHS = true;
                break;
            case EXPOSE_NAMES.COLOR_TEMP: {
                acc.supportsColorTemp = true;
                const minMireds = feature.value_min ?? ZIGBEE_LIMITS.DEFAULT_MIN_MIREDS;
                const maxMireds = feature.value_max ?? ZIGBEE_LIMITS.DEFAULT_MAX_MIREDS;
                acc.colorTempRange = {
                    minMireds: Math.min(minMireds, maxMireds),
                    maxMireds: Math.max(minMireds, maxMireds),
                };
                break;
            }
            case EXPOSE_NAMES.EFFECT:
                if (Array.isArray(feature.values)) {
                    for (const effect of feature.values) {
                        acc.advertisedEffects.add(effect);
                    }
                }
                break;
            default:
                break;
        }

        if (Array.isArray(feature.features)) {
            collectLightFeatures(feature.features, acc);
        }
    }
}

function extractExposeCapabilities(exposes: readonly Z2MExpose[]): ExtractedExposeCapabilities {
    const acc: ExtractedExposeCapabilities = {
        isLight: false,
        supportsOnOff: false,
        supportsBrightness: false,
        supportsColorXY: false,
        supportsColorHS: false,
        supportsColorTemp: false,
        advertisedEffects: new Set<string>(),
        endpoints: new Set<string>(),
    };

    for (const expose of exposes) {
        if (expose.endpoint) {
            acc.endpoints.add(expose.endpoint);
        }

        if (expose.type === EXPOSE_TYPES.LIGHT) {
            acc.isLight = true;
            if (Array.isArray(expose.features)) {
                collectLightFeatures(expose.features, acc);
            }
            continue;
        }

        if (
            expose.type === EXPOSE_TYPES.ENUM &&
            (expose.name === EXPOSE_NAMES.EFFECT || expose.property === EXPOSE_NAMES.EFFECT) &&
            Array.isArray(expose.values)
        ) {
            for (const effect of expose.values) {
                acc.advertisedEffects.add(effect);
            }
        }
    }

    return acc;
}

function addEffects(target: Set<string>, effects: readonly string[] | undefined): void {
    for (const effect of effects ?? []) {
        target.add(effect);
    }
}

/**
 * Applies built-in firmware rules followed by user overrides, last value wins, so capability
 * discovery never accumulates its own copy of override-merging logic.
 */
function applyCapabilityOverrides(
    friendlyName: string,
    matchingRules: readonly CompatibilityOverrideRule[],
    userOverride: DeviceOverrideConfig | undefined,
): AppliedCapabilityOverrides {
    const appliedOverrides: string[] = [];
    const unsupportedEffects = new Set<string>();
    let colorModifiableEffects: Set<string> | undefined;
    let supportsColor: boolean | undefined;
    let supportsColorTemp: boolean | undefined;
    let supportsBrightness: boolean | undefined;

    for (const rule of matchingRules) {
        appliedOverrides.push(rule.id);
        addEffects(unsupportedEffects, rule.unsupportedEffects);

        if (rule.colorModifiableEffects) {
            colorModifiableEffects ??= new Set<string>();
            addEffects(colorModifiableEffects, rule.colorModifiableEffects);
        }

        supportsColor = rule.overrideCapabilities?.supportsColor ?? supportsColor;
        supportsColorTemp = rule.overrideCapabilities?.supportsColorTemp ?? supportsColorTemp;
        supportsBrightness = rule.overrideCapabilities?.supportsBrightness ?? supportsBrightness;
    }

    if (userOverride) {
        appliedOverrides.push(`${USER_OVERRIDE_ID_PREFIX}${friendlyName}`);
        addEffects(unsupportedEffects, userOverride.unsupported_effects);

        if (userOverride.color_modifiable_effects) {
            colorModifiableEffects = new Set<string>(userOverride.color_modifiable_effects);
        }

        supportsColor = userOverride.supports_color ?? supportsColor;
        supportsColorTemp = userOverride.supports_color_temp ?? supportsColorTemp;
        supportsBrightness = userOverride.supports_brightness ?? supportsBrightness;
    }

    return {
        appliedOverrides,
        unsupportedEffects,
        colorModifiableEffects,
        supportsColor,
        supportsColorTemp,
        supportsBrightness,
    };
}

function deriveSupportedColorModes(
    supportsColorXY: boolean,
    supportsColorHS: boolean,
    supportsColorTemp: boolean,
    supportsBrightness: boolean,
    supportsOnOff: boolean,
): readonly ColorMode[] {
    const modes: ColorMode[] = [];
    if (supportsColorXY) {
        modes.push("xy");
    }
    if (supportsColorHS) {
        modes.push("hs");
    }
    if (supportsColorTemp) {
        modes.push("color_temp");
    }
    if (modes.length === 0 && supportsBrightness) {
        modes.push("brightness");
    }
    if (modes.length === 0 && supportsOnOff) {
        modes.push("onoff");
    }
    return modes;
}

function safeReadExposes(device: Z2MDevice): readonly Z2MExpose[] {
    if (!device.definition) {
        return [];
    }

    try {
        return device.exposes();
    } catch {
        const raw = device.definition.exposes;
        if (Array.isArray(raw)) {
            return raw;
        }
        return [];
    }
}

/**
 * Dynamically discovers a device's light and effect capabilities from Zigbee2MQTT exposes,
 * preserving the distinction between advertised effects, genuinely supported native effects,
 * and firmware/user-overridden unsupported effects.
 */
export function discoverDeviceCapabilities(
    device: Z2MDevice,
    config: UniversalEffectsConfig,
    groups: readonly Z2MGroup[] = [],
    customOverrideRules: readonly CompatibilityOverrideRule[] = [],
): DeviceCapabilities {
    const exposes = safeReadExposes(device);
    const extracted = extractExposeCapabilities(exposes);

    const identity: DeviceIdentityForOverride = {
        deviceId: device.ieeeAddr,
        friendlyName: device.name,
        manufacturer: device.zh.manufacturerName ?? device.definition?.vendor,
        modelId: device.zh.modelID,
        definitionModel: device.definition?.model,
        firmwareVersion: device.zh.softwareBuildID,
    };

    const overrides = applyCapabilityOverrides(
        identity.friendlyName,
        findMatchingCompatibilityOverrides(identity, config, customOverrideRules),
        getUserDeviceOverride(identity, config),
    );

    let supportsColorXY = extracted.supportsColorXY;
    let supportsColorHS = extracted.supportsColorHS;
    const supportsColorTemp = overrides.supportsColorTemp ?? extracted.supportsColorTemp;
    const supportsBrightness = overrides.supportsBrightness ?? extracted.supportsBrightness;

    if (overrides.supportsColor === false) {
        supportsColorXY = false;
        supportsColorHS = false;
    } else if (overrides.supportsColor === true && !supportsColorXY && !supportsColorHS) {
        supportsColorXY = true;
    }

    const supportsColor = overrides.supportsColor ?? (supportsColorXY || supportsColorHS);
    const advertisedEffects = [...extracted.advertisedEffects];
    const supportedNativeEffects = advertisedEffects.filter((effect) => !overrides.unsupportedEffects.has(effect));
    const unsupportedNativeEffects = advertisedEffects.filter((effect) => overrides.unsupportedEffects.has(effect));

    // Only color-capable lights can accept color alongside a native effect, and never for
    // effects known to ignore static colors (e.g., colorloop, blink, breathe, okay).
    const colorModifiableEffects = supportsColor
        ? supportedNativeEffects.filter((effect) => {
              if (NON_COLOR_MODIFIABLE_NATIVE_EFFECT_SET.has(effect)) {
                  return false;
              }
              // Stop values are commands, not effects to tint.
              if (STOP_EFFECT_VALUE_SET.has(effect)) {
                  return false;
              }
              return overrides.colorModifiableEffects ? overrides.colorModifiableEffects.has(effect) : true;
          })
        : [];

    const groupIds = groups.filter((group) => group.hasMember(device)).map((group) => group.ID);

    return {
        deviceId: device.ieeeAddr,
        friendlyName: device.name,
        manufacturer: identity.manufacturer,
        modelId: identity.modelId,
        definitionModel: identity.definitionModel,
        firmwareVersion: identity.firmwareVersion,
        isLight: extracted.isLight,
        supportsOnOff: extracted.supportsOnOff,
        supportsBrightness,
        supportsColorXY,
        supportsColorHS,
        supportsColor,
        supportsColorTemp,
        colorTempRange: supportsColorTemp
            ? (extracted.colorTempRange ?? {
                  minMireds: ZIGBEE_LIMITS.DEFAULT_MIN_MIREDS,
                  maxMireds: ZIGBEE_LIMITS.DEFAULT_MAX_MIREDS,
              })
            : undefined,
        supportedColorModes: deriveSupportedColorModes(
            supportsColorXY,
            supportsColorHS,
            supportsColorTemp,
            supportsBrightness,
            extracted.supportsOnOff,
        ),
        advertisedEffects,
        supportedNativeEffects,
        unsupportedNativeEffects,
        colorModifiableEffects,
        appliedOverrides: [...overrides.appliedOverrides],
        endpoints: [...extracted.endpoints],
        groupIds,
    };
}
