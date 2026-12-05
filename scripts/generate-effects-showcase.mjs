#!/usr/bin/env node
/**
 * Generates `docs/effects.md` plus one CSS-animated SVG preview per universal effect in
 * `docs/effect-previews/`.
 *
 * Reads definitions, palettes, constants, and speed-scaling helpers directly from the compiled
 * extension (`dist/universal-light-effects.mjs` and `dist/execution/palette-cycle.js`), so both
 * the previews and the documented timings match the shipped runtime.
 *
 * Usage: npm run docs:showcase
 */
import {mkdir, readdir, unlink, writeFile} from "node:fs/promises";
import path from "node:path";
import {fileURLToPath, pathToFileURL} from "node:url";

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BUNDLE_PATH = path.join(PROJECT_ROOT, "dist", "universal-light-effects.mjs");
const PALETTE_CYCLE_PATH = path.join(PROJECT_ROOT, "dist", "execution", "palette-cycle.js");
const DOC_PATH = path.join(PROJECT_ROOT, "docs", "effects.md");
const PREVIEW_DIRECTORY = path.join(PROJECT_ROOT, "docs", "effect-previews");
const PREVIEW_LINK_PREFIX = "effect-previews";

const BUNDLE_EXPORTS = [
    "EFFECT_DEFINITIONS",
    "UNIVERSAL_EFFECTS",
    "ANIMATED_EFFECT_NAMES",
    "EFFECT_CYCLE_TIMING",
    "EFFECT_SPEED_LIMITS",
    "EFFECT_MODES",
    "isAnimatedEffect",
    "getEffectCyclePalette",
    "hasPaletteCycle",
    "kelvinToMireds",
];

/** Preview card geometry and colour palette constants. */
const ORB_COUNT = 6;
const ORB_SPACING_PX = 40;
const PREVIEW_PADDING_X_PX = 26;
const PREVIEW_WIDTH_PX = PREVIEW_PADDING_X_PX * 2 + (ORB_COUNT - 1) * ORB_SPACING_PX;
const PREVIEW_HEIGHT_PX = 48;
const CARD_RADIUS_PX = 10;
const CARD_STROKE_INSET_PX = 0.5;
const CARD_BACKGROUND_COLOR = "#12141c";
const CARD_BORDER_COLOR = "rgba(255,255,255,0.12)";

const ORB_X_POSITIONS = Array.from(
    {length: ORB_COUNT},
    (_, index) => PREVIEW_PADDING_X_PX + index * ORB_SPACING_PX,
);
const ORB_CENTER_Y_PX = 24;
const ORB_RADIUS_PX = 9.5;
const HALO_MID_RADIUS_PX = 13;
const HALO_OUTER_RADIUS_PX = 17.5;
const SPECULAR_OFFSET_X_PX = -2.8;
const SPECULAR_OFFSET_Y_PX = -2.8;
const SPECULAR_RADIUS_PX = 2.8;
const SPECULAR_OPACITY = 0.28;

const HALO_OUTER_BASE_OPACITY = 0.16;
const HALO_MID_BASE_OPACITY = 0.30;
const ORB_CORE_BASE_OPACITY = 0.96;
const MIN_BRIGHTNESS_SCALE = 0.62;
const MAX_PERCENT = 100;
const RGB_MAX_CHANNEL = 255;
const WHITE_RGB = [255, 255, 255];

const SECONDS_PER_MINUTE = 60;
const MILLISECONDS_PER_SECOND = 1000;
const MAX_PREVIEW_DECIMALS = 2;

/** Timing and motion parameters shared across preview animation handlers. */
const PALETTE_CYCLE_STEP_SECONDS = 2.6;
const PALETTE_CYCLE_MIN_SECONDS = 5.2;
const PALETTE_CYCLE_MAX_SECONDS = 18.0;
const PALETTE_CYCLE_HOLD_FRACTION = 0.72;
const PALETTE_CYCLE_HOLD_PCT = Math.round(PALETTE_CYCLE_HOLD_FRACTION * MAX_PERCENT);
const PALETTE_CYCLE_FADE_PCT = MAX_PERCENT - PALETTE_CYCLE_HOLD_PCT;
const PREVIEW_SPEED_FACTOR_MIN = 0.5;
const PREVIEW_SPEED_FACTOR_MAX = 2.5;

const COLORLOOP_DURATION_SECONDS = 7.5;
const COLORLOOP_STAGGER_SECONDS = 1.4;
const COLORLOOP_EXTRA_SPECTRUM_RGB = [
    [255, 190, 40],
    [60, 230, 140],
];

const CANDLE_DURATION_SECONDS = 2.8;
const CANDLE_COLOR_DURATION_SECONDS = 6.0;
const CANDLE_STAGGER_SECONDS = 0.85;

const FIREPLACE_DURATION_SECONDS = 2.4;
const FIREPLACE_COLOR_DURATION_SECONDS = 5.4;
const FIREPLACE_STAGGER_SECONDS = 0.7;

const OPAL_DURATION_SECONDS = 7.2;
const OPAL_STAGGER_SECONDS = 1.8;

const AMBIENT_DRIFT_DURATION_SECONDS = 6.0;
const AMBIENT_DRIFT_STAGGER_SECONDS = 1.6;

const BLINK_DURATION_SECONDS = 2.4;
const BLINK_STAGGER_SECONDS = 0;

const BREATHE_DURATION_SECONDS = 4.6;
const BREATHE_STAGGER_SECONDS = 0;

const OKAY_DURATION_SECONDS = 2.6;
const OKAY_STAGGER_SECONDS = 0;

