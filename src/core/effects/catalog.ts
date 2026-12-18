import type {EffectCatalogEntry} from "../../types/effects.js";

/**
 * Single source of truth for every universal effect definition.
 *
 * `UNIVERSAL_EFFECTS`, `ANIMATED_EFFECT_NAMES`, `NON_COLOR_MODIFIABLE_NATIVE_EFFECTS`,
 * `EFFECT_DEFINITIONS`, `EFFECT_PALETTES`, and `PREFERRED_SUBSTITUTIONS` are all derived from
 * this catalog, so adding or changing an effect happens in one place.
 *
 * Examples:
 * - Static effect (native / substitution / static RGB fallback):
 *   ```ts
 *   my_effect: {
 *       description: "...",
 *       palette: [[255, 180, 90], [255, 140, 60]],
 *       defaultBrightnessPct: 80,
 *       fallbackColorTempKelvin: 2700,
 *       fallbackColorTempBrightnessPct: 75,
 *       preferredSubstitutions: [{ substitute: "candle", description: "...", requiresColorModification: true }],
 *   }
 *   ```
 * - Always-animated palette cycle (like `prism`):
 *   Add `paletteCycle: { trigger: "always" }` (skips native/substitution tiers, always cycles in `basic_rgb`).
 * - Native effect with an animated palette-cycle fallback (e.g. a custom `sunbeam`):
 *   Add `paletteCycle: { trigger: "fallback", defaultSpeed: 0.35, defaultMode: "random" }`
 *   (uses native/substitution on bulbs that support it, and cycles the palette on `basic_rgb` bulbs).
 *
 * Note: Keep this file free of runtime imports (only `import type` is allowed) so `src/constants/index.ts`
 * can derive `UNIVERSAL_EFFECTS` and `ANIMATED_EFFECT_NAMES` from it without circular dependencies.
 */
