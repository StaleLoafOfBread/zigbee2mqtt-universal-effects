import {existsSync, readFileSync} from "node:fs";
import path from "node:path";
import {
    EFFECT_SOURCE_PRIORITIES,
    EFFECT_SOURCE_PRIORITY_SET,
    GROUP_EFFECT_MODE_SET,
    GROUP_EFFECT_MODES,
    LOG_LEVELS,
    PALETTE_SELECTION_STRATEGIES,
    TOPIC_CONSTANTS,
} from "../constants/index.js";
import {isUniversalEffect} from "../core/effects/definitions.js";
import type {
    DeviceOverrideConfig,
    PaletteSelectionConfig,
    PartialUniversalEffectsConfig,
    UniversalEffectsConfig,
} from "../types/config.js";
import type {
    EffectSourcePriority,
    GroupEffectMode,
    LogLevel,
    PaletteSelectionStrategy,
    UniversalEffectName,
} from "../types/effects.js";
import type {Z2MSettings} from "../types/z2m.js";
import {isRecord} from "../utils/guards.js";
import {DEFAULT_CONFIG} from "./defaults.js";

const VALID_STRATEGIES = new Set<string>(PALETTE_SELECTION_STRATEGIES);
const VALID_LOG_LEVELS = new Set<string>(LOG_LEVELS);

type GroupOverrideConfig = UniversalEffectsConfig["group_overrides"][string];

function isPaletteSelectionStrategy(value: unknown): value is PaletteSelectionStrategy {
    return typeof value === "string" && VALID_STRATEGIES.has(value);
}

function isLogLevel(value: unknown): value is LogLevel {
    return typeof value === "string" && VALID_LOG_LEVELS.has(value);
}

function isGroupEffectMode(value: unknown): value is GroupEffectMode {
    return typeof value === "string" && GROUP_EFFECT_MODE_SET.has(value);
}

function isEffectSourcePriority(value: unknown): value is EffectSourcePriority {
    return typeof value === "string" && EFFECT_SOURCE_PRIORITY_SET.has(value);
}

function sanitizeStringArray(value: unknown): readonly string[] | undefined {
    if (!Array.isArray(value)) {
        return undefined;
    }
    return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
}

function sanitizePaletteSelection(value: unknown): Partial<PaletteSelectionConfig> | undefined {
    if (!isRecord(value)) {
        return undefined;
    }

    const selection: Partial<PaletteSelectionConfig> = {
        ...(isPaletteSelectionStrategy(value.strategy) ? {strategy: value.strategy} : {}),
        ...(typeof value.group_consistent === "boolean" ? {group_consistent: value.group_consistent} : {}),
    };

    return Object.keys(selection).length > 0 ? selection : undefined;
}

function sanitizeSubstitutions(
    value: unknown,
): Readonly<Partial<Record<UniversalEffectName, UniversalEffectName>>> | undefined {
    if (!isRecord(value)) {
        return undefined;
    }

    const result: Partial<Record<UniversalEffectName, UniversalEffectName>> = {};
    for (const [requested, substitute] of Object.entries(value)) {
        if (isUniversalEffect(requested) && typeof substitute === "string" && isUniversalEffect(substitute)) {
            result[requested] = substitute;
        }
    }
    return result;
}

function sanitizeDeviceOverride(raw: unknown): DeviceOverrideConfig | undefined {
    if (!isRecord(raw)) {
        return undefined;
    }

    const unsupportedEffects = sanitizeStringArray(raw.unsupported_effects);
    const preferredSubstitutions = sanitizeSubstitutions(raw.preferred_substitutions);
    const colorModifiableEffects = sanitizeStringArray(raw.color_modifiable_effects);
    const paletteSelection = sanitizePaletteSelection(raw.palette_selection);

    return {
        ...(unsupportedEffects ? {unsupported_effects: unsupportedEffects} : {}),
        ...(preferredSubstitutions ? {preferred_substitutions: preferredSubstitutions} : {}),
        ...(colorModifiableEffects ? {color_modifiable_effects: colorModifiableEffects} : {}),
        ...(typeof raw.supports_color === "boolean" ? {supports_color: raw.supports_color} : {}),
        ...(typeof raw.supports_color_temp === "boolean" ? {supports_color_temp: raw.supports_color_temp} : {}),
        ...(typeof raw.supports_brightness === "boolean" ? {supports_brightness: raw.supports_brightness} : {}),
        ...(paletteSelection ? {palette_selection: paletteSelection} : {}),
        ...(typeof raw.main_bulb === "boolean" ? {main_bulb: raw.main_bulb} : {}),
    };
}