/** Composable overlay timing and geometry parameters. */
const GLISTEN_DURATION_SECONDS = 3.4;
const GLISTEN_STAGGER_SECONDS = 0.95;
const GLISTEN_TINT_WHITE_RATIO = 0.65;
const GLISTEN_SHEEN_INNER_RADIUS_PX = 6.5;
const GLISTEN_SHEEN_RING_RADIUS_PX = 12;

const SPARKLE_DURATION_SECONDS = 2.6;
const SPARKLE_ORB_STAGGER_SECONDS = 0.7;
const SPARKLE_GLINT_OFFSET_SECONDS = 0.2;
const SPARKLE_STAR_INNER_RATIO = 0.28;
const SPARKLE_OFFSETS = [
    {dx: -7, dy: -6, size: 4.4, delayRatio: 0.0},
    {dx: 7, dy: 5.5, size: 3.8, delayRatio: 0.42},
];

/**
 * Direct motion specs for effects with a distinct hardware animation archetype. Any effect without
 * a direct entry resolves through its `preferredSubstitutions` list or falls back to
 * `ambient_drift`.
 */
const DIRECT_MOTION_SPECS = {
    candle: {base: "candle", overlay: null, isOneShotAlert: false},
    fireplace: {base: "fireplace", overlay: null, isOneShotAlert: false},
    glisten: {base: "ambient_drift", overlay: "glisten", isOneShotAlert: false},
    sparkle: {base: "ambient_drift", overlay: "sparkle", isOneShotAlert: false},
    opal: {base: "opal", overlay: null, isOneShotAlert: false},
    colorloop: {base: "colorloop", overlay: null, isOneShotAlert: false},
    blink: {base: "blink", overlay: null, isOneShotAlert: true},
    breathe: {base: "breathe", overlay: null, isOneShotAlert: false},
    okay: {base: "okay", overlay: null, isOneShotAlert: true},
};

/** Overlays recognized from `paletteCycle.defaultOverlay` or direct effect motion specs. */
const OVERLAY_NAMES = new Set(["glisten", "sparkle"]);

async function loadBundle() {
    let bundle;
    try {
        bundle = await import(pathToFileURL(BUNDLE_PATH).href);
    } catch (error) {
        throw new Error(
            "Unable to load dist/universal-light-effects.mjs; run `npm run docs:showcase`, which " +
                "builds the bundle first.\n" +
                (error instanceof Error ? error.message : String(error)),
        );
    }

    const missing = BUNDLE_EXPORTS.filter((name) => bundle[name] === undefined);
    if (missing.length > 0) {
        throw new Error(`The bundle no longer exports: ${missing.join(", ")}.`);
    }
    return bundle;
}

/**
 * Loads the compiled runtime speed-scaling helpers (`resolveCycleSpeedFactor` and
 * `resolveMinuteDwellMs`) from `dist/execution/palette-cycle.js` so documented timings stay
 * identical to `PaletteCycleScheduler`.
 */
async function loadPaletteCycleTiming() {
    let paletteCycleModule;
    try {
        paletteCycleModule = await import(pathToFileURL(PALETTE_CYCLE_PATH).href);
    } catch (error) {
        throw new Error(
            "Unable to load dist/execution/palette-cycle.js; run `npm run docs:showcase`, which " +
                "builds it first.\n" +
                (error instanceof Error ? error.message : String(error)),
        );
    }

    if (
        typeof paletteCycleModule.resolveCycleSpeedFactor !== "function" ||
        typeof paletteCycleModule.resolveMinuteDwellMs !== "function"
    ) {
        throw new Error(
            "dist/execution/palette-cycle.js no longer exports resolveCycleSpeedFactor and resolveMinuteDwellMs.",
        );
    }
    return paletteCycleModule;
}

const {
    EFFECT_DEFINITIONS,
    UNIVERSAL_EFFECTS,
    ANIMATED_EFFECT_NAMES,
    EFFECT_CYCLE_TIMING,
    EFFECT_SPEED_LIMITS,
    EFFECT_MODES,
    isAnimatedEffect,
    getEffectCyclePalette,
    hasPaletteCycle,
    kelvinToMireds,
} = await loadBundle();

const {resolveCycleSpeedFactor, resolveMinuteDwellMs} = await loadPaletteCycleTiming();

function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
}

function round(value, decimals = MAX_PREVIEW_DECIMALS) {
    const factor = 10 ** decimals;
    return Math.round(value * factor) / factor;
}

function toHex([r, g, b]) {
    return (
        "#" +
        [r, g, b]
            .map((channel) => clamp(Math.round(channel), 0, RGB_MAX_CHANNEL).toString(16).padStart(2, "0"))
            .join("")
    );
}

function mixRgb(first, second, ratio) {
    const weight = clamp(ratio, 0, 1);
    return [
        Math.round(first[0] + (second[0] - first[0]) * weight),
        Math.round(first[1] + (second[1] - first[1]) * weight),
        Math.round(first[2] + (second[2] - first[2]) * weight),
    ];
}

function paletteColorAt(palette, index) {
    return palette[index % palette.length] ?? WHITE_RGB;
}

function brightnessScaleFor(definition) {
    const ratio = clamp(definition.defaultBrightnessPct / MAX_PERCENT, MIN_BRIGHTNESS_SCALE, 1);
    return round(ratio, 3);
}

function formatPercent(value) {
    return `${round(value, MAX_PREVIEW_DECIMALS)}%`;
}

/** Formats a single duration in seconds into `s` or `min`. */
function formatSecondsOrMinutes(totalSeconds) {
    if (totalSeconds < SECONDS_PER_MINUTE) {
        return {value: `${totalSeconds}`, unit: "s"};
    }
    const minutes = round(totalSeconds / SECONDS_PER_MINUTE, 1);
    return {value: `${minutes}`, unit: "min"};
}

