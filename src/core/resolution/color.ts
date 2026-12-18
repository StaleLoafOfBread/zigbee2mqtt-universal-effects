import {
    COLOR_COMPONENT_COUNTS,
    DIAGNOSTICS_REQUEST_KEY,
    EFFECT_MODES,
    EFFECT_MODE_SET,
    EFFECT_PALETTE_LIMITS,
    EFFECT_PALETTE_MODES,
    EFFECT_PALETTE_MODE_SET,
    EFFECT_SETTING_KEYS,
    EFFECT_SPEED_LIMITS,
    GROUP_EFFECT_MODES,
    GROUP_EFFECT_MODE_SET,
    GROUP_MODE_REQUEST_KEY,
    LIGHT_PROPERTY,
    LIGHT_STATES,
    NEUTRAL_WHITE_RGB,
    PALETTE_MATCH_TOLERANCES,
    STATE_TOLERANCES,
    ZIGBEE_LIMITS,
} from "../../constants/index.js";
import type {ColorTempRange} from "../../types/capabilities.js";
import type {
    EffectMode,
    EffectPaletteMode,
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
    EFFECT_SETTING_KEYS.PALETTE_MODE,
    EFFECT_SETTING_KEYS.SPEED,
    EFFECT_SETTING_KEYS.MODE,
    EFFECT_SETTING_KEYS.SYNC_ID,
    EFFECT_SETTING_KEYS.OVERLAY,
    EFFECT_SETTING_KEYS.OVERLAY_SPEED,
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
    readonly paletteMode?: EffectPaletteMode;
    readonly speed?: number;
    readonly mode?: EffectMode;
    readonly syncId?: string;
    readonly overlay?: string;
    readonly overlaySpeed?: number;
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

function isEffectPaletteMode(value: unknown): value is EffectPaletteMode {
    return typeof value === "string" && EFFECT_PALETTE_MODE_SET.has(value);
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

    let paletteMode: EffectPaletteMode | undefined;
    const rawPaletteMode = payload[EFFECT_SETTING_KEYS.PALETTE_MODE];
    if (rawPaletteMode !== undefined) {
        if (!isEffectPaletteMode(rawPaletteMode)) {
            return {
                error:
                    `'${EFFECT_SETTING_KEYS.PALETTE_MODE}' must be one of ` +
                    `${EFFECT_PALETTE_MODES.join(", ")}.`,
            };
        }
        paletteMode = rawPaletteMode;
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

    let syncId: string | undefined;
    const rawSyncId = payload[EFFECT_SETTING_KEYS.SYNC_ID];
    if (rawSyncId !== undefined) {
        if (typeof rawSyncId !== "string" || rawSyncId.trim().length === 0) {
            return {
                error: `'${EFFECT_SETTING_KEYS.SYNC_ID}' must be a non-empty string.`,
            };
        }
        syncId = rawSyncId.trim();
    }

    let overlay: string | undefined;
    const rawOverlay = payload[EFFECT_SETTING_KEYS.OVERLAY];
    if (rawOverlay !== undefined) {
        if (typeof rawOverlay !== "string" || rawOverlay.trim().length === 0) {
            return {
                error: `'${EFFECT_SETTING_KEYS.OVERLAY}' must be a non-empty string.`,
            };
        }
        overlay = rawOverlay.trim();
    }

    let overlaySpeed: number | undefined;
    const rawOverlaySpeed = payload[EFFECT_SETTING_KEYS.OVERLAY_SPEED];
    if (rawOverlaySpeed !== undefined) {
        if (!isFiniteNumber(rawOverlaySpeed)) {
            return {
                error:
                    `'${EFFECT_SETTING_KEYS.OVERLAY_SPEED}' must be a number between ` +
                    `${EFFECT_SPEED_LIMITS.MIN} and ${EFFECT_SPEED_LIMITS.MAX}.`,
            };
        }
        overlaySpeed = clamp(rawOverlaySpeed, EFFECT_SPEED_LIMITS.MIN, EFFECT_SPEED_LIMITS.MAX);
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

    return {color, paletteMode, speed, mode, syncId, overlay, overlaySpeed, groupMode};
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
        effectPaletteMode: effectSettings.paletteMode,
        effectSpeed: effectSettings.speed,
        effectMode: effectSettings.mode,
        effectSyncId: effectSettings.syncId,
        effectOverlay: effectSettings.overlay,
        effectOverlaySpeed: effectSettings.overlaySpeed,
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

function normalizedColorToRgbTuple(color: NormalizedColor): RgbTuple | undefined {
    if (color.format === "rgb") {
        return [color.value.r, color.value.g, color.value.b];
    }
    if (color.format === "hex") {
        const hex = color.value.hex.replace(/^#/, "");
        return [
            Number.parseInt(hex.slice(0, 2), 16),
            Number.parseInt(hex.slice(2, 4), 16),
            Number.parseInt(hex.slice(4, 6), 16),
        ];
    }
    return undefined;
}

function rgbToHs(r: number, g: number, b: number): {readonly hue: number; readonly saturation: number} {
    const rn = clamp(r / ZIGBEE_LIMITS.MAX_RGB_CHANNEL, 0, 1);
    const gn = clamp(g / ZIGBEE_LIMITS.MAX_RGB_CHANNEL, 0, 1);
    const bn = clamp(b / ZIGBEE_LIMITS.MAX_RGB_CHANNEL, 0, 1);
    const max = Math.max(rn, gn, bn);
    const min = Math.min(rn, gn, bn);
    const delta = max - min;

    const saturation = max === 0 ? 0 : (delta / max) * ZIGBEE_LIMITS.MAX_SATURATION;
    let hue = 0;
    if (delta > 0) {
        if (max === rn) {
            hue = 60 * (((gn - bn) / delta) % 6);
        } else if (max === gn) {
            hue = 60 * ((bn - rn) / delta + 2);
        } else {
            hue = 60 * ((rn - gn) / delta + 4);
        }
        if (hue < 0) {
            hue += ZIGBEE_LIMITS.MAX_HUE;
        }
    }
    return {hue, saturation};
}

function linearizeSrgbChannel(channel255: number): number {
    const normalized = clamp(channel255 / ZIGBEE_LIMITS.MAX_RGB_CHANNEL, 0, 1);
    return normalized > 0.04045 ? Math.pow((normalized + 0.055) / 1.055, 2.4) : normalized / 12.92;
}

function rgbToXy(r: number, g: number, b: number): {readonly x: number; readonly y: number} {
    const rl = linearizeSrgbChannel(r);
    const gl = linearizeSrgbChannel(g);
    const bl = linearizeSrgbChannel(b);
    const xTotal = rl * 0.4124564 + gl * 0.3575761 + bl * 0.1804375;
    const yTotal = rl * 0.2126729 + gl * 0.7151522 + bl * 0.0721750;
    const zTotal = rl * 0.0193339 + gl * 0.1191920 + bl * 0.9503041;
    const sum = xTotal + yTotal + zTotal;
    if (sum <= 0) {
        return {x: 0.3127, y: 0.3290};
    }
    return {x: xTotal / sum, y: yTotal / sum};
}

function matchPaletteColorByHs(
    palette: readonly NormalizedColor[],
    hue: number,
    saturation: number,
): NormalizedColor | undefined {
    let bestMatch: NormalizedColor | undefined;
    let bestScore = Number.POSITIVE_INFINITY;

    for (const candidate of palette) {
        const candidateHs =
            candidate.format === "hs"
                ? candidate.value
                : (() => {
                      const tuple = normalizedColorToRgbTuple(candidate);
                      return tuple ? rgbToHs(tuple[0], tuple[1], tuple[2]) : undefined;
                  })();
        if (!candidateHs) {
            continue;
        }
        const satDelta = Math.abs(candidateHs.saturation - saturation);
        if (satDelta > PALETTE_MATCH_TOLERANCES.SATURATION_DELTA) {
            continue;
        }
        if (candidateHs.saturation <= PALETTE_MATCH_TOLERANCES.SATURATION_DELTA) {
            if (satDelta < bestScore) {
                bestScore = satDelta;
                bestMatch = candidate;
            }
            continue;
        }
        const rawHueDelta = Math.abs(candidateHs.hue - hue);
        const hueDelta = Math.min(rawHueDelta, ZIGBEE_LIMITS.MAX_HUE - rawHueDelta);
        if (hueDelta <= PALETTE_MATCH_TOLERANCES.HUE_DELTA) {
            const score = hueDelta + satDelta;
            if (score < bestScore) {
                bestScore = score;
                bestMatch = candidate;
            }
        }
    }

    return bestMatch;
}

function matchPaletteColorByXy(
    palette: readonly NormalizedColor[],
    x: number,
    y: number,
): NormalizedColor | undefined {
    let bestMatch: NormalizedColor | undefined;
    let bestScore = Number.POSITIVE_INFINITY;

    for (const candidate of palette) {
        const candidateXy =
            candidate.format === "xy"
                ? candidate.value
                : (() => {
                      const tuple = normalizedColorToRgbTuple(candidate);
                      return tuple ? rgbToXy(tuple[0], tuple[1], tuple[2]) : undefined;
                  })();
        if (!candidateXy) {
            continue;
        }
        const dx = Math.abs(candidateXy.x - x);
        const dy = Math.abs(candidateXy.y - y);
        if (dx <= PALETTE_MATCH_TOLERANCES.XY_DELTA && dy <= PALETTE_MATCH_TOLERANCES.XY_DELTA) {
            const score = dx + dy;
            if (score < bestScore) {
                bestScore = score;
                bestMatch = candidate;
            }
        }
    }

    return bestMatch;
}

/**
 * Checks whether a bulb's current physical state (or prior active cycle color) already matches one
 * of the animated palette's entries so re-applying an effect preserves the color the bulb shows.
 */
export function findMatchingPaletteColor(
    palette: readonly NormalizedColor[],
    physicalState: KeyValue | undefined,
    priorCycleColor?: NormalizedColor,
): NormalizedColor | undefined {
    if (palette.length === 0 || physicalState?.[LIGHT_PROPERTY.STATE] === LIGHT_STATES.OFF) {
        return undefined;
    }

    if (priorCycleColor !== undefined) {
        const priorMatch = palette.find((candidate) => colorsApproximatelyMatch(candidate, priorCycleColor));
        if (priorMatch !== undefined) {
            return priorMatch;
        }
    }

    if (!physicalState || physicalState.color_mode === LIGHT_PROPERTY.COLOR_TEMP) {
        return undefined;
    }

    const rawColor = physicalState[LIGHT_PROPERTY.COLOR];
    if (!isRecord(rawColor)) {
        return undefined;
    }

    if (isFiniteNumber(rawColor.r) && isFiniteNumber(rawColor.g) && isFiniteNumber(rawColor.b)) {
        const reported = rgbTupleToNormalizedColor([rawColor.r, rawColor.g, rawColor.b]);
        return palette.find((candidate) => colorsApproximatelyMatch(candidate, reported));
    }

    const hueVal = isFiniteNumber(rawColor.hue)
        ? rawColor.hue
        : isFiniteNumber(rawColor.h)
          ? rawColor.h
          : undefined;
    const satVal = isFiniteNumber(rawColor.saturation)
        ? rawColor.saturation
        : isFiniteNumber(rawColor.s)
          ? rawColor.s
          : undefined;
    if (hueVal !== undefined && satVal !== undefined) {
        return matchPaletteColorByHs(palette, hueVal, satVal);
    }

    if (isFiniteNumber(rawColor.x) && isFiniteNumber(rawColor.y)) {
        return matchPaletteColorByXy(palette, rawColor.x, rawColor.y);
    }

    return undefined;
}
