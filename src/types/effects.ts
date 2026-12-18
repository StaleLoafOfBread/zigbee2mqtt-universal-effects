import type {
    COMMAND_STATUSES,
    EFFECT_MODES,
    EFFECT_PALETTE_MODES,
    EFFECT_SOURCE_PRIORITIES,
    GROUP_EFFECT_MODES,
    LOG_LEVELS,
    PALETTE_ACCENTS,
    PALETTE_CYCLE_TRIGGERS,
    PALETTE_SELECTION_STRATEGIES,
    RENDERING_STRATEGIES,
} from "../constants/index.js";
import type {EFFECT_CATALOG} from "../core/effects/catalog.js";

export type UniversalEffectName = keyof typeof EFFECT_CATALOG;

export type AnimatedEffectName = {
    [K in UniversalEffectName]: (typeof EFFECT_CATALOG)[K] extends {readonly paletteCycle: {readonly trigger: "always"}}
        ? K
        : never;
}[UniversalEffectName];

export type PaletteCycleTrigger = (typeof PALETTE_CYCLE_TRIGGERS)[number];

export type EffectMode = (typeof EFFECT_MODES)[number];

export type EffectPaletteMode = (typeof EFFECT_PALETTE_MODES)[number];

export type PaletteAccent = (typeof PALETTE_ACCENTS)[number];

export type RenderingStrategy = (typeof RENDERING_STRATEGIES)[number];

export type PaletteSelectionStrategy = (typeof PALETTE_SELECTION_STRATEGIES)[number];

export type GroupEffectMode = (typeof GROUP_EFFECT_MODES)[number];

export type EffectSourcePriority = (typeof EFFECT_SOURCE_PRIORITIES)[number];

export type CommandStatus = (typeof COMMAND_STATUSES)[number];

export type LogLevel = (typeof LOG_LEVELS)[number];

export type RgbTuple = readonly [number, number, number];

export interface RgbColor {
    readonly r: number;
    readonly g: number;
    readonly b: number;
}

export interface XyColor {
    readonly x: number;
    readonly y: number;
}

export interface HsColor {
    readonly hue: number;
    readonly saturation: number;
}

export interface HexColor {
    readonly hex: string;
}

export type NormalizedColor =
    | {readonly format: "rgb"; readonly value: RgbColor}
    | {readonly format: "xy"; readonly value: XyColor}
    | {readonly format: "hs"; readonly value: HsColor}
    | {readonly format: "hex"; readonly value: HexColor};

export interface PaletteCycleTiming {
    readonly minDwellMs: number;
    readonly maxDwellMs: number;
    readonly minTransitionSeconds: number;
    readonly maxTransitionSeconds: number;
}

export interface PaletteCycleConfig {
    readonly trigger: PaletteCycleTrigger;
    readonly palette?: readonly RgbTuple[];
    readonly defaultSpeed?: number;
    readonly defaultMode?: EffectMode;
    /** Accent colour added by `effect_palette_mode: "accent"` when the palette has no gold/white. */
    readonly accentColor?: PaletteAccent;
    readonly timing?: PaletteCycleTiming;
    /**
     * Colour-modifiable native effect layered onto the cycle when the request names no
     * `effect_overlay`, so the hardware adds its own motion to the palette colours.
     */
    readonly defaultOverlay?: string;
    /** Default hardware speed (0-1) for `defaultOverlay` when the request omits `effect_overlay_speed`. */
    readonly defaultOverlaySpeed?: number;
}

export interface EffectCatalogSubstitution {
    readonly substitute: string;
    readonly description: string;
    readonly requiresColorModification: boolean;
}

export interface EffectCatalogEntry {
    readonly description: string;
    readonly palette: readonly RgbTuple[];
    readonly defaultBrightnessPct: number;
    readonly fallbackColorTempKelvin: number;
    readonly fallbackColorTempBrightnessPct: number;
    readonly preferredSubstitutions?: readonly EffectCatalogSubstitution[];
    readonly supportsColorOverrideWithNative?: boolean;
    readonly paletteCycle?: PaletteCycleConfig;
}

export interface NativeSubstitutionPreference {
    readonly substitute: UniversalEffectName;
    readonly description: string;
    readonly requiresColorModification: boolean;
}

export interface EffectDefinition {
    readonly name: UniversalEffectName;
    readonly description: string;
    readonly palette: readonly RgbTuple[];
    readonly defaultBrightnessPct: number;
    readonly fallbackColorTempKelvin: number;
    readonly fallbackColorTempBrightnessPct: number;
    readonly preferredSubstitutions: readonly NativeSubstitutionPreference[];
    readonly supportsColorOverrideWithNative: boolean;
    readonly paletteCycle?: PaletteCycleConfig;
}

export interface EffectCyclePaletteOptions {
    readonly effectColor?: readonly RgbTuple[];
    readonly effectPaletteMode?: EffectPaletteMode;
}

export interface EffectRequestParameters {
    readonly effect: string;
    readonly color?: NormalizedColor;
    readonly colorTempMireds?: number;
    readonly brightness?: number;
    readonly transition?: number;
    /** Colours supplied with the request, replacing an animated effect's own palette. */
    readonly effectColor?: readonly RgbTuple[];
    /** Whether an animated palette stays unchanged (`pure`) or repeats white/gold accents (`accent`). */
    readonly effectPaletteMode?: EffectPaletteMode;
    /**
     * Speed for the animated schedule, clamped to `EFFECT_SPEED_LIMITS`: 0-1 is the Hue-style scale
     * for the dwell and fade, and above 1 it is the dwell itself, in minutes.
     */
    readonly effectSpeed?: number;
    /** How the animated palette picks its next colour. */
    readonly effectMode?: EffectMode;
    /** Shared schedule identifier so ungrouped bulbs sync their palette colour and timing. */
    readonly effectSyncId?: string;
    /** Optional color-modifiable native effect (e.g. "sunbeam") layered onto animated palettes. */
    readonly effectOverlay?: string;
    /** Speed (`0`-`1`) forwarded to `effect_overlay` on bulbs that support it. */
    readonly effectOverlaySpeed?: number;
    /**
     * Group mode for this request alone, overriding `effect_group_mode` from the configuration, so
     * one automation can send a group to `group_common` and then address the rest of the bulbs
     * individually with `individual_distinct`.
     */
    readonly groupMode?: GroupEffectMode;
    /** Why a supplied effect setting could not be used; resolution rejects such a request. */
    readonly effectSettingsError?: string;
    readonly restart?: boolean;
    readonly passthroughProperties: Readonly<Record<string, unknown>>;
}
