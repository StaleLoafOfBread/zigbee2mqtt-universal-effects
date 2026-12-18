import {describe, expect, it} from "vitest";
import {discoverDeviceCapabilities} from "../src/core/capabilities/discovery.js";
import {EFFECT_CATALOG} from "../src/core/effects/catalog.js";
import {
    EFFECT_DEFINITIONS,
    getEffectDefinition,
    isAnimatedEffect,
    resolveEffectCyclePalette,
} from "../src/core/effects/definitions.js";
import {EFFECT_PALETTES} from "../src/core/effects/palettes.js";
import {PREFERRED_SUBSTITUTIONS} from "../src/core/effects/substitutions.js";
import {
    ANIMATED_EFFECT_NAMES,
    EFFECT_PALETTE_MODES,
    GROUP_EFFECT_MODES,
    NON_COLOR_MODIFIABLE_NATIVE_EFFECTS,
    UNIVERSAL_EFFECTS,
} from "../src/constants/index.js";
import {DEFAULT_CONFIG} from "../src/config/defaults.js";
import {validateConfig} from "../src/config/validation.js";
import {
    findMatchingPaletteColor,
    parseEffectRequest,
    rgbTupleToNormalizedColor,
} from "../src/core/resolution/color.js";
import {resolveEffectForDevice} from "../src/core/resolution/resolver.js";
import {
    createIkeaRgbBulb,
    createLegacyHueBulb,
    createNewHueBulb,
    createTunableWhiteBulb,
} from "./fixtures.js";

describe("Effect palettes", () => {
    it("keeps every coloured entry fully saturated at the effect's own lightness", () => {
        // HSL saturation, the picker's colour ring. HSV would call a light pastel unsaturated and
        // make it neon when "fixed", so saturation is measured against lightness.
        const saturation = ([r, g, b]: readonly [number, number, number]): number => {
            const max = Math.max(r, g, b) / 255;
            const min = Math.min(r, g, b) / 255;
            const lightness = (max + min) / 2;
            if (max === min) {
                return 0;
            }
            return (max - min) / (1 - Math.abs(2 * lightness - 1));
        };

        for (const [name, entry] of Object.entries(EFFECT_PALETTES)) {
            for (const color of entry.colors) {
                const [r, g, b] = color;
                if (Math.max(r, g, b) === Math.min(r, g, b)) {
                    // A white has no hue to saturate: only blink's alert stays white. The patriotic
                    // stripe is the legacy off-white #ebf0ff, which is still saturated in HSL.
                    expect(["blink"]).toContain(name);
                    continue;
                }
                expect(saturation(color)).toBeCloseTo(1, 4);

                if (["breathe", "sparkle", "glisten", "opal"].includes(name)) {
                    // These are light pastels on purpose: every channel stays high so no soft effect
                    // turns into a saturated neon colour.
                    expect(Math.min(r, g, b)).toBeGreaterThan(120);
                }
            }

            const distinct = new Set(entry.colors.map((color) => color.join(",")));
            expect(distinct.size).toBe(entry.colors.length);
        }
    });

    it("derives universal effects, animated effects, palettes, and substitutions consistently from EFFECT_CATALOG", () => {
        const catalogKeys = Object.keys(EFFECT_CATALOG);
        expect(UNIVERSAL_EFFECTS).toEqual(catalogKeys);
        expect(Object.keys(EFFECT_DEFINITIONS)).toEqual(catalogKeys);
        expect(Object.keys(EFFECT_PALETTES)).toEqual(catalogKeys);

        for (const [name, entry] of Object.entries(EFFECT_CATALOG)) {
            const def = getEffectDefinition(name);
            expect(def).toBeDefined();
            expect(def?.palette).toEqual(entry.palette);
            expect(def?.description).toBe(entry.description);
            expect(def?.defaultBrightnessPct).toBe(entry.defaultBrightnessPct);

            if ("preferredSubstitutions" in entry) {
                for (const sub of entry.preferredSubstitutions) {
                    expect(Object.prototype.hasOwnProperty.call(EFFECT_CATALOG, sub.substitute)).toBe(true);
                }
                expect(PREFERRED_SUBSTITUTIONS[name as keyof typeof PREFERRED_SUBSTITUTIONS]).toEqual(
                    entry.preferredSubstitutions,
                );
            }

            if ("paletteCycle" in entry && entry.paletteCycle.trigger === "always") {
                expect(ANIMATED_EFFECT_NAMES).toContain(name);
            } else {
                expect(ANIMATED_EFFECT_NAMES).not.toContain(name);
            }

            if ("supportsColorOverrideWithNative" in entry && entry.supportsColorOverrideWithNative === false) {
                expect(NON_COLOR_MODIFIABLE_NATIVE_EFFECTS).toContain(name);
            } else {
                expect(NON_COLOR_MODIFIABLE_NATIVE_EFFECTS).not.toContain(name);
            }
        }
    });
});

