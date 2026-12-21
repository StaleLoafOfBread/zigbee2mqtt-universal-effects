/**
 * Single source of truth for all domain constants, limits, topic markers, and tolerances.
 */
import {EFFECT_CATALOG} from "../core/effects/catalog.js";
import type {AnimatedEffectName, EffectCatalogEntry, UniversalEffectName} from "../types/effects.js";

/**
 * When a palette cycle runs for an effect:
 * - `always`: skips native/substitution tiers and always cycles colours in `basic_rgb`.
 * - `fallback`: tries native/substitution first, and cycles colours if the bulb falls back to `basic_rgb`.
 */
export const PALETTE_CYCLE_TRIGGERS = ["always", "fallback"] as const;

/**
 * How an animated palette treats accent slots:
 * - `pure`: cycle the defined palette unchanged.
 * - `accent`: add or repeat gold/white until accent slots equal all non-accent slots combined.
 */
export const EFFECT_PALETTE_MODES = ["pure", "accent"] as const;

/** Derived lookup so request parsing and palette resolution share one membership check. */
export const EFFECT_PALETTE_MODE_SET: ReadonlySet<string> = new Set(EFFECT_PALETTE_MODES);

/** Accent colour choices for `accent` palette mode. */
export const PALETTE_ACCENTS = ["gold", "white"] as const;

/** Default accent colour when a palette has neither white nor gold. */
export const DEFAULT_PALETTE_ACCENT = "white" as const;

/** RGB values used for generated accent slots. */
export const PALETTE_ACCENT_RGB = {
    gold: [255, 200, 20],
    white: [255, 255, 255],
} as const satisfies Record<(typeof PALETTE_ACCENTS)[number], readonly [number, number, number]>;

/**
 * Alternating per-bulb probability of keeping an existing palette colour when switching into
 * `accent` mode (100% switch, 50% switch, repeating).
 */
export const PALETTE_ACCENT_PRESERVE_CHANCES = [0, 0.5] as const;

/**
 * Per-bulb probability of keeping an accent colour (white/gold) when switching from `accent`
 * back to `pure` mode (100% switch on the first accent bulb, then 75% for the rest).
 */
export const PALETTE_PURE_FROM_ACCENT_PRESERVE_CHANCES = [0, 0.25] as const;

/**
 * Tolerances for recognizing existing white/gold palette entries. The patriotic off-white stripe
 * counts as white, and the legacy gold/amber palette entries count as gold.
 */
export const PALETTE_ACCENT_MATCH = {
    WHITE_MIN_CHANNEL: 220,
    WHITE_MAX_CHANNEL_SPREAD: 40,
    GOLD_CHANNEL_DELTA: 25,
} as const;

const CATALOG_ENTRIES = Object.entries(EFFECT_CATALOG) as [UniversalEffectName, EffectCatalogEntry][];

/**
 * Animated palette effects (`trigger: "always"`): every bulb starts on a random palette colour,
 * then moves to another palette colour on its own random schedule. A native effect brings its own
 * colours and timing, which would replace the palette and its schedule, so resolution never
 * activates one for these names.
 */
export const ANIMATED_EFFECT_NAMES: readonly AnimatedEffectName[] = CATALOG_ENTRIES.filter(
    ([, entry]) => entry.paletteCycle?.trigger === "always",
).map(([name]) => name as AnimatedEffectName);

/** Derived lookup so the scheduler gate and state normalization share one membership check. */
export const ANIMATED_EFFECT_NAME_SET: ReadonlySet<string> = new Set(ANIMATED_EFFECT_NAMES);

/**
 * Effect values that stop a running native effect, most specific first. A palette cycle sends the
 * first one the device advertises, so a previously running effect cannot tint or animate its
 * colours.
 */
export const STOP_EFFECT_COMMAND_VALUES = ["stop_hue_effect", "stop_effect", "finish_effect", "none"] as const;

export const UNIVERSAL_EFFECTS: readonly UniversalEffectName[] = Object.keys(
    EFFECT_CATALOG,
) as UniversalEffectName[];

export const RENDERING_STRATEGIES = [
    "native",
    "native_substitution",
    "basic_rgb",
    "tunable_white",
    "brightness_only",
    "on_off",
] as const;

export const PALETTE_SELECTION_STRATEGIES = ["random", "first"] as const;

export const COMMAND_STATUSES = ["pending", "sent", "confirmed", "failed", "unknown"] as const;

export const LOG_LEVELS = ["debug", "info", "warn", "error"] as const;

