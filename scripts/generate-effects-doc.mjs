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
import {mkdir, readdir, readFile, unlink, writeFile} from "node:fs/promises";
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
        "The bulb advertises an effect with the same name, so it runs its own hardware effect, " +
        "coloured by the request when the effect accepts a colour. Palette effects never take this tier.",
    native_substitution:
        "A native effect from the effect's substitution list runs instead of the requested one, " +
        "tinted with a palette colour where the bulb allows it.",
    basic_rgb:
        "The bulb receives one palette colour and the effect's default brightness. An animated " +
        "palette changes that colour over time, fading with a `transition` when the bulb has level " +
        "control and switching instantly when it does not.",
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
    "GROUP_EFFECT_MODES",
    "EFFECT_CYCLE_TIMING",
    "ZIGBEE_LIMITS",
    "DEFAULT_CONFIG",
    "resolveEffectForDevice",
    "isAnimatedEffect",
    "percentToBrightness",
    "kelvinToMireds",
];

/** Tiers no captured bulb reaches keep a plain description instead of a device name. */
const GENERIC_TIER_EXAMPLES = {
    native_substitution: "a bulb advertising `candle` but not the requested effect",
    brightness_only: "a dimmable bulb with no colour or white control",
    on_off: "a bulb that can only switch",
};

/**
 * The bulb that demonstrates each tier, taken from the committed device profiles: the first profile
 * and effect whose real resolution lands on that tier.
 */
function buildTierExamples(profiles) {
    const examples = new Map();
    for (const strategy of RENDERING_STRATEGIES) {
        let best;
        for (const profile of profiles) {
            const matching = UNIVERSAL_EFFECTS.filter((name) => {
                const outcome = resolveEffectForDevice(
                    {effect: name, passthroughProperties: {}},
                    profile.capabilities,
                    {config: DEFAULT_CONFIG, randomFn: () => 0},
                );
                return outcome.ok && outcome.plan.renderingStrategy === strategy;
            });
            if (matching.length > 0 && (best === undefined || matching.length > best.matching.length)) {
                best = {profile, matching};
            }
        }
        if (best !== undefined) {
            examples.set(strategy, `${best.profile.label} on ${code(best.matching[0])}`);
        }
    }
    return examples;
}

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

const OVERRIDE_SETTINGS_PATH = path.join(PROJECT_ROOT, "dist", "config", "override-settings.js");

/**
 * The override descriptor is documentation-only, so it is deliberately not exported from
 * `src/index.ts` and therefore absent from the installed bundle; read its compiled module instead.
 */
async function loadOverrideSettings() {
    let settings;
    try {
        settings = await import(pathToFileURL(OVERRIDE_SETTINGS_PATH).href);
    } catch (error) {
        throw new Error(
            "Unable to load dist/config/override-settings.js; run `npm run docs:effects`, which " +
                "builds it first.\n" +
                (error instanceof Error ? error.message : String(error)),
        );
    }

    if (settings.DEVICE_OVERRIDE_SETTINGS === undefined || settings.GROUP_OVERRIDE_SETTINGS === undefined) {
        throw new Error("dist/config/override-settings.js no longer exports the override descriptors.");
    }
    return settings;
}

const {
    EFFECT_DEFINITIONS,
    UNIVERSAL_EFFECTS,
    RENDERING_STRATEGIES,
    ANIMATED_EFFECT_NAMES,
    EFFECT_PALETTE_LIMITS,
    EFFECT_SPEED_LIMITS,
    EFFECT_MODES,
    GROUP_EFFECT_MODES,
    EFFECT_CYCLE_TIMING,
    ZIGBEE_LIMITS,
    DEFAULT_CONFIG,
    resolveEffectForDevice,
    isAnimatedEffect,
    percentToBrightness,
    kelvinToMireds,
} = await loadBundle();