/**
 * Formats `[minSeconds, maxSeconds]` cleanly, collapsing shared units (e.g., `1–30 min` or
 * `15 s–7.5 min`). When `forceSeconds` is true, keeps the range in seconds (e.g., `60–120 s`).
 */
function formatDurationRange(minSeconds, maxSeconds, forceSeconds = false) {
    if (forceSeconds) {
        return minSeconds === maxSeconds ? `${minSeconds} s` : `${minSeconds}\u2013${maxSeconds} s`;
    }
    const minPart = formatSecondsOrMinutes(minSeconds);
    const maxPart = formatSecondsOrMinutes(maxSeconds);
    if (minSeconds === maxSeconds) {
        return `${minPart.value} ${minPart.unit}`;
    }
    if (minPart.unit === maxPart.unit) {
        return `${minPart.value}\u2013${maxPart.value} ${maxPart.unit}`;
    }
    return `${minPart.value} ${minPart.unit}\u2013${maxPart.value} ${maxPart.unit}`;
}

/**
 * Computes the exact runtime dwell and fade descriptions for a palette cycle at `speed`,
 * matching `PaletteCycleScheduler` (`resolveCycleSpeedFactor`, `resolveMinuteDwellMs`, and its
 * rounding).
 */
function computeCycleRuntimeParts(speed) {
    const speedFactor = resolveCycleSpeedFactor(speed);
    const minuteDwellMs = resolveMinuteDwellMs(speed);

    const minFadeSeconds = Math.round(EFFECT_CYCLE_TIMING.MIN_TRANSITION_SECONDS / speedFactor);
    const maxFadeSeconds = Math.round(EFFECT_CYCLE_TIMING.MAX_TRANSITION_SECONDS / speedFactor);
    const fadeText = formatDurationRange(minFadeSeconds, maxFadeSeconds, true);

    if (minuteDwellMs !== undefined) {
        const dwellSeconds = Math.round(minuteDwellMs / MILLISECONDS_PER_SECOND);
        const dwellText = formatDurationRange(dwellSeconds, dwellSeconds, false);
        return {dwellText, fadeText, speedFactor};
    }

    const minDwellSeconds = Math.round(
        Math.round(EFFECT_CYCLE_TIMING.MIN_DWELL_MS / speedFactor) / MILLISECONDS_PER_SECOND,
    );
    const maxDwellSeconds = Math.round(
        Math.round(EFFECT_CYCLE_TIMING.MAX_DWELL_MS / speedFactor) / MILLISECONDS_PER_SECOND,
    );
    const dwellText = formatDurationRange(minDwellSeconds, maxDwellSeconds, false);
    return {dwellText, fadeText, speedFactor};
}

function describeCycleRuntimeTiming(speed) {
    const {dwellText, fadeText} = computeCycleRuntimeParts(speed);
    return `${dwellText} dwell, ${fadeText} fade`;
}

/**
 * Generates seamless looping CSS `@keyframes` that hold each color in `palette` for
 * `PALETTE_CYCLE_HOLD_FRACTION` of its slice before cross-fading to the next color.
 */
function buildPaletteCycleColorKeyframes(keyframeName, palette) {
    if (palette.length <= 1) {
        const hex = toHex(paletteColorAt(palette, 0));
        return `@keyframes ${keyframeName} { 0%, 100% { fill: ${hex}; } }`;
    }

    const stops = [];
    const count = palette.length;
    for (let index = 0; index < count; index += 1) {
        const startPct = (index / count) * MAX_PERCENT;
        const holdPct = ((index + PALETTE_CYCLE_HOLD_FRACTION) / count) * MAX_PERCENT;
        const hex = toHex(palette[index]);
        stops.push(`${formatPercent(startPct)}, ${formatPercent(holdPct)} { fill: ${hex}; }`);
    }
    stops.push(`100% { fill: ${toHex(palette[0])}; }`);
    return `@keyframes ${keyframeName} {\n  ${stops.join("\n  ")}\n}`;
}

/**
 * Generates smooth continuous CSS `@keyframes` blending across all colors in `palette`.
 */
function buildSmoothPaletteKeyframes(keyframeName, palette) {
    if (palette.length <= 1) {
        const hex = toHex(paletteColorAt(palette, 0));
        return `@keyframes ${keyframeName} { 0%, 100% { fill: ${hex}; } }`;
    }

    const count = palette.length;
    const stops = palette.map((color, index) => {
        const pct = (index / count) * MAX_PERCENT;
        return `${formatPercent(pct)} { fill: ${toHex(color)}; }`;
    });
    stops.push(`100% { fill: ${toHex(palette[0])}; }`);
    return `@keyframes ${keyframeName} {\n  ${stops.join("\n  ")}\n}`;
}

/**
 * Maps an overlay name (such as `glisten` from `paletteCycle.defaultOverlay`) to a generic overlay
 * handler key, returning `null` if none is supported.
 */
function resolveOverlayHandler(overlayName) {
    if (typeof overlayName !== "string") {
        return null;
    }
    return OVERLAY_NAMES.has(overlayName) ? overlayName : null;
}

/**
 * Resolves a universal effect definition into `{ base, overlay, isOneShotAlert, sourceLabel }`
 * generically:
 * 1. Always-animated palette effects use `palette_cycle` plus any `defaultOverlay`.
 * 2. Effects with a direct motion spec use that spec.
 * 3. Other effects inherit the motion spec of their first recognized `preferredSubstitutions`
 *    entry, tinted with their own palette.
 * 4. Any remaining or future effect falls back to `palette_cycle` (when `trigger === "fallback"`)
 *    or `ambient_drift`.
 */