export const EFFECT_CATALOG = {
    cosmos: {
        description: "Deep space purples, blues, and violets",
        palette: [
            [46, 0, 165],
            [111, 0, 215],
            [0, 28, 205],
        ],
        defaultBrightnessPct: 70,
        fallbackColorTempKelvin: 4500,
        fallbackColorTempBrightnessPct: 45,
        preferredSubstitutions: [
            {
                substitute: "candle",
                description: "Gentle organic luminance variation tinted with purple, blue, and violet",
                requiresColorModification: true,
            },
        ],
    },
    underwater: {
        description: "Oceanic cyan, deep blue, and teal tones",
        palette: [
            [0, 110, 255],
            [0, 190, 210],
            [0, 70, 200],
        ],
        defaultBrightnessPct: 75,
        fallbackColorTempKelvin: 5500,
        fallbackColorTempBrightnessPct: 60,
        preferredSubstitutions: [
            {
                substitute: "glisten",
                description: "Soft shimmering motion tinted with cyan, deep blue, and teal",
                requiresColorModification: true,
            },
        ],
    },
    sunbeam: {
        description: "Warm golden sunlight and amber glow",
        palette: [
            [255, 195, 75],
            [255, 165, 45],
            [255, 220, 120],
        ],
        defaultBrightnessPct: 90,
        fallbackColorTempKelvin: 2700,
        fallbackColorTempBrightnessPct: 90,
        preferredSubstitutions: [
            {
                substitute: "candle",
                description: "Warm golden flicker tinted with gold, amber, and warm white",
                requiresColorModification: true,
            },
        ],
    },
    enchant: {
        description: "Vibrant purple, magenta, and violet shimmer",
        palette: [
            [182, 25, 255],
            [255, 45, 181],
            [79, 25, 255],
        ],
        defaultBrightnessPct: 75,
        fallbackColorTempKelvin: 3200,
        fallbackColorTempBrightnessPct: 55,
        preferredSubstitutions: [
            {
                substitute: "opal",
                description: "Luminous shifting tone tinted with purple, magenta, and violet",
                requiresColorModification: true,
            },
        ],
    },
    sunset: {
        description: "Warm sunset orange, red, and amber",
        palette: [
            [255, 85, 25],
            [255, 120, 40],
            [255, 17, 10],
        ],
        defaultBrightnessPct: 65,
        fallbackColorTempKelvin: 2000,
        fallbackColorTempBrightnessPct: 55,
        preferredSubstitutions: [
            {
                substitute: "fireplace",
                description: "Rich ember-like movement tinted with orange, red, and amber",
                requiresColorModification: true,
            },
        ],
    },
    sunrise: {
        description: "Soft morning peach, gold, and warm orange",
        palette: [
            [255, 145, 55],
            [255, 185, 95],
            [255, 115, 45],
        ],
        defaultBrightnessPct: 80,
        fallbackColorTempKelvin: 2400,
        fallbackColorTempBrightnessPct: 75,
        preferredSubstitutions: [
            {
                substitute: "candle",
                description: "Soft warm glow tinted with peach, gold, and warm orange",
                requiresColorModification: true,
            },
        ],
    },
    candle: {
        description: "Warm flickering candle glow",
        palette: [
            [255, 147, 41],
            [255, 125, 25],
        ],
        defaultBrightnessPct: 55,
        fallbackColorTempKelvin: 2000,
        fallbackColorTempBrightnessPct: 45,
        preferredSubstitutions: [
            {
                substitute: "fireplace",
                description: "Warm flame-like substitute",
                requiresColorModification: false,
            },
        ],
    },
    fireplace: {
        description: "Deep glowing fireplace embers",
        palette: [
            [255, 72, 12],
            [255, 105, 20],
            [238, 40, 0],
        ],
        defaultBrightnessPct: 65,
        fallbackColorTempKelvin: 2000,
        fallbackColorTempBrightnessPct: 55,
        preferredSubstitutions: [
            {
                substitute: "candle",
                description: "Gentle warm flame substitute",
                requiresColorModification: false,
            },
        ],
    },
    sparkle: {
        description: "Crisp warm and cool sparkling highlights",
        palette: [
            [255, 230, 180],
            [220, 235, 255],
            [255, 210, 145],
        ],
        defaultBrightnessPct: 85,
        fallbackColorTempKelvin: 3500,
        fallbackColorTempBrightnessPct: 85,
        preferredSubstitutions: [
            {
                substitute: "glisten",
                description: "Shimmering highlight substitute",
                requiresColorModification: false,
            },
        ],
    },
    opal: {
        description: "Iridescent pastel aqua, lavender, and rose",
        palette: [
            [150, 225, 255],
            [215, 165, 255],
            [255, 185, 220],
        ],
        defaultBrightnessPct: 80,
        fallbackColorTempKelvin: 4200,
        fallbackColorTempBrightnessPct: 75,
    },
    glisten: {
        description: "Luminous warm golden and soft blue sheen",
        palette: [
            [255, 220, 150],
            [200, 230, 255],
            // Both golds sat at hue 40 and differed only in lightness, so at full saturation they
            // would name one colour twice; this one steps ten degrees towards yellow-gold.
            [255, 235, 130],
        ],
        defaultBrightnessPct: 85,
        fallbackColorTempKelvin: 3800,
        fallbackColorTempBrightnessPct: 80,
        preferredSubstitutions: [
            {
                substitute: "sparkle",
                description: "Bright twinkling substitute",
                requiresColorModification: false,
            },
        ],
    },
    colorloop: {
        description: "Native hardware color cycling",
        palette: [
            [120, 80, 255],
            [0, 200, 220],
            [255, 90, 160],
        ],
        defaultBrightnessPct: 80,
        fallbackColorTempKelvin: 4000,
        fallbackColorTempBrightnessPct: 80,
        supportsColorOverrideWithNative: false,
    },
    blink: {
        description: "Native hardware single blink alert",
        palette: [[255, 255, 255]],
        defaultBrightnessPct: 100,
        fallbackColorTempKelvin: 4000,
        fallbackColorTempBrightnessPct: 100,
        supportsColorOverrideWithNative: false,
    },
    breathe: {
        description: "Native hardware gentle breathe alert",
        palette: [[255, 230, 190]],
        defaultBrightnessPct: 70,
        fallbackColorTempKelvin: 3000,
        fallbackColorTempBrightnessPct: 70,
        supportsColorOverrideWithNative: false,
    },
    okay: {
        description: "Native hardware confirmation flash",
        palette: [[45, 255, 75]],
        defaultBrightnessPct: 85,
        fallbackColorTempKelvin: 4000,
        fallbackColorTempBrightnessPct: 85,
        supportsColorOverrideWithNative: false,
    },
    christmas: {
        description: "Each bulb alternates between red and green on its own random schedule",
        palette: [
            [255, 0, 0],
            [0, 255, 0],
        ],
        defaultBrightnessPct: 100,
        fallbackColorTempKelvin: 2700,
        fallbackColorTempBrightnessPct: 60,
        // Accent mode repeats gold slots for Christmas; other palettes default to white.
        paletteCycle: {trigger: "always", accentColor: "gold"},
    },
    hanukkah: {
        description: "Each bulb cycles between deep blue, sky blue, and pale ice blue",
        // The Festival of Lights: a deep flag blue, a sky blue, and a very pale ice blue for
        // brightness without a native overlay.
        palette: [
            [0, 56, 184],
            [58, 160, 255],
            [210, 232, 255],
        ],
        defaultBrightnessPct: 100,
        fallbackColorTempKelvin: 2700,
        fallbackColorTempBrightnessPct: 65,
        paletteCycle: {trigger: "always"},
    },
    halloween: {
        description: "Each bulb cycles between slime green, purple, and orange",
        palette: [
            [255, 165, 0],
            [57, 255, 20],
            [135, 0, 255],
        ],
        defaultBrightnessPct: 100,
        fallbackColorTempKelvin: 2700,
        fallbackColorTempBrightnessPct: 60,
        paletteCycle: {trigger: "always"},
    },
    patriotic: {
        description: "Each bulb cycles between red, white, and blue",
        palette: [
            [255, 10, 10],
            [235, 240, 255],
            [10, 45, 255],
        ],
        defaultBrightnessPct: 100,
        fallbackColorTempKelvin: 4000,
        fallbackColorTempBrightnessPct: 65,
        paletteCycle: {trigger: "always"},
    },
    easter: {
        description: "Each bulb cycles between violet, rose, yellow, and spring green",
        palette: [
            [185, 120, 255],
            [255, 140, 200],
            [255, 230, 100],
            [100, 255, 180],
        ],
        defaultBrightnessPct: 100,
        fallbackColorTempKelvin: 4000,
        fallbackColorTempBrightnessPct: 65,
        paletteCycle: {trigger: "always"},
    },
    juneteenth: {
        description: "Each bulb cycles between red, amber, and green",
        palette: [
            [255, 15, 15],
            [255, 200, 20],
            [0, 210, 40],
        ],
        defaultBrightnessPct: 100,
        fallbackColorTempKelvin: 3500,
        fallbackColorTempBrightnessPct: 65,
        paletteCycle: {trigger: "always"},
    },
    marine_corps: {
        description: "Each bulb alternates between scarlet and gold",
        palette: [
            [235, 0, 0],
            [255, 195, 15],
        ],
        defaultBrightnessPct: 100,
        fallbackColorTempKelvin: 3000,
        fallbackColorTempBrightnessPct: 65,
        paletteCycle: {trigger: "always"},
    },
    new_years: {
        description: "Each bulb cycles between gold, blue, rose, cyan, and violet",
        palette: [
            [255, 200, 40],
            [20, 60, 255],
            [255, 20, 147],
            [0, 229, 255],
            [139, 14, 255],
        ],
        defaultBrightnessPct: 100,
        fallbackColorTempKelvin: 3500,
        fallbackColorTempBrightnessPct: 65,
        paletteCycle: {trigger: "always"},
    },
    st_patricks: {
        description: "Each bulb cycles between two greens and gold",
        palette: [
            [0, 210, 45],
            [30, 255, 90],
            [255, 200, 20],
        ],
        defaultBrightnessPct: 100,
        fallbackColorTempKelvin: 3200,
        fallbackColorTempBrightnessPct: 60,
        paletteCycle: {trigger: "always"},
    },
    thanksgiving: {
        description: "Each bulb cycles between orange, amber, and red",
        palette: [
            [255, 110, 0],
            [255, 185, 20],
            [210, 17, 0],
        ],
        defaultBrightnessPct: 100,
        fallbackColorTempKelvin: 2700,
        fallbackColorTempBrightnessPct: 60,
        paletteCycle: {trigger: "always"},
    },
    valentines: {
        description: "Each bulb cycles between red, rose, and pink",
        palette: [
            [255, 10, 30],
            [255, 40, 140],
            [255, 120, 180],
        ],
        defaultBrightnessPct: 100,
        fallbackColorTempKelvin: 3500,
        fallbackColorTempBrightnessPct: 60,
        paletteCycle: {trigger: "always"},
    },
    prism: {
        description: "Each bulb cycles through pure, fully saturated hues, or any palette supplied with the request",
        // The complete pure hue wheel: all twelve fully saturated hues at full value, 30° apart, so
        // every channel is 0, 128, or 255. This is the default palette for `prism` requests that do
        // not supply their own `effect_color`.
        palette: [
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
        paletteCycle: {trigger: "always"},
    },
    police: {
        description: "Rapid red and blue flashing police lights",
        palette: [
            [255, 0, 0],
            [0, 0, 255],
        ],
        defaultBrightnessPct: 100,
        fallbackColorTempKelvin: 5000,
        fallbackColorTempBrightnessPct: 100,
        paletteCycle: {
            trigger: "always",
            defaultMode: "sequence",
            timing: {
                minDwellMs: 1500,
                maxDwellMs: 1500,
                minTransitionSeconds: 0,
                maxTransitionSeconds: 0,
            },
        },
    },
} as const satisfies Record<string, EffectCatalogEntry>;
