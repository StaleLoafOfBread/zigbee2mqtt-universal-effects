import {getUserDeviceOverride} from "../capabilities/overrides.js";
import {LIGHT_STATES} from "../constants/index.js";
import {getEffectDefinition} from "../effects/definitions.js";
import type {DeviceCapabilities} from "../types/capabilities.js";
import type {UniversalEffectsConfig} from "../types/config.js";
import type {
    EffectDefinition,
    EffectRequestParameters,
    NormalizedColor,
    PaletteSelectionStrategy,
    UniversalEffectName,
} from "../types/effects.js";
import type {PhysicalCommandPayload, ResolvedEffectPlan} from "../types/execution.js";
import {
    clampMireds,
    colorToPayloadValue,
    kelvinToMireds,
    percentToBrightness,
    selectPaletteColor,
} from "./color.js";

export interface ResolveEffectOptions {
    readonly config: UniversalEffectsConfig;
    readonly preselectedPaletteColor?: NormalizedColor;
    readonly paletteStrategyOverride?: PaletteSelectionStrategy;
    readonly endpointName?: string;
    readonly randomFn?: () => number;
}

export interface ResolveEffectFailure {
    readonly ok: false;
    readonly reason: string;
}

export interface ResolveEffectSuccess {
    readonly ok: true;
    readonly plan: ResolvedEffectPlan;
}

export type ResolveEffectOutcome = ResolveEffectSuccess | ResolveEffectFailure;

function resolveEffectivePaletteStrategy(
    capabilities: DeviceCapabilities,
    options: ResolveEffectOptions,
): PaletteSelectionStrategy {
    if (options.paletteStrategyOverride) {
        return options.paletteStrategyOverride;
    }

    const deviceOverride = getUserDeviceOverride(capabilities, options.config);
    return deviceOverride?.palette_selection?.strategy ?? options.config.palette_selection.strategy;
}

function getPreferredSubstitutions(
    effectDef: EffectDefinition,
    capabilities: DeviceCapabilities,
    config: UniversalEffectsConfig,
): readonly {readonly substitute: UniversalEffectName; readonly requiresColorModification: boolean}[] {
    const deviceOverride = getUserDeviceOverride(capabilities, config);
    const userPreferred = deviceOverride?.preferred_substitutions?.[effectDef.name];
    const ordered: {readonly substitute: UniversalEffectName; readonly requiresColorModification: boolean}[] = [];

    if (userPreferred) {
        ordered.push({
            substitute: userPreferred,
            requiresColorModification: false,
        });
    }

    for (const sub of effectDef.preferredSubstitutions) {
        if (sub.substitute !== userPreferred) {
            ordered.push({
                substitute: sub.substitute,
                requiresColorModification: sub.requiresColorModification,
            });
        }
    }

    return ordered;
}

function attachCommonUserParameters(
    payload: PhysicalCommandPayload,
    request: EffectRequestParameters,
    capabilities: DeviceCapabilities,
): void {
    if (request.transition !== undefined) {
        payload.transition = request.transition;
    }

    for (const [key, value] of Object.entries(request.passthroughProperties)) {
        payload[key] = value;
    }

    if (request.brightness !== undefined && capabilities.supportsBrightness && payload.brightness === undefined) {
        payload.brightness = request.brightness;
    }
}

function tryResolveNative(
    effectDef: EffectDefinition,
    request: EffectRequestParameters,
    capabilities: DeviceCapabilities,
    endpointName?: string,
): ResolvedEffectPlan | undefined {
    if (!capabilities.supportedNativeEffects.includes(effectDef.name)) {
        return undefined;
    }

    const payload: PhysicalCommandPayload = {
        state: LIGHT_STATES.ON,
        effect: effectDef.name,
    };

    let selectedColor: NormalizedColor | undefined;
    let userColorTookPrecedence = false;
    let unsupportedUserColor = false;
    let selectedColorTempMireds: number | undefined;

    if (request.color !== undefined) {
        const canAcceptColor =
            capabilities.supportsColor && capabilities.colorModifiableEffects.includes(effectDef.name);
        if (canAcceptColor) {
            payload.color = colorToPayloadValue(request.color);
            selectedColor = request.color;
            userColorTookPrecedence = true;
        } else if (!capabilities.supportsColor) {
            unsupportedUserColor = true;
        }
    } else if (request.colorTempMireds !== undefined && capabilities.supportsColorTemp) {
        selectedColorTempMireds = clampMireds(request.colorTempMireds, capabilities.colorTempRange);
        payload.color_temp = selectedColorTempMireds;
    }

    attachCommonUserParameters(payload, request, capabilities);

    return {
        deviceId: capabilities.deviceId,
        friendlyName: capabilities.friendlyName,
        endpointName,
        requestedEffect: effectDef.name,
        renderingStrategy: "native",
        physicalEffect: effectDef.name,
        payload,
        selectedColor,
        selectedBrightness: payload.brightness,
        selectedColorTemperatureMireds: selectedColorTempMireds,
        userColorTookPrecedence,
        unsupportedUserColor,
        appliedOverrides: capabilities.appliedOverrides,
        capabilities,
    };
}