function resolveAnimationSpec(definition) {
    if (definition.paletteCycle?.trigger === "always" || isAnimatedEffect(definition.name)) {
        const overlay = resolveOverlayHandler(definition.paletteCycle?.defaultOverlay);
        return {
            base: "palette_cycle",
            overlay,
            isOneShotAlert: false,
            sourceLabel: overlay !== null ? `palette cycle + ${overlay} overlay` : "palette cycle",
        };
    }

    const directSpec = DIRECT_MOTION_SPECS[definition.name];
    if (directSpec !== undefined) {
        return {
            ...directSpec,
            sourceLabel: "native",
        };
    }

    for (const substitution of definition.preferredSubstitutions) {
        const subSpec = DIRECT_MOTION_SPECS[substitution.substitute];
        if (subSpec !== undefined) {
            return {
                ...subSpec,
                sourceLabel: `native (substitute: ${substitution.substitute})`,
            };
        }
    }

    if (hasPaletteCycle(definition.name)) {
        const overlay = resolveOverlayHandler(definition.paletteCycle?.defaultOverlay);
        return {
            base: "palette_cycle",
            overlay,
            isOneShotAlert: false,
            sourceLabel: "palette cycle (fallback)",
        };
    }

    return {
        base: "ambient_drift",
        overlay: null,
        isOneShotAlert: false,
        sourceLabel: "native",
    };
}

/**
 * Generic base motion handlers. Every handler accepts any `EffectDefinition`, renders using its
 * own palette and brightness, and returns `{ durationSeconds, staggerSeconds, hasBodyMotion, css,
 * previewSummary }`.
 */