function sanitizeDeviceOverrides(raw: unknown): Record<string, DeviceOverrideConfig> {
    const deviceOverrides: Record<string, DeviceOverrideConfig> = {};
    if (!isRecord(raw)) {
        return deviceOverrides;
    }

    for (const [key, value] of Object.entries(raw)) {
        const sanitized = sanitizeDeviceOverride(value);
        if (sanitized) {
            deviceOverrides[key] = sanitized;
        }
    }
    return deviceOverrides;
}

function sanitizeGroupOverrides(raw: unknown): Record<string, GroupOverrideConfig> {
    const groupOverrides: Record<string, GroupOverrideConfig> = {};
    if (!isRecord(raw)) {
        return groupOverrides;
    }

    for (const [key, value] of Object.entries(raw)) {
        if (!isRecord(value) || !isRecord(value.palette_selection)) {
            continue;
        }

        const paletteSelection = value.palette_selection;
        if (paletteSelection.strategy !== undefined && !isPaletteSelectionStrategy(paletteSelection.strategy)) {
            throw new Error(`Invalid group_overrides['${key}'].palette_selection.strategy '${String(paletteSelection.strategy)}'.`);
        }

        groupOverrides[key] = {
            palette_selection: sanitizePaletteSelection(paletteSelection) ?? {},
        };
    }
    return groupOverrides;
}

function sanitizeSyncGroups(raw: unknown): Record<string, readonly string[]> {
    const syncGroups: Record<string, readonly string[]> = {};
    if (!isRecord(raw)) {
        return syncGroups;
    }

    for (const [key, value] of Object.entries(raw)) {
        const syncId = key.trim();
        if (syncId.length === 0 || !Array.isArray(value)) {
            continue;
        }
        const members = [
            ...new Set(
                value
                    .filter((entry): entry is string => typeof entry === "string")
                    .map((entry) => entry.trim())
                    .filter((entry) => entry.length > 0),
            ),
        ];
        if (members.length > 0) {
            syncGroups[syncId] = members;
        }
    }
    return syncGroups;
}

/**
 * Validates and merges a raw partial configuration with DEFAULT_CONFIG.
 * Rejects unsupported palette strategies (such as "cycle") to enforce the no-animation rule.
 */
