import {
    COLOR_COMPONENT_COUNTS,
    DIAGNOSTICS_REQUEST_KEY,
    EFFECT_MODES,
    EFFECT_MODE_SET,
    EFFECT_PALETTE_LIMITS,
    EFFECT_SETTING_KEYS,
    EFFECT_SPEED_LIMITS,
    GROUP_EFFECT_MODES,
    GROUP_EFFECT_MODE_SET,
    GROUP_MODE_REQUEST_KEY,
    LIGHT_PROPERTY,
    NEUTRAL_WHITE_RGB,
    STATE_TOLERANCES,
    ZIGBEE_LIMITS,
} from "../../constants/index.js";
import type {ColorTempRange} from "../../types/capabilities.js";
import type {
    EffectMode,
    EffectRequestParameters,
    GroupEffectMode,
    NormalizedColor,
    PaletteSelectionStrategy,
    RgbTuple,
} from "../../types/effects.js";
import type {PhysicalCommandPayload} from "../../types/execution.js";
import type {KeyValue} from "../../types/z2m.js";
import {isFiniteNumber, isRecord} from "../../utils/guards.js";

const HEX_COLOR_REGEX = /^#?[0-9a-f]{6}$/i;

const KNOWN_REQUEST_KEYS = new Set<string>([
    LIGHT_PROPERTY.EFFECT,
    LIGHT_PROPERTY.COLOR,
    LIGHT_PROPERTY.RGB_COLOR,
    LIGHT_PROPERTY.XY_COLOR,
    LIGHT_PROPERTY.HS_COLOR,
    LIGHT_PROPERTY.COLOR_TEMP,
    LIGHT_PROPERTY.COLOR_TEMP_KELVIN,
    LIGHT_PROPERTY.BRIGHTNESS,
    LIGHT_PROPERTY.BRIGHTNESS_PCT,
    LIGHT_PROPERTY.TRANSITION,
    LIGHT_PROPERTY.RESTART,
    LIGHT_PROPERTY.STATE,
    DIAGNOSTICS_REQUEST_KEY,
    EFFECT_SETTING_KEYS.COLOR,
    EFFECT_SETTING_KEYS.SPEED,
    EFFECT_SETTING_KEYS.MODE,
    GROUP_MODE_REQUEST_KEY,
]);

function clamp(value: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, value));
}

function normalizeHexColor(raw: string): NormalizedColor {
    const trimmed = raw.trim();
    const prefixed = trimmed.startsWith("#") ? trimmed : `#${trimmed}`;
    return {format: "hex", value: {hex: prefixed.toLowerCase()}};
}

function isHexColor(value: unknown): value is string {
    return typeof value === "string" && HEX_COLOR_REGEX.test(value.trim());
}

export function percentToBrightness(percent: number): number {
    const clampedPct = clamp(percent, ZIGBEE_LIMITS.MIN_BRIGHTNESS_PCT, ZIGBEE_LIMITS.MAX_BRIGHTNESS_PCT);
    return Math.round((clampedPct / ZIGBEE_LIMITS.MAX_BRIGHTNESS_PCT) * ZIGBEE_LIMITS.MAX_BRIGHTNESS);
}

export function kelvinToMireds(kelvin: number): number {
    const safeKelvin = clamp(kelvin, ZIGBEE_LIMITS.MIN_KELVIN, ZIGBEE_LIMITS.MAX_KELVIN);
    return Math.round(ZIGBEE_LIMITS.MIRED_KELVIN_NUMERATOR / safeKelvin);
}

export function clampMireds(mireds: number, range?: ColorTempRange): number {
    const minMireds = range?.minMireds ?? ZIGBEE_LIMITS.DEFAULT_MIN_MIREDS;
    const maxMireds = range?.maxMireds ?? ZIGBEE_LIMITS.DEFAULT_MAX_MIREDS;
    return Math.round(clamp(mireds, minMireds, maxMireds));
}

export function rgbTupleToNormalizedColor(tuple: RgbTuple): NormalizedColor {
    return {
        format: "rgb",
        value: {
            r: Math.round(clamp(tuple[0], ZIGBEE_LIMITS.MIN_RGB_CHANNEL, ZIGBEE_LIMITS.MAX_RGB_CHANNEL)),
            g: Math.round(clamp(tuple[1], ZIGBEE_LIMITS.MIN_RGB_CHANNEL, ZIGBEE_LIMITS.MAX_RGB_CHANNEL)),
            b: Math.round(clamp(tuple[2], ZIGBEE_LIMITS.MIN_RGB_CHANNEL, ZIGBEE_LIMITS.MAX_RGB_CHANNEL)),
        },
    };
}