const BASE_HANDLERS = {
    palette_cycle(definition) {
        const cyclePalette = getEffectCyclePalette(definition);
        const rawDuration = clamp(
            cyclePalette.length * PALETTE_CYCLE_STEP_SECONDS,
            PALETTE_CYCLE_MIN_SECONDS,
            PALETTE_CYCLE_MAX_SECONDS,
        );
        const rawSpeedFactor = resolveCycleSpeedFactor(definition.paletteCycle?.defaultSpeed);
        const clampedSpeedFactor = clamp(rawSpeedFactor, PREVIEW_SPEED_FACTOR_MIN, PREVIEW_SPEED_FACTOR_MAX);
        const duration = round(
            clamp(rawDuration / clampedSpeedFactor, PALETTE_CYCLE_MIN_SECONDS, PALETTE_CYCLE_MAX_SECONDS),
            1,
        );
        const stagger = cyclePalette.length <= 1 ? 0 : round(duration / ORB_COUNT, MAX_PREVIEW_DECIMALS);
        const colorKeyframes = buildPaletteCycleColorKeyframes("base-color", cyclePalette);
        return {
            durationSeconds: duration,
            staggerSeconds: stagger,
            hasBodyMotion: false,
            css: [
                colorKeyframes,
                `.orb-fill { animation: base-color ${duration}s ease-in-out infinite; }`,
            ].join("\n"),
            previewSummary: `${duration}s cycle (${PALETTE_CYCLE_HOLD_PCT}% hold, ${PALETTE_CYCLE_FADE_PCT}% fade)`,
        };
    },

    colorloop(definition) {
        const spectrum = [...definition.palette, ...COLORLOOP_EXTRA_SPECTRUM_RGB];
        const colorKeyframes = buildSmoothPaletteKeyframes("base-color", spectrum);
        return {
            durationSeconds: COLORLOOP_DURATION_SECONDS,
            staggerSeconds: COLORLOOP_STAGGER_SECONDS,
            hasBodyMotion: true,
            css: [
                colorKeyframes,
                "@keyframes base-motion {",
                "  0%, 100% { transform: scale(1); }",
                "  50% { transform: scale(1.06); }",
                "}",
                `.orb-fill { animation: base-color ${COLORLOOP_DURATION_SECONDS}s linear infinite; }`,
                `.orb-body { animation: base-motion ${round(COLORLOOP_DURATION_SECONDS / 2)}s ease-in-out infinite; }`,
            ].join("\n"),
            previewSummary: `${COLORLOOP_DURATION_SECONDS}s spectrum sweep`,
        };
    },

    candle(definition) {
        const colorKeyframes = buildSmoothPaletteKeyframes("base-color", definition.palette);
        return {
            durationSeconds: CANDLE_DURATION_SECONDS,
            staggerSeconds: CANDLE_STAGGER_SECONDS,
            hasBodyMotion: true,
            css: [
                colorKeyframes,
                "@keyframes base-motion {",
                "  0%, 100% { transform: scale(1); opacity: 1; }",
                "  18% { transform: scale(0.93); opacity: 0.78; }",
                "  36% { transform: scale(1.04); opacity: 0.96; }",
                "  54% { transform: scale(0.89); opacity: 0.70; }",
                "  76% { transform: scale(1.06); opacity: 1; }",
                "  88% { transform: scale(0.96); opacity: 0.86; }",
                "}",
                `.orb-fill { animation: base-color ${CANDLE_COLOR_DURATION_SECONDS}s ease-in-out infinite; }`,
                `.orb-body { animation: base-motion ${CANDLE_DURATION_SECONDS}s ease-in-out infinite; }`,
            ].join("\n"),
            previewSummary: `${CANDLE_DURATION_SECONDS}s flicker, ${CANDLE_COLOR_DURATION_SECONDS}s color drift`,
        };
    },

    fireplace(definition) {
        const colorKeyframes = buildSmoothPaletteKeyframes("base-color", definition.palette);
        return {
            durationSeconds: FIREPLACE_DURATION_SECONDS,
            staggerSeconds: FIREPLACE_STAGGER_SECONDS,
            hasBodyMotion: true,
            css: [
                colorKeyframes,
                "@keyframes base-motion {",
                "  0%, 100% { transform: scale(1); opacity: 0.95; }",
                "  20% { transform: scale(1.09); opacity: 1; }",
                "  45% { transform: scale(0.86); opacity: 0.65; }",
                "  65% { transform: scale(1.05); opacity: 0.92; }",
                "  85% { transform: scale(0.91); opacity: 0.74; }",
                "}",
                `.orb-fill { animation: base-color ${FIREPLACE_COLOR_DURATION_SECONDS}s ease-in-out infinite; }`,
                `.orb-body { animation: base-motion ${FIREPLACE_DURATION_SECONDS}s ease-in-out infinite; }`,
            ].join("\n"),
            previewSummary: `${FIREPLACE_DURATION_SECONDS}s flicker, ${FIREPLACE_COLOR_DURATION_SECONDS}s color drift`,
        };
    },

    opal(definition) {
        const colorKeyframes = buildSmoothPaletteKeyframes("base-color", definition.palette);
        return {
            durationSeconds: OPAL_DURATION_SECONDS,
            staggerSeconds: OPAL_STAGGER_SECONDS,
            hasBodyMotion: true,
            css: [
                colorKeyframes,
                "@keyframes base-motion {",
                "  0%, 100% { transform: scale(0.97); opacity: 0.84; }",
                "  50% { transform: scale(1.06); opacity: 1; }",
                "}",
                `.orb-fill { animation: base-color ${OPAL_DURATION_SECONDS}s ease-in-out infinite; }`,
                `.orb-body { animation: base-motion ${round(OPAL_DURATION_SECONDS / 2)}s ease-in-out infinite; }`,
            ].join("\n"),
            previewSummary: `${OPAL_DURATION_SECONDS}s pastel drift`,
        };
    },

    blink(definition) {
        const color = toHex(paletteColorAt(definition.palette, 0));
        return {
            durationSeconds: BLINK_DURATION_SECONDS,
            staggerSeconds: BLINK_STAGGER_SECONDS,
            hasBodyMotion: true,
            css: [
                `@keyframes base-color { 0%, 100% { fill: ${color}; } }`,
                "@keyframes base-motion {",
                "  0%, 36%, 56%, 100% { transform: scale(1); opacity: 0.95; }",
                "  43%, 49% { transform: scale(0.76); opacity: 0.12; }",
                "}",
                `.orb-fill { animation: base-color ${BLINK_DURATION_SECONDS}s linear infinite; }`,
                `.orb-body { animation: base-motion ${BLINK_DURATION_SECONDS}s ease-in-out infinite; }`,
            ].join("\n"),
            previewSummary: `${BLINK_DURATION_SECONDS}s blink loop`,
        };
    },

    breathe(definition) {
        const color = toHex(paletteColorAt(definition.palette, 0));
        return {
            durationSeconds: BREATHE_DURATION_SECONDS,
            staggerSeconds: BREATHE_STAGGER_SECONDS,
            hasBodyMotion: true,
            css: [
                `@keyframes base-color { 0%, 100% { fill: ${color}; } }`,
                "@keyframes base-motion {",
                "  0%, 100% { transform: scale(0.84); opacity: 0.42; }",
                "  50% { transform: scale(1.08); opacity: 1; }",
                "}",
                `.orb-fill { animation: base-color ${BREATHE_DURATION_SECONDS}s linear infinite; }`,
                `.orb-body { animation: base-motion ${BREATHE_DURATION_SECONDS}s ease-in-out infinite; }`,
            ].join("\n"),
            previewSummary: `${BREATHE_DURATION_SECONDS}s breathe loop`,
        };
    },

    okay(definition) {
        const color = toHex(paletteColorAt(definition.palette, 0));
        return {
            durationSeconds: OKAY_DURATION_SECONDS,
            staggerSeconds: OKAY_STAGGER_SECONDS,
            hasBodyMotion: true,
            css: [
                `@keyframes base-color { 0%, 100% { fill: ${color}; } }`,
                "@keyframes base-motion {",
                "  0%, 100% { transform: scale(0.92); opacity: 0.55; }",
                "  18% { transform: scale(1.12); opacity: 1; }",
                "  34% { transform: scale(0.90); opacity: 0.45; }",
                "  50% { transform: scale(1.10); opacity: 1; }",
                "  72% { transform: scale(0.94); opacity: 0.58; }",
                "}",
                `.orb-fill { animation: base-color ${OKAY_DURATION_SECONDS}s linear infinite; }`,
                `.orb-body { animation: base-motion ${OKAY_DURATION_SECONDS}s ease-in-out infinite; }`,
            ].join("\n"),
            previewSummary: `${OKAY_DURATION_SECONDS}s double-pulse loop`,
        };
    },

    ambient_drift(definition) {
        const colorKeyframes = buildSmoothPaletteKeyframes("base-color", definition.palette);
        return {
            durationSeconds: AMBIENT_DRIFT_DURATION_SECONDS,
            staggerSeconds: AMBIENT_DRIFT_STAGGER_SECONDS,
            hasBodyMotion: true,
            css: [
                colorKeyframes,
                "@keyframes base-motion {",
                "  0%, 100% { transform: scale(0.97); opacity: 0.88; }",
                "  50% { transform: scale(1.05); opacity: 1; }",
                "}",
                `.orb-fill { animation: base-color ${AMBIENT_DRIFT_DURATION_SECONDS}s ease-in-out infinite; }`,
                `.orb-body { animation: base-motion ${round(AMBIENT_DRIFT_DURATION_SECONDS / 2)}s ease-in-out infinite; }`,
            ].join("\n"),
            previewSummary: `${AMBIENT_DRIFT_DURATION_SECONDS}s color drift`,
        };
    },
};

/**
 * Builds a 4-point star SVG path centered at `(cx, cy)` with half-span `radius`.
 */
