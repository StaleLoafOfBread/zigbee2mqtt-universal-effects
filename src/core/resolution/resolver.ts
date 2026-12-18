import {getUserDeviceOverride} from "../capabilities/overrides.js";
import {
    EFFECT_SETTING_KEYS,
    HUE_MANUFACTURERS,
    LIGHT_STATES,
    STOP_EFFECT_COMMAND_VALUES,
} from "../../constants/index.js";
import {getEffectDefinition, resolveEffectCyclePalette} from "../effects/definitions.js";
import type {DeviceCapabilities} from "../../types/capabilities.js";
import type {UniversalEffectsConfig} from "../../types/config.js";
import type {
    EffectDefinition,
    EffectRequestParameters,
    NormalizedColor,
    PaletteSelectionStrategy,
    RenderingStrategy,
    UniversalEffectName,
} from "../../types/effects.js";
import type {PhysicalCommandPayload, ResolutionExplanation, ResolutionStep, ResolvedEffectPlan} from "../../types/execution.js";
import {
    clampMireds,
    colorToPayloadValue,
    kelvinToMireds,
    percentToBrightness,
    selectPaletteColor,
} from "./color.js";

export interface ResolveEffectOptions {
    readonly config: UniversalEffectsConfig;
    readonly effectDefinitions?: Readonly<Record<string, EffectDefinition>>;
    readonly preselectedPaletteColor?: NormalizedColor;
    readonly paletteStrategyOverride?: PaletteSelectionStrategy;
    readonly endpointName?: string;
    readonly randomFn?: () => number;
}

export interface ResolveEffectFailure {
    readonly ok: false;
    readonly reason: string;
    readonly explanation: ResolutionExplanation;
}

export interface ResolveEffectSuccess {
    readonly ok: true;
    readonly plan: ResolvedEffectPlan;
    readonly explanation: ResolutionExplanation;
}

export type ResolveEffectOutcome = ResolveEffectSuccess | ResolveEffectFailure;

const INTERNAL_COPY_STRATEGY: RenderingStrategy = "basic_rgb";

function isHueDevice(capabilities: DeviceCapabilities): boolean {
    const manufacturer = capabilities.manufacturer?.trim().toLowerCase();
    return manufacturer !== undefined && HUE_MANUFACTURERS.some((name) => name.toLowerCase() === manufacturer);
}

/**
 * True when an explicit brightness has to follow a Hue native effect command. Hue effects reset
 * brightness when they activate, so a brightness sent alongside the effect is lost.
 */
