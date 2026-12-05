import type {UniversalEffectsConfig} from "../types/config.js";

export const DEFAULT_CONFIG: UniversalEffectsConfig = {
    enabled: true,
    effect_group_mode: "individual_distinct",
    effect_source_priority: "native_first",
    palette_selection: {
        strategy: "random",
        group_consistent: true,
    },
    group_optimization: {
        enabled: true,
        prefer_zigbee_group_commands: true,
        deduplicate_commands: true,
    },
    state_normalization: {
        enabled: true,
    },
    compatibility_overrides: {
        enabled: true,
    },
    logging: {
        level: "info",
    },
    device_overrides: {},
    group_overrides: {},
    sync_groups: {},
};
