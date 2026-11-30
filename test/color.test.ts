import {describe, expect, it} from "vitest";
import {discoverDeviceCapabilities} from "../src/capabilities/discovery.js";
import {DEFAULT_CONFIG} from "../src/config/defaults.js";
import {validateConfig} from "../src/config/validation.js";
import {parseEffectRequest} from "../src/resolution/color.js";
import {resolveEffectForDevice} from "../src/resolution/resolver.js";
import {
    createIkeaRgbBulb,
    createLegacyHueBulb,
    createNewHueBulb,
    createTunableWhiteBulb,
} from "./fixtures.js";

describe("User-Supplied Parameter Precedence & Color Handling (§14.3)", () => {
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

    it("prefers static RGB over a native substitute that cannot accept explicit user color", () => {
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
        expect(res.plan.renderingStrategy).toBe("static_rgb");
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
        expect(res2.plan.payload.color).toEqual({r: 55, g: 20, b: 145});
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