/**
 * Approximate equality between two colors expressed in the same representation, using the
 * shared state tolerances so deduplication and state reconciliation never diverge.
 */
export function colorsApproximatelyMatch(expected: NormalizedColor, reported: NormalizedColor): boolean {
    switch (expected.format) {
        case "rgb":
            return (
                reported.format === "rgb" &&
                Math.abs(expected.value.r - reported.value.r) <= STATE_TOLERANCES.RGB_CHANNEL_DELTA &&
                Math.abs(expected.value.g - reported.value.g) <= STATE_TOLERANCES.RGB_CHANNEL_DELTA &&
                Math.abs(expected.value.b - reported.value.b) <= STATE_TOLERANCES.RGB_CHANNEL_DELTA
            );
        case "xy":
            return (
                reported.format === "xy" &&
                Math.abs(expected.value.x - reported.value.x) <= STATE_TOLERANCES.XY_DELTA &&
                Math.abs(expected.value.y - reported.value.y) <= STATE_TOLERANCES.XY_DELTA
            );
        case "hs":
            return (
                reported.format === "hs" &&
                Math.abs(expected.value.hue - reported.value.hue) <= STATE_TOLERANCES.HUE_DELTA &&
                Math.abs(expected.value.saturation - reported.value.saturation) <= STATE_TOLERANCES.SATURATION_DELTA
            );
        case "hex":
            return (
                reported.format === "hex" &&
                expected.value.hex.toLowerCase() === reported.value.hex.toLowerCase()
            );
    }
}

/**
 * Extracts a user-supplied color from any Zigbee2MQTT or Home Assistant representation
 * (RGB, XY, HS, or hex) without performing lossy premature color-space conversions.
 */
export function extractUserColor(payload: KeyValue): NormalizedColor | undefined {
    const color = payload[LIGHT_PROPERTY.COLOR];

    if (isHexColor(color)) {
        return normalizeHexColor(color);
    }

    if (typeof color === "object" && color !== null && !Array.isArray(color)) {
        const c = color as Record<string, unknown>;

        if (isFiniteNumber(c.r) && isFiniteNumber(c.g) && isFiniteNumber(c.b)) {
            return rgbTupleToNormalizedColor([c.r, c.g, c.b]);
        }

        if (isFiniteNumber(c.x) && isFiniteNumber(c.y)) {
            return {
                format: "xy",
                value: {
                    x: clamp(c.x, ZIGBEE_LIMITS.MIN_XY_COORDINATE, ZIGBEE_LIMITS.MAX_XY_COORDINATE),
                    y: clamp(c.y, ZIGBEE_LIMITS.MIN_XY_COORDINATE, ZIGBEE_LIMITS.MAX_XY_COORDINATE),
                },
            };
        }

        const hueVal = isFiniteNumber(c.hue) ? c.hue : isFiniteNumber(c.h) ? c.h : undefined;
        const satVal = isFiniteNumber(c.saturation) ? c.saturation : isFiniteNumber(c.s) ? c.s : undefined;
        if (hueVal !== undefined && satVal !== undefined) {
            return {
                format: "hs",
                value: {
                    hue: clamp(hueVal, ZIGBEE_LIMITS.MIN_HUE, ZIGBEE_LIMITS.MAX_HUE),
                    saturation: clamp(satVal, ZIGBEE_LIMITS.MIN_SATURATION, ZIGBEE_LIMITS.MAX_SATURATION),
                },
            };
        }

        if (isHexColor(c.hex)) {
            return normalizeHexColor(c.hex);
        }
    }

    const rgbColor = payload[LIGHT_PROPERTY.RGB_COLOR];
    if (
        Array.isArray(rgbColor) &&
        rgbColor.length === COLOR_COMPONENT_COUNTS.RGB &&
        rgbColor.every(isFiniteNumber)
    ) {
        return rgbTupleToNormalizedColor([rgbColor[0]!, rgbColor[1]!, rgbColor[2]!]);
    }

    const xyColor = payload[LIGHT_PROPERTY.XY_COLOR];
    if (
        Array.isArray(xyColor) &&
        xyColor.length === COLOR_COMPONENT_COUNTS.XY &&
        xyColor.every(isFiniteNumber)
    ) {
        return {
            format: "xy",
            value: {
                x: clamp(xyColor[0]!, ZIGBEE_LIMITS.MIN_XY_COORDINATE, ZIGBEE_LIMITS.MAX_XY_COORDINATE),
                y: clamp(xyColor[1]!, ZIGBEE_LIMITS.MIN_XY_COORDINATE, ZIGBEE_LIMITS.MAX_XY_COORDINATE),
            },
        };
    }

    const hsColor = payload[LIGHT_PROPERTY.HS_COLOR];
    if (
        Array.isArray(hsColor) &&
        hsColor.length === COLOR_COMPONENT_COUNTS.HS &&
        hsColor.every(isFiniteNumber)
    ) {
        return {
            format: "hs",
            value: {
                hue: clamp(hsColor[0]!, ZIGBEE_LIMITS.MIN_HUE, ZIGBEE_LIMITS.MAX_HUE),
                saturation: clamp(hsColor[1]!, ZIGBEE_LIMITS.MIN_SATURATION, ZIGBEE_LIMITS.MAX_SATURATION),
            },
        };
    }

    return undefined;
}

