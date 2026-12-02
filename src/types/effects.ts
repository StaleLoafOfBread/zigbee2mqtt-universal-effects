import type {
    ANIMATED_EFFECT_NAMES,
    COMMAND_STATUSES,
    EFFECT_MODES,
    GROUP_EFFECT_MODES,
    LOG_LEVELS,
    PALETTE_SELECTION_STRATEGIES,
    RENDERING_STRATEGIES,
    UNIVERSAL_EFFECTS,
} from "../constants/index.js";

export type UniversalEffectName = (typeof UNIVERSAL_EFFECTS)[number];

export type AnimatedEffectName = (typeof ANIMATED_EFFECT_NAMES)[number];

export type EffectMode = (typeof EFFECT_MODES)[number];

export type RenderingStrategy = (typeof RENDERING_STRATEGIES)[number];

export type PaletteSelectionStrategy = (typeof PALETTE_SELECTION_STRATEGIES)[number];

export type GroupEffectMode = (typeof GROUP_EFFECT_MODES)[number];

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
}

export interface EffectRequestParameters {
    readonly effect: string;
    readonly color?: NormalizedColor;
    readonly colorTempMireds?: number;
    readonly brightness?: number;
    readonly transition?: number;
    /** Colours supplied with the request, replacing an animated effect's own palette. */
    readonly effectColor?: readonly RgbTuple[];
    /**
     * Speed for the animated schedule, clamped to `EFFECT_SPEED_LIMITS`: 0-1 is the Hue-style scale
     * for the dwell and fade, and above 1 it is the dwell itself, in minutes.
     */
    readonly effectSpeed?: number;
    /** How the animated palette picks its next colour. */
    readonly effectMode?: EffectMode;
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
