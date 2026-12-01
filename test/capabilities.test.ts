import {describe, expect, it} from "vitest";
import {discoverDeviceCapabilities} from "../src/capabilities/discovery.js";
import {DEFAULT_CONFIG} from "../src/config/defaults.js";
import {
    createBrightnessOnlyBulb,
    createIkeaRgbBulb,
    createLegacyHueBulb,
    createMockDevice,
    createMockGroup,
    createNewHueBulb,
    createNonLightDevice,
    createOnOffLight,
    createTunableWhiteBulb,
    HUE_NATIVE_EFFECTS,
} from "./fixtures.js";

describe("Dynamic Device Capability Discovery (§14.1)", () => {
    it("discovers a Philips Hue bulb's real native effects and its colour-modifiable subset", () => {
        const bulb = createNewHueBulb();
        const caps = discoverDeviceCapabilities(bulb, DEFAULT_CONFIG);

        expect(caps.isLight).toBe(true);
        expect(caps.supportsColor).toBe(true);
        expect(caps.supportsColorXY).toBe(true);
        expect(caps.supportsColorHS).toBe(true);
        expect(caps.supportsColorTemp).toBe(true);
        expect(caps.supportsBrightness).toBe(true);
        expect(caps.colorTempRange).toEqual({minMireds: 153, maxMireds: 500});
        expect(caps.advertisedEffects).toEqual([...HUE_NATIVE_EFFECTS]);
        expect(caps.supportedNativeEffects).toEqual([...HUE_NATIVE_EFFECTS]);
        // Only effects that accept a static colour alongside them can carry an animated palette.
        expect(caps.colorModifiableEffects).toEqual([
            "candle",
            "fireplace",
            "prism",
            "sparkle",
            "opal",
            "glisten",
            "cosmos",
            "underwater",
            "sunbeam",
            "enchant",
            "sunset",
            "sunrise",
        ]);
        expect(caps.unsupportedNativeEffects).toEqual([]);
        expect(caps.appliedOverrides).toEqual([]);
    });

    it("discovers a device with only a subset of native effects", () => {
        const ikea = createIkeaRgbBulb("0x01", "IKEA", ["blink", "breathe", "okay"]);
        const caps = discoverDeviceCapabilities(ikea, DEFAULT_CONFIG);

        expect(caps.isLight).toBe(true);
        expect(caps.supportsColor).toBe(true);
        expect(caps.advertisedEffects).toEqual(["blink", "breathe", "okay"]);
        expect(caps.supportedNativeEffects).toEqual(["blink", "breathe", "okay"]);
        expect(caps.colorModifiableEffects).toEqual([]);
    });

    it("discovers a device with no native effects", () => {
        const ikeaNoEffects = createIkeaRgbBulb("0x02", "IKEA Static", []);
        const caps = discoverDeviceCapabilities(ikeaNoEffects, DEFAULT_CONFIG);

        expect(caps.isLight).toBe(true);
        expect(caps.supportsColor).toBe(true);
        expect(caps.advertisedEffects).toEqual([]);
        expect(caps.supportedNativeEffects).toEqual([]);
    });

    it("discovers a color-temperature-only light with its exact mired range", () => {
        const ctBulb = createTunableWhiteBulb("0x03", "CT Bulb", 200, 454);
        const caps = discoverDeviceCapabilities(ctBulb, DEFAULT_CONFIG);

        expect(caps.isLight).toBe(true);
        expect(caps.supportsColor).toBe(false);
        expect(caps.supportsColorTemp).toBe(true);
        expect(caps.supportsBrightness).toBe(true);
        expect(caps.colorTempRange).toEqual({minMireds: 200, maxMireds: 454});
        expect(caps.supportedColorModes).toEqual(["color_temp"]);
    });

    it("discovers a brightness-only light", () => {
        const dimmable = createBrightnessOnlyBulb();
        const caps = discoverDeviceCapabilities(dimmable, DEFAULT_CONFIG);

        expect(caps.isLight).toBe(true);
        expect(caps.supportsColor).toBe(false);
        expect(caps.supportsColorTemp).toBe(false);
        expect(caps.supportsBrightness).toBe(true);
        expect(caps.supportedColorModes).toEqual(["brightness"]);
    });

    it("discovers an on/off-only light and non-light devices", () => {
        const onOff = createOnOffLight();
        const onOffCaps = discoverDeviceCapabilities(onOff, DEFAULT_CONFIG);
        expect(onOffCaps.isLight).toBe(true);
        expect(onOffCaps.supportsOnOff).toBe(true);
        expect(onOffCaps.supportsBrightness).toBe(false);
        expect(onOffCaps.supportedColorModes).toEqual(["onoff"]);

        const sensor = createNonLightDevice();
        const sensorCaps = discoverDeviceCapabilities(sensor, DEFAULT_CONFIG);
        expect(sensorCaps.isLight).toBe(false);
    });

    it("handles unknown expose features gracefully without crashing", () => {
        const unknownLight = createMockDevice({
            ieeeAddr: "0x999",
            name: "Custom Light",
            exposes: [
                {
                    type: "light",
                    features: [
                        {type: "binary", name: "state"},
                        {type: "numeric", name: "mystery_feature"},
                    ],
                },
            ],
        });
        const caps = discoverDeviceCapabilities(unknownLight, DEFAULT_CONFIG);
        expect(caps.isLight).toBe(true);
        expect(caps.supportsOnOff).toBe(true);
        expect(caps.supportsColor).toBe(false);
    });

    it("retains the distinction between advertised, supported, and firmware-unsupported effects", () => {
        const legacyHue = createLegacyHueBulb("0x10", "Old Hue", "1.104.2");
        const group = createMockGroup(1, "Living Room", [legacyHue]);
        const caps = discoverDeviceCapabilities(legacyHue, DEFAULT_CONFIG, [group]);

        expect(caps.advertisedEffects).toContain("cosmos");
        expect(caps.unsupportedNativeEffects).toEqual([
            "cosmos",
            "underwater",
            "sunbeam",
            "enchant",
            "sunset",
            "sunrise",
        ]);
        expect(caps.supportedNativeEffects).not.toContain("cosmos");
        expect(caps.supportedNativeEffects).toContain("candle");
        expect(caps.supportedNativeEffects).toContain("fireplace");
        expect(caps.supportedNativeEffects).toContain("glisten");
        expect(caps.supportedNativeEffects).toContain("opal");
        expect(caps.supportedNativeEffects).toContain("sparkle");
        expect(caps.supportedNativeEffects).toContain("colorloop");
        expect(caps.appliedOverrides).toContain("philips-hue-9290012573a-legacy-fw");
        expect(caps.groupIds).toEqual([1]);
    });
});