export const LIGHT_STATES = {
    ON: "ON",
    OFF: "OFF",
} as const;

export const AVAILABILITY_STATES = {
    ONLINE: "online",
    OFFLINE: "offline",
} as const;

/**
 * Single source of truth for Zigbee2MQTT light property keys used in command payloads
 * and device state reports.
 */
export const LIGHT_PROPERTY = {
    STATE: "state",
    EFFECT: "effect",
    BRIGHTNESS: "brightness",
    BRIGHTNESS_PCT: "brightness_pct",
    COLOR: "color",
    COLOR_TEMP: "color_temp",
    COLOR_TEMP_KELVIN: "color_temp_kelvin",
    COLOR_XY: "color_xy",
    COLOR_HS: "color_hs",
    RGB_COLOR: "rgb_color",
    XY_COLOR: "xy_color",
    HS_COLOR: "hs_color",
    TRANSITION: "transition",
    RESTART: "restart",
} as const;

/**
 * Request key on the universal effect topic asking for a capability and strategy report, and the
 * topic segment the answer is published on. An extension control key, deliberately not part of
 * `LIGHT_PROPERTY` or any light command payload.
 */
export const DIAGNOSTICS_REQUEST_KEY = "diagnostics";

/**
 * Per-request animated palette settings. Like `diagnostics`, these are extension control keys: they
 * steer the schedule inside the extension and are never forwarded as light command properties.
 */
export const EFFECT_SETTING_KEYS = {
    COLOR: "effect_color",
    PALETTE_MODE: "effect_palette_mode",
    SPEED: "effect_speed",
    MODE: "effect_mode",
    SYNC_ID: "effect_sync_id",
    OVERLAY: "effect_overlay",
    OVERLAY_SPEED: "effect_overlay_speed",
} as const;

/**
 * Request key overriding `effect_group_mode` for a single request. Home Assistant publishes an
 * effect straight to the universal effect topic, so one automation can send a room's fixtures to a
 * group command that keeps them in sync and then address the rest of the bulbs on their own.
 * Consumed here like the animated palette settings, never forwarded to the bulb.
 */
export const GROUP_MODE_REQUEST_KEY = "effect_group_mode";

/**
 * How an animated palette picks its next colour: `random` shows the palette colour the fewest bulbs
 * in the room are currently showing (ties broken randomly; a bulb running alone is its own room),
 * `sequence` walks the palette in order. Neither repeats the colour already showing.
 */
export const EFFECT_MODES = ["random", "sequence"] as const;

/** Derived lookup so request parsing and the scheduler share one membership check. */
export const EFFECT_MODE_SET: ReadonlySet<string> = new Set(EFFECT_MODES);

/**
 * How a request that targets a Zigbee group is executed.
 *
 * - `group_common` resolves every member against the capabilities they all share, the lowest
 *   common solution, and sends one group command. The group behaves identically even where a
 *   member could render a richer effect on its own.
 * - `group_best` resolves per bulb and sends a group command only where the payloads already
 *   match, so no member gives up a better effect for the group.
 * - `individual_distinct` resolves per bulb, commands every member individually, and keeps an
 *   animated palette from leaving every bulb on the same colour.
 */
export const GROUP_EFFECT_MODES = ["group_common", "group_best", "individual_distinct"] as const;

/** Derived lookup so validation, execution and diagnostics share one membership check. */
export const GROUP_EFFECT_MODE_SET: ReadonlySet<string> = new Set(GROUP_EFFECT_MODES);

/**
 * Which source wins when an effect has both a native version and an internal copy
 * (`paletteCycle.trigger: "fallback"`):
 * - `native_first`: native, translated native (substitution), then the internal copy.
 * - `internal_first`: the internal copy, then native, then translated native.
 */
export const EFFECT_SOURCE_PRIORITIES = ["native_first", "internal_first"] as const;
export const EFFECT_SOURCE_PRIORITY_SET: ReadonlySet<string> = new Set(EFFECT_SOURCE_PRIORITIES);

/**
 * Key prefix for a palette cycle that commands a whole group at once, keeping those schedules
 * distinct from the per-device cycles keyed by IEEE address.
 */
export const GROUP_CYCLE_KEY_PREFIX = "group:";

/**
 * Key prefix for a palette cycle shared across ungrouped bulbs via `effect_sync_id`, keeping those
 * schedules distinct from per-device cycles (IEEE address) and `group:` cycles.
 */
export const SYNC_CYCLE_KEY_PREFIX = "sync:";

