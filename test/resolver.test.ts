import {describe, expect, it} from "vitest";
import {discoverDeviceCapabilities} from "../src/core/capabilities/discovery.js";
import {DEFAULT_CONFIG} from "../src/config/defaults.js";
import {validateConfig} from "../src/config/validation.js";
import {buildEffectDefinition, EFFECT_DEFINITIONS} from "../src/core/effects/definitions.js";
import {parseEffectRequest} from "../src/core/resolution/color.js";
import {resolveEffectForDevice, resolveStopEffectCommand} from "../src/core/resolution/resolver.js";
import type {EffectDefinition, UniversalEffectName} from "../src/types/effects.js";
import {
    createBrightnessOnlyBulb,
    createIkeaRgbBulb,
    createLegacyHueBulb,
    createNewHueBulb,
    createNonLightDevice,
    createOnOffLight,
    createTunableWhiteBulb,
} from "./fixtures.js";

describe("Effect Resolution Priority", () => {
    const firstStrategyConfig = validateConfig({
        palette_selection: {strategy: "first", group_consistent: true},
    });

    it("Tier 1: uses native requested effect when genuinely supported", () => {
        const newHue = createNewHueBulb();
        const caps = discoverDeviceCapabilities(newHue, firstStrategyConfig);
        const req = parseEffectRequest({effect: "cosmos"})!;
        const res = resolveEffectForDevice(req, caps, {config: firstStrategyConfig});

        expect(res.ok).toBe(true);
        if (!res.ok) return;
        expect(res.plan.renderingStrategy).toBe("native");
        expect(res.plan.physicalEffect).toBe("cosmos");
        expect(res.plan.payload).toEqual({state: "ON", effect: "cosmos"});
    });

    it("Tier 1: reports an explicit colour the native effect cannot take", () => {
        const ikea = createIkeaRgbBulb("0x01", "IKEA RGB", ["colorloop"]);
        const caps = discoverDeviceCapabilities(ikea, firstStrategyConfig);
        const req = parseEffectRequest({effect: "colorloop", rgb_color: [255, 0, 0]})!;
        const res = resolveEffectForDevice(req, caps, {config: firstStrategyConfig});

        expect(res.ok).toBe(true);
        if (!res.ok) return;
        expect(res.plan.renderingStrategy).toBe("native");
        expect(res.plan.physicalEffect).toBe("colorloop");
        // The bulb can show colour, but colorloop ignores it. The report has to say the request's
        // colour was dropped instead of letting the effect's own colours pass as the user's.
        expect(res.plan.unsupportedUserColor).toBe(true);
        expect(res.plan.userColorTookPrecedence).toBe(false);
        expect(res.plan.payload.color).toBeUndefined();
    });

    it("Tier 2: resolves all 6 legacy Hue native substitutions with palette tinting", () => {
        const legacyHue = createLegacyHueBulb();
        const caps = discoverDeviceCapabilities(legacyHue, firstStrategyConfig);

        const expectedPairs: ReadonlyArray<readonly [string, string]> = [
            ["cosmos", "candle"],
            ["underwater", "glisten"],
            ["sunbeam", "candle"],
            ["enchant", "opal"],
            ["sunset", "fireplace"],
            ["sunrise", "candle"],
        ];

        for (const [requested, expectedPhysical] of expectedPairs) {
            const req = parseEffectRequest({effect: requested})!;
            const res = resolveEffectForDevice(req, caps, {config: firstStrategyConfig});

            expect(res.ok).toBe(true);
            if (!res.ok) continue;
            expect(res.plan.renderingStrategy).toBe("native_substitution");
            expect(res.plan.physicalEffect).toBe(expectedPhysical);
            expect(res.plan.payload.effect).toBe(expectedPhysical);
            expect(res.plan.payload.color).toBeDefined();
        }
    });

    it("renders prism as a plain colour cycle on Hue, never a native effect", () => {
        const hue = createNewHueBulb();
        const caps = discoverDeviceCapabilities(hue, firstStrategyConfig);
        const res = resolveEffectForDevice(parseEffectRequest({effect: "prism"})!, caps, {
            config: firstStrategyConfig,
        });

        expect(res.ok).toBe(true);
        if (!res.ok) return;
        // A native effect supplies its own colours and timing, so prism never uses one: the bulb
        // is set to a plain palette colour and any effect already running is stopped.
        expect(res.plan.renderingStrategy).toBe("basic_rgb");
        expect(res.plan.physicalEffect).toBeNull();
        expect(res.plan.payload).toEqual({
            state: "ON",
            effect: "stop_hue_effect",
            color: {r: 255, g: 0, b: 0},
            brightness: 254,
        });
    });

    it("renders every animated palette as a plain colour cycle, never a native effect", () => {
        for (const createBulb of [createNewHueBulb, createLegacyHueBulb]) {
            const caps = discoverDeviceCapabilities(createBulb(), firstStrategyConfig);

            for (const effect of ["christmas", "halloween", "patriotic", "prism"] as const) {
                const res = resolveEffectForDevice(parseEffectRequest({effect})!, caps, {
                    config: firstStrategyConfig,
                });

                expect(res.ok).toBe(true);
                if (!res.ok) continue;
                // A native effect (or substitute) would replace the palette with its own colours.
                expect(res.plan.renderingStrategy).toBe("basic_rgb");
                expect(res.plan.physicalEffect).toBeNull();
                expect(res.plan.payload.effect).toBe("stop_hue_effect");
                expect(res.plan.payload.color).toBeDefined();
            }
        }
    });

    it("uses the colours supplied in effect_color for an animated palette", () => {
        const hue = createNewHueBulb();
        const caps = discoverDeviceCapabilities(hue, firstStrategyConfig);
        const res = resolveEffectForDevice(
            parseEffectRequest({effect: "prism", effect_color: ["#00ff00", "#0000ff"]})!,
            caps,
            {config: firstStrategyConfig},
        );

        expect(res.ok).toBe(true);
        if (!res.ok) return;
        expect(res.plan.renderingStrategy).toBe("basic_rgb");
        expect(res.plan.payload.color).toEqual({r: 0, g: 255, b: 0});
    });

    it("Tier 3: falls back to basic RGB and default brightness when no native effect applies", () => {
        const ikea = createIkeaRgbBulb("0x01", "IKEA", []);
        const caps = discoverDeviceCapabilities(ikea, firstStrategyConfig);
        const req = parseEffectRequest({effect: "cosmos"})!;
        const res = resolveEffectForDevice(req, caps, {config: firstStrategyConfig});

        expect(res.ok).toBe(true);
        if (!res.ok) return;
        expect(res.plan.renderingStrategy).toBe("basic_rgb");
        expect(res.plan.physicalEffect).toBeNull();
        expect(res.plan.payload.effect).toBeUndefined();
        expect(res.plan.payload.color).toEqual({r: 46, g: 0, b: 165});
        expect(res.plan.payload.brightness).toBe(178); // 70% of 254
    });

    it("Tier 4: falls back to clamped color temperature and brightness on tunable-white devices", () => {
        // cosmos fallback is 4500K (~222 mireds), clamped to bulb min 250 mireds
        const ctBulb = createTunableWhiteBulb("0x02", "CT Bulb", 250, 454);
        const caps = discoverDeviceCapabilities(ctBulb, firstStrategyConfig);
        const req = parseEffectRequest({effect: "cosmos"})!;
        const res = resolveEffectForDevice(req, caps, {config: firstStrategyConfig});

        expect(res.ok).toBe(true);
        if (!res.ok) return;
        expect(res.plan.renderingStrategy).toBe("tunable_white");
        expect(res.plan.payload.color_temp).toBe(250);
        expect(res.plan.payload.brightness).toBe(114); // 45% of 254
    });

    it("Tier 5: falls back to brightness-only approximation", () => {
        const dimmable = createBrightnessOnlyBulb();
        const caps = discoverDeviceCapabilities(dimmable, firstStrategyConfig);
        const req = parseEffectRequest({effect: "sunbeam"})!;
        const res = resolveEffectForDevice(req, caps, {config: firstStrategyConfig});

        expect(res.ok).toBe(true);
        if (!res.ok) return;
        expect(res.plan.renderingStrategy).toBe("brightness_only");
        expect(res.plan.payload).toEqual({state: "ON", brightness: 229}); // 90% of 254
    });

    it("Tier 6: falls back to single on/off command without repeated toggling", () => {
        const onOff = createOnOffLight();
        const caps = discoverDeviceCapabilities(onOff, firstStrategyConfig);
        const req = parseEffectRequest({effect: "fireplace"})!;
        const res = resolveEffectForDevice(req, caps, {config: firstStrategyConfig});

        expect(res.ok).toBe(true);
        if (!res.ok) return;
        expect(res.plan.renderingStrategy).toBe("on_off");
        expect(res.plan.payload).toEqual({state: "ON"});
    });

    it("sends a requested transition only to bulbs that have level control", () => {
        const ikea = createIkeaRgbBulb("0x01", "IKEA", []);
        const ikeaCaps = discoverDeviceCapabilities(ikea, firstStrategyConfig);
        const ikeaRes = resolveEffectForDevice(
            parseEffectRequest({effect: "cosmos", transition: 5})!,
            ikeaCaps,
            {config: firstStrategyConfig},
        );
        expect(ikeaRes.ok && ikeaRes.plan.payload.transition).toBe(5);

        // Without brightness there is no level control to fade, so the property is omitted entirely.
        const onOff = createOnOffLight();
        const onOffCaps = discoverDeviceCapabilities(onOff, firstStrategyConfig);
        const onOffRes = resolveEffectForDevice(
            parseEffectRequest({effect: "fireplace", transition: 5})!,
            onOffCaps,
            {config: firstStrategyConfig},
        );
        expect(onOffRes.ok && onOffRes.plan.payload).toEqual({state: "ON"});
    });

    it("fails cleanly on unsupported effect names or non-light devices", () => {
        const hue = createNewHueBulb();
        const hueCaps = discoverDeviceCapabilities(hue, DEFAULT_CONFIG);
        const badReq = parseEffectRequest({effect: "disco_strobe"})!;
        expect(resolveEffectForDevice(badReq, hueCaps, {config: DEFAULT_CONFIG}).ok).toBe(false);

        const sensor = createNonLightDevice();
        const sensorCaps = discoverDeviceCapabilities(sensor, DEFAULT_CONFIG);
        const cosmosReq = parseEffectRequest({effect: "cosmos"})!;
        expect(resolveEffectForDevice(cosmosReq, sensorCaps, {config: DEFAULT_CONFIG}).ok).toBe(false);
    });
});