export function validateConfig(raw?: PartialUniversalEffectsConfig | unknown): UniversalEffectsConfig {
    if (!isRecord(raw)) {
        return DEFAULT_CONFIG;
    }

    const paletteRaw = isRecord(raw.palette_selection) ? raw.palette_selection : undefined;
    if (paletteRaw?.strategy !== undefined && !isPaletteSelectionStrategy(paletteRaw.strategy)) {
        throw new Error(
            `Invalid palette_selection.strategy '${String(paletteRaw.strategy)}'. Allowed values: ${PALETTE_SELECTION_STRATEGIES.join(", ")}.`,
        );
    }

    const groupOptRaw = isRecord(raw.group_optimization) ? raw.group_optimization : undefined;
    const stateNormRaw = isRecord(raw.state_normalization) ? raw.state_normalization : undefined;
    const overridesRaw = isRecord(raw.compatibility_overrides) ? raw.compatibility_overrides : undefined;
    const loggingRaw = isRecord(raw.logging) ? raw.logging : undefined;

    if (loggingRaw?.level !== undefined && !isLogLevel(loggingRaw.level)) {
        throw new Error(`Invalid logging.level '${String(loggingRaw.level)}'. Allowed values: ${LOG_LEVELS.join(", ")}.`);
    }

    if (raw.effect_group_mode !== undefined && !isGroupEffectMode(raw.effect_group_mode)) {
        throw new Error(
            `Invalid effect_group_mode '${String(raw.effect_group_mode)}'. Allowed values: ${GROUP_EFFECT_MODES.join(", ")}.`,
        );
    }

    if (raw.effect_source_priority !== undefined && !isEffectSourcePriority(raw.effect_source_priority)) {
        throw new Error(
            `Invalid effect_source_priority '${String(raw.effect_source_priority)}'. Allowed values: ${EFFECT_SOURCE_PRIORITIES.join(", ")}.`,
        );
    }

    return {
        enabled: typeof raw.enabled === "boolean" ? raw.enabled : DEFAULT_CONFIG.enabled,
        effect_group_mode: isGroupEffectMode(raw.effect_group_mode)
            ? raw.effect_group_mode
            : DEFAULT_CONFIG.effect_group_mode,
        effect_source_priority: isEffectSourcePriority(raw.effect_source_priority)
            ? raw.effect_source_priority
            : DEFAULT_CONFIG.effect_source_priority,
        palette_selection: {
            strategy:
                paletteRaw && isPaletteSelectionStrategy(paletteRaw.strategy)
                    ? paletteRaw.strategy
                    : DEFAULT_CONFIG.palette_selection.strategy,
            group_consistent:
                typeof paletteRaw?.group_consistent === "boolean"
                    ? paletteRaw.group_consistent
                    : DEFAULT_CONFIG.palette_selection.group_consistent,
        },
        group_optimization: {
            enabled:
                typeof groupOptRaw?.enabled === "boolean"
                    ? groupOptRaw.enabled
                    : DEFAULT_CONFIG.group_optimization.enabled,
            prefer_zigbee_group_commands:
                typeof groupOptRaw?.prefer_zigbee_group_commands === "boolean"
                    ? groupOptRaw.prefer_zigbee_group_commands
                    : DEFAULT_CONFIG.group_optimization.prefer_zigbee_group_commands,
            deduplicate_commands:
                typeof groupOptRaw?.deduplicate_commands === "boolean"
                    ? groupOptRaw.deduplicate_commands
                    : DEFAULT_CONFIG.group_optimization.deduplicate_commands,
        },
        state_normalization: {
            enabled:
                typeof stateNormRaw?.enabled === "boolean"
                    ? stateNormRaw.enabled
                    : DEFAULT_CONFIG.state_normalization.enabled,
        },
        compatibility_overrides: {
            enabled:
                typeof overridesRaw?.enabled === "boolean"
                    ? overridesRaw.enabled
                    : DEFAULT_CONFIG.compatibility_overrides.enabled,
        },
        logging: {
            level:
                loggingRaw && isLogLevel(loggingRaw.level) ? loggingRaw.level : DEFAULT_CONFIG.logging.level,
        },
        device_overrides: sanitizeDeviceOverrides(raw.device_overrides),
        group_overrides: sanitizeGroupOverrides(raw.group_overrides),
        sync_groups: sanitizeSyncGroups(raw.sync_groups),
    };
}

function readExternalConfigFile(): unknown {
    const explicitPath = process.env[TOPIC_CONSTANTS.CONFIG_ENV_VAR];
    const dataDir = process.env[TOPIC_CONSTANTS.Z2M_DATA_ENV_VAR];
    const candidatePath =
        explicitPath ?? (dataDir ? path.join(dataDir, TOPIC_CONSTANTS.DEFAULT_CONFIG_FILENAME) : undefined);

    if (!candidatePath || !existsSync(candidatePath)) {
        return undefined;
    }

    try {
        const content = readFileSync(candidatePath, "utf8");
        const parsed: unknown = JSON.parse(content);
        if (isRecord(parsed) && isRecord(parsed.universal_effects)) {
            return parsed.universal_effects;
        }
        return parsed;
    } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        throw new Error(`Failed to read universal effects configuration from '${candidatePath}': ${reason}`);
    }
}

/**
 * Loads configuration from Zigbee2MQTT settings (if present) or the sidecar JSON file
 * in Zigbee2MQTT's data directory.
 */
export function loadConfig(settings?: Z2MSettings): UniversalEffectsConfig {
    const fromSettings = settings?.get()?.universal_effects;
    if (fromSettings !== undefined) {
        return validateConfig(fromSettings);
    }

    const fromFile = readExternalConfigFile();
    if (fromFile !== undefined) {
        return validateConfig(fromFile);
    }

    return DEFAULT_CONFIG;
}
