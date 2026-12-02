import {PALETTE_SELECTION_STRATEGIES} from "../constants/index.js";
import {DEFAULT_CONFIG} from "./defaults.js";

/**
 * One configurable override key, described once so the generated documentation and the validator
 * cannot disagree about what `universal_effects.json` accepts.
 */
export interface ConfigSettingDoc {
    readonly key: string;
    readonly type: string;
    /** Value the extension uses when the key is absent; undefined when the discovered value wins. */
    readonly defaultValue?: string;
    readonly description: string;
}

const PALETTE_STRATEGY_VALUES = PALETTE_SELECTION_STRATEGIES.map((strategy) => `\`${strategy}\``).join(" or ");

/** Keys accepted under `device_overrides.<device friendly name>`. */
export const DEVICE_OVERRIDE_SETTINGS: readonly ConfigSettingDoc[] = [
    {
        key: "unsupported_effects",
        type: "array of effect names",
        description:
            "Forces these effects to skip the native tier on this bulb, even though it advertises them.",
    },
    {
        key: "preferred_substitutions",
        type: "effect name \u2192 effect name",
        description:
            "Tries this native effect first when the requested effect is not available, once the built-in substitution list has been checked. The animated palette effects ignore this: they always render as plain colours.",
    },
    {
        key: "color_modifiable_effects",
        type: "array of effect names",
        description:
            "Replaces the derived list of native effects that accept a tint colour, so a bulb the discovery rules get wrong can still animate.",
    },
    {
        key: "supports_color",
        type: "boolean",
        description:
            "Forces discovery to treat the bulb as colour-capable, or as colour-blind when false.",
    },
    {
        key: "supports_color_temp",
        type: "boolean",
        description: "Forces discovery to treat the bulb as supporting colour temperature, or not.",
    },
    {
        key: "supports_brightness",
        type: "boolean",
        description: "Forces discovery to treat the bulb as dimmable, or as on/off only.",
    },
    {
        key: "palette_selection.strategy",
        type: PALETTE_STRATEGY_VALUES,
        defaultValue: DEFAULT_CONFIG.palette_selection.strategy,
        description: "Overrides how this bulb picks its palette colour.",
    },
    {
        key: "palette_selection.group_consistent",
        type: "boolean",
        defaultValue: String(DEFAULT_CONFIG.palette_selection.group_consistent),
        description: "Overrides whether this bulb shares its palette choice with the rest of its group.",
    },
];

/** Keys accepted under `group_overrides.<group friendly name>`. */
export const GROUP_OVERRIDE_SETTINGS: readonly ConfigSettingDoc[] = [
    {
        key: "palette_selection.strategy",
        type: PALETTE_STRATEGY_VALUES,
        defaultValue: DEFAULT_CONFIG.palette_selection.strategy,
        description: "Overrides how every member of the group picks its palette colour.",
    },
    {
        key: "palette_selection.group_consistent",
        type: "boolean",
        defaultValue: String(DEFAULT_CONFIG.palette_selection.group_consistent),
        description: "Overrides whether the group's members share one palette colour.",
    },
];
