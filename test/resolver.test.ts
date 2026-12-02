import {describe, expect, it} from "vitest";
import {discoverDeviceCapabilities} from "../src/core/capabilities/discovery.js";
import {DEFAULT_CONFIG} from "../src/config/defaults.js";
import {validateConfig} from "../src/config/validation.js";
import {parseEffectRequest} from "../src/core/resolution/color.js";
import {resolveEffectForDevice} from "../src/core/resolution/resolver.js";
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
