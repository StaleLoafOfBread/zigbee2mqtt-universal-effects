import {describe, expect, it} from "vitest";
import {discoverDeviceCapabilities} from "../src/capabilities/discovery.js";
import {DEFAULT_CONFIG} from "../src/config/defaults.js";
import {validateConfig} from "../src/config/validation.js";
import {parseEffectRequest} from "../src/resolution/color.js";
import {resolveEffectForDevice} from "../src/resolution/resolver.js";
import {
    createBrightnessOnlyBulb,
    createIkeaRgbBulb,
    createLegacyHueBulb,
    createNewHueBulb,
    createNonLightDevice,
    createOnOffLight,
    createTunableWhiteBulb,
} from "./fixtures.js";

describe("Effect Resolution Priority (§14.2)", () => {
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

    it("Tier 1: tints a current Hue bulb's native prism effect with the palette", () => {
        const hue = createNewHueBulb();
        const caps = discoverDeviceCapabilities(hue, firstStrategyConfig);
        const res = resolveEffectForDevice(parseEffectRequest({effect: "prism"})!, caps, {
            config: firstStrategyConfig,
        });

        expect(res.ok).toBe(true);
        if (!res.ok) return;
        expect(res.plan.renderingStrategy).toBe("native");
        expect(res.plan.physicalEffect).toBe("prism");
        expect(res.plan.payload).toEqual({
            state: "ON",
            effect: "prism",
            color: {r: 255, g: 0, b: 0},
            brightness: 254,
        });
    });

    it("Tier 2: gives a legacy Hue bulb a colour-modifiable native effect for every animated palette", () => {
        const legacyHue = createLegacyHueBulb();
        const caps = discoverDeviceCapabilities(legacyHue, firstStrategyConfig);

        const expectedPairs: ReadonlyArray<readonly [string, string]> = [
            ["christmas", "sparkle"],
            ["halloween", "fireplace"],
            ["patriotic", "sparkle"],
            ["prism", "opal"],
        ];

        for (const [requested, expectedPhysical] of expectedPairs) {
            const res = resolveEffectForDevice(parseEffectRequest({effect: requested})!, caps, {
                config: firstStrategyConfig,
            });

            expect(res.ok).toBe(true);
            if (!res.ok) continue;
            expect(res.plan.renderingStrategy).toBe("native_substitution");
            expect(res.plan.physicalEffect).toBe(expectedPhysical);
            expect(res.plan.payload.effect).toBe(expectedPhysical);
            expect(res.plan.payload.color).toBeDefined();
        }
    });

    it("Tier 2: substitutes a native motion effect on current Hue bulbs too", () => {
        const hue = createNewHueBulb();
        const caps = discoverDeviceCapabilities(hue, firstStrategyConfig);

        for (const [requested, expectedPhysical] of [
            ["christmas", "sparkle"],
            ["halloween", "fireplace"],
            ["patriotic", "sparkle"],
        ] as const) {
            const res = resolveEffectForDevice(parseEffectRequest({effect: requested})!, caps, {
                config: firstStrategyConfig,
            });

            expect(res.ok).toBe(true);
            if (!res.ok) continue;
            expect(res.plan.renderingStrategy).toBe("native_substitution");
            expect(res.plan.physicalEffect).toBe(expectedPhysical);
        }
    });

    it("tints a native Hue effect with the colours supplied in effect_color", () => {
        const hue = createNewHueBulb();
        const caps = discoverDeviceCapabilities(hue, firstStrategyConfig);
        const res = resolveEffectForDevice(
            parseEffectRequest({effect: "prism", effect_color: ["#00ff00", "#0000ff"]})!,
            caps,
            {config: firstStrategyConfig},
        );

        expect(res.ok).toBe(true);
        if (!res.ok) return;
        expect(res.plan.renderingStrategy).toBe("native");
        expect(res.plan.payload.color).toEqual({r: 0, g: 255, b: 0});
    });

    it("Tier 3: falls back to static RGB and default brightness when no native effect applies", () => {
        const ikea = createIkeaRgbBulb("0x01", "IKEA", []);
        const caps = discoverDeviceCapabilities(ikea, firstStrategyConfig);
        const req = parseEffectRequest({effect: "cosmos"})!;
        const res = resolveEffectForDevice(req, caps, {config: firstStrategyConfig});

        expect(res.ok).toBe(true);
        if (!res.ok) return;
        expect(res.plan.renderingStrategy).toBe("static_rgb");
        expect(res.plan.physicalEffect).toBeNull();
        expect(res.plan.payload.effect).toBeUndefined();
        expect(res.plan.payload.color).toEqual({r: 55, g: 20, b: 145});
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
