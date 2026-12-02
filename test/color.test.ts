import {describe, expect, it} from "vitest";
import {discoverDeviceCapabilities} from "../src/core/capabilities/discovery.js";
import {isAnimatedEffect, getEffectDefinition} from "../src/core/effects/definitions.js";
import {EFFECT_PALETTES} from "../src/core/effects/palettes.js";
import {GROUP_EFFECT_MODES} from "../src/constants/index.js";
import {DEFAULT_CONFIG} from "../src/config/defaults.js";
import {validateConfig} from "../src/config/validation.js";
import {parseEffectRequest} from "../src/core/resolution/color.js";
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
});

describe("Holiday palette effects", () => {
    const HOLIDAY_EFFECTS = [
        "christmas",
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
});