/**
 * `effect_speed` uses the same 0-1 scale as the Hue `effect_speed` input (0 = slowest, 1 = fastest)
 * and scales both the dwell and the fade. 0.5, the default, keeps the 1-30 minute dwell and the
 * 15-30 second fade; 0 stretches them to a quarter speed, 1 runs them four times faster.
 *
 * Above 1 it is a separate mode: the value is the dwell itself, in minutes, capped at
 * `MINUTES_MODE_MAX`, while the fade stays at its fastest. `MAX` also marks where that mode begins.
 */
export const EFFECT_SPEED_LIMITS = {
    MIN: 0,
    MAX: 1,
    MINUTES_MODE_MAX: 60,
    DEFAULT: 0.5,
} as const;

/**
 * A supplied palette needs at least two colours to cycle through, and stays small enough that one
 * request cannot turn into an unbounded schedule.
 */
export const EFFECT_PALETTE_LIMITS = {
    MIN_COLORS: 2,
    MAX_COLORS: 16,
} as const;

export const TOPIC_CONSTANTS = {
    DEFAULT_BASE_TOPIC: "zigbee2mqtt",
    DEFAULT_HA_DISCOVERY_TOPIC: "homeassistant",
    UNIVERSAL_COMMAND_SEGMENT: "universal_effect",
    SET_SEGMENT: "set",
    GET_SEGMENT: "get",
    AVAILABILITY_SEGMENT: "availability",
    DIAGNOSTICS_SEGMENT: DIAGNOSTICS_REQUEST_KEY,
    HA_LIGHT_COMPONENT: "light",
    HA_CONFIG_SEGMENT: "config",
    HA_COMMAND_TOPIC_PROPERTY: "command_topic",
    CONFIG_ENV_VAR: "Z2M_UNIVERSAL_EFFECTS_CONFIG",
    Z2M_DATA_ENV_VAR: "ZIGBEE2MQTT_DATA",
    DEFAULT_CONFIG_FILENAME: "universal_effects.json",
} as const;

export const COLOR_COMPONENT_COUNTS = {
    RGB: 3,
    XY: 2,
    HS: 2,
} as const;

/** Neutral white used when an effect palette is empty; never animated. */
export const NEUTRAL_WHITE_RGB = [255, 255, 255] as const;

/** Minimum number of members required before a Zigbee groupcast is worthwhile. */
export const MIN_ZIGBEE_GROUP_MEMBERS = 2;

/** A light discovery topic is at least `light/<object_id>/config`. */
export const MIN_LIGHT_DISCOVERY_TOPIC_SEGMENTS = 3;

/** Retained Home Assistant discovery configs use QoS 1 so they survive reconnects. */
export const HA_DISCOVERY_QOS = 1;

export const STATE_CHANGE_REASON_UNIVERSAL_EFFECT = "universalEffect";

/** Prefix identifying a user-configured override in `appliedOverrides` diagnostics. */
export const USER_OVERRIDE_ID_PREFIX = "user:";

export const ZIGBEE_LIMITS = {
    MIN_BRIGHTNESS: 0,
    MAX_BRIGHTNESS: 254,
    MIN_BRIGHTNESS_PCT: 0,
    MAX_BRIGHTNESS_PCT: 100,
    MIN_RGB_CHANNEL: 0,
    MAX_RGB_CHANNEL: 255,
    MIN_XY_COORDINATE: 0,
    MAX_XY_COORDINATE: 1,
    MIN_HUE: 0,
    MAX_HUE: 360,
    MIN_SATURATION: 0,
    MAX_SATURATION: 100,
    MIRED_KELVIN_NUMERATOR: 1_000_000,
    DEFAULT_MIN_MIREDS: 153,
    DEFAULT_MAX_MIREDS: 500,
    MIN_KELVIN: 1000,
    MAX_KELVIN: 20000,
} as const;

/**
 * Animated palette effect schedule bounds: each bulb waits a random dwell before fading to its next
 * colour, and every colour change ramps over a randomly chosen transition.
 */
export const EFFECT_CYCLE_ATTRIBUTES = {
    DWELL_SECONDS: "effect_dwell_seconds",
    TRANSITION_SECONDS: "effect_transition_seconds",
    NEXT_CHANGE: "effect_next_change",
    PALETTE_MODE: "effect_palette_mode",
} as const;