const {DEVICE_OVERRIDE_SETTINGS, GROUP_OVERRIDE_SETTINGS} = await loadOverrideSettings();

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
    // The hairline stroke keeps a white swatch visible against the page background; it is inset by
    // half a pixel so it stays inside the swatch instead of being clipped at the strip's edge.
    const rects = colors
        .map(
            (color, index) =>
                `<rect x="${index * SWATCH_WIDTH_PX + 0.5}" y="0.5" ` +
                `width="${SWATCH_WIDTH_PX - SWATCH_GAP_PX - 1}" height="${SWATCH_HEIGHT_PX - 1}" ` +
                `rx="3" fill="${toHex(color)}" stroke="rgba(0,0,0,0.25)"/>`,
        )
        .join("");
    const width = stripWidth(colors.length);
    return (
        `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${SWATCH_HEIGHT_PX}" ` +
        `viewBox="0 0 ${width} ${SWATCH_HEIGHT_PX}" role="img">${rects}</svg>\n`
    );
}

/**
 * Inline `<img>` is the only way GitHub renders colour inside a table cell. Only the width is set:
 * a `height` attribute would stop the image scaling proportionally when a narrow screen caps it.
 */
function swatchImage(definition, colorCount, suffix, alt) {
    return (
        `<img src="effect-palettes/${definition.name}${suffix}.svg" alt="${alt}" ` +
        `width="${stripWidth(colorCount)}">`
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

function isPaletteCycleOnly(definition) {
    return isAnimatedEffect(definition.name);
}

function resolutionOrder(definition) {
    if (isPaletteCycleOnly(definition)) {
        return RENDERING_STRATEGIES.filter((strategy) => strategy !== "native" && strategy !== "native_substitution")
            .map(code)
            .join(" \u2192 ");
    }

    return RENDERING_STRATEGIES.map((strategy) =>
        strategy === "native_substitution"
            ? `${code(strategy)} (${substitutionLabel(definition, false)})`
            : code(strategy),
    ).join(" \u2192 ");
}

function nativeTint(definition) {
    if (isPaletteCycleOnly(definition)) {
        const defaultOverlay = definition.paletteCycle?.defaultOverlay;
        if (defaultOverlay !== undefined) {
            return (
                `Layered: the cycle also runs ${code(defaultOverlay)} on bulbs that advertise it as ` +
                "colour-modifiable, so its hardware motion plays over the palette colours. A request's " +
                '`effect_overlay` replaces it, and `effect_overlay: "none"` turns it off.'
            );
        }
        return "Not used: this effect is always a plain colour cycle, so a native effect is never activated and a running one is stopped first.";
    }
    if (!definition.supportsColorOverrideWithNative) {
        return `Ignored: ${code(definition.name)} is a native effect that takes no colour, so the palette is never sent with it.`;
    }
    return "Only applied when the request supplies a colour; the effect's palette is not sent at this tier.";
}

function buildTierTable(tierExamples) {
    const rows = RENDERING_STRATEGIES.map((strategy, index) => {
        const summary = STRATEGY_SUMMARIES[strategy];
        const example = tierExamples.get(strategy) ?? GENERIC_TIER_EXAMPLES[strategy];
        if (summary === undefined || example === undefined) {
            throw new Error(`No documentation for rendering strategy '${strategy}'.`);
        }
        return `| ${index + 1} | ${code(strategy)} | ${summary} | ${example} |`;
    });

    return [
        "| # | Tier | What the bulb receives | Example bulb |",
        "| --- | --- | --- | --- |",
        ...rows,
    ].join("\n");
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
            `${EFFECT_CYCLE_TIMING.MAX_TRANSITION_SECONDS} s transition. The next colour is the ` +
            "palette colour the fewest bulbs in the room are showing (ties broken at random), and " +
            "it is never the one already showing. Every step re-sends the plan's full payload, so the " +
            "brightness, passthrough properties and effect stop survive the cycle. None of them " +
            "activates its own native effect: they set plain colours and stop any effect already " +
            "running. A request can still layer a colour-modifiable native effect on top with " +
            "`effect_overlay` (and `hanukkah` does that by default with `glisten`), which then plays " +
            "its own motion over the palette colours.",
        "- **Palette overrides.** A request can replace an animated palette with " +
            `${EFFECT_PALETTE_LIMITS.MIN_COLORS}\u2013${EFFECT_PALETTE_LIMITS.MAX_COLORS} colours via ` +
            '`effect_color` (`[r, g, b]`, `{"r": 40, "g": 90, "b": 255}` or `#rrggbb`), scale the ' +
            `schedule with \`effect_speed\` (${EFFECT_SPEED_LIMITS.MIN}\u2013` +
            `${EFFECT_SPEED_LIMITS.MAX}, default ${EFFECT_SPEED_LIMITS.DEFAULT}; above ` +
            `${EFFECT_SPEED_LIMITS.MAX} the value is the dwell in minutes, up to ` +
            `${EFFECT_SPEED_LIMITS.MINUTES_MODE_MAX}) and choose ` +
            `${EFFECT_MODES.map(code).join(" or ")} order with \`effect_mode\`.`,
        "- **Colour temperature is a white fallback.** The `tunable_white` tier renders the effect as " +
            "the listed Kelvin value, clamped to the bulb's own range; the swatch shows that white point.",
    ].join("\n");
}

/** One sentence per group mode, describing what actually reaches the bulbs. */
const GROUP_MODE_SUMMARIES = {
    group_common:
        "Every member is resolved against the capabilities they share, the lowest common solution, " +
        "and the group gets one Zigbee group command. A Hue bulb beside a plain RGB bulb renders the " +
        "same plain colour instead of its own native effect. Animated palettes cycle as one schedule, " +
        "so every step is a single group command.",
    group_best:
        "Each bulb is resolved on its own and a group command is used only where the resolved " +
        "payloads already match, so a member that can render a richer effect keeps it.",
    individual_distinct:
        "Every member is commanded individually, even where one group command would have worked, and " +
        "the animated palettes keep members on distinct colours while the palette has a free one, so " +
        "two bulbs only share a colour once the group is larger than the palette. Static effects keep " +
        "the `group_best` behaviour.",
};

function buildGroupModeSection() {
    const rows = GROUP_EFFECT_MODES.map(
        (mode) =>
            `| ${code(mode)}${mode === DEFAULT_CONFIG.effect_group_mode ? " (default)" : ""} | ` +
            `${GROUP_MODE_SUMMARIES[mode]} |`,
    );

    return [
        "## Group effect mode",
        "",
        "`effect_group_mode` decides how a request addressed to a Zigbee group is executed; a request " +
            "to a single bulb always resolves for that bulb alone. The default is " +
            `${code(DEFAULT_CONFIG.effect_group_mode)}:`,
        "",
        "| Mode | What reaches the bulbs |",
        "| --- | --- |",
        ...rows,
        "",
        `${code("individual_distinct")} only has something to coordinate for the animated palettes: ` +
            `a static effect such as ${code("cosmos")} gives each bulb one colour and no schedule, so ` +
            `it keeps ${code("group_best")} instead of sending identical commands one member at a time.`,
        "",
        `${code("group_common")} needs \`group_optimization.prefer_zigbee_group_commands\`; with group ` +
            "commands switched off it falls back to per-device resolution.",
        "",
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
                    `(${EFFECT_SPEED_LIMITS.MIN}\u2013${EFFECT_SPEED_LIMITS.MINUTES_MODE_MAX}), ` +
                    `\`effect_mode\` (${EFFECT_MODES.map(code).join(" or ")}), ` +
                    "`effect_overlay` (" +
                    (definition.paletteCycle?.defaultOverlay !== undefined
                        ? `default ${code(definition.paletteCycle.defaultOverlay)}`
                        : "optional") +
                    ")",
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

const DEVICE_PROFILES_PATH = path.join(PROJECT_ROOT, "scripts", "device-profiles.json");

/** Capability snapshots of real bulbs, captured once and committed so the docs stay reproducible. */
async function readDeviceProfiles() {
    const parsed = JSON.parse(await readFile(DEVICE_PROFILES_PATH, "utf8"));
    if (!Array.isArray(parsed.profiles) || parsed.profiles.length === 0) {
        throw new Error("scripts/device-profiles.json must define a non-empty 'profiles' array.");
    }
    for (const profile of parsed.profiles) {
        for (const key of ["label", "devices", "capabilities"]) {
            if (profile[key] === undefined) {
                throw new Error(`Device profile '${profile.label ?? "?"}' is missing '${key}'.`);
            }
        }
    }
    return parsed;
}

function buildOverrideSection() {
    const header = ["| Setting | Type | Default | What it changes |", "| --- | --- | --- | --- |"];
    const rows = (settings) =>
        settings.map(
            (setting) =>
                `| ${code(setting.key)} | ${setting.type} | ` +
                `${setting.defaultValue === undefined ? "\u2014" : code(setting.defaultValue)} | ` +
                `${setting.description} |`,
        );

    return [
        "## Per-device overrides",
        "",
        "Discovery covers the common case, but a bulb that misreports itself, or a native effect you " +
            "never want it to run, is fixed per device instead of in code. Every setting below lives " +
            "under `device_overrides.<device friendly name>` in `universal_effects.json`; unset keys " +
            "keep the discovered value.",
        "",
        ...header,
        ...rows(DEVICE_OVERRIDE_SETTINGS),
        "",
        "Groups accept the palette selection keys under `group_overrides.<group friendly name>`:",
        "",
        ...header,
        ...rows(GROUP_OVERRIDE_SETTINGS),
        "",
        "```json",
        "{",
        '  "device_overrides": {',
        '    "Kitchen Table 01": {',
        '      "preferred_substitutions": {"sunset": "fireplace"},',
        '      "palette_selection": {"strategy": "first"}',
        "    }",
        "  },",
        '  "group_overrides": {',
        '    "Living Room": {"palette_selection": {"group_consistent": true}}',
        "  }",
        "}",
        "```",
        "",
    ].join("\n");
}

/** A native tier that runs the requested effect needs no parenthetical; a substitute does. */
function renderTierCell(plan, requestedEffect) {
    return plan.physicalEffect === null || plan.physicalEffect === requestedEffect
        ? code(plan.renderingStrategy)
        : `${code(plan.renderingStrategy)} (${code(plan.physicalEffect)})`;
}

function buildDeviceSection({source, profiles}) {
    const notesSpacer = profiles.some((profile) => profile.note) ? [""] : [];
    const inferredMark = (profile) => (profile.nativeEffectsInferred ? "\u2020" : "");
    const anyInferred = profiles.some((profile) => profile.nativeEffectsInferred);
    const inferredNote = anyInferred
        ? [
              "",
              "\u2020 Inferred, not read from Zigbee2MQTT. The extension rewrites every light's " +
                  "`effect_list` before Home Assistant sees it, so Home Assistant cannot separate a " +
                  "vendor effect from the extension's own; these lists come from the bulb family's " +
                  "known effect cluster, or are left empty when unknown. Publish " +
                  '`{"diagnostics": "<effect>"}` to an entity to read its real list back.',
          ]
        : [];
    const profileRows = profiles.map((profile) => {
        const capabilities = profile.capabilities;
        const range = capabilities.colorTempRange;
        const kelvin = capabilities.colorTempKelvin;
        const kelvinRange =
            kelvin !== undefined
                ? `${kelvin.min}\u2013${kelvin.max} K`
                : range === undefined
                  ? "\u2014"
                  : `${Math.floor(1_000_000 / range.maxMireds)}\u2013` +
                    `${Math.floor(1_000_000 / range.minMireds)} K`;
        return (
            `| ${profile.label} | ${profile.devices} | ${capabilities.supportsColor ? "yes" : "no"} | ` +
            `${kelvinRange} | ${capabilities.supportedNativeEffects.length}${inferredMark(profile)} | ` +
            `${capabilities.colorModifiableEffects.length}${inferredMark(profile)} |`
        );
    });

    const matrixRows = UNIVERSAL_EFFECTS.map((name) => {
        const cells = profiles.map((profile) => {
            const outcome = resolveEffectForDevice(
                {effect: name, passthroughProperties: {}},
                profile.capabilities,
                {config: DEFAULT_CONFIG, randomFn: () => 0},
            );
            if (!outcome.ok) {
                throw new Error(
                    `The device profile '${profile.label}' could not render '${name}': ${outcome.reason}`,
                );
            }
            return renderTierCell(outcome.plan, name);
        });
        return `| ${code(name)} | ${cells.join(" | ")} |`;
    });

    return [
        "## How it renders on real bulbs",
        "",
        "The tier is decided per bulb, so the same request looks different on each of these. The " +
            "profiles are capability snapshots captured from a live Zigbee2MQTT and Home Assistant " +
            "installation, and every cell is produced by running the shipped resolver against them.",
        "",
        `_${source}_`,
        "",
        "| Bulb profile | Devices | Colour | White range | " +
            `${anyInferred ? "\u2020" : ""}Native effects | ${anyInferred ? "\u2020" : ""}Tintable natives |`,
        "| --- | --- | --- | --- | --- | --- |",
        ...profileRows,
        ...inferredNote,
        "",
        ...profiles.filter((profile) => profile.note).map((profile) => `- **${profile.label}:** ${profile.note}`),
        ...notesSpacer,
        `| Effect | ${profiles.map((profile) => profile.label).join(" | ")} |`,
        `| --- |${profiles.map(() => " --- |").join("")}`,
        ...matrixRows,
        "",
        "A cell names the tier the bulb stops at. An effect in parentheses is the native effect the " +
            "bulb runs instead of the requested one, with the palette colour applied as its tint.",
        "",
    ].join("\n");
}

/** One effect, walked through the bulb capabilities the resolution tiers are meant for. */
const WORKED_EXAMPLE_EFFECT = "fireplace";

const WORKED_EXAMPLE_BULBS = [
    {
        label: "Bulb with the native effect",
        capabilities: {
            supportsColor: true,
            supportsColorXY: true,
            supportsBrightness: true,
            supportsColorTemp: true,
            supportedColorModes: ["xy", "color_temp"],
            advertisedEffects: ["fireplace"],
            supportedNativeEffects: ["fireplace"],
            colorModifiableEffects: ["fireplace"],
        },
    },
    {
        label: "Bulb with a native substitute",
        capabilities: {
            supportsColor: true,
            supportsColorXY: true,
            supportsBrightness: true,
            supportsColorTemp: true,
            supportedColorModes: ["xy", "color_temp"],
            advertisedEffects: ["candle"],
            supportedNativeEffects: ["candle"],
            colorModifiableEffects: ["candle"],
        },
    },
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

    const fallbackMireds = kelvinToMireds(definition.fallbackColorTempKelvin);
    const clampedMireds = clamp(
        fallbackMireds,
        ZIGBEE_LIMITS.DEFAULT_MIN_MIREDS,
        ZIGBEE_LIMITS.DEFAULT_MAX_MIREDS,
    );
    const whiteFallbackText =
        clampedMireds === fallbackMireds
            ? `${fallbackMireds} mireds, inside this bulb's ` +
              `${ZIGBEE_LIMITS.DEFAULT_MIN_MIREDS}\u2013${ZIGBEE_LIMITS.DEFAULT_MAX_MIREDS} range`
            : `${clampedMireds} mireds, clamped from ${fallbackMireds} by this bulb's ` +
              `${ZIGBEE_LIMITS.DEFAULT_MIN_MIREDS}\u2013${ZIGBEE_LIMITS.DEFAULT_MAX_MIREDS} range`;

    return [
        "## A worked example",
        "",
        `${code(WORKED_EXAMPLE_EFFECT)} requested on six bulbs, one per tier, with the default ` +
            "configuration and nothing else in the request. Each command is the payload the resolver " +
            "actually produces for that bulb, with the palette pinned to its first colour so the " +
            "example is reproducible:",
        "",
        "| Bulb | Tier | Published command |",
        "| --- | --- | --- |",
        ...rows,
        "",
        "The first two rows are what your Hue bulbs do: they advertise most effects themselves, and " +
            "for one they lack they run a native substitute with the palette colour as its tint. The " +
            "RGB row is what the IKEA TRADFRI GU10 CWS 380 lm and the nightlights get, because neither " +
            `has effect support we could confirm; it receives the effect's first palette colour, ` +
            `${code(toHex(definition.palette[0]))}, at ${definition.defaultBrightnessPct}% brightness. ` +
            "A bulb with no colour channel receives the effect's fallback white point instead, " +
            `${definition.fallbackColorTempKelvin} K (${whiteFallbackText}), at the fallback ` +
            `brightness of ${definition.fallbackColorTempBrightnessPct}%; the dimmer below it receives ` +
            "only that brightness, and the switch only turns on.",
        "",
    ].join("\n");
}

/** A numbered walkthrough of one animated effect's commands, with values taken from the source. */
function buildCycleWalkthrough() {
    const name = ANIMATED_EFFECT_NAMES[0];
    const definition = EFFECT_DEFINITIONS[name];
    const first = definition.palette[0];
    const second = definition.palette[1] ?? definition.palette[0];
    const brightness = percentToBrightness(definition.defaultBrightnessPct);
    const asColor = (rgb) => ({r: rgb[0], g: rgb[1], b: rgb[2]});
    const firstCommand = code(JSON.stringify({state: "ON", color: asColor(first), brightness}));
    const nextCommand = code(
        JSON.stringify({state: "ON", color: asColor(second), transition: 22, brightness}),
    );

    return [
        "## What an animated effect sends",
        "",
        `${code(name)} is animated, so it is the one case where a request keeps sending commands ` +
            "after the first one. With the default configuration:",
        "",
        `1. **The first command** is an ordinary plan: the colour ` +
            "`palette_selection.strategy` chose (the first entry, " +
            `${code(toHex(first))}, in this example), at the effect's default brightness. ` +
            firstCommand,
        `2. **A dwell timer is armed** for a random ` +
            `${EFFECT_CYCLE_TIMING.MIN_DWELL_MS / 60000}\u2013` +
            `${EFFECT_CYCLE_TIMING.MAX_DWELL_MS / 60000} minutes. Nothing is sent while it waits, ` +
            "and the timer is `unref`'d so a pending step never holds Zigbee2MQTT open.",
        "3. **When it fires, the next colour is chosen** from the palette: `random` (the default) " +
            "shows the colour the fewest bulbs in the room are currently showing (a lone bulb's " +
            "room is just itself), breaking ties at random, so the group spreads across the palette " +
            "and a two-colour palette alternates, while `sequence` walks the palette in order and " +
            "wraps around. Neither repeats the colour already showing, and a group larger than its " +
            "palette must reuse colours.",
        `4. **That step is one command**: the new colour, the same brightness, and a fade ` +
            `(here ${code(toHex(second))} fading in at 22 s, one value out of the random ` +
            `${EFFECT_CYCLE_TIMING.MIN_TRANSITION_SECONDS}\u2013` +
            `${EFFECT_CYCLE_TIMING.MAX_TRANSITION_SECONDS} s range). ${nextCommand} A bulb with no ` +
            "level control has nothing to fade, so it receives the colour with no `transition` " +
            "property at all.",
        "5. **The next dwell is armed**, so the bulb keeps fading between palette colours. On a " +
            "bulb running a native effect, every step also re-sends `effect`, so the hardware effect " +
            "keeps running and only its tint changes. `effect_speed` scales the dwell and the fade " +
            `alike (${EFFECT_SPEED_LIMITS.MIN} is a quarter speed, ${EFFECT_SPEED_LIMITS.MAX} four ` +
            "times faster); above that the value is the dwell in minutes instead, with the fade " +
            `held at its fastest, up to ${EFFECT_SPEED_LIMITS.MINUTES_MODE_MAX}. A new request, ` +
            "manual control, off or offline report, removal or stop cancels the cycle.",
        "",
    ].join("\n");
}

function buildMarkdown(definitions, deviceProfiles) {
    const tierExamples = buildTierExamples(deviceProfiles.profiles);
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
        buildTierTable(tierExamples),
        "",
        buildNotes(),
        "",
        buildGroupModeSection(),
        buildOverrideSection(),
        buildWorkedExample(),
        buildCycleWalkthrough(),
        buildDeviceSection(deviceProfiles),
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

    const deviceProfiles = await readDeviceProfiles();

    await Promise.all([
        ...Array.from(swatchFiles, ([file, content]) =>
            writeFile(path.join(SWATCH_DIRECTORY, file), content, "utf8"),
        ),
        writeFile(DOC_PATH, buildMarkdown(definitions, deviceProfiles), "utf8"),
    ]);

    console.log(
        `Wrote docs/effect-mapping.md and ${swatchFiles.size} swatches for ${definitions.length} effects.`,
    );
}

await main();