function shouldDeferBrightness(
    capabilities: DeviceCapabilities,
    request: EffectRequestParameters,
): boolean {
    return request.brightness !== undefined && isHueDevice(capabilities);
}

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
    // A fade is a level-control feature: a bulb without brightness has nothing to transition, and
    // sending the property only risks a rejected or ignored command.
    if (request.transition !== undefined && capabilities.supportsBrightness) {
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
    options: ResolveEffectOptions,
): ResolvedEffectPlan | undefined {
    // Always-animated effects are palette cycles: a native effect would replace their colours and timing.
    if (effectDef.paletteCycle?.trigger === "always") {
        return undefined;
    }

    if (!capabilities.supportedNativeEffects.includes(effectDef.name)) {
        return undefined;
    }

    const canAcceptColor =
        capabilities.supportsColor && capabilities.colorModifiableEffects.includes(effectDef.name);

    const payload: PhysicalCommandPayload = {
        state: LIGHT_STATES.ON,
        effect: effectDef.name,
    };

    let selectedColor: NormalizedColor | undefined;
    let userColorTookPrecedence = false;
    let unsupportedUserColor = false;
    let selectedColorTempMireds: number | undefined;

    if (request.color !== undefined) {
        if (canAcceptColor) {
            payload.color = colorToPayloadValue(request.color);
            selectedColor = request.color;
            userColorTookPrecedence = true;
        } else {
            // Either the bulb has no colour channel, or this native effect ignores colour. Report
            // the dropped colour instead of letting the effect's own colours pass as the user's.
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
        endpointName: options.endpointName,
        requestedEffect: effectDef.name,
        renderingStrategy: "native",
        physicalEffect: effectDef.name,
        usesPaletteCycle: false,
        payload,
        selectedColor,
        selectedBrightness: payload.brightness,
        selectedColorTemperatureMireds: selectedColorTempMireds,
        deferBrightness: shouldDeferBrightness(capabilities, request),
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
    if (effectDef.paletteCycle?.trigger === "always") {
        return undefined;
    }

    const candidates = getPreferredSubstitutions(effectDef, capabilities, options.config);

    for (const candidate of candidates) {
        if (!capabilities.supportedNativeEffects.includes(candidate.substitute)) {
            continue;
        }

        const substituteAcceptsColor =
            capabilities.supportsColor && capabilities.colorModifiableEffects.includes(candidate.substitute);

        // Prefer honoring an explicit user color over a native substitute that ignores it.
        if (request.color !== undefined && capabilities.supportsColor && !substituteAcceptsColor) {
            continue;
        }

        // If the substitute relies on tinting to approximate the requested effect, verify that it
        // supports color modification before choosing it.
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
                selectPaletteColor(request.effectColor ?? effectDef.palette, paletteStrategy, options.randomFn);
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
            usesPaletteCycle: false,
            payload,
            selectedColor,
            selectedBrightness: payload.brightness,
            selectedColorTemperatureMireds: selectedColorTempMireds,
            deferBrightness: shouldDeferBrightness(capabilities, request),
            userColorTookPrecedence,
            unsupportedUserColor,
            appliedOverrides: capabilities.appliedOverrides,
            capabilities,
        };
    }

    return undefined;
}

/**
 * Picks the physical stop-effect value to send to a device. Preserves the requested value when
 * the device already advertises it; otherwise falls back to the first supported stop value in
 * `STOP_EFFECT_COMMAND_VALUES` (or `undefined` when the device exposes no stop effect).
 */
export function resolveStopEffectCommand(
    advertisedEffects: readonly string[],
    requestedEffect?: string,
): string | undefined {
    if (requestedEffect !== undefined && advertisedEffects.includes(requestedEffect)) {
        return requestedEffect;
    }
    return STOP_EFFECT_COMMAND_VALUES.find((value) => advertisedEffects.includes(value));
}

function resolveOverlayEffect(
    requestedOverlay: string | undefined,
    capabilities: DeviceCapabilities,
    config: UniversalEffectsConfig,
    effectDefinitions?: Readonly<Record<string, EffectDefinition>>,
): string | undefined {
    if (requestedOverlay === undefined) {
        return undefined;
    }
    if (
        capabilities.supportedNativeEffects.includes(requestedOverlay) &&
        capabilities.colorModifiableEffects.includes(requestedOverlay)
    ) {
        return requestedOverlay;
    }
    const overlayDef = getEffectDefinition(requestedOverlay, effectDefinitions);
    if (!overlayDef) {
        return undefined;
    }
    for (const candidate of getPreferredSubstitutions(overlayDef, capabilities, config)) {
        if (
            capabilities.supportedNativeEffects.includes(candidate.substitute) &&
            capabilities.colorModifiableEffects.includes(candidate.substitute)
        ) {
            return candidate.substitute;
        }
    }
    return undefined;
}

function tryResolveBasicRgb(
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

    // A palette cycle ends any effect already running (a native effect supplies its own colours and
    // timing) unless the request layers a color-modifiable native overlay (or substitute) onto it.
    const usesPaletteCycle = effectDef.paletteCycle !== undefined;
    let overlayEffect: string | undefined;
    if (usesPaletteCycle) {
        // A request names the overlay explicitly; otherwise the effect's own default (`glisten`
        // for `hanukkah`) applies where the bulb can run it, and `effect_overlay: "none"`
        // resolves to no overlay so the cycle stops any running effect instead.
        overlayEffect = resolveOverlayEffect(
            request.effectOverlay ?? effectDef.paletteCycle?.defaultOverlay,
            capabilities,
            options.config,
            options.effectDefinitions,
        );
        if (overlayEffect !== undefined) {
            payload.effect = overlayEffect;
            const overlaySpeed =
                request.effectOverlaySpeed ??
                (request.effectOverlay === undefined ? effectDef.paletteCycle?.defaultOverlaySpeed : undefined);
            if (overlaySpeed !== undefined) {
                payload[EFFECT_SETTING_KEYS.SPEED] = overlaySpeed;
            }
        } else {
            const stopEffect = resolveStopEffectCommand(capabilities.advertisedEffects);
            if (stopEffect !== undefined) {
                payload.effect = stopEffect;
            }
        }
    }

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
        const palette = usesPaletteCycle
            ? resolveEffectCyclePalette(effectDef, request)
            : request.effectColor ?? effectDef.palette;
        selectedColor =
            options.preselectedPaletteColor ??
            selectPaletteColor(palette, paletteStrategy, options.randomFn);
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
        renderingStrategy: "basic_rgb",
        physicalEffect: overlayEffect ?? null,
        usesPaletteCycle,
        payload,
        selectedColor,
        selectedBrightness: payload.brightness,
        selectedColorTemperatureMireds: selectedColorTempMireds,
        deferBrightness: overlayEffect !== undefined && shouldDeferBrightness(capabilities, request),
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
        usesPaletteCycle: false,
        payload,
        selectedColor: undefined,
        selectedBrightness: payload.brightness,
        selectedColorTemperatureMireds: clampedMireds,
        deferBrightness: false,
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
        usesPaletteCycle: false,
        payload,
        selectedColor: undefined,
        selectedBrightness: brightness,
        selectedColorTemperatureMireds: undefined,
        deferBrightness: false,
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
        usesPaletteCycle: false,
        payload,
        selectedColor: undefined,
        selectedBrightness: undefined,
        selectedColorTemperatureMireds: undefined,
        deferBrightness: false,
        userColorTookPrecedence: false,
        unsupportedUserColor: request.color !== undefined,
        appliedOverrides: capabilities.appliedOverrides,
        capabilities,
    };
}