export const EFFECT_CYCLE_TIMING = {
    MIN_DWELL_MS: 60 * 1000,
    MAX_DWELL_MS: 30 * 60 * 1000,
    /** Short bounds on the first dwell so a newly started cycle begins shifting colours quickly. */
    INITIAL_MIN_DWELL_MS: 10 * 1000,
    INITIAL_MAX_DWELL_MS: 30 * 1000,
    MIN_TRANSITION_SECONDS: 15,
    MAX_TRANSITION_SECONDS: 30,
    MILLISECONDS_PER_MINUTE: 60 * 1000,
    /** Short retry wait after a change is skipped to keep a colour present in the room. */
    SKIP_RETRY_DWELL_MS: 5 * 60 * 1000,
} as const;

export const STATE_TOLERANCES = {
    BRIGHTNESS_DELTA: 3,
    COLOR_TEMP_MIRED_DELTA: 5,
    RGB_CHANNEL_DELTA: 8,
    XY_DELTA: 0.02,
    HUE_DELTA: 5,
    SATURATION_DELTA: 4,
    ECHO_CONFIRMATION_GRACE_MS: 5000,
} as const;

/**
 * Looser tolerances used only when checking if a bulb's current physical color already belongs to
 * an animated effect's palette across color spaces (e.g. Hue HS/XY vs sRGB palette entries).
 */
export const PALETTE_MATCH_TOLERANCES = {
    HUE_DELTA: 12,
    SATURATION_DELTA: 15,
    XY_DELTA: 0.08,
} as const;

/**
 * Upper bound on how long discovered capabilities may be reused without any lifecycle event.
 * Zigbee2MQTT builds that never emit rename, exposes-change, or group-membership events rely on
 * this to pick up capability changes. It is compared against timestamps on read, never scheduled.
 */
export const CAPABILITY_CACHE_TTL_MS = 5 * 60 * 1000;

/** Manufacturer names Zigbee2MQTT reports for Philips Hue lights. */
export const HUE_MANUFACTURERS = ["Philips", "Signify Netherlands B.V."] as const;

/**
 * How long a deferred Hue brightness stays eligible for its follow-up command. The bulb reports the
 * activated effect within a second, so this only bounds a report that never arrives.
 */
export const HUE_BRIGHTNESS_RESTORE_WINDOW_MS = 15 * 1000;

export const LEGACY_HUE_OVERRIDE = {
    MANUFACTURERS: HUE_MANUFACTURERS,
    MODEL_ID: "9290012573A",
    MIN_WORKING_FIRMWARE: "1.122.2",
    UNSUPPORTED_EFFECTS: [
        "cosmos",
        "underwater",
        "sunbeam",
        "enchant",
        "sunset",
        "sunrise",
    ] as readonly string[],
    SUPPORTED_COLOR_MODIFIABLE_EFFECTS: [
        "candle",
        "fireplace",
        "sparkle",
        "opal",
        "glisten",
    ] as readonly string[],
} as const;

/**
 * Native effects known to ignore static color parameters across Zigbee lights.
 */
export const NON_COLOR_MODIFIABLE_NATIVE_EFFECTS: readonly UniversalEffectName[] = CATALOG_ENTRIES.filter(
    ([, entry]) => entry.supportsColorOverrideWithNative === false,
).map(([name]) => name);

/** Derived lookup so effect definitions and capability discovery share one membership check. */
export const NON_COLOR_MODIFIABLE_NATIVE_EFFECT_SET: ReadonlySet<string> = new Set(
    NON_COLOR_MODIFIABLE_NATIVE_EFFECTS,
);

/**
 * Effect values Home Assistant and Zigbee2MQTT report when no effect is running, or when an effect
 * was explicitly stopped. State reconciliation treats every one of them as "no physical effect".
 */
export const STOP_EFFECT_VALUES = [
    "stop_effect",
    "stop_hue_effect",
    "finish_effect",
    "none",
    "off",
    "",
] as const;

/** Derived lookup so every reconciliation path shares the same membership check. */
export const STOP_EFFECT_VALUE_SET: ReadonlySet<string> = new Set(STOP_EFFECT_VALUES);

export const EXPOSE_TYPES = {
    LIGHT: "light",
    ENUM: "enum",
    BINARY: "binary",
    NUMERIC: "numeric",
    COMPOSITE: "composite",
} as const;

export const EXPOSE_NAMES = {
    STATE: LIGHT_PROPERTY.STATE,
    BRIGHTNESS: LIGHT_PROPERTY.BRIGHTNESS,
    COLOR_TEMP: LIGHT_PROPERTY.COLOR_TEMP,
    COLOR_XY: LIGHT_PROPERTY.COLOR_XY,
    COLOR_HS: LIGHT_PROPERTY.COLOR_HS,
    EFFECT: LIGHT_PROPERTY.EFFECT,
} as const;