export function extractUserColorTempMireds(payload: KeyValue): number | undefined {
    const colorTemp = payload[LIGHT_PROPERTY.COLOR_TEMP];
    if (isFiniteNumber(colorTemp) && colorTemp > 0) {
        return Math.round(colorTemp);
    }

    const colorTempKelvin = payload[LIGHT_PROPERTY.COLOR_TEMP_KELVIN];
    if (isFiniteNumber(colorTempKelvin) && colorTempKelvin > 0) {
        return kelvinToMireds(colorTempKelvin);
    }
    return undefined;
}

export function extractUserBrightness(payload: KeyValue): number | undefined {
    const brightness = payload[LIGHT_PROPERTY.BRIGHTNESS];
    if (isFiniteNumber(brightness)) {
        return Math.round(clamp(brightness, ZIGBEE_LIMITS.MIN_BRIGHTNESS, ZIGBEE_LIMITS.MAX_BRIGHTNESS));
    }

    const brightnessPct = payload[LIGHT_PROPERTY.BRIGHTNESS_PCT];
    if (isFiniteNumber(brightnessPct)) {
        return percentToBrightness(brightnessPct);
    }
    return undefined;
}

interface ParsedEffectSettings {
    readonly color?: readonly RgbTuple[];
    readonly speed?: number;
    readonly mode?: EffectMode;
    readonly groupMode?: GroupEffectMode;
    readonly error?: string;
}

