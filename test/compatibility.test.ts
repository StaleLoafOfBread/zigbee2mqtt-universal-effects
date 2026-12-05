import {describe, expect, it} from "vitest";
import {discoverDeviceCapabilities} from "../src/core/capabilities/discovery.js";
import {compareFirmwareVersions, isFirmwareBelow} from "../src/core/capabilities/version.js";
import {DEFAULT_CONFIG} from "../src/config/defaults.js";
import {validateConfig} from "../src/config/validation.js";
import {createLegacyHueBulb, createNewHueBulb} from "./fixtures.js";

describe("Firmware Compatibility Overrides & Configuration Validation", () => {
    it("compares firmware version strings accurately including build suffixes", () => {
        expect(compareFirmwareVersions("1.104.2", "1.122.2")).toBe(-1);
        expect(compareFirmwareVersions("1.122.1", "1.122.2")).toBe(-1);
        expect(compareFirmwareVersions("1.122.2", "1.122.2")).toBe(0);
        expect(compareFirmwareVersions("1.122.2_r42", "1.122.2")).toBe(0);
        expect(compareFirmwareVersions("1.123.0", "1.122.2")).toBe(1);
        expect(isFirmwareBelow("1.104.2", "1.122.2")).toBe(true);
        expect(isFirmwareBelow("1.122.2", "1.122.2")).toBe(false);
        expect(isFirmwareBelow(undefined, "1.122.2")).toBe(false);
    });

    it("does not restrict Philips Hue 9290012573A when firmware is >= 1.122.2", () => {
        const updatedHue = createNewHueBulb("0x01", "Updated Hue", "1.122.2");
        const caps = discoverDeviceCapabilities(updatedHue, DEFAULT_CONFIG);

        expect(caps.appliedOverrides).toEqual([]);
        expect(caps.supportedNativeEffects).toContain("cosmos");
        expect(caps.unsupportedNativeEffects).toEqual([]);
    });

    it("respects disabling compatibility_overrides globally", () => {
        const legacyHue = createLegacyHueBulb("0x02", "Legacy Hue", "1.104.2");
        const config = validateConfig({compatibility_overrides: {enabled: false}});
        const caps = discoverDeviceCapabilities(legacyHue, config);

        expect(caps.appliedOverrides).toEqual([]);
        expect(caps.supportedNativeEffects).toContain("cosmos");
    });

    it("applies narrowly scoped per-device user overrides", () => {
        const bulb = createNewHueBulb("0x03", "Bedroom Lamp", "1.122.2");
        const config = validateConfig({
            device_overrides: {
                "Bedroom Lamp": {
                    unsupported_effects: ["cosmos", "opal"],
                    supports_color: false,
                },
            },
        });
        const caps = discoverDeviceCapabilities(bulb, config);

        expect(caps.appliedOverrides).toContain("user:Bedroom Lamp");
        expect(caps.unsupportedNativeEffects).toHaveLength(2);
        expect(caps.unsupportedNativeEffects).toEqual(expect.arrayContaining(["cosmos", "opal"]));
        expect(caps.supportsColor).toBe(false);
    });

    it("defaults effect_group_mode to individual_distinct and accepts the other modes", () => {
        expect(validateConfig({}).effect_group_mode).toBe("individual_distinct");
        expect(validateConfig({effect_group_mode: "group_common"}).effect_group_mode).toBe("group_common");
        expect(validateConfig({effect_group_mode: "group_best"}).effect_group_mode).toBe("group_best");
        expect(validateConfig({effect_group_mode: "individual_distinct"}).effect_group_mode).toBe(
            "individual_distinct",
        );
    });

    it("rejects an unknown effect_group_mode", () => {
        expect(() => validateConfig({effect_group_mode: "lockstep" as never})).toThrow(
            /Invalid effect_group_mode/,
        );
    });

    it("defaults effect_source_priority to native_first and accepts internal_first", () => {
        expect(validateConfig({}).effect_source_priority).toBe("native_first");
        expect(validateConfig({effect_source_priority: "native_first"}).effect_source_priority).toBe("native_first");
        expect(validateConfig({effect_source_priority: "internal_first"}).effect_source_priority).toBe(
            "internal_first",
        );
    });

    it("rejects an unknown effect_source_priority", () => {
        expect(() => validateConfig({effect_source_priority: "bogus" as never})).toThrow(
            /Invalid effect_source_priority/,
        );
    });

    it("rejects forbidden 'cycle' palette selection strategy", () => {
        expect(() =>
            validateConfig({
                palette_selection: {strategy: "cycle" as never},
            }),
        ).toThrow(/Invalid palette_selection\.strategy/);
    });

    it("sanitizes and trims sync_groups entries", () => {
        const config = validateConfig({
            sync_groups: {
                "  tall_lamp  ": ["  Tall Lamp Center ", "Tall Lamp Outer 01", "Tall Lamp Center", "", 123 as never],
                "   ": ["Ignored"],
                empty_group: ["  ", ""],
                not_array: "invalid" as never,
            },
        });

        expect(config.sync_groups).toEqual({
            tall_lamp: ["Tall Lamp Center", "Tall Lamp Outer 01"],
        });
    });
});