function buildStarPath(cx, cy, radius) {
    const inner = round(radius * SPARKLE_STAR_INNER_RATIO);
    return (
        `M ${cx} ${round(cy - radius)} ` +
        `L ${round(cx + inner)} ${round(cy - inner)} ` +
        `L ${round(cx + radius)} ${cy} ` +
        `L ${round(cx + inner)} ${round(cy + inner)} ` +
        `L ${cx} ${round(cy + radius)} ` +
        `L ${round(cx - inner)} ${round(cy + inner)} ` +
        `L ${round(cx - radius)} ${cy} ` +
        `L ${round(cx - inner)} ${round(cy - inner)} Z`
    );
}

/**
 * Generic composable overlay handlers. Each overlay layers hardware-inspired shimmer or twinkle
 * motion onto any base handler without hardcoding a specific effect's colours.
 */
const OVERLAY_HANDLERS = {
    glisten(definition) {
        const sheenTint = toHex(
            mixRgb(paletteColorAt(definition.palette, 0), WHITE_RGB, GLISTEN_TINT_WHITE_RATIO),
        );
        const css = [
            "@keyframes glisten-sheen {",
            "  0%, 100% { transform: scale(0.72); opacity: 0.08; }",
            "  45% { transform: scale(1.16); opacity: 0.72; }",
            "  70% { transform: scale(0.94); opacity: 0.25; }",
            "}",
            "@keyframes glisten-ring {",
            "  0%, 100% { transform: scale(0.88); opacity: 0.12; }",
            "  50% { transform: scale(1.14); opacity: 0.55; }",
            "}",
            `.glisten-sheen { fill: ${sheenTint}; animation: glisten-sheen ${GLISTEN_DURATION_SECONDS}s ease-in-out infinite; }`,
            `.glisten-ring { fill: none; stroke: #ffffff; stroke-width: 1.25; animation: glisten-ring ${GLISTEN_DURATION_SECONDS}s ease-in-out infinite; }`,
        ].join("\n");

        const renderOrbOverlay = (orbIndex, cx, cy) => {
            const delay = round(-orbIndex * GLISTEN_STAGGER_SECONDS);
            const delayAttr = delay === 0 ? "" : ` style="animation-delay:${delay}s"`;
            return [
                `<circle class="anim glisten-ring" cx="${cx}" cy="${cy}" r="${GLISTEN_SHEEN_RING_RADIUS_PX}"${delayAttr}/>`,
                `<circle class="anim glisten-sheen" cx="${cx}" cy="${cy}" r="${GLISTEN_SHEEN_INNER_RADIUS_PX}"${delayAttr}/>`,
            ].join("");
        };

        return {
            css,
            renderOrbOverlay,
            previewSummary: `${GLISTEN_DURATION_SECONDS}s glisten`,
        };
    },

    sparkle() {
        const css = [
            "@keyframes sparkle-twinkle {",
            "  0%, 100% { transform: scale(0.15) rotate(0deg); opacity: 0; }",
            "  35% { transform: scale(1.15) rotate(12deg); opacity: 0.96; }",
            "  65% { transform: scale(0.35) rotate(24deg); opacity: 0.15; }",
            "}",
            `.sparkle-glint { fill: #ffffff; animation: sparkle-twinkle ${SPARKLE_DURATION_SECONDS}s ease-in-out infinite; }`,
        ].join("\n");

        const renderOrbOverlay = (orbIndex, cx, cy) =>
            SPARKLE_OFFSETS.map((offset, glintIndex) => {
                const delay = round(
                    -(
                        orbIndex * SPARKLE_ORB_STAGGER_SECONDS +
                        offset.delayRatio * SPARKLE_DURATION_SECONDS +
                        glintIndex * SPARKLE_GLINT_OFFSET_SECONDS
                    ),
                );
                const starPath = buildStarPath(cx + offset.dx, cy + offset.dy, offset.size);
                return `<path class="anim sparkle-glint" d="${starPath}" style="animation-delay:${delay}s"/>`;
            }).join("");

        return {
            css,
            renderOrbOverlay,
            previewSummary: `${SPARKLE_DURATION_SECONDS}s sparkle`,
        };
    },
};

