import {
    ANIMATED_EFFECT_NAME_SET,
    DEFAULT_PALETTE_ACCENT,
    PALETTE_ACCENT_MATCH,
    PALETTE_ACCENT_RGB,
    UNIVERSAL_EFFECTS,
} from "../../constants/index.js";
import type {
    AnimatedEffectName,
    EffectCatalogEntry,
    EffectCyclePaletteOptions,
    EffectDefinition,
    PaletteAccent,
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

function isWhiteAccentSlot([red, green, blue]: RgbTuple): boolean {
    const min = Math.min(red, green, blue);
    const max = Math.max(red, green, blue);
    return (
        min >= PALETTE_ACCENT_MATCH.WHITE_MIN_CHANNEL &&
        max - min <= PALETTE_ACCENT_MATCH.WHITE_MAX_CHANNEL_SPREAD
    );
}

function isGoldAccentSlot([red, green, blue]: RgbTuple): boolean {
    const [goldRed, goldGreen, goldBlue] = PALETTE_ACCENT_RGB.gold;
    return (
        Math.abs(red - goldRed) <= PALETTE_ACCENT_MATCH.GOLD_CHANNEL_DELTA &&
        Math.abs(green - goldGreen) <= PALETTE_ACCENT_MATCH.GOLD_CHANNEL_DELTA &&
        Math.abs(blue - goldBlue) <= PALETTE_ACCENT_MATCH.GOLD_CHANNEL_DELTA
    );
}

export function isAccentSlot(color: RgbTuple): boolean {
    return isWhiteAccentSlot(color) || isGoldAccentSlot(color);
}

/**
 * Builds the accent-mode version of a palette. Existing white/gold slots are kept and repeated,
 * and a missing accent is added from `preferredAccent`. Accent slots are appended together at the
 * end and total the number of non-accent slots, so the accent gets equal weight to all other
 * colours combined. Pure mode never calls this function.
 */
export function applyPaletteAccent(
    palette: readonly RgbTuple[],
    preferredAccent: PaletteAccent = DEFAULT_PALETTE_ACCENT,
): readonly RgbTuple[] {
    const nonAccentSlots: RgbTuple[] = [];
    const accentSlots: RgbTuple[] = [];
    for (const color of palette) {
        if (isAccentSlot(color)) {
            accentSlots.push(color);
        } else {
            nonAccentSlots.push(color);
        }
    }

    if (nonAccentSlots.length === 0) {
        return palette;
    }

    if (accentSlots.length === 0) {
        const accentColor = PALETTE_ACCENT_RGB[preferredAccent];
        return [
            ...nonAccentSlots,
            ...Array.from({length: nonAccentSlots.length}, () => accentColor),
        ];
    }

    const slots = [...accentSlots];
    while (slots.length < nonAccentSlots.length) {
        slots.push(accentSlots[slots.length % accentSlots.length]!);
    }
    return [...nonAccentSlots, ...slots];
}

/**
 * Resolves the palette an animated effect should cycle for one request: `effect_color` replaces
 * the catalog palette, and `effect_palette_mode: "accent"` applies the accent slots. Omitted or
 * `pure` mode leaves the palette unchanged.
 */
export function resolveEffectCyclePalette(
    effectDef: EffectDefinition,
    options: EffectCyclePaletteOptions = {},
): readonly RgbTuple[] {
    const basePalette = options.effectColor ?? getEffectCyclePalette(effectDef);
    if (options.effectPaletteMode !== "accent") {
        return basePalette;
    }
    return applyPaletteAccent(
        basePalette,
        effectDef.paletteCycle?.accentColor ?? DEFAULT_PALETTE_ACCENT,
    );
}

export function getUniversalEffectsList(): readonly UniversalEffectName[] {
    return UNIVERSAL_EFFECTS;
}