function tryResolveNativeSubstitution(
    effectDef: EffectDefinition,
    request: EffectRequestParameters,
    capabilities: DeviceCapabilities,
    options: ResolveEffectOptions,
): ResolvedEffectPlan | undefined {
    const candidates = getPreferredSubstitutions(effectDef, capabilities, options.config);

    for (const candidate of candidates) {
        if (!capabilities.supportedNativeEffects.includes(candidate.substitute)) {
            continue;
        }

        const substituteAcceptsColor =
            capabilities.supportsColor && capabilities.colorModifiableEffects.includes(candidate.substitute);

        // Plan §6: Prefer honoring an explicit user color over using a native substitute that ignores it.
        if (request.color !== undefined && capabilities.supportsColor && !substituteAcceptsColor) {
            continue;
        }

        // Plan §5.2 & §7.1: If the substitute relies on tinting to approximate the requested effect,
        // verify that it supports color modification before choosing it.
        if (candidate.requiresColorModification && !substituteAcceptsColor) {
            continue;
        }

        const payload: PhysicalCommandPayload = {
            state: LIGHT_STATES.ON,
            effect: candidate.substitute,
        };

        let selectedColor: NormalizedColor | undefined;
        let userColorTookPrecedence = false;
        let unsupportedUserColor = false;
        let selectedColorTempMireds: number | undefined;

        if (request.color !== undefined) {
            if (substituteAcceptsColor) {
                payload.color = colorToPayloadValue(request.color);
                selectedColor = request.color;
                userColorTookPrecedence = true;
            } else {
                unsupportedUserColor = true;
            }
        } else if (request.colorTempMireds !== undefined && capabilities.supportsColorTemp) {
            selectedColorTempMireds = clampMireds(request.colorTempMireds, capabilities.colorTempRange);
            payload.color_temp = selectedColorTempMireds;
        } else if (substituteAcceptsColor) {
            const paletteStrategy = resolveEffectivePaletteStrategy(capabilities, options);
            selectedColor =
                options.preselectedPaletteColor ??
                selectPaletteColor(effectDef.palette, paletteStrategy, options.randomFn);
            payload.color = colorToPayloadValue(selectedColor);
        }

        if (capabilities.supportsBrightness) {
            payload.brightness = request.brightness ?? percentToBrightness(effectDef.defaultBrightnessPct);
        }

        attachCommonUserParameters(payload, request, capabilities);

        return {
            deviceId: capabilities.deviceId,
            friendlyName: capabilities.friendlyName,
            endpointName: options.endpointName,
            requestedEffect: effectDef.name,
            renderingStrategy: "native_substitution",
            physicalEffect: candidate.substitute,
            payload,
            selectedColor,
            selectedBrightness: payload.brightness,
            selectedColorTemperatureMireds: selectedColorTempMireds,
            userColorTookPrecedence,
            unsupportedUserColor,
            appliedOverrides: capabilities.appliedOverrides,
            capabilities,
        };
    }

    return undefined;
}

function tryResolveStaticRgb(
    effectDef: EffectDefinition,
    request: EffectRequestParameters,
    capabilities: DeviceCapabilities,
    options: ResolveEffectOptions,
): ResolvedEffectPlan | undefined {
    if (!capabilities.supportsColor) {
        return undefined;
    }

    const payload: PhysicalCommandPayload = {
        state: LIGHT_STATES.ON,
    };

    let selectedColor: NormalizedColor | undefined;
    let selectedColorTempMireds: number | undefined;
    let userColorTookPrecedence = false;

    if (request.color !== undefined) {
        selectedColor = request.color;
        payload.color = colorToPayloadValue(selectedColor);
        userColorTookPrecedence = true;
    } else if (request.colorTempMireds !== undefined && capabilities.supportsColorTemp) {
        selectedColorTempMireds = clampMireds(request.colorTempMireds, capabilities.colorTempRange);
        payload.color_temp = selectedColorTempMireds;
    } else {
        const paletteStrategy = resolveEffectivePaletteStrategy(capabilities, options);
        selectedColor =
            options.preselectedPaletteColor ??
            selectPaletteColor(effectDef.palette, paletteStrategy, options.randomFn);
        payload.color = colorToPayloadValue(selectedColor);
    }

    if (capabilities.supportsBrightness) {
        payload.brightness = request.brightness ?? percentToBrightness(effectDef.defaultBrightnessPct);
    }

    attachCommonUserParameters(payload, request, capabilities);

    return {
        deviceId: capabilities.deviceId,
        friendlyName: capabilities.friendlyName,
        endpointName: options.endpointName,
        requestedEffect: effectDef.name,
        renderingStrategy: "static_rgb",
        physicalEffect: null,
        payload,
        selectedColor,
        selectedBrightness: payload.brightness,
        selectedColorTemperatureMireds: selectedColorTempMireds,
        userColorTookPrecedence,
        unsupportedUserColor: false,
        appliedOverrides: capabilities.appliedOverrides,
        capabilities,
    };
}

