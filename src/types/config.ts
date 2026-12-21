import type {
    EffectSourcePriority,
    GroupEffectMode,
    LogLevel,
    PaletteSelectionStrategy,
    UniversalEffectName,
} from "./effects.js";

export interface PaletteSelectionConfig {
    readonly strategy: PaletteSelectionStrategy;
    readonly group_consistent: boolean;
}

export interface GroupOptimizationConfig {
    readonly enabled: boolean;
    readonly prefer_zigbee_group_commands: boolean;
    readonly deduplicate_commands: boolean;
}

export interface StateNormalizationConfig {
    readonly enabled: boolean;
}

export interface CompatibilityOverridesConfig {
    readonly enabled: boolean;
}

export interface LoggingConfig {
    readonly level: LogLevel;
}

export interface DeviceOverrideConfig {
    readonly unsupported_effects?: readonly string[];
    readonly preferred_substitutions?: Readonly<Partial<Record<UniversalEffectName, UniversalEffectName>>>;
    readonly color_modifiable_effects?: readonly string[];
    readonly supports_color?: boolean;
    readonly supports_color_temp?: boolean;
    readonly supports_brightness?: boolean;
    readonly palette_selection?: Partial<PaletteSelectionConfig>;
    readonly main_bulb?: boolean;
}

export interface UniversalEffectsConfig {
    readonly enabled: boolean;
    readonly effect_group_mode: GroupEffectMode;
    readonly effect_source_priority: EffectSourcePriority;
    readonly palette_selection: PaletteSelectionConfig;
    readonly group_optimization: GroupOptimizationConfig;
    readonly state_normalization: StateNormalizationConfig;
    readonly compatibility_overrides: CompatibilityOverridesConfig;
    readonly logging: LoggingConfig;
    readonly device_overrides: Readonly<Record<string, DeviceOverrideConfig>>;
    readonly group_overrides: Readonly<Record<string, {readonly palette_selection?: Partial<PaletteSelectionConfig>}>>;
    readonly sync_groups: Readonly<Record<string, readonly string[]>>;
}

export type PartialUniversalEffectsConfig = {
    readonly enabled?: boolean;
    readonly effect_group_mode?: GroupEffectMode;
    readonly effect_source_priority?: EffectSourcePriority;
    readonly palette_selection?: Partial<PaletteSelectionConfig>;
    readonly group_optimization?: Partial<GroupOptimizationConfig>;
    readonly state_normalization?: Partial<StateNormalizationConfig>;
    readonly compatibility_overrides?: Partial<CompatibilityOverridesConfig>;
    readonly logging?: Partial<LoggingConfig>;
    readonly device_overrides?: Readonly<Record<string, DeviceOverrideConfig>>;
    readonly group_overrides?: Readonly<Record<string, {readonly palette_selection?: Partial<PaletteSelectionConfig>}>>;
    readonly sync_groups?: Readonly<Record<string, readonly string[]>>;
};