describe("Holiday palette effects", () => {
    const HOLIDAY_EFFECTS = [
        "christmas",
        "hanukkah",
        "halloween",
        "patriotic",
        "easter",
        "juneteenth",
        "marine_corps",
        "new_years",
        "st_patricks",
        "thanksgiving",
        "valentines",
    ] as const;

    it("exposes every holiday theme as its own animated palette effect", () => {
        for (const name of HOLIDAY_EFFECTS) {
            const definition = getEffectDefinition(name);
            expect(definition?.name).toBe(name);
            expect(isAnimatedEffect(name)).toBe(true);
            // A schedule needs something to cycle through.
            expect(definition!.palette.length).toBeGreaterThanOrEqual(2);
            expect(definition!.description.length).toBeGreaterThan(0);
        }
    });

    it("resolves a holiday effect as a plain colour cycle rather than a native one", () => {
        const bulb = createNewHueBulb("0xholiday", "Holiday Hue");
        const caps = discoverDeviceCapabilities(bulb, DEFAULT_CONFIG);
        const res = resolveEffectForDevice(parseEffectRequest({effect: "easter"})!, caps, {
            config: DEFAULT_CONFIG,
        });

        expect(res.ok).toBe(true);
        if (!res.ok) return;
        expect(res.plan.renderingStrategy).toBe("basic_rgb");
    });
});