interface ResolutionTier {
    readonly strategy: RenderingStrategy;
    readonly resolve: (
        effectDef: EffectDefinition,
        request: EffectRequestParameters,
        capabilities: DeviceCapabilities,
        options: ResolveEffectOptions,
    ) => ResolvedEffectPlan | undefined;
    readonly describeRejection: (capabilities: DeviceCapabilities) => string;
}

/**
 * The 6-tier priority order, in the order they are attempted. Each tier carries the reason it
 * declines a device so a resolution can report why a request fell through to a weaker strategy.
 */
const RESOLUTION_TIERS: readonly ResolutionTier[] = [
    {
        strategy: "native",
        resolve: (effectDef, request, capabilities, options) =>
            tryResolveNative(effectDef, request, capabilities, options),
        describeRejection: (capabilities) =>
            capabilities.advertisedEffects.length === 0
                ? "The device exposes no native effect list."
                : `The device advertises no supported native effect for this request ` +
                  `(advertised: [${capabilities.advertisedEffects.join(", ")}], ` +
                  `unsupported: [${capabilities.unsupportedNativeEffects.join(", ")}]).`,
    },
    {
        strategy: "native_substitution",
        resolve: (effectDef, request, capabilities, options) =>
            tryResolveNativeSubstitution(effectDef, request, capabilities, options),
        describeRejection: (capabilities) =>
            capabilities.supportedNativeEffects.length === 0
                ? "No supported native effect is available to substitute."
                : `None of the preferred substitutes [${capabilities.supportedNativeEffects.join(", ")}] ` +
                  "is compatible with this request (color support or color modification required).",
    },
    {
        strategy: "basic_rgb",
        resolve: (effectDef, request, capabilities, options) =>
            tryResolveBasicRgb(effectDef, request, capabilities, options),
        describeRejection: () => "The device has no color capability, so no basic RGB color can be set.",
    },
    {
        strategy: "tunable_white",
        resolve: (effectDef, request, capabilities, options) =>
            tryResolveTunableWhite(effectDef, request, capabilities, options),
        describeRejection: () => "The device has no color temperature capability.",
    },
    {
        strategy: "brightness_only",
        resolve: (effectDef, request, capabilities, options) =>
            tryResolveBrightnessOnly(effectDef, request, capabilities, options),
        describeRejection: () => "The device has no brightness capability.",
    },
    {
        strategy: "on_off",
        resolve: (effectDef, request, capabilities, options) => tryResolveOnOff(effectDef, request, capabilities, options),
        describeRejection: () => "The device does not expose a light on/off capability.",
    },
];

