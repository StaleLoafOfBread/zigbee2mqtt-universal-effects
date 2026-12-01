#!/usr/bin/env node
/**
 * Generates docs/effect-mapping.md plus one rendered SVG swatch per effect palette and per
 * colour-temperature fallback.
 *
 * The data comes from `dist/universal-light-effects.mjs` — the bundle that is installed into
 * Zigbee2MQTT — so the document is rendered from exactly the definitions, palettes, and constants
 * the extension runs with, not a parallel copy.
 *
 * Usage: npm run docs:effects
 */
import {mkdir, readdir, unlink, writeFile} from "node:fs/promises";
import path from "node:path";
import {fileURLToPath, pathToFileURL} from "node:url";

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BUNDLE_PATH = path.join(PROJECT_ROOT, "dist", "universal-light-effects.mjs");
const DOC_PATH = path.join(PROJECT_ROOT, "docs", "effect-mapping.md");
const SWATCH_DIRECTORY = path.join(PROJECT_ROOT, "docs", "effect-palettes");

/** Rendered swatch geometry. Colours are separated by a gap so white-on-white stays visible. */
const SWATCH_WIDTH_PX = 44;
const SWATCH_GAP_PX = 2;
const SWATCH_HEIGHT_PX = 28;

/**
 * One sentence per rendering strategy, describing the command it produces. A strategy without an
 * entry fails the run, so a new tier can never be documented silently.
 */
const STRATEGY_SUMMARIES = {
    native:
        "The bulb advertises an effect with the same name, so it runs its own hardware effect. " +
        "An animated effect also receives a palette colour and the effect's default brightness.",
    native_substitution:
        "A native effect from the effect's substitution list runs instead of the requested one, " +
        "tinted with a palette colour where the bulb allows it.",
    static_rgb:
        "The bulb receives one palette colour as a static colour, with the effect's default brightness.",
    tunable_white:
        "The bulb receives the effect's fallback colour temperature, with its fallback brightness.",
    brightness_only: "The bulb simply turns on at the effect's fallback brightness.",
    on_off: "The bulb only supports on/off, so the effect becomes a plain \u201con\u201d.",
};

const BUNDLE_EXPORTS = [
    "EFFECT_DEFINITIONS",
    "UNIVERSAL_EFFECTS",
    "RENDERING_STRATEGIES",
    "ANIMATED_EFFECT_NAMES",
    "EFFECT_PALETTE_LIMITS",
    "EFFECT_SPEED_LIMITS",
    "EFFECT_MODES",
    "EFFECT_CYCLE_TIMING",
    "ZIGBEE_LIMITS",
    "DEFAULT_CONFIG",
    "resolveEffectForDevice",
    "isAnimatedEffect",
    "percentToBrightness",
    "kelvinToMireds",
];

const code = (value) => "`" + value + "`";