describe("Animated palette accent mode", () => {
    it("parses effect_palette_mode, rejects unknown values, and strips it from passthrough", () => {
        for (const mode of EFFECT_PALETTE_MODES) {
            const request = parseEffectRequest({
                effect: "christmas",
                effect_palette_mode: mode,
                flash: "short",
            })!;
            expect(request.effectPaletteMode).toBe(mode);
            expect(request.effectSettingsError).toBeUndefined();
            expect(request.passthroughProperties).toEqual({flash: "short"});
        }

        const invalid = parseEffectRequest({effect: "christmas", effect_palette_mode: "fancy"})!;
        expect(invalid.effectPaletteMode).toBeUndefined();
        expect(invalid.effectSettingsError).toContain("effect_palette_mode");
    });

    it("leaves every animated palette unchanged in pure mode and by default", () => {
        for (const name of ANIMATED_EFFECT_NAMES) {
            const definition = getEffectDefinition(name)!;
            expect(resolveEffectCyclePalette(definition)).toEqual(definition.palette);
            expect(resolveEffectCyclePalette(definition, {effectPaletteMode: "pure"})).toEqual(
                definition.palette,
            );
        }
    });

    it("adds gold slots to Christmas and repeats patriotic's existing white slots", () => {
        const [red, green] = EFFECT_DEFINITIONS.christmas.palette;
        expect(
            resolveEffectCyclePalette(EFFECT_DEFINITIONS.christmas, {effectPaletteMode: "accent"}),
        ).toEqual([red, green, [255, 200, 20], [255, 200, 20]]);

        const [patrioticRed, patrioticWhite, patrioticBlue] = EFFECT_DEFINITIONS.patriotic.palette;
        expect(
            resolveEffectCyclePalette(EFFECT_DEFINITIONS.patriotic, {effectPaletteMode: "accent"}),
        ).toEqual([patrioticRed, patrioticBlue, patrioticWhite, patrioticWhite]);
        expect(resolveEffectCyclePalette(EFFECT_DEFINITIONS.patriotic)).toEqual([
            patrioticRed,
            patrioticWhite,
            patrioticBlue,
        ]);
    });

    it("gives existing accents equal slots to all other colours combined", () => {
        expect(
            resolveEffectCyclePalette(EFFECT_DEFINITIONS.marine_corps, {effectPaletteMode: "accent"}),
        ).toEqual(EFFECT_DEFINITIONS.marine_corps.palette);

        const [greenA, greenB, gold] = EFFECT_DEFINITIONS.st_patricks.palette;
        expect(
            resolveEffectCyclePalette(EFFECT_DEFINITIONS.st_patricks, {effectPaletteMode: "accent"}),
        ).toEqual([greenA, greenB, gold, gold]);

        const newYears = resolveEffectCyclePalette(EFFECT_DEFINITIONS.new_years, {
            effectPaletteMode: "accent",
        });
        expect(newYears).toHaveLength(8);
        expect(
            newYears.filter(([red, green, blue]) => red === 255 && green === 200 && blue === 40),
        ).toHaveLength(4);

        const hanukkah = resolveEffectCyclePalette(EFFECT_DEFINITIONS.hanukkah, {
            effectPaletteMode: "accent",
        });
        expect(hanukkah).toHaveLength(6);
        expect(hanukkah.slice(3)).toEqual([
            [255, 255, 255],
            [255, 255, 255],
            [255, 255, 255],
        ]);
    });

    it("applies accent mode to a supplied effect_color palette and selects from it", () => {
        expect(
            resolveEffectCyclePalette(EFFECT_DEFINITIONS.prism, {
                effectColor: [
                    [255, 0, 0],
                    [0, 255, 0],
                ],
                effectPaletteMode: "accent",
            }),
        ).toEqual([
            [255, 0, 0],
            [0, 255, 0],
            [255, 255, 255],
            [255, 255, 255],
        ]);
        expect(
            resolveEffectCyclePalette(EFFECT_DEFINITIONS.prism, {
                effectColor: [
                    [255, 0, 0],
                    [0, 255, 0],
                ],
                effectPaletteMode: "pure",
            }),
        ).toEqual([
            [255, 0, 0],
            [0, 255, 0],
        ]);

        const bulb = createIkeaRgbBulb("0x01", "IKEA", []);
        const config = validateConfig({palette_selection: {strategy: "random"}});
        const caps = discoverDeviceCapabilities(bulb, config);
        const pure = resolveEffectForDevice(
            parseEffectRequest({effect: "patriotic", effect_palette_mode: "pure"})!,
            caps,
            {config, randomFn: () => 0.99},
        );
        expect(pure.ok && pure.plan.payload.color).toEqual({r: 10, g: 45, b: 255});

        const accent = resolveEffectForDevice(
            parseEffectRequest({effect: "patriotic", effect_palette_mode: "accent"})!,
            caps,
            {config, randomFn: () => 0.99},
        );
        expect(accent.ok && accent.plan.payload.color).toEqual({r: 235, g: 240, b: 255});
    });
});

