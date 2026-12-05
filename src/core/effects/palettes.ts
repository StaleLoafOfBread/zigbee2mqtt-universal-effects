import {UNIVERSAL_EFFECTS} from "../../constants/index.js";
import type {RgbTuple, UniversalEffectName} from "../../types/effects.js";
import {EFFECT_CATALOG} from "./catalog.js";

export interface EffectPaletteEntry {
    readonly colors: readonly RgbTuple[];
    readonly defaultBrightnessPct: number;
    readonly fallbackColorTempKelvin: number;
    readonly fallbackColorTempBrightnessPct: number;
}

/**
 * Authoritative RGB palettes (0-255) and color-temperature fallbacks derived from `EFFECT_CATALOG`.
 */
export const EFFECT_PALETTES: Readonly<Record<UniversalEffectName, EffectPaletteEntry>> = Object.fromEntries(
    UNIVERSAL_EFFECTS.map((name): [UniversalEffectName, EffectPaletteEntry] => {
        const entry = EFFECT_CATALOG[name];
        return [
            name,
            {
                colors: entry.palette,
                defaultBrightnessPct: entry.defaultBrightnessPct,
                fallbackColorTempKelvin: entry.fallbackColorTempKelvin,
                fallbackColorTempBrightnessPct: entry.fallbackColorTempBrightnessPct,
            },
        ];
    }),
) as Readonly<Record<UniversalEffectName, EffectPaletteEntry>>;
