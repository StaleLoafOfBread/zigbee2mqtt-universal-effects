import {ANIMATED_EFFECT_NAME_SET, UNIVERSAL_EFFECTS} from "../../constants/index.js";
import type {
    AnimatedEffectName,
    EffectCatalogEntry,
    EffectDefinition,
    RgbTuple,
    UniversalEffectName,
} from "../../types/effects.js";
import {EFFECT_CATALOG} from "./catalog.js";

/**
 * Normalizes one `EFFECT_CATALOG` entry into a full `EffectDefinition` with defaults applied.
 */
export function buildEffectDefinition(name: UniversalEffectName, entry: EffectCatalogEntry): EffectDefinition {
    return {
        name,
        description: entry.description,
        palette: entry.palette,
        defaultBrightnessPct: entry.defaultBrightnessPct,
        fallbackColorTempKelvin: entry.fallbackColorTempKelvin,
        fallbackColorTempBrightnessPct: entry.fallbackColorTempBrightnessPct,
        preferredSubstitutions: (entry.preferredSubstitutions ?? []).map((sub) => ({
            substitute: sub.substitute as UniversalEffectName,
            description: sub.description,
            requiresColorModification: sub.requiresColorModification,
        })),
        supportsColorOverrideWithNative: entry.supportsColorOverrideWithNative ?? true,
        paletteCycle: entry.paletteCycle,
    };
}

function buildEffectDefinitions(): Readonly<Record<UniversalEffectName, EffectDefinition>> {
    const entries = UNIVERSAL_EFFECTS.map((name): [UniversalEffectName, EffectDefinition] => [
        name,
        buildEffectDefinition(name, EFFECT_CATALOG[name]),
    ]);

    return Object.fromEntries(entries) as Readonly<Record<UniversalEffectName, EffectDefinition>>;
}

export const EFFECT_DEFINITIONS: Readonly<Record<UniversalEffectName, EffectDefinition>> = buildEffectDefinitions();

const UNIVERSAL_EFFECT_SET = new Set<string>(UNIVERSAL_EFFECTS);

export function isUniversalEffect(effectName: string): effectName is UniversalEffectName {
    return UNIVERSAL_EFFECT_SET.has(effectName);
}

/**
 * True for effects whose palette cycle always runs (`trigger: "always"`), skipping native and
 * substitution tiers. Effects with `trigger: "fallback"` only cycle when falling back to `basic_rgb`.
 */
export function isAnimatedEffect(effectName: string): effectName is AnimatedEffectName {
    return ANIMATED_EFFECT_NAME_SET.has(effectName);
}

export function getEffectDefinition(
    effectName: string,
    definitions: Readonly<Record<string, EffectDefinition>> = EFFECT_DEFINITIONS,
): EffectDefinition | undefined {
    if (!Object.prototype.hasOwnProperty.call(definitions, effectName)) {
        return undefined;
    }
    return definitions[effectName];
}

/**
 * True when an effect has a palette cycle configured (either `"always"` or `"fallback"`).
 */
export function hasPaletteCycle(
    effectName: string,
    definitions: Readonly<Record<string, EffectDefinition>> = EFFECT_DEFINITIONS,
): boolean {
    return getEffectDefinition(effectName, definitions)?.paletteCycle !== undefined;
}

/**
 * Returns the RGB palette used when cycling an effect, preferring `paletteCycle.palette` over
 * the static fallback `palette` when specified.
 */
export function getEffectCyclePalette(effectDef: EffectDefinition): readonly RgbTuple[] {
    return effectDef.paletteCycle?.palette ?? effectDef.palette;
}

export function getUniversalEffectsList(): readonly UniversalEffectName[] {
    return UNIVERSAL_EFFECTS;
}