/** Converts one `effect_color` entry: `[r, g, b]`, `{r, g, b}`, or a hex string. */
function parseEffectColorEntry(value: unknown): RgbTuple | undefined {
    if (isHexColor(value)) {
        const hex = value.trim().replace(/^#/, "");
        return [
            Number.parseInt(hex.slice(0, 2), 16),
            Number.parseInt(hex.slice(2, 4), 16),
            Number.parseInt(hex.slice(4, 6), 16),
        ];
    }

    if (Array.isArray(value) && value.length === COLOR_COMPONENT_COUNTS.RGB && value.every(isFiniteNumber)) {
        return [value[0]!, value[1]!, value[2]!];
    }

    if (isRecord(value) && isFiniteNumber(value.r) && isFiniteNumber(value.g) && isFiniteNumber(value.b)) {
        return [value.r, value.g, value.b];
    }

    return undefined;
}

/** Parses an `effect_color` value: 2-16 entries, each `[r, g, b]`, `{r, g, b}`, or `#rrggbb`. */
function parseEffectColor(value: unknown): readonly RgbTuple[] | undefined {
    if (
        !Array.isArray(value) ||
        value.length < EFFECT_PALETTE_LIMITS.MIN_COLORS ||
        value.length > EFFECT_PALETTE_LIMITS.MAX_COLORS
    ) {
        return undefined;
    }

    const colors: RgbTuple[] = [];
    for (const entry of value) {
        const color = parseEffectColorEntry(entry);
        if (color === undefined) {
            return undefined;
        }
        colors.push(color);
    }
    return colors;
}

function isEffectMode(value: unknown): value is EffectMode {
    return typeof value === "string" && EFFECT_MODE_SET.has(value);
}

function isGroupEffectMode(value: unknown): value is GroupEffectMode {
    return typeof value === "string" && GROUP_EFFECT_MODE_SET.has(value);
}

/**
 * Extracts the per-request animated palette settings. A malformed setting yields an error instead of
 * a silent default, so an automation cannot believe it applied a scheme the extension ignored.
 */
export function extractEffectSettings(payload: KeyValue): ParsedEffectSettings {
    let color: readonly RgbTuple[] | undefined;
    const rawColor = payload[EFFECT_SETTING_KEYS.COLOR];
    if (rawColor !== undefined) {
        color = parseEffectColor(rawColor);
        if (color === undefined) {
            return {
                error:
                    `'${EFFECT_SETTING_KEYS.COLOR}' must be an array of ` +
                    `${EFFECT_PALETTE_LIMITS.MIN_COLORS}-${EFFECT_PALETTE_LIMITS.MAX_COLORS} colours, ` +
                    `each [r, g, b], {r, g, b}, or #rrggbb.`,
            };
        }
    }

    let speed: number | undefined;
    const rawSpeed = payload[EFFECT_SETTING_KEYS.SPEED];
    if (rawSpeed !== undefined) {
        if (!isFiniteNumber(rawSpeed)) {
            return {
                error:
                    `'${EFFECT_SETTING_KEYS.SPEED}' must be a number between ` +
                    `${EFFECT_SPEED_LIMITS.MIN} (slowest) and ${EFFECT_SPEED_LIMITS.MINUTES_MODE_MAX} ` +
                    `(the dwell in minutes above ${EFFECT_SPEED_LIMITS.MAX}); values outside that ` +
                    "range are clamped.",
            };
        }
        speed = clamp(rawSpeed, EFFECT_SPEED_LIMITS.MIN, EFFECT_SPEED_LIMITS.MINUTES_MODE_MAX);
    }

    let mode: EffectMode | undefined;
    const rawMode = payload[EFFECT_SETTING_KEYS.MODE];
    if (rawMode !== undefined) {
        if (!isEffectMode(rawMode)) {
            return {
                error: `'${EFFECT_SETTING_KEYS.MODE}' must be one of ${EFFECT_MODES.join(", ")}.`,
            };
        }
        mode = rawMode;
    }

    let groupMode: GroupEffectMode | undefined;
    const rawGroupMode = payload[GROUP_MODE_REQUEST_KEY];
    if (rawGroupMode !== undefined) {
        if (!isGroupEffectMode(rawGroupMode)) {
            return {
                error: `'${GROUP_MODE_REQUEST_KEY}' must be one of ${GROUP_EFFECT_MODES.join(", ")}.`,
            };
        }
        groupMode = rawGroupMode;
    }

    return {color, speed, mode, groupMode};
}

/**
 * Parses an incoming effect request payload into normalized parameters while preserving
 * any additional supported passthrough properties.
 */
export function parseEffectRequest(payload: KeyValue): EffectRequestParameters | undefined {
    const rawEffect = payload[LIGHT_PROPERTY.EFFECT];
    if (typeof rawEffect !== "string" || rawEffect.trim().length === 0) {
        return undefined;
    }

    const passthroughProperties: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(payload)) {
        if (!KNOWN_REQUEST_KEYS.has(key)) {
            passthroughProperties[key] = value;
        }
    }

    const transition = payload[LIGHT_PROPERTY.TRANSITION];
    const effectSettings = extractEffectSettings(payload);

    return {
        effect: rawEffect.trim(),
        color: extractUserColor(payload),
        colorTempMireds: extractUserColorTempMireds(payload),
        brightness: extractUserBrightness(payload),
        transition: isFiniteNumber(transition) && transition >= 0 ? transition : undefined,
        effectColor: effectSettings.color,
        effectSpeed: effectSettings.speed,
        effectMode: effectSettings.mode,
        groupMode: effectSettings.groupMode,
        effectSettingsError: effectSettings.error,
        restart: payload[LIGHT_PROPERTY.RESTART] === true,
        passthroughProperties,
    };
}

/**
 * Selects a single palette color for a request using either "first" or "random" strategy.
 * Never mutates the palette and never cycles over time.
 */
export function selectPaletteColor(
    palette: readonly RgbTuple[],
    strategy: PaletteSelectionStrategy,
    randomFn: () => number = Math.random,
): NormalizedColor {
    if (palette.length === 0) {
        return rgbTupleToNormalizedColor(NEUTRAL_WHITE_RGB);
    }

    if (strategy === "first" || palette.length === 1) {
        return rgbTupleToNormalizedColor(palette[0]!);
    }

    const randomIndex = Math.min(
        palette.length - 1,
        Math.floor(clamp(randomFn(), 0, 1) * palette.length),
    );
    return rgbTupleToNormalizedColor(palette[randomIndex]!);
}

export function colorToPayloadValue(color: NormalizedColor): NonNullable<PhysicalCommandPayload["color"]> {
    switch (color.format) {
        case "rgb":
            return {r: color.value.r, g: color.value.g, b: color.value.b};
        case "xy":
            return {x: color.value.x, y: color.value.y};
        case "hs":
            return {hue: color.value.hue, saturation: color.value.saturation};
        case "hex":
            return {hex: color.value.hex};
    }
}