function renderAnimatedPreview(definition, spec) {
    const baseHandler = BASE_HANDLERS[spec.base] ?? BASE_HANDLERS.ambient_drift;
    const baseResult = baseHandler(definition);
    const overlayHandler = spec.overlay !== null ? OVERLAY_HANDLERS[spec.overlay] : undefined;
    const overlayResult = overlayHandler !== undefined ? overlayHandler(definition) : null;

    const brightnessScale = brightnessScaleFor(definition);
    const outerOpacity = round(HALO_OUTER_BASE_OPACITY * brightnessScale, 3);
    const midOpacity = round(HALO_MID_BASE_OPACITY * brightnessScale, 3);
    const coreOpacity = round(ORB_CORE_BASE_OPACITY * brightnessScale, 3);
    const initialFill = toHex(paletteColorAt(definition.palette, 0));

    const styleLines = [
        ".anim { transform-box: fill-box; transform-origin: center; }",
        baseResult.css,
        overlayResult !== null ? overlayResult.css : "",
        "@media (prefers-reduced-motion: reduce) { .anim { animation: none !important; } }",
    ]
        .filter(Boolean)
        .join("\n");

    const orbsMarkup = ORB_X_POSITIONS.map((cx, orbIndex) => {
        const delay = round(-orbIndex * baseResult.staggerSeconds);
        const fillDelayStyle = delay === 0 ? "" : ` style="animation-delay:${delay}s"`;
        const bodyGroupOpen =
            baseResult.hasBodyMotion
                ? `<g class="anim orb-body"${fillDelayStyle}>`
                : "<g>";
        const overlayMarkup =
            overlayResult !== null
                ? overlayResult.renderOrbOverlay(orbIndex, cx, ORB_CENTER_Y_PX, definition.palette)
                : "";

        return [
            bodyGroupOpen,
            `  <circle class="anim orb-fill" cx="${cx}" cy="${ORB_CENTER_Y_PX}" r="${HALO_OUTER_RADIUS_PX}" fill="${initialFill}" fill-opacity="${outerOpacity}"${fillDelayStyle}/>`,
            `  <circle class="anim orb-fill" cx="${cx}" cy="${ORB_CENTER_Y_PX}" r="${HALO_MID_RADIUS_PX}" fill="${initialFill}" fill-opacity="${midOpacity}"${fillDelayStyle}/>`,
            `  <circle class="anim orb-fill" cx="${cx}" cy="${ORB_CENTER_Y_PX}" r="${ORB_RADIUS_PX}" fill="${initialFill}" fill-opacity="${coreOpacity}"${fillDelayStyle}/>`,
            `  <circle cx="${round(cx + SPECULAR_OFFSET_X_PX)}" cy="${round(ORB_CENTER_Y_PX + SPECULAR_OFFSET_Y_PX)}" r="${SPECULAR_RADIUS_PX}" fill="#ffffff" fill-opacity="${SPECULAR_OPACITY}"/>`,
            overlayMarkup ? `  ${overlayMarkup}` : "",
            "</g>",
        ]
            .filter(Boolean)
            .join("\n");
    }).join("\n");

    const cardWidth = PREVIEW_WIDTH_PX - CARD_STROKE_INSET_PX * 2;
    const cardHeight = PREVIEW_HEIGHT_PX - CARD_STROKE_INSET_PX * 2;

    const svg = [
        `<svg xmlns="http://www.w3.org/2000/svg" width="${PREVIEW_WIDTH_PX}" height="${PREVIEW_HEIGHT_PX}" ` +
            `viewBox="0 0 ${PREVIEW_WIDTH_PX} ${PREVIEW_HEIGHT_PX}" role="img" ` +
            `aria-label="${definition.name} effect animation preview">`,
        "<style>",
        styleLines,
        "</style>",
        `<rect x="${CARD_STROKE_INSET_PX}" y="${CARD_STROKE_INSET_PX}" width="${cardWidth}" height="${cardHeight}" ` +
            `rx="${CARD_RADIUS_PX}" fill="${CARD_BACKGROUND_COLOR}" stroke="${CARD_BORDER_COLOR}"/>`,
        orbsMarkup,
        "</svg>",
        "",
    ].join("\n");

    const previewTiming =
        overlayResult !== null
            ? `${baseResult.previewSummary} + ${overlayResult.previewSummary}`
            : baseResult.previewSummary;

    return {svg, previewTiming};
}

function describeRuntimeTiming(definition, spec) {
    if (definition.paletteCycle?.trigger === "always" || isAnimatedEffect(definition.name)) {
        const cycleText = describeCycleRuntimeTiming(definition.paletteCycle?.defaultSpeed);
        const modeText =
            definition.paletteCycle?.defaultMode !== undefined
                ? ` (${definition.paletteCycle.defaultMode} mode)`
                : "";
        const overlayText = spec.overlay !== null ? ` + hardware ${spec.overlay}` : "";
        return `${cycleText}${modeText}${overlayText}`;
    }

    if (definition.paletteCycle?.trigger === "fallback") {
        const cycleText = describeCycleRuntimeTiming(definition.paletteCycle.defaultSpeed);
        return `Hardware-paced (native); fallback: ${cycleText}`;
    }

    if (spec.isOneShotAlert) {
        return "Hardware-paced one-shot alert (static fallback)";
    }

    return "Hardware-paced on native/substitute (static fallback)";
}

function previewImageTag(definition) {
    return (
        `<img src="${PREVIEW_LINK_PREFIX}/${definition.name}.svg" ` +
        `alt="${definition.name} animated preview" width="${PREVIEW_WIDTH_PX}">`
    );
}

function formatPaletteList(definition) {
    const swatches = definition.palette.map((rgb) => `\`${toHex(rgb)}\``).join(" ");
    const kelvin = definition.fallbackColorTempKelvin;
    return `${swatches}<br><sub>${definition.defaultBrightnessPct}% brightness · ${kelvin} K (${kelvinToMireds(kelvin)} mireds) white fallback</sub>`;
}

function formatTimingCell(runtimeTiming, previewTiming) {
    return `${runtimeTiming}<br><sub>Preview: ${previewTiming}</sub>`;
}

function buildEffectRow(entry) {
    const {definition, spec, runtimeTiming, previewTiming} = entry;
    return (
        `| \`${definition.name}\` | ${previewImageTag(definition)} | ${definition.description} | ` +
        `\`${spec.sourceLabel}\` | ${formatTimingCell(runtimeTiming, previewTiming)} | ` +
        `${formatPaletteList(definition)} |`
    );
}

function buildTable(rows) {
    return [
        "| Effect | Preview | Description | Motion | Timing | Palette & fallback |",
        "| --- | --- | --- | --- | --- | --- |",
        ...rows,
    ].join("\n");
}

