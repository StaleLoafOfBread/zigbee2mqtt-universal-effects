import {
    ANIMATED_EFFECT_NAME_SET,
    NON_COLOR_MODIFIABLE_NATIVE_EFFECT_SET,
    UNIVERSAL_EFFECTS,
} from "../../constants/index.js";
import type {AnimatedEffectName, EffectDefinition, UniversalEffectName} from "../../types/effects.js";
import {EFFECT_PALETTES} from "./palettes.js";
import {PREFERRED_SUBSTITUTIONS} from "./substitutions.js";

const EFFECT_DESCRIPTIONS: Readonly<Record<UniversalEffectName, string>> = {
    cosmos: "Deep space purples, blues, and violets",
    underwater: "Oceanic cyan, deep blue, and teal tones",
    sunbeam: "Warm golden sunlight and amber glow",
    enchant: "Vibrant purple, magenta, and violet shimmer",
    sunset: "Warm sunset orange, red, and amber",
    sunrise: "Soft morning peach, gold, and warm orange",
    candle: "Warm flickering candle glow",
    fireplace: "Deep glowing fireplace embers",
    sparkle: "Crisp warm and cool sparkling highlights",
    opal: "Iridescent pastel aqua, lavender, and rose",
    glisten: "Luminous warm golden and soft blue sheen",
    colorloop: "Native hardware color cycling",
    blink: "Native hardware single blink alert",
    breathe: "Native hardware gentle breathe alert",
    okay: "Native hardware confirmation flash",
    christmas: "Each bulb alternates between red and green on its own random schedule",
    halloween: "Each bulb cycles between slime green, purple, and orange",
    patriotic: "Each bulb cycles between red, white, and blue",
    easter: "Each bulb cycles between violet, rose, yellow, and spring green",
    juneteenth: "Each bulb cycles between red, amber, and green",
    marine_corps: "Each bulb alternates between scarlet and gold",
    new_years: "Each bulb cycles between gold, blue, rose, cyan, and violet",
    st_patricks: "Each bulb cycles between two greens and gold",
    thanksgiving: "Each bulb cycles between orange, amber, and red",
    valentines: "Each bulb cycles between red, rose, and pink",
    prism: "Each bulb cycles through pure, fully saturated hues, or any palette supplied with the request",
};

function buildEffectDefinitions(): Readonly<Record<UniversalEffectName, EffectDefinition>> {
    const entries = UNIVERSAL_EFFECTS.map((name): [UniversalEffectName, EffectDefinition] => {
        const paletteEntry = EFFECT_PALETTES[name];
        const definition: EffectDefinition = {
            name,
            description: EFFECT_DESCRIPTIONS[name],
            palette: paletteEntry.colors,
            defaultBrightnessPct: paletteEntry.defaultBrightnessPct,
            fallbackColorTempKelvin: paletteEntry.fallbackColorTempKelvin,
            fallbackColorTempBrightnessPct: paletteEntry.fallbackColorTempBrightnessPct,
            preferredSubstitutions: PREFERRED_SUBSTITUTIONS[name] ?? [],
            supportsColorOverrideWithNative: !NON_COLOR_MODIFIABLE_NATIVE_EFFECT_SET.has(name),
        };
        return [name, definition];
    });

    return Object.fromEntries(entries) as Readonly<Record<UniversalEffectName, EffectDefinition>>;
}

export const EFFECT_DEFINITIONS: Readonly<Record<UniversalEffectName, EffectDefinition>> = buildEffectDefinitions();

const UNIVERSAL_EFFECT_SET = new Set<string>(UNIVERSAL_EFFECTS);

export function isUniversalEffect(effectName: string): effectName is UniversalEffectName {
    return UNIVERSAL_EFFECT_SET.has(effectName);
}

/**
 * True for the effects that cycle their palette over time. Everything else is a single static
 * command, so this is the only gate that can start a schedule.
 */
export function isAnimatedEffect(effectName: string): effectName is AnimatedEffectName {
    return ANIMATED_EFFECT_NAME_SET.has(effectName);
}

export function getEffectDefinition(effectName: string): EffectDefinition | undefined {
    if (!isUniversalEffect(effectName)) {
        return undefined;
    }
    return EFFECT_DEFINITIONS[effectName];
}

export function getUniversalEffectsList(): readonly UniversalEffectName[] {
    return UNIVERSAL_EFFECTS;
}