function tryResolveTunableWhite(
    effectDef: EffectDefinition,
    request: EffectRequestParameters,
    capabilities: DeviceCapabilities,
    options: ResolveEffectOptions,
): ResolvedEffectPlan | undefined {
    if (!capabilities.supportsColorTemp) {
        return undefined;
    }

    const rawMireds = request.colorTempMireds ?? kelvinToMireds(effectDef.fallbackColorTempKelvin);
    const clampedMireds = clampMireds(rawMireds, capabilities.colorTempRange);

    const payload: PhysicalCommandPayload = {
        state: LIGHT_STATES.ON,
        color_temp: clampedMireds,
    };

    if (capabilities.supportsBrightness) {
        payload.brightness = request.brightness ?? percentToBrightness(effectDef.fallbackColorTempBrightnessPct);
    }

    attachCommonUserParameters(payload, request, capabilities);

    return {
        deviceId: capabilities.deviceId,
        friendlyName: capabilities.friendlyName,
        endpointName: options.endpointName,
        requestedEffect: effectDef.name,
        renderingStrategy: "tunable_white",
        physicalEffect: null,
        payload,
        selectedColor: undefined,
        selectedBrightness: payload.brightness,
        selectedColorTemperatureMireds: clampedMireds,
        userColorTookPrecedence: false,
        unsupportedUserColor: request.color !== undefined,
        appliedOverrides: capabilities.appliedOverrides,
        capabilities,
    };
}

function tryResolveBrightnessOnly(
    effectDef: EffectDefinition,
    request: EffectRequestParameters,
    capabilities: DeviceCapabilities,
    options: ResolveEffectOptions,
): ResolvedEffectPlan | undefined {
    if (!capabilities.supportsBrightness) {
        return undefined;
    }

    const brightness = request.brightness ?? percentToBrightness(effectDef.fallbackColorTempBrightnessPct);
    const payload: PhysicalCommandPayload = {
        state: LIGHT_STATES.ON,
        brightness,
    };

    attachCommonUserParameters(payload, request, capabilities);

    return {
        deviceId: capabilities.deviceId,
        friendlyName: capabilities.friendlyName,
        endpointName: options.endpointName,
        requestedEffect: effectDef.name,
        renderingStrategy: "brightness_only",
        physicalEffect: null,
        payload,
        selectedColor: undefined,
        selectedBrightness: brightness,
        selectedColorTemperatureMireds: undefined,
        userColorTookPrecedence: false,
        unsupportedUserColor: request.color !== undefined,
        appliedOverrides: capabilities.appliedOverrides,
        capabilities,
    };
}

function tryResolveOnOff(
    effectDef: EffectDefinition,
    request: EffectRequestParameters,
    capabilities: DeviceCapabilities,
    options: ResolveEffectOptions,
): ResolvedEffectPlan | undefined {
    if (!capabilities.supportsOnOff) {
        return undefined;
    }

    const payload: PhysicalCommandPayload = {
        state: LIGHT_STATES.ON,
    };

    attachCommonUserParameters(payload, request, capabilities);

    return {
        deviceId: capabilities.deviceId,
        friendlyName: capabilities.friendlyName,
        endpointName: options.endpointName,
        requestedEffect: effectDef.name,
        renderingStrategy: "on_off",
        physicalEffect: null,
        payload,
        selectedColor: undefined,
        selectedBrightness: undefined,
        selectedColorTemperatureMireds: undefined,
        userColorTookPrecedence: false,
        unsupportedUserColor: request.color !== undefined,
        appliedOverrides: capabilities.appliedOverrides,
        capabilities,
    };
}

/**
 * Resolves a universal effect request for a single device using the 6-tier priority order:
 * 1. Native requested effect
 * 2. Compatible alternate native effect
 * 3. Static RGB color and brightness
 * 4. Tunable-white color temperature and brightness
 * 5. Brightness-only approximation
 * 6. On/off-only approximation
 */
export function resolveEffectForDevice(
    request: EffectRequestParameters,
    capabilities: DeviceCapabilities,
    options: ResolveEffectOptions,
): ResolveEffectOutcome {
    const effectDef = getEffectDefinition(request.effect);
    if (!effectDef) {
        return {
            ok: false,
            reason: `Unsupported universal effect '${request.effect}'.`,
        };
    }

    if (!capabilities.isLight) {
        return {
            ok: false,
            reason: `Device '${capabilities.friendlyName}' does not expose light capabilities.`,
        };
    }

    const resolved =
        tryResolveNative(effectDef, request, capabilities, options.endpointName) ??
        tryResolveNativeSubstitution(effectDef, request, capabilities, options) ??
        tryResolveStaticRgb(effectDef, request, capabilities, options) ??
        tryResolveTunableWhite(effectDef, request, capabilities, options) ??
        tryResolveBrightnessOnly(effectDef, request, capabilities, options) ??
        tryResolveOnOff(effectDef, request, capabilities, options);

    if (!resolved) {
        return {
            ok: false,
            reason: `Device '${capabilities.friendlyName}' has no viable rendering capability for '${request.effect}'.`,
        };
    }

    return {ok: true, plan: resolved};
}
