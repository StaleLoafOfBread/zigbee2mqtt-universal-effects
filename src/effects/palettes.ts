import {NEUTRAL_WHITE_RGB} from "../constants/index.js";
import type {RgbTuple, UniversalEffectName} from "../types/effects.js";

export interface EffectPaletteEntry {
    readonly colors: readonly RgbTuple[];
    readonly defaultBrightnessPct: number;
    readonly fallbackColorTempKelvin: number;
    readonly fallbackColorTempBrightnessPct: number;
}

/**
 * Authoritative RGB palettes (0-255) and color-temperature fallbacks for all universal effects.
 * Core 11 lighting effects follow plan.md §7.2 and §7.3 verbatim; identify/cycle effects provide
 * single-command static fallbacks so no software animation is ever needed.
 */
export const EFFECT_PALETTES: Readonly<Record<UniversalEffectName, EffectPaletteEntry>> = {
    cosmos: {
        colors: [
            [55, 20, 145],
            [110, 25, 190],
            [30, 50, 175],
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
            [175, 45, 235],
            [235, 65, 175],
            [95, 55, 225],
        ],
        defaultBrightnessPct: 75,
        fallbackColorTempKelvin: 3200,
        fallbackColorTempBrightnessPct: 55,
    },
    sunset: {
        colors: [
            [255, 85, 25],
            [255, 120, 40],
            [220, 50, 45],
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
            [230, 45, 8],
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
            [255, 235, 195],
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
        colors: [[80, 220, 100]],
        defaultBrightnessPct: 85,
        fallbackColorTempKelvin: 4000,
        fallbackColorTempBrightnessPct: 85,
    },
    christmas: {
        colors: [
            [220, 30, 30],
            [0, 140, 60],
        ],
        defaultBrightnessPct: 100,
        fallbackColorTempKelvin: 2700,
        fallbackColorTempBrightnessPct: 60,
    },
    halloween: {
        colors: [
            [120, 220, 30],
            [150, 40, 210],
            [255, 120, 20],
        ],
        defaultBrightnessPct: 100,
        fallbackColorTempKelvin: 2700,
        fallbackColorTempBrightnessPct: 60,
    },
    patriotic: {
        colors: [
            [220, 30, 30],
            [255, 255, 255],
            [25, 60, 200],
        ],
        defaultBrightnessPct: 100,
        fallbackColorTempKelvin: 4000,
        fallbackColorTempBrightnessPct: 65,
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