async function loadBundle() {
    let bundle;
    try {
        bundle = await import(pathToFileURL(BUNDLE_PATH).href);
    } catch (error) {
        throw new Error(
            "Unable to load dist/universal-light-effects.mjs; run `npm run docs:effects`, which " +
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

const {
    EFFECT_DEFINITIONS,
    UNIVERSAL_EFFECTS,
    RENDERING_STRATEGIES,
    ANIMATED_EFFECT_NAMES,
    EFFECT_PALETTE_LIMITS,
    EFFECT_SPEED_LIMITS,
    EFFECT_MODES,
    EFFECT_CYCLE_TIMING,
    ZIGBEE_LIMITS,
    DEFAULT_CONFIG,
    resolveEffectForDevice,
    isAnimatedEffect,
    percentToBrightness,
    kelvinToMireds,
} = await loadBundle();

function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
}

function toHex([r, g, b]) {
    return (
        "#" +
        [r, g, b]
            .map((channel) => clamp(Math.round(channel), 0, 255).toString(16).padStart(2, "0"))
            .join("")
    );
}

/**
 * Approximate the sRGB colour a bulb shows at a given colour temperature so the tunable-white
 * fallback can be rendered next to the palette colours (Tanner Helland's blackbody approximation).
 */
function kelvinToRgb(kelvin) {
    const temperature = clamp(kelvin, 1000, 40000) / 100;
    const red =
        temperature <= 66 ? 255 : 329.698727446 * Math.pow(temperature - 60, -0.1332047592);
    const green =
        temperature <= 66
            ? 99.4708025861 * Math.log(temperature) - 161.1195681661
            : 288.1221695283 * Math.pow(temperature - 60, -0.0755148492);
    const blue =
        temperature >= 66
            ? 255
            : temperature <= 19
              ? 0
              : 138.5177312231 * Math.log(temperature - 10) - 305.0447927307;
    return [red, green, blue];
}

function stripWidth(colorCount) {
    return colorCount * SWATCH_WIDTH_PX - SWATCH_GAP_PX;
}

function renderStrip(colors) {
    const rects = colors
        .map(
            (color, index) =>
                `<rect x="${index * SWATCH_WIDTH_PX}" y="0" width="${SWATCH_WIDTH_PX - SWATCH_GAP_PX}" ` +
                `height="${SWATCH_HEIGHT_PX}" rx="3" fill="${toHex(color)}"/>`,
        )
        .join("");
    const width = stripWidth(colors.length);
    return (
        `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${SWATCH_HEIGHT_PX}" ` +
        `viewBox="0 0 ${width} ${SWATCH_HEIGHT_PX}" role="img">${rects}</svg>\n`
    );
}

/** Inline `<img>` is the only way GitHub renders colour inside a table cell. */
function swatchImage(definition, colorCount, suffix, alt) {
    return (
        `<img src="effect-palettes/${definition.name}${suffix}.svg" alt="${alt}" ` +
        `width="${stripWidth(colorCount)}" height="${SWATCH_HEIGHT_PX}">`
    );
}

function substitutionLabel(definition, withRequirements) {
    if (definition.preferredSubstitutions.length === 0) {
        return "none built in";
    }
    return definition.preferredSubstitutions
        .map((substitution) =>
            withRequirements
                ? `${code(substitution.substitute)} (${
                      substitution.requiresColorModification
                          ? "colour tinting required"
                          : "colour tint optional"
                  })`
                : code(substitution.substitute),
        )
        .join(", ");
}

function resolutionOrder(definition) {
    return RENDERING_STRATEGIES.map((strategy) =>
        strategy === "native_substitution"
            ? `${code(strategy)} (${substitutionLabel(definition, false)})`
            : code(strategy),
    ).join(" \u2192 ");
}

function nativeTint(definition) {
    if (isAnimatedEffect(definition.name)) {
        return (
            "Each cycle step re-sends the native effect together with the next palette colour, at " +
            "the effect's default brightness."
        );
    }
    if (!definition.supportsColorOverrideWithNative) {
        return `Ignored: ${code(definition.name)} is a native effect that takes no colour, so the palette is never sent with it.`;
    }
    return "Only applied when the request supplies a colour; the effect's palette is not sent at this tier.";
}

function buildTierTable() {
    const rows = RENDERING_STRATEGIES.map((strategy, index) => {
        const summary = STRATEGY_SUMMARIES[strategy];
        if (summary === undefined) {
            throw new Error(`No documentation for rendering strategy '${strategy}'.`);
        }
        return `| ${index + 1} | ${code(strategy)} | ${summary} |`;
    });

    return ["| # | Tier | What the bulb receives |", "| --- | --- | --- |", ...rows].join("\n");
}

function buildNotes() {
    const animatedNames = ANIMATED_EFFECT_NAMES.map(code).join(", ");
    return [
        "- **User parameters win.** A colour (`color`, `rgb_color`, `xy_color`, `hs_color` or a hex " +
            "string), `color_temp`/`color_temp_kelvin`, `brightness`/`brightness_pct` and `transition` " +
            "on the request override the effect defaults, and an explicit colour replaces the palette.",
        "- **Static colour selection.** Without a user colour the effect's palette supplies the colour: " +
            "`palette_selection.strategy` picks `random` (the default) or `first`. The palette is a set " +
            "of candidate colours, not a cycle; only the animated effects change colour over time.",
        "- **Animated palettes.** " +
            `${animatedNames} cycle instead of sending one command: each bulb starts on a palette ` +
            `colour, then fades to another palette colour after a random ` +
            `${EFFECT_CYCLE_TIMING.MIN_DWELL_MS / 60000}\u2013` +
            `${EFFECT_CYCLE_TIMING.MAX_DWELL_MS / 60000} minute dwell, over a ` +
            `${EFFECT_CYCLE_TIMING.MIN_TRANSITION_SECONDS}\u2013` +
            `${EFFECT_CYCLE_TIMING.MAX_TRANSITION_SECONDS} s transition. The next colour is always a ` +
            "different palette colour, and every step re-sends the plan's full payload so a native " +
            "effect survives the cycle.",
        "- **Palette overrides.** A request can replace an animated palette with " +
            `${EFFECT_PALETTE_LIMITS.MIN_COLORS}\u2013${EFFECT_PALETTE_LIMITS.MAX_COLORS} colours via ` +
            '`effect_color` (`[r, g, b]`, `{"r": 40, "g": 90, "b": 255}` or `#rrggbb`), scale the ' +
            `schedule with \`effect_speed\` (${EFFECT_SPEED_LIMITS.MIN}\u2013` +
            `${EFFECT_SPEED_LIMITS.MAX}, default ${EFFECT_SPEED_LIMITS.DEFAULT}) and choose ` +
            `${EFFECT_MODES.map(code).join(" or ")} order with \`effect_mode\`.`,
        "- **Colour temperature is a white fallback.** The `tunable_white` tier renders the effect as " +
            "the listed Kelvin value, clamped to the bulb's own range; the swatch shows that white point.",
    ].join("\n");
}

function buildGlanceTable(definitions) {
    const rows = definitions.map((definition) => {
        const image = swatchImage(
            definition,
            definition.palette.length,
            "",
            `${definition.name} default colours: ${definition.palette.map(toHex).join(", ")}`,
        );
        return (
            `| ${code(definition.name)} | ` +
            `${isAnimatedEffect(definition.name) ? "cycles" : "static"} | ` +
            `${image}<br>${definition.palette.map(toHex).join(" ")} | ` +
            `${definition.defaultBrightnessPct}% |`
        );
    });

    return [
        "| Effect | Motion | Default colours | Brightness |",
        "| --- | --- | --- | --- |",
        ...rows,
    ].join("\n");
}

function buildEffectSection(definition) {
    const brightnessOf = (percent) =>
        `${percent}% (${percentToBrightness(percent)} of ${ZIGBEE_LIMITS.MAX_BRIGHTNESS})`;
    const row = (label, value) => `| ${label} | ${value} |`;
    const whiteKelvin = definition.fallbackColorTempKelvin;

    const rows = [
        row("Motion", isAnimatedEffect(definition.name) ? "Animated palette cycle" : "Static command"),
        row(
            "Palette",
            `${swatchImage(
                definition,
                definition.palette.length,
                "",
                `${definition.name} default colours: ${definition.palette.map(toHex).join(", ")}`,
            )} ${definition.palette.map(toHex).map(code).join(" ")}`,
        ),
        row("Default brightness", brightnessOf(definition.defaultBrightnessPct)),
        row("Resolution order", resolutionOrder(definition)),
        row("Native tint", nativeTint(definition)),
        row("Substitutes", substitutionLabel(definition, true)),
        row(
            "White fallback",
            `${swatchImage(
                definition,
                1,
                "-white",
                `${definition.name} white fallback: ${whiteKelvin} K`,
            )} ${whiteKelvin} K (${kelvinToMireds(whiteKelvin)} mireds) at ` +
                brightnessOf(definition.fallbackColorTempBrightnessPct),
        ),
    ];

    if (isAnimatedEffect(definition.name)) {
        rows.push(
            row(
                "Palette settings",
                `\`effect_color\` (${EFFECT_PALETTE_LIMITS.MIN_COLORS}\u2013` +
                    `${EFFECT_PALETTE_LIMITS.MAX_COLORS} colours), \`effect_speed\` ` +
                    `(${EFFECT_SPEED_LIMITS.MIN}\u2013${EFFECT_SPEED_LIMITS.MAX}), ` +
                    `\`effect_mode\` (${EFFECT_MODES.map(code).join(" or ")})`,
            ),
        );
    }

    return [
        `### ${code(definition.name)}`,
        "",
        definition.description,
        "",
        "| Property | Value |",
        "| --- | --- |",
        ...rows,
        "",
    ].join("\n");
}

/** One effect, walked through the bulb capabilities the resolution tiers are meant for. */
const WORKED_EXAMPLE_EFFECT = "fireplace";

const WORKED_EXAMPLE_BULBS = [
    {
        label: "RGB colour bulb",
        capabilities: {
            supportsColor: true,
            supportsColorXY: true,
            supportsBrightness: true,
            supportedColorModes: ["xy", "brightness"],
        },
    },
    {
        label: "Tunable-white bulb",
        capabilities: {
            supportsColorTemp: true,
            supportsBrightness: true,
            supportedColorModes: ["color_temp", "brightness"],
        },
    },
    {
        label: "Dimmable bulb",
        capabilities: {supportsBrightness: true, supportedColorModes: ["brightness"]},
    },
    {
        label: "On/off switch",
        capabilities: {supportedColorModes: ["onoff"]},
    },
];

/** A minimal light with every optional capability off; each example bulb turns on what it has. */
function exampleCapabilities(capabilities) {
    return {
        deviceId: "worked-example",
        friendlyName: "Worked example bulb",
        isLight: true,
        supportsOnOff: true,
        supportsBrightness: false,
        supportsColorXY: false,
        supportsColorHS: false,
        supportsColor: false,
        supportsColorTemp: false,
        colorTempRange: {
            minMireds: ZIGBEE_LIMITS.DEFAULT_MIN_MIREDS,
            maxMireds: ZIGBEE_LIMITS.DEFAULT_MAX_MIREDS,
        },
        supportedColorModes: [],
        advertisedEffects: [],
        supportedNativeEffects: [],
        unsupportedNativeEffects: [],
        colorModifiableEffects: [],
        appliedOverrides: [],
        endpoints: [],
        groupIds: [],
        ...capabilities,
    };
}

/**
 * Runs the real resolver on each bulb type, so the example shows the payloads the extension
 * publishes instead of payloads written out by hand.
 */
function buildWorkedExample() {
    const definition = EFFECT_DEFINITIONS[WORKED_EXAMPLE_EFFECT];
    const request = {effect: WORKED_EXAMPLE_EFFECT, passthroughProperties: {}};

    const rows = WORKED_EXAMPLE_BULBS.map(({label, capabilities}) => {
        const outcome = resolveEffectForDevice(request, exampleCapabilities(capabilities), {
            config: DEFAULT_CONFIG,
            // The default strategy is `random`; pinning it to the first entry keeps the doc stable.
            randomFn: () => 0,
        });
        if (!outcome.ok) {
            throw new Error(`The worked example failed to resolve for ${label}: ${outcome.reason}`);
        }
        return (
            `| ${label} | ${code(outcome.plan.renderingStrategy)} | ` +
            `${code(JSON.stringify(outcome.plan.payload))} |`
        );
    });

    return [
        "## A worked example",
        "",
        `${code(WORKED_EXAMPLE_EFFECT)} requested on four bulbs, with the default configuration and ` +
            "nothing else in the request. Each command is the payload the resolver actually produces " +
            "for that bulb, with the palette pinned to its first colour so the example is reproducible:",
        "",
        "| Bulb | Tier | Published command |",
        "| --- | --- | --- |",
        ...rows,
        "",
        `The RGB bulb receives the effect's first palette colour, ${code(toHex(definition.palette[0]))}, ` +
            `at ${definition.defaultBrightnessPct}% brightness. The tunable-white bulb cannot show a ` +
            "colour, so it receives the effect's fallback white point, " +
            `${definition.fallbackColorTempKelvin} K ` +
            `(${kelvinToMireds(definition.fallbackColorTempKelvin)} mireds), clamped to the example ` +
            `bulb's ${ZIGBEE_LIMITS.DEFAULT_MIN_MIREDS}\u2013${ZIGBEE_LIMITS.DEFAULT_MAX_MIREDS} mireds ` +
            `range and therefore sent as ` +
            `${clamp(
                kelvinToMireds(definition.fallbackColorTempKelvin),
                ZIGBEE_LIMITS.DEFAULT_MIN_MIREDS,
                ZIGBEE_LIMITS.DEFAULT_MAX_MIREDS,
            )} mireds, ` +
            `at the fallback brightness of ${definition.fallbackColorTempBrightnessPct}%. The dimmer ` +
            "receives only that brightness, " +
            "and the switch only turns on. A bulb that advertises " +
            `${code(WORKED_EXAMPLE_EFFECT)} itself stops a tier earlier: it runs its own hardware ` +
            "effect and, where the effect accepts one, wears the palette colour as its tint.",
        "",
    ].join("\n");
}

function buildMarkdown(definitions) {
    return [
        "# Universal effect mapping",
        "",
        `The ${definitions.length} universal effects this extension accepts, the colours each one uses ` +
            "by default, and how a request maps onto bulbs whose capabilities differ.",
        "",
        "Every swatch is rendered from the palette the extension ships, and every tier description " +
            "comes from the effect definitions and the resolver's tier order.",
        "",
        "> Generated by [`scripts/generate-effects-doc.mjs`](../scripts/generate-effects-doc.mjs) " +
            "from the built bundle, so it always describes the shipped code. Regenerate with " +
            "`npm run docs:effects`; do not edit this file by hand.",
        "",
        "## How a request is resolved",
        "",
        "Every bulb is resolved on its own, so a mixed group can render one request differently per " +
            "bulb. The tiers are tried in this order, and the first one the bulb can render wins:",
        "",
        buildTierTable(),
        "",
        buildNotes(),
        "",
        buildWorkedExample(),
        "## Effects at a glance",
        "",
        buildGlanceTable(definitions),
        "",
        "## Effect details",
        "",
        ...definitions.map((definition) => buildEffectSection(definition)),
        "## Regenerating",
        "",
        "```bash",
        "npm run docs:effects",
        "```",
        "",
    ].join("\n");
}

async function main() {
    const definitions = UNIVERSAL_EFFECTS.map((name) => {
        const definition = EFFECT_DEFINITIONS[name];
        if (definition === undefined) {
            throw new Error(`Effect '${name}' has no palette definition.`);
        }
        return definition;
    });

    const swatchFiles = new Map();
    for (const definition of definitions) {
        swatchFiles.set(`${definition.name}.svg`, renderStrip(definition.palette));
        swatchFiles.set(
            `${definition.name}-white.svg`,
            renderStrip([kelvinToRgb(definition.fallbackColorTempKelvin)]),
        );
    }

    await mkdir(SWATCH_DIRECTORY, {recursive: true});

    // Drop swatches for effects that no longer exist so the committed directory stays generated-only.
    const existingFiles = await readdir(SWATCH_DIRECTORY).catch(() => []);
    for (const file of existingFiles) {
        if (!swatchFiles.has(file)) {
            await unlink(path.join(SWATCH_DIRECTORY, file));
        }
    }

    await Promise.all([
        ...Array.from(swatchFiles, ([file, content]) =>
            writeFile(path.join(SWATCH_DIRECTORY, file), content, "utf8"),
        ),
        writeFile(DOC_PATH, buildMarkdown(definitions), "utf8"),
    ]);

    console.log(
        `Wrote docs/effect-mapping.md and ${swatchFiles.size} swatches for ${definitions.length} effects.`,
    );
}

await main();
