import {NEUTRAL_WHITE_RGB} from "../../constants/index.js";
import type {RgbTuple, UniversalEffectName} from "../../types/effects.js";

export interface EffectPaletteEntry {
    readonly colors: readonly RgbTuple[];
    readonly defaultBrightnessPct: number;
    readonly fallbackColorTempKelvin: number;
    readonly fallbackColorTempBrightnessPct: number;
}

/**
 * Authoritative RGB palettes (0-255) and color-temperature fallbacks for all universal effects.
 * The eleven core lighting effects carry the full multi-colour palettes; identify/cycle effects
 * provide single-command static fallbacks so no software animation is ever needed.
 *
 * Every coloured entry is as saturated as the bulb can render at the palette's own lightness: hue
 * and lightness are preserved, so vivid colours are fully saturated while deep colours stay deep and
 * the soft palettes (`breathe`, `sparkle`, `glisten`, `opal`) stay light pastels instead of turning
 * neon. HSV saturation is the wrong measure here: a light pastel can be fully saturated in HSL and
 * still look soft, whereas maximising HSV saturation would raise its brightness to full and make every
 * warm palette the same bright orange. Whites (`blink`, and the white stripe in `patriotic`) have no
 * hue to saturate and stay white.
 */
export const EFFECT_PALETTES: Readonly<Record<UniversalEffectName, EffectPaletteEntry>> = {
    cosmos: {
        colors: [
            [46, 0, 165],
            [111, 0, 215],
            [0, 28, 205],
        ],
        defaultBrightnessPct: 70,
        fallbackColorTempKelvin: 4500,
        fallbackColorTempBrightnessPct: 45,
    },
    underwater: {
        colors: [
            [0, 110, 255],
            [0, 190, 210],
            [0, 70, 200],
        ],
        defaultBrightnessPct: 75,
        fallbackColorTempKelvin: 5500,
        fallbackColorTempBrightnessPct: 60,
    },
    sunbeam: {
        colors: [
            [255, 195, 75],
            [255, 165, 45],
            [255, 220, 120],
        ],
        defaultBrightnessPct: 90,
        fallbackColorTempKelvin: 2700,
        fallbackColorTempBrightnessPct: 90,
    },
    enchant: {
        colors: [
            [182, 25, 255],
            [255, 45, 181],
            [79, 25, 255],
        ],
        defaultBrightnessPct: 75,
        fallbackColorTempKelvin: 3200,
        fallbackColorTempBrightnessPct: 55,
    },
    sunset: {
        colors: [
            [255, 85, 25],
            [255, 120, 40],
            [255, 17, 10],
        ],
        defaultBrightnessPct: 65,
        fallbackColorTempKelvin: 2000,
        fallbackColorTempBrightnessPct: 55,
    },
    sunrise: {
        colors: [
            [255, 145, 55],
            [255, 185, 95],
            [255, 115, 45],
        ],
        defaultBrightnessPct: 80,
        fallbackColorTempKelvin: 2400,
        fallbackColorTempBrightnessPct: 75,
    },
    candle: {
        colors: [
            [255, 147, 41],
            [255, 125, 25],
        ],
        defaultBrightnessPct: 55,
        fallbackColorTempKelvin: 2000,
        fallbackColorTempBrightnessPct: 45,
    },
    fireplace: {
        colors: [
            [255, 72, 12],
            [255, 105, 20],
            [238, 40, 0],
        ],
        defaultBrightnessPct: 65,
        fallbackColorTempKelvin: 2000,
        fallbackColorTempBrightnessPct: 55,
    },
    sparkle: {
        colors: [
            [255, 230, 180],
            [220, 235, 255],
            [255, 210, 145],
        ],
        defaultBrightnessPct: 85,
        fallbackColorTempKelvin: 3500,
        fallbackColorTempBrightnessPct: 85,
    },
    opal: {
        colors: [
            [150, 225, 255],
            [215, 165, 255],
            [255, 185, 220],
        ],
        defaultBrightnessPct: 80,
        fallbackColorTempKelvin: 4200,
        fallbackColorTempBrightnessPct: 75,
    },
    glisten: {
        colors: [
            [255, 220, 150],
            [200, 230, 255],
            // Both golds sat at hue 40 and differed only in lightness, so at full saturation they
            // would name one colour twice; this one steps ten degrees towards yellow-gold.
            [255, 235, 130],
        ],
        defaultBrightnessPct: 85,
        fallbackColorTempKelvin: 3800,
        fallbackColorTempBrightnessPct: 80,
    },
    colorloop: {
        colors: [
            [120, 80, 255],
            [0, 200, 220],
            [255, 90, 160],
        ],
        defaultBrightnessPct: 80,
        fallbackColorTempKelvin: 4000,
        fallbackColorTempBrightnessPct: 80,
    },
    blink: {
        colors: [NEUTRAL_WHITE_RGB],
        defaultBrightnessPct: 100,
        fallbackColorTempKelvin: 4000,
        fallbackColorTempBrightnessPct: 100,
    },
    breathe: {
        colors: [[255, 230, 190]],
        defaultBrightnessPct: 70,
        fallbackColorTempKelvin: 3000,
        fallbackColorTempBrightnessPct: 70,
    },
    okay: {
        colors: [[45, 255, 75]],
        defaultBrightnessPct: 85,
        fallbackColorTempKelvin: 4000,
        fallbackColorTempBrightnessPct: 85,
    },
    christmas: {
        colors: [
            [255, 0, 0],
            [0, 255, 0],
        ],
        defaultBrightnessPct: 100,
        fallbackColorTempKelvin: 2700,
        fallbackColorTempBrightnessPct: 60,
    },
    halloween: {
        colors: [
            [255, 165, 0],
            [57, 255, 20],
            [135, 0, 255],
        ],
        defaultBrightnessPct: 100,
        fallbackColorTempKelvin: 2700,
        fallbackColorTempBrightnessPct: 60,
    },
    patriotic: {
        colors: [
            [255, 10, 10],
            [235, 240, 255],
            [10, 45, 255],
        ],
        defaultBrightnessPct: 100,
        fallbackColorTempKelvin: 4000,
        fallbackColorTempBrightnessPct: 65,
    },
    easter: {
        colors: [
            [185, 120, 255],
            [255, 140, 200],
            [255, 230, 100],
            [100, 255, 180],
        ],
        defaultBrightnessPct: 100,
        fallbackColorTempKelvin: 4000,
        fallbackColorTempBrightnessPct: 65,
    },
    juneteenth: {
        colors: [
            [255, 15, 15],
            [255, 200, 20],
            [0, 210, 40],
        ],
        defaultBrightnessPct: 100,
        fallbackColorTempKelvin: 3500,
        fallbackColorTempBrightnessPct: 65,
    },
    marine_corps: {
        colors: [
            [235, 0, 0],
            [255, 195, 15],
        ],
        defaultBrightnessPct: 100,
        fallbackColorTempKelvin: 3000,
        fallbackColorTempBrightnessPct: 65,
    },
    new_years: {
        colors: [
            [255, 200, 40],
            [20, 60, 255],
            [255, 20, 147],
            [0, 229, 255],
            [139, 14, 255],
        ],
        defaultBrightnessPct: 100,
        fallbackColorTempKelvin: 3500,
        fallbackColorTempBrightnessPct: 65,
    },
    st_patricks: {
        colors: [
            [0, 210, 45],
            [30, 255, 90],
            [255, 200, 20],
        ],
        defaultBrightnessPct: 100,
        fallbackColorTempKelvin: 3200,
        fallbackColorTempBrightnessPct: 60,
    },
    thanksgiving: {
        colors: [
            [255, 110, 0],
            [255, 185, 20],
            [210, 17, 0],
        ],
        defaultBrightnessPct: 100,
        fallbackColorTempKelvin: 2700,
        fallbackColorTempBrightnessPct: 60,
    },
    valentines: {
        colors: [
            [255, 10, 30],
            [255, 40, 140],
            [255, 120, 180],
        ],
        defaultBrightnessPct: 100,
        fallbackColorTempKelvin: 3500,
        fallbackColorTempBrightnessPct: 60,
    },
    prism: {
        // The complete pure hue wheel: all twelve fully saturated hues at full value, 30° apart, so
        // every channel is 0, 128, or 255. This is the default palette for `prism` requests that do
        // not supply their own `effect_color`.
        colors: [
            [255, 0, 0], // red
            [255, 128, 0], // orange
            [255, 255, 0], // yellow
            [128, 255, 0], // chartreuse
            [0, 255, 0], // green
            [0, 255, 128], // spring green
            [0, 255, 255], // cyan
            [0, 128, 255], // azure
            [0, 0, 255], // blue
            [128, 0, 255], // violet
            [255, 0, 255], // magenta
            [255, 0, 128], // rose
        ],
        defaultBrightnessPct: 100,
        fallbackColorTempKelvin: 3000,
        fallbackColorTempBrightnessPct: 75,
    },
};