function buildTimingSection() {
    const slow = computeCycleRuntimeParts(EFFECT_SPEED_LIMITS.MIN);
    const defaultSpeed = computeCycleRuntimeParts(EFFECT_SPEED_LIMITS.DEFAULT);
    const fast = computeCycleRuntimeParts(EFFECT_SPEED_LIMITS.MAX);
    const minutesModeSample = computeCycleRuntimeParts(EFFECT_SPEED_LIMITS.MAX + 1);

    return [
        "## Timing & Speed",
        "",
        "The SVG previews below are time-compressed into a few seconds so each motion and " +
            "dwell-then-fade rhythm is visible at a glance. On real bulbs, timings come from " +
            "`EFFECT_CYCLE_TIMING`, `EFFECT_SPEED_LIMITS`, and `PaletteCycleScheduler`:",
        "",
        `- **Native & static effects:** Send one command. Motion is hardware-paced on supporting ` +
            "bulbs (or substitutes), and static on plain RGB, tunable-white, brightness-only, " +
            "and on/off fallbacks.",
        `- **Animated palette cycles:** Each bulb dwells randomly for ` +
            `${formatDurationRange(EFFECT_CYCLE_TIMING.MIN_DWELL_MS / MILLISECONDS_PER_SECOND, EFFECT_CYCLE_TIMING.MAX_DWELL_MS / MILLISECONDS_PER_SECOND)} ` +
            "and fades to another palette colour over " +
            `${formatDurationRange(EFFECT_CYCLE_TIMING.MIN_TRANSITION_SECONDS, EFFECT_CYCLE_TIMING.MAX_TRANSITION_SECONDS, true)} ` +
            `(with ${EFFECT_MODES.map((mode) => `\`${mode}\``).join(" or ")} \`effect_mode\`).`,
        "- **Layered overlays:** Native overlays such as `glisten` on `hanukkah` run hardware-paced " +
            "on top of the palette cycle; pass `effect_overlay_speed` (`0`\u2013`1`) to tune overlay speed.",
        "",
        "### `effect_speed` scaling (animated palettes)",
        "",
        "| `effect_speed` | Scale | Dwell between changes | Fade (`transition`) |",
        "| --- | --- | --- | --- |",
        `| \`${EFFECT_SPEED_LIMITS.MIN}\` | ${slow.speedFactor}\u00d7 (slowest) | ${slow.dwellText} | ${slow.fadeText} |`,
        `| \`${EFFECT_SPEED_LIMITS.DEFAULT}\` (default) | ${defaultSpeed.speedFactor}\u00d7 | ${defaultSpeed.dwellText} | ${defaultSpeed.fadeText} |`,
        `| \`${EFFECT_SPEED_LIMITS.MAX}\` | ${fast.speedFactor}\u00d7 (fastest) | ${fast.dwellText} | ${fast.fadeText} |`,
        `| \`>${EFFECT_SPEED_LIMITS.MAX}\`\u2013\`${EFFECT_SPEED_LIMITS.MINUTES_MODE_MAX}\` | Fixed minutes mode | Exact value in minutes (e.g. \`2\` \u2192 ${minutesModeSample.dwellText}) | ${minutesModeSample.fadeText} |`,
        "",
    ].join("\n");
}

function buildShowcaseMarkdown(entries) {
    const staticEntries = entries.filter(({definition}) => !isAnimatedEffect(definition.name));
    const animatedEntries = entries.filter(({definition}) => isAnimatedEffect(definition.name));

    return [
        "# Universal Effects Showcase",
        "",
        `Visual reference for all ${entries.length} universal effects exposed by this extension, ` +
            "rendered with CSS-animated SVG previews and exact runtime timings.",
        "",
        "> Generated by [`scripts/generate-effects-showcase.mjs`](../scripts/generate-effects-showcase.mjs) " +
            "from `dist/universal-light-effects.mjs` and `dist/execution/palette-cycle.js` (the " +
            "same source of truth as [`docs/effect-mapping.md`](./effect-mapping.md)). Regenerate " +
            "with `npm run docs:showcase`; do not edit this file by hand.",
        "",
        buildTimingSection(),
        `## Native & Static Effects (${staticEntries.length})`,
        "",
        "Effects that trigger native hardware effects on supporting bulbs (or fall back to their " +
            "substitution effect, static RGB palette, or white temperature).",
        "",
        buildTable(staticEntries.map(buildEffectRow)),
        "",
        `## Animated Palette Effects (${animatedEntries.length})`,
        "",
        `The ${ANIMATED_EFFECT_NAMES.length} holiday and spectrum effects that cycle each bulb through ` +
            "their palette on an independent schedule (or layered with a hardware overlay such as " +
            "`glisten` on `hanukkah`).",
        "",
        buildTable(animatedEntries.map(buildEffectRow)),
        "",
        "## Regenerating",
        "",
        "```bash",
        "npm run docs:showcase",
        "```",
        "",
    ].join("\n");
}

async function main() {
    const entries = UNIVERSAL_EFFECTS.map((name) => {
        const definition = EFFECT_DEFINITIONS[name];
        if (definition === undefined) {
            throw new Error(`Effect '${name}' has no definition in EFFECT_DEFINITIONS.`);
        }
        const spec = resolveAnimationSpec(definition);
        const {svg, previewTiming} = renderAnimatedPreview(definition, spec);
        const runtimeTiming = describeRuntimeTiming(definition, spec);
        return {
            definition,
            spec,
            svg,
            previewTiming,
            runtimeTiming,
        };
    });

    const previewFiles = new Map();
    for (const {definition, svg} of entries) {
        previewFiles.set(`${definition.name}.svg`, svg);
    }

    await mkdir(PREVIEW_DIRECTORY, {recursive: true});

    const existingFiles = await readdir(PREVIEW_DIRECTORY).catch(() => []);
    for (const file of existingFiles) {
        if (!previewFiles.has(file)) {
            await unlink(path.join(PREVIEW_DIRECTORY, file));
        }
    }

    await Promise.all([
        ...Array.from(previewFiles, ([file, content]) =>
            writeFile(path.join(PREVIEW_DIRECTORY, file), content, "utf8"),
        ),
        writeFile(DOC_PATH, buildShowcaseMarkdown(entries), "utf8"),
    ]);

    console.log(
        `Wrote docs/effects.md and ${previewFiles.size} animated previews for ${entries.length} effects.`,
    );
}

await main();