describe("Stop Effect Resolution", () => {
    it("preserves the requested stop effect when the device advertises it", () => {
        expect(resolveStopEffectCommand(["stop_hue_effect", "stop_effect", "none"], "none")).toBe("none");
        expect(resolveStopEffectCommand(["stop_effect", "finish_effect"], "finish_effect")).toBe("finish_effect");
    });

    it("falls back in priority order stop_hue_effect > stop_effect > finish_effect > none", () => {
        expect(resolveStopEffectCommand(["none", "finish_effect", "stop_effect", "stop_hue_effect"], "off")).toBe(
            "stop_hue_effect",
        );
        expect(resolveStopEffectCommand(["none", "finish_effect", "stop_effect"], "off")).toBe("stop_effect");
        expect(resolveStopEffectCommand(["none", "finish_effect"], "off")).toBe("finish_effect");
        expect(resolveStopEffectCommand(["none", "blink"], "off")).toBe("none");
    });

    it("returns undefined when the device advertises no stop effect", () => {
        expect(resolveStopEffectCommand(["blink", "breathe"], "none")).toBeUndefined();
        expect(resolveStopEffectCommand([], "off")).toBeUndefined();
    });
});

describe("Animated Palette Overlay Resolution", () => {
    it("applies color-modifiable native effect_overlay on supported Hue bulbs", () => {
        const newHue = createNewHueBulb();
        const caps = discoverDeviceCapabilities(newHue, DEFAULT_CONFIG);
        const req = parseEffectRequest({effect: "prism", effect_overlay: "sunbeam"})!;
        const res = resolveEffectForDevice(req, caps, {config: DEFAULT_CONFIG});

        expect(res.ok).toBe(true);
        if (!res.ok) return;
        expect(res.plan.renderingStrategy).toBe("basic_rgb");
        expect(res.plan.physicalEffect).toBe("sunbeam");
        expect(res.plan.payload.effect).toBe("sunbeam");
        expect(res.plan.payload.color).toBeDefined();
    });

    it("substitutes a color-modifiable preferred overlay on legacy Hue and falls back cleanly on plain RGB", () => {
        const legacyHue = createLegacyHueBulb();
        const legacyCaps = discoverDeviceCapabilities(legacyHue, DEFAULT_CONFIG);
        const req = parseEffectRequest({effect: "prism", effect_overlay: "sunbeam"})!;
        const legacyRes = resolveEffectForDevice(req, legacyCaps, {config: DEFAULT_CONFIG});

        expect(legacyRes.ok).toBe(true);
        if (!legacyRes.ok) return;
        expect(legacyRes.plan.physicalEffect).toBe("candle");
        expect(legacyRes.plan.payload.effect).toBe("candle");

        const ikea = createIkeaRgbBulb("0x01", "IKEA", []);
        const ikeaCaps = discoverDeviceCapabilities(ikea, DEFAULT_CONFIG);
        const ikeaRes = resolveEffectForDevice(req, ikeaCaps, {config: DEFAULT_CONFIG});

        expect(ikeaRes.ok).toBe(true);
        if (!ikeaRes.ok) return;
        expect(ikeaRes.plan.physicalEffect).toBeNull();
        expect(ikeaRes.plan.payload.effect).toBeUndefined();
    });

    it("forwards effect_overlay_speed as effect_speed on supported/substituted overlays and omits it otherwise", () => {
        const newHue = createNewHueBulb();
        const hueCaps = discoverDeviceCapabilities(newHue, DEFAULT_CONFIG);
        const req = parseEffectRequest({effect: "prism", effect_overlay: "sunbeam", effect_overlay_speed: 0.2})!;
        const hueRes = resolveEffectForDevice(req, hueCaps, {config: DEFAULT_CONFIG});

        expect(hueRes.ok).toBe(true);
        if (!hueRes.ok) return;
        expect(hueRes.plan.payload.effect).toBe("sunbeam");
        expect(hueRes.plan.payload.effect_speed).toBe(0.2);

        const legacyHue = createLegacyHueBulb();
        const legacyCaps = discoverDeviceCapabilities(legacyHue, DEFAULT_CONFIG);
        const legacyRes = resolveEffectForDevice(req, legacyCaps, {config: DEFAULT_CONFIG});

        expect(legacyRes.ok).toBe(true);
        if (!legacyRes.ok) return;
        expect(legacyRes.plan.payload.effect).toBe("candle");
        expect(legacyRes.plan.payload.effect_speed).toBe(0.2);

        const ikea = createIkeaRgbBulb("0x01", "IKEA", []);
        const ikeaCaps = discoverDeviceCapabilities(ikea, DEFAULT_CONFIG);
        const ikeaRes = resolveEffectForDevice(req, ikeaCaps, {config: DEFAULT_CONFIG});

        expect(ikeaRes.ok).toBe(true);
        if (!ikeaRes.ok) return;
        expect(ikeaRes.plan.payload.effect).toBeUndefined();
        expect(ikeaRes.plan.payload.effect_speed).toBeUndefined();
    });

    it("runs hanukkah as a plain three-blue palette cycle by default and supports explicit overlays", () => {
        const hueCaps = discoverDeviceCapabilities(createNewHueBulb(), DEFAULT_CONFIG);
        const defaulted = resolveEffectForDevice(parseEffectRequest({effect: "hanukkah"})!, hueCaps, {
            config: DEFAULT_CONFIG,
        });

        expect(defaulted.ok).toBe(true);
        if (!defaulted.ok) return;
        expect(defaulted.plan.renderingStrategy).toBe("basic_rgb");
        expect(defaulted.plan.physicalEffect).toBeNull();
        expect(defaulted.plan.payload.effect).toBe("stop_hue_effect");
        expect(defaulted.plan.payload.effect_speed).toBeUndefined();
        expect(EFFECT_DEFINITIONS.hanukkah.palette).toHaveLength(3);

        const overridden = resolveEffectForDevice(
            parseEffectRequest({effect: "hanukkah", effect_overlay: "sunbeam"})!,
            hueCaps,
            {config: DEFAULT_CONFIG},
        );

        expect(overridden.ok).toBe(true);
        if (!overridden.ok) return;
        expect(overridden.plan.payload.effect).toBe("sunbeam");
        expect(overridden.plan.payload.effect_speed).toBeUndefined();

        const ikeaCaps = discoverDeviceCapabilities(createIkeaRgbBulb("0x01", "IKEA", []), DEFAULT_CONFIG);
        const plain = resolveEffectForDevice(parseEffectRequest({effect: "hanukkah"})!, ikeaCaps, {
            config: DEFAULT_CONFIG,
        });

        expect(plain.ok).toBe(true);
        if (!plain.ok) return;
        expect(plain.plan.physicalEffect).toBeNull();
        expect(plain.plan.payload.effect).toBeUndefined();
    });

    it("applies defaultOverlay and defaultOverlaySpeed from an effect definition unless overridden", () => {
        const hueCaps = discoverDeviceCapabilities(createNewHueBulb(), DEFAULT_CONFIG);
        const customDefinitions = {
            ...EFFECT_DEFINITIONS,
            hanukkah: {
                ...EFFECT_DEFINITIONS.hanukkah,
                paletteCycle: {trigger: "always" as const, defaultOverlay: "glisten", defaultOverlaySpeed: 0.75},
            },
        };

        const defaulted = resolveEffectForDevice(parseEffectRequest({effect: "hanukkah"})!, hueCaps, {
            config: DEFAULT_CONFIG,
            effectDefinitions: customDefinitions,
        });
        expect(defaulted.ok).toBe(true);
        if (!defaulted.ok) return;
        expect(defaulted.plan.physicalEffect).toBe("glisten");
        expect(defaulted.plan.payload.effect).toBe("glisten");
        expect(defaulted.plan.payload.effect_speed).toBe(0.75);

        const customSpeed = resolveEffectForDevice(
            parseEffectRequest({effect: "hanukkah", effect_overlay_speed: 0.4})!,
            hueCaps,
            {config: DEFAULT_CONFIG, effectDefinitions: customDefinitions},
        );
        expect(customSpeed.ok).toBe(true);
        if (!customSpeed.ok) return;
        expect(customSpeed.plan.payload.effect).toBe("glisten");
        expect(customSpeed.plan.payload.effect_speed).toBe(0.4);

        const disabled = resolveEffectForDevice(
            parseEffectRequest({effect: "hanukkah", effect_overlay: "none"})!,
            hueCaps,
            {config: DEFAULT_CONFIG, effectDefinitions: customDefinitions},
        );
        expect(disabled.ok).toBe(true);
        if (!disabled.ok) return;
        expect(disabled.plan.renderingStrategy).toBe("basic_rgb");
        expect(disabled.plan.physicalEffect).toBeNull();
        expect(disabled.plan.payload.effect).toBe("stop_hue_effect");
        expect(disabled.plan.payload.effect_speed).toBeUndefined();
        expect(disabled.plan.usesPaletteCycle).toBe(true);
        expect(disabled.plan.payload.color).toBeDefined();
    });
});