function orderResolutionTiers(effectDef: EffectDefinition, config: UniversalEffectsConfig): readonly ResolutionTier[] {
    if (config.effect_source_priority !== "internal_first" || effectDef.paletteCycle?.trigger !== "fallback") {
        return RESOLUTION_TIERS;
    }
    // The internal copy (basic_rgb palette cycle) moves ahead of native and translated native.
    const internal = RESOLUTION_TIERS.filter((tier) => tier.strategy === INTERNAL_COPY_STRATEGY);
    const rest = RESOLUTION_TIERS.filter((tier) => tier.strategy !== INTERNAL_COPY_STRATEGY);
    return [...internal, ...rest];
}

/**
 * Resolves a universal effect request for a single device using the 6-tier priority order:
 * 1. Native requested effect
 * 2. Compatible alternate native effect
 * 3. Basic RGB color and brightness
 * 4. Tunable-white color temperature and brightness
 * 5. Brightness-only approximation
 * 6. On/off-only approximation
 *
 * When `config.effect_source_priority` is `"internal_first"` and the effect defines an internal
 * fallback copy (`paletteCycle.trigger === "fallback"`), tier 3 (`basic_rgb`) is tried ahead of
 * tiers 1 and 2.
 */
export function resolveEffectForDevice(
    request: EffectRequestParameters,
    capabilities: DeviceCapabilities,
    options: ResolveEffectOptions,
): ResolveEffectOutcome {
    const effectDef = getEffectDefinition(request.effect, options.effectDefinitions);
    if (!effectDef) {
        const reason = `Unsupported universal effect '${request.effect}'.`;
        return {ok: false, reason, explanation: {steps: [], reason}};
    }

    if (request.effectSettingsError !== undefined) {
        const reason = request.effectSettingsError;
        return {ok: false, reason, explanation: {steps: [], reason}};
    }

    if (!capabilities.isLight) {
        const reason = `Device '${capabilities.friendlyName}' does not expose light capabilities.`;
        return {ok: false, reason, explanation: {steps: [], reason}};
    }

    // Tiers are attempted in priority order; the first that yields a plan wins, so collecting
    // a rejection reason for each earlier tier is what explains a fallback such as brightness-only.
    const steps: ResolutionStep[] = [];
    for (const tier of orderResolutionTiers(effectDef, options.config)) {
        const resolved = tier.resolve(effectDef, request, capabilities, options);
        if (resolved) {
            steps.push({strategy: tier.strategy, outcome: "selected"});
            return {ok: true, plan: resolved, explanation: {selectedStrategy: tier.strategy, steps}};
        }
        steps.push({strategy: tier.strategy, outcome: "rejected", reason: tier.describeRejection(capabilities)});
    }

    const reason = `Device '${capabilities.friendlyName}' has no viable rendering capability for '${request.effect}'.`;
    return {ok: false, reason, explanation: {steps, reason}};
}
