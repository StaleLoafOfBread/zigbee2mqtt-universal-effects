import type {NativeSubstitutionPreference, UniversalEffectName} from "../../types/effects.js";

/**
 * Preferred native substitutions when a requested effect is unavailable or unsupported.
 * Substitutions are verified against device capabilities and color-modifiability before use.
 */
export const PREFERRED_SUBSTITUTIONS: Readonly<
    Partial<Record<UniversalEffectName, readonly NativeSubstitutionPreference[]>>
> = {
    cosmos: [
        {
            substitute: "candle",
            description: "Gentle organic luminance variation tinted with purple, blue, and violet",
            requiresColorModification: true,
        },
    ],
    underwater: [
        {
            substitute: "glisten",
            description: "Soft shimmering motion tinted with cyan, deep blue, and teal",
            requiresColorModification: true,
        },
    ],
    sunbeam: [
        {
            substitute: "candle",
            description: "Warm golden flicker tinted with gold, amber, and warm white",
            requiresColorModification: true,
        },
    ],
    enchant: [
        {
            substitute: "opal",
            description: "Luminous shifting tone tinted with purple, magenta, and violet",
            requiresColorModification: true,
        },
    ],
    sunset: [
        {
            substitute: "fireplace",
            description: "Rich ember-like movement tinted with orange, red, and amber",
            requiresColorModification: true,
        },
    ],
    sunrise: [
        {
            substitute: "candle",
            description: "Soft warm glow tinted with peach, gold, and warm orange",
            requiresColorModification: true,
        },
    ],
    sparkle: [
        {
            substitute: "glisten",
            description: "Shimmering highlight substitute",
            requiresColorModification: false,
        },
    ],
    glisten: [
        {
            substitute: "sparkle",
            description: "Bright twinkling substitute",
            requiresColorModification: false,
        },
    ],
    candle: [
        {
            substitute: "fireplace",
            description: "Warm flame-like substitute",
            requiresColorModification: false,
        },
    ],
    fireplace: [
        {
            substitute: "candle",
            description: "Gentle warm flame substitute",
            requiresColorModification: false,
        },
    ],
};