describe("Request-level group mode", () => {
    it("keeps a supplied mode on the request and out of the bulb payload", () => {
        const request = parseEffectRequest({effect: "christmas", effect_group_mode: "group_common"});
        expect(request?.groupMode).toBe("group_common");
        expect(request?.effectSettingsError).toBeUndefined();
        expect(request?.passthroughProperties).not.toHaveProperty("effect_group_mode");
    });

    it("accepts every documented mode", () => {
        for (const mode of GROUP_EFFECT_MODES) {
            expect(parseEffectRequest({effect: "christmas", effect_group_mode: mode})?.groupMode).toBe(mode);
        }
    });

    it("reports an unknown mode instead of silently using the configured one", () => {
        const request = parseEffectRequest({effect: "christmas", effect_group_mode: "lockstep"});
        expect(request?.groupMode).toBeUndefined();
        expect(request?.effectSettingsError).toContain("effect_group_mode");
    });
});

describe("User-Supplied Parameter Precedence & Color Handling", () => {
    it("honors explicit RGB color over default palette and disables random selection", () => {
        const ikea = createIkeaRgbBulb("0x01", "IKEA", []);
        const caps = discoverDeviceCapabilities(ikea, DEFAULT_CONFIG);
        const req = parseEffectRequest({effect: "cosmos", rgb_color: [255, 0, 0]})!;

        let randomCalled = false;
        const res = resolveEffectForDevice(req, caps, {
            config: DEFAULT_CONFIG,
            randomFn: () => {
                randomCalled = true;
                return 0.9;
            },
        });

        expect(randomCalled).toBe(false);
        expect(res.ok).toBe(true);
        if (!res.ok) return;
        expect(res.plan.userColorTookPrecedence).toBe(true);
        expect(res.plan.payload.color).toEqual({r: 255, g: 0, b: 0});
    });

    it("supports XY, HS, hex, and color_temp representations", () => {
        const ikea = createIkeaRgbBulb("0x01", "IKEA", []);
        const caps = discoverDeviceCapabilities(ikea, DEFAULT_CONFIG);

        const xyRes = resolveEffectForDevice(parseEffectRequest({effect: "cosmos", xy_color: [0.7, 0.3]})!, caps, {
            config: DEFAULT_CONFIG,
        });
        expect(xyRes.ok && xyRes.plan.payload.color).toEqual({x: 0.7, y: 0.3});

        const hsRes = resolveEffectForDevice(parseEffectRequest({effect: "cosmos", hs_color: [120, 80]})!, caps, {
            config: DEFAULT_CONFIG,
        });
        expect(hsRes.ok && hsRes.plan.payload.color).toEqual({hue: 120, saturation: 80});

        const hexRes = resolveEffectForDevice(parseEffectRequest({effect: "cosmos", color: "#00ff88"})!, caps, {
            config: DEFAULT_CONFIG,
        });
        expect(hexRes.ok && hexRes.plan.payload.color).toEqual({hex: "#00ff88"});

        const ctRes = resolveEffectForDevice(parseEffectRequest({effect: "cosmos", color_temp: 333})!, caps, {
            config: DEFAULT_CONFIG,
        });
        expect(ctRes.ok && ctRes.plan.payload.color_temp).toBe(333);
    });

    it("honors explicit user color when using a color-modifiable native substitute", () => {
        const legacyHue = createLegacyHueBulb();
        const caps = discoverDeviceCapabilities(legacyHue, DEFAULT_CONFIG);
        const req = parseEffectRequest({effect: "cosmos", rgb_color: [255, 0, 0]})!;
        const res = resolveEffectForDevice(req, caps, {config: DEFAULT_CONFIG});

        expect(res.ok).toBe(true);
        if (!res.ok) return;
        expect(res.plan.renderingStrategy).toBe("native_substitution");
        expect(res.plan.physicalEffect).toBe("candle");
        expect(res.plan.userColorTookPrecedence).toBe(true);
        expect(res.plan.payload.color).toEqual({r: 255, g: 0, b: 0});
    });

    it("prefers basic RGB over a native substitute that cannot accept explicit user color", () => {
        const legacyHue = createLegacyHueBulb();
        const config = validateConfig({
            device_overrides: {
                [legacyHue.name]: {
                    color_modifiable_effects: [],
                },
            },
        });
        const caps = discoverDeviceCapabilities(legacyHue, config);
        const req = parseEffectRequest({effect: "cosmos", rgb_color: [255, 0, 0]})!;
        const res = resolveEffectForDevice(req, caps, {config});

        expect(res.ok).toBe(true);
        if (!res.ok) return;
        expect(res.plan.renderingStrategy).toBe("basic_rgb");
        expect(res.plan.physicalEffect).toBeNull();
        expect(res.plan.payload.color).toEqual({r: 255, g: 0, b: 0});
    });

    it("does not silently claim an unsupported RGB color was applied on a tunable-white device", () => {
        const ctBulb = createTunableWhiteBulb();
        const caps = discoverDeviceCapabilities(ctBulb, DEFAULT_CONFIG);
        const req = parseEffectRequest({effect: "cosmos", rgb_color: [255, 0, 0], brightness_pct: 80})!;
        const res = resolveEffectForDevice(req, caps, {config: DEFAULT_CONFIG});

        expect(res.ok).toBe(true);
        if (!res.ok) return;
        expect(res.plan.renderingStrategy).toBe("tunable_white");
        expect(res.plan.unsupportedUserColor).toBe(true);
        expect(res.plan.selectedColor).toBeUndefined();
        expect(res.plan.payload.color).toBeUndefined();
        expect(res.plan.payload.brightness).toBe(203); // 80% of 254
    });

    it("preserves explicit brightness, transition, and returns to palette defaults on subsequent requests", () => {
        const ikea = createIkeaRgbBulb("0x01", "IKEA", []);
        const config = validateConfig({palette_selection: {strategy: "first"}});
        const caps = discoverDeviceCapabilities(ikea, config);

        const req1 = parseEffectRequest({
            effect: "cosmos",
            rgb_color: [255, 0, 0],
            brightness_pct: 75,
            transition: 2,
        })!;
        const res1 = resolveEffectForDevice(req1, caps, {config});
        expect(res1.ok).toBe(true);
        if (!res1.ok) return;
        expect(res1.plan.payload).toEqual({
            state: "ON",
            color: {r: 255, g: 0, b: 0},
            brightness: 191,
            transition: 2,
        });

        // Subsequent request without color must NOT persist red.
        const req2 = parseEffectRequest({effect: "cosmos"})!;
        const res2 = resolveEffectForDevice(req2, caps, {config});
        expect(res2.ok).toBe(true);
        if (!res2.ok) return;
        expect(res2.plan.payload.color).toEqual({r: 46, g: 0, b: 165});
        expect(res2.plan.payload.brightness).toBe(178);
    });

    it("preserves explicit user color alongside a supported native effect", () => {
        const newHue = createNewHueBulb();
        const caps = discoverDeviceCapabilities(newHue, DEFAULT_CONFIG);
        const req = parseEffectRequest({effect: "cosmos", color: {r: 255, g: 0, b: 0}, transition: 1.5})!;
        const res = resolveEffectForDevice(req, caps, {config: DEFAULT_CONFIG});

        expect(res.ok).toBe(true);
        if (!res.ok) return;
        expect(res.plan.renderingStrategy).toBe("native");
        expect(res.plan.payload).toEqual({
            state: "ON",
            effect: "cosmos",
            color: {r: 255, g: 0, b: 0},
            transition: 1.5,
        });
    });

    it("parses valid effect_sync_id, rejects empty/non-string values, and strips it from passthrough", () => {
        const valid = parseEffectRequest({effect: "christmas", effect_sync_id: "  tall_lamp  ", flash: "short"})!;
        expect(valid.effectSyncId).toBe("tall_lamp");
        expect(valid.effectSettingsError).toBeUndefined();
        expect(valid.passthroughProperties).toEqual({flash: "short"});

        const empty = parseEffectRequest({effect: "christmas", effect_sync_id: "   "})!;
        expect(empty.effectSettingsError).toBe("'effect_sync_id' must be a non-empty string.");

        const nonString = parseEffectRequest({effect: "christmas", effect_sync_id: 123})!;
        expect(nonString.effectSettingsError).toBe("'effect_sync_id' must be a non-empty string.");
    });

    it("parses valid effect_overlay, rejects empty/non-string values, and strips it from passthrough", () => {
        const valid = parseEffectRequest({effect: "prism", effect_overlay: "  sunbeam  ", flash: "short"})!;
        expect(valid.effectOverlay).toBe("sunbeam");
        expect(valid.effectSettingsError).toBeUndefined();
        expect(valid.passthroughProperties).toEqual({flash: "short"});

        const empty = parseEffectRequest({effect: "prism", effect_overlay: "   "})!;
        expect(empty.effectSettingsError).toBe("'effect_overlay' must be a non-empty string.");

        const nonString = parseEffectRequest({effect: "prism", effect_overlay: 42})!;
        expect(nonString.effectSettingsError).toBe("'effect_overlay' must be a non-empty string.");
    });

    it("parses and clamps effect_overlay_speed, rejects non-numbers, and strips it from passthrough", () => {
        const valid = parseEffectRequest({effect: "prism", effect_overlay_speed: 0.2, flash: "short"})!;
        expect(valid.effectOverlaySpeed).toBe(0.2);
        expect(valid.effectSettingsError).toBeUndefined();
        expect(valid.passthroughProperties).toEqual({flash: "short"});

        expect(parseEffectRequest({effect: "prism", effect_overlay_speed: -0.5})!.effectOverlaySpeed).toBe(0);
        expect(parseEffectRequest({effect: "prism", effect_overlay_speed: 2.5})!.effectOverlaySpeed).toBe(1);

        const nonNumber = parseEffectRequest({effect: "prism", effect_overlay_speed: "slow"})!;
        expect(nonNumber.effectSettingsError).toBe("'effect_overlay_speed' must be a number between 0 and 1.");
    });

    it("matches a bulb's current colour against an animated palette across RGB, HS, XY, and prior cycle", () => {
        const red = rgbTupleToNormalizedColor([255, 0, 0]);
        const green = rgbTupleToNormalizedColor([0, 255, 0]);
        const blue = rgbTupleToNormalizedColor([0, 0, 255]);
        const palette = [red, green, blue];

        // Exact RGB match.
        expect(findMatchingPaletteColor(palette, {state: "ON", color: {r: 0, g: 254, b: 2}})).toEqual(green);

        // Hue-style {x, y, hue, saturation} match.
        expect(
            findMatchingPaletteColor(palette, {
                state: "ON",
                color_mode: "xy",
                color: {x: 0.7006, y: 0.2993, hue: 0, saturation: 100},
            }),
        ).toEqual(red);

        // XY-only match (gamut-converted red).
        expect(
            findMatchingPaletteColor(palette, {
                state: "ON",
                color_mode: "xy",
                color: {x: 0.7006, y: 0.2993},
            }),
        ).toEqual(red);

        // Prior active cycle colour takes precedence when still in the palette.
        expect(
            findMatchingPaletteColor(
                palette,
                {state: "ON", color_mode: "xy", color: {x: 0.5, y: 0.5}},
                blue,
            ),
        ).toEqual(blue);

        // Off, color_temp mode, or off-palette color returns undefined.
        expect(findMatchingPaletteColor(palette, {state: "OFF", color: {r: 255, g: 0, b: 0}})).toBeUndefined();
        expect(
            findMatchingPaletteColor(palette, {state: "ON", color_mode: "color_temp", color: {r: 255, g: 0, b: 0}}),
        ).toBeUndefined();
        expect(
            findMatchingPaletteColor(palette, {
                state: "ON",
                color_mode: "xy",
                color: {x: 0.3127, y: 0.329, hue: 35, saturation: 10},
            }),
        ).toBeUndefined();
    });
});
