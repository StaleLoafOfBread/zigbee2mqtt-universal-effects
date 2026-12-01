/**
 * Single source of truth for all domain constants, limits, topic markers, and tolerances.
 */

/**
 * Animated palette effects: every bulb starts on a random palette colour, then moves to another
 * palette colour on its own random schedule. Named here so no logic repeats a string literal.
 */
export const CHRISTMAS_EFFECT_NAME = "christmas";
export const HALLOWEEN_EFFECT_NAME = "halloween";
export const PATRIOTIC_EFFECT_NAME = "patriotic";
/** `prism` cycles a rich, vibrant spectrum by default and any supplied palette on request. */
export const PRISM_EFFECT_NAME = "prism";

/** The closed set of effects whose palette changes over time. */
export const ANIMATED_EFFECT_NAMES = [
    CHRISTMAS_EFFECT_NAME,
    HALLOWEEN_EFFECT_NAME,
    PATRIOTIC_EFFECT_NAME,
    PRISM_EFFECT_NAME,
] as const;

/** Derived lookup so the scheduler gate and state normalization share one membership check. */
export const ANIMATED_EFFECT_NAME_SET: ReadonlySet<string> = new Set(ANIMATED_EFFECT_NAMES);

/**
 * Rendering strategies whose command carries a colour the palette cycle can fade between: a static
 * colour, or a native (or substituted) effect tinted with that colour.
 */
export const ANIMATED_RENDERING_STRATEGIES = ["native", "native_substitution", "static_rgb"] as const;

/** Derived lookup so the executor has one membership check for schedulable plans. */
export const ANIMATED_RENDERING_STRATEGY_SET: ReadonlySet<string> = new Set(ANIMATED_RENDERING_STRATEGIES);

export const UNIVERSAL_EFFECTS = [
    "cosmos",
    "underwater",
    "sunbeam",
    "enchant",
    "sunset",
    "sunrise",
    "candle",
    "fireplace",
    "sparkle",
    "opal",
    "glisten",
    "colorloop",
    "blink",
    "breathe",
    "okay",
    CHRISTMAS_EFFECT_NAME,
    HALLOWEEN_EFFECT_NAME,
    PATRIOTIC_EFFECT_NAME,
    PRISM_EFFECT_NAME,
] as const;

export const RENDERING_STRATEGIES = [
    "native",
    "native_substitution",
    "static_rgb",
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
    SPEED: "effect_speed",
    MODE: "effect_mode",
} as const;

/** How an animated palette picks its next colour: random (never the current one) or in order. */
export const EFFECT_MODES = ["random", "sequence"] as const;

/** Derived lookup so request parsing and the scheduler share one membership check. */
export const EFFECT_MODE_SET: ReadonlySet<string> = new Set(EFFECT_MODES);

/**
 * `effect_speed` uses the same 0-1 scale as the Hue `effect_speed` input (0 = slowest, 1 = fastest)
 * and scales both the dwell and the fade. 0.5, the default, keeps the 1-30 minute dwell and the
 * 15-30 second fade; 0 stretches them to a quarter speed, 1 runs them four times faster.
 */
export const EFFECT_SPEED_LIMITS = {
    MIN: 0,
    MAX: 1,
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
export const EFFECT_CYCLE_TIMING = {
    MIN_DWELL_MS: 60 * 1000,
    MAX_DWELL_MS: 30 * 60 * 1000,
    MIN_TRANSITION_SECONDS: 15,
    MAX_TRANSITION_SECONDS: 30,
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
 * Upper bound on how long discovered capabilities may be reused without any lifecycle event.
 * Zigbee2MQTT builds that never emit rename, exposes-change, or group-membership events rely on
 * this to pick up capability changes. It is compared against timestamps on read, never scheduled.
 */
export const CAPABILITY_CACHE_TTL_MS = 5 * 60 * 1000;

export const LEGACY_HUE_OVERRIDE = {
    MANUFACTURERS: ["Philips", "Signify Netherlands B.V."] as readonly string[],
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
export const NON_COLOR_MODIFIABLE_NATIVE_EFFECTS = [
    "colorloop",
    "blink",
    "breathe",
    "okay",
] as const;

/** Derived lookup so effect definitions and capability discovery share one membership check. */
export const NON_COLOR_MODIFIABLE_NATIVE_EFFECT_SET: ReadonlySet<string> = new Set(
    NON_COLOR_MODIFIABLE_NATIVE_EFFECTS,
);

/**
 * Effect values Home Assistant and Zigbee2MQTT report when no effect is running, or when an effect
 * was explicitly stopped. State reconciliation treats every one of them as "no physical effect".
 */
export const STOP_EFFECT_VALUES = ["stop_effect", "finish_effect", "none", "off", ""] as const;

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