describe("Fallback Palette Cycle Resolution", () => {
    const customSunbeam = buildEffectDefinition("sunbeam", {
        ...EFFECT_DEFINITIONS.sunbeam,
        paletteCycle: {
            trigger: "fallback",
            palette: [
                [255, 200, 80],
                [255, 160, 40],
            ],
            defaultSpeed: 0.4,
            defaultMode: "sequence",
        },
    });
    const customDefinitions: Readonly<Record<string, EffectDefinition>> = {
        ...EFFECT_DEFINITIONS,
        sunbeam: customSunbeam,
        custom_sunbeam: buildEffectDefinition("custom_sunbeam" as UniversalEffectName, {
            description: "Custom sunbeam with animated fallback",
            palette: [[255, 195, 75]],
            defaultBrightnessPct: 85,
            fallbackColorTempKelvin: 2700,
            fallbackColorTempBrightnessPct: 80,
            preferredSubstitutions: [
                {
                    substitute: "candle",
                    description: "Warm golden flicker",
                    requiresColorModification: true,
                },
            ],
            paletteCycle: {
                trigger: "fallback",
                palette: [
                    [255, 210, 100],
                    [255, 150, 30],
                ],
            },
        }),
    };

    it("prefers Tier 1 native and Tier 2 native_substitution before falling back to an animated basic_rgb cycle", () => {
        const req = parseEffectRequest({effect: "sunbeam"})!;

        const newHueCaps = discoverDeviceCapabilities(createNewHueBulb(), DEFAULT_CONFIG);
        const hueRes = resolveEffectForDevice(req, newHueCaps, {
            config: DEFAULT_CONFIG,
            effectDefinitions: customDefinitions,
        });
        expect(hueRes.ok).toBe(true);
        if (!hueRes.ok) return;
        expect(hueRes.plan.renderingStrategy).toBe("native");
        expect(hueRes.plan.physicalEffect).toBe("sunbeam");
        expect(hueRes.plan.usesPaletteCycle).toBe(false);

        const legacyCaps = discoverDeviceCapabilities(createLegacyHueBulb(), DEFAULT_CONFIG);
        const legacyRes = resolveEffectForDevice(req, legacyCaps, {
            config: DEFAULT_CONFIG,
            effectDefinitions: customDefinitions,
        });
        expect(legacyRes.ok).toBe(true);
        if (!legacyRes.ok) return;
        expect(legacyRes.plan.renderingStrategy).toBe("native_substitution");
        expect(legacyRes.plan.physicalEffect).toBe("candle");
        expect(legacyRes.plan.usesPaletteCycle).toBe(false);

        const ikeaCaps = discoverDeviceCapabilities(createIkeaRgbBulb("0x01", "IKEA", ["stop_effect"]), DEFAULT_CONFIG);
        const ikeaRes = resolveEffectForDevice(req, ikeaCaps, {
            config: DEFAULT_CONFIG,
            effectDefinitions: customDefinitions,
            paletteStrategyOverride: "first",
        });
        expect(ikeaRes.ok).toBe(true);
        if (!ikeaRes.ok) return;
        expect(ikeaRes.plan.renderingStrategy).toBe("basic_rgb");
        expect(ikeaRes.plan.physicalEffect).toBeNull();
        expect(ikeaRes.plan.usesPaletteCycle).toBe(true);
        expect(ikeaRes.plan.payload.effect).toBe("stop_effect");
        expect(ikeaRes.plan.payload.color).toEqual({r: 255, g: 200, b: 80});

        const ctCaps = discoverDeviceCapabilities(createTunableWhiteBulb(), DEFAULT_CONFIG);
        const ctRes = resolveEffectForDevice(req, ctCaps, {
            config: DEFAULT_CONFIG,
            effectDefinitions: customDefinitions,
        });
        expect(ctRes.ok).toBe(true);
        if (!ctRes.ok) return;
        expect(ctRes.plan.renderingStrategy).toBe("tunable_white");
        expect(ctRes.plan.usesPaletteCycle).toBe(false);
    });

    it("supports a newly defined custom effect with fallback palette cycling", () => {
        const ikeaCaps = discoverDeviceCapabilities(createIkeaRgbBulb("0x02", "IKEA 2", []), DEFAULT_CONFIG);
        const res = resolveEffectForDevice(parseEffectRequest({effect: "custom_sunbeam"})!, ikeaCaps, {
            config: DEFAULT_CONFIG,
            effectDefinitions: customDefinitions,
            paletteStrategyOverride: "first",
        });

        expect(res.ok).toBe(true);
        if (!res.ok) return;
        expect(res.plan.renderingStrategy).toBe("basic_rgb");
        expect(res.plan.usesPaletteCycle).toBe(true);
        expect(res.plan.payload.color).toEqual({r: 255, g: 210, b: 100});
    });

    it("prefers the internal copy over native and translated native when effect_source_priority is internal_first", () => {
        const internalFirstConfig = validateConfig({
            effect_source_priority: "internal_first",
            palette_selection: {strategy: "first", group_consistent: true},
        });

        const newHueCaps = discoverDeviceCapabilities(createNewHueBulb(), internalFirstConfig);
        const hueRes = resolveEffectForDevice(parseEffectRequest({effect: "sunbeam"})!, newHueCaps, {
            config: internalFirstConfig,
            effectDefinitions: customDefinitions,
        });
        expect(hueRes.ok).toBe(true);
        if (!hueRes.ok) return;
        expect(hueRes.plan.renderingStrategy).toBe("basic_rgb");
        expect(hueRes.plan.usesPaletteCycle).toBe(true);
        expect(hueRes.explanation.steps[0]).toEqual({strategy: "basic_rgb", outcome: "selected"});

        const ctCaps = discoverDeviceCapabilities(createTunableWhiteBulb(), internalFirstConfig);
        const ctRes = resolveEffectForDevice(parseEffectRequest({effect: "sunbeam"})!, ctCaps, {
            config: internalFirstConfig,
            effectDefinitions: customDefinitions,
        });
        expect(ctRes.ok).toBe(true);
        if (!ctRes.ok) return;
        expect(ctRes.plan.renderingStrategy).toBe("tunable_white");

        // Built-in cosmos has no internal fallback copy, so it still uses native on New Hue.
        const cosmosRes = resolveEffectForDevice(parseEffectRequest({effect: "cosmos"})!, newHueCaps, {
            config: internalFirstConfig,
            effectDefinitions: customDefinitions,
        });
        expect(cosmosRes.ok).toBe(true);
        if (!cosmosRes.ok) return;
        expect(cosmosRes.plan.renderingStrategy).toBe("native");

        // Always-animated prism remains basic_rgb.
        const prismRes = resolveEffectForDevice(parseEffectRequest({effect: "prism"})!, newHueCaps, {
            config: internalFirstConfig,
            effectDefinitions: customDefinitions,
        });
        expect(prismRes.ok).toBe(true);
        if (!prismRes.ok) return;
        expect(prismRes.plan.renderingStrategy).toBe("basic_rgb");
        expect(prismRes.plan.usesPaletteCycle).toBe(true);
    });
});
