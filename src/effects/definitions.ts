import {NON_COLOR_MODIFIABLE_NATIVE_EFFECT_SET, UNIVERSAL_EFFECTS} from "../constants/index.js";
import type {EffectDefinition, UniversalEffectName} from "../types/effects.js";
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

export function getEffectDefinition(effectName: string): EffectDefinition | undefined {
    if (!isUniversalEffect(effectName)) {
        return undefined;
    }
    return EFFECT_DEFINITIONS[effectName];
}

export function getUniversalEffectsList(): readonly UniversalEffectName[] {
    return UNIVERSAL_EFFECTS;
}
