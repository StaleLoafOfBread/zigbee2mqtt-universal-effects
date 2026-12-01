import {describe, expect, it} from "vitest";
import {createBrightnessOnlyBulb, createMockRuntime, createNewHueBulb} from "./fixtures.js";
import {formatDiscoveryExplanation} from "../src/diagnostics/logger.js";
import type {ResolutionStep} from "../src/types/execution.js";
import UniversalLightEffectsExtension from "../src/index.js";

function createExtension(runtime: ReturnType<typeof createMockRuntime>): UniversalLightEffectsExtension {
    return new UniversalLightEffectsExtension(
        runtime.zigbee,
        runtime.mqtt,
        runtime.state,
        runtime.publishEntityState,
        runtime.eventBus,
        undefined,
        undefined,
        undefined,
        runtime.settings,
        runtime.logger,
    );
}

function stepFor(steps: readonly ResolutionStep[], strategy: ResolutionStep["strategy"]): ResolutionStep {
    const step = steps.find((candidate) => candidate.strategy === strategy);
    if (!step) {
        throw new Error(`No resolution step recorded for '${strategy}'.`);
    }
    return step;
}

describe("Capability Discovery Explanations", () => {
    it("reports what discovery found for a device", async () => {
        const hue = createNewHueBulb("0x01", "Hue A");
        const runtime = createMockRuntime([hue]);
        const ext = createExtension(runtime);

        const {capabilities, resolution} = ext.explainCapabilities(hue);

        expect(resolution).toBeUndefined();
        expect(capabilities.friendlyName).toBe("Hue A");
        expect(capabilities.isLight).toBe(true);
        expect(capabilities.supportsColor).toBe(true);
        expect(capabilities.supportedColorModes).toEqual(["xy", "hs", "color_temp"]);
        expect(capabilities.supportedNativeEffects).toContain("cosmos");
    });

    it("explains every rejected tier behind a brightness-only fallback", async () => {
        const dimmable = createBrightnessOnlyBulb("0x05", "Dimmable Bulb");
        const runtime = createMockRuntime([dimmable]);
        const ext = createExtension(runtime);

        const explanation = ext.explainCapabilities(dimmable, "cosmos");
        const steps = explanation.resolution?.steps ?? [];

        expect(explanation.resolution?.selectedStrategy).toBe("brightness_only");
        expect(steps.map((step) => [step.strategy, step.outcome])).toEqual([
            ["native", "rejected"],
            ["native_substitution", "rejected"],
            ["static_rgb", "rejected"],
            ["tunable_white", "rejected"],
            ["brightness_only", "selected"],
        ]);

        expect(stepFor(steps, "native").reason).toContain("exposes no native effect list");
        expect(stepFor(steps, "static_rgb").reason).toContain("no color capability");
        expect(stepFor(steps, "tunable_white").reason).toContain("no color temperature capability");
        expect(stepFor(steps, "brightness_only").reason).toBeUndefined();
    });

    it("stops the tier walk at the first strategy that applies", () => {
        const hue = createNewHueBulb("0x01", "Hue A");
        const runtime = createMockRuntime([hue]);
        const ext = createExtension(runtime);

        const steps = ext.explainCapabilities(hue, "cosmos").resolution?.steps ?? [];

        expect(steps).toHaveLength(1);
        expect(steps[0]).toEqual({strategy: "native", outcome: "selected"});
    });

    it("shows advertised effects that overrides removed when a substitution is used", () => {
        const hue = createNewHueBulb("0x01", "Hue A");
        const runtime = createMockRuntime([hue], [], {
            device_overrides: {"Hue A": {unsupported_effects: ["cosmos"]}},
        });
        const ext = createExtension(runtime);

        const explanation = ext.explainCapabilities(hue, "cosmos");
        const steps = explanation.resolution?.steps ?? [];

        expect(explanation.capabilities.advertisedEffects).toContain("cosmos");
        expect(explanation.capabilities.unsupportedNativeEffects).toEqual(["cosmos"]);
        expect(explanation.resolution?.selectedStrategy).toBe("native_substitution");
        expect(stepFor(steps, "native").reason).toContain("unsupported: [cosmos]");
    });

    it("renders a human-readable report naming each tier in attempt order", () => {
        const dimmable = createBrightnessOnlyBulb("0x05", "Dimmable Bulb");
        const runtime = createMockRuntime([dimmable]);
        const ext = createExtension(runtime);

        const report = formatDiscoveryExplanation(ext.explainCapabilities(dimmable, "cosmos"));

        expect(report).toContain("Capability discovery for 'Dimmable Bulb'");
        expect(report).toContain("Color modes: [brightness]");
        expect(report).toContain("Advertised effects: none");
        expect(report).toContain("Rendering strategy:");
        expect(report).toContain("selected   brightness only");
        expect(report).toContain("rejected   tunable white: The device has no color temperature capability.");
        expect(report.indexOf("rejected   native")).toBeLessThan(report.indexOf("selected   brightness only"));
    });

    it("answers a diagnostics query on MQTT without commanding the light", async () => {
        const dimmable = createBrightnessOnlyBulb("0x05", "Dimmable Bulb");
        const runtime = createMockRuntime([dimmable]);
        const ext = createExtension(runtime);
        await ext.start();

        runtime.eventBus.emitMQTTMessage({
            topic: "zigbee2mqtt/Dimmable Bulb/universal_effect",
            message: JSON.stringify({diagnostics: "cosmos"}),
        });
        await new Promise((resolve) => setImmediate(resolve));

        expect(runtime.emittedMqttMessages.filter((m) => m.topic.endsWith("/set"))).toEqual([]);

        const reply = runtime.publishedMqtt.find((m) => m.topic === "zigbee2mqtt/Dimmable Bulb/diagnostics");
        expect(reply).toBeDefined();
        const parsed = JSON.parse(reply!.payload) as {
            entity: string;
            effect: string;
            explanation: {capabilities: {supportsColor: boolean}; resolution: {selectedStrategy: string}};
        };
        expect(parsed.entity).toBe("Dimmable Bulb");
        expect(parsed.effect).toBe("cosmos");
        expect(parsed.explanation.capabilities.supportsColor).toBe(false);
        expect(parsed.explanation.resolution.selectedStrategy).toBe("brightness_only");

        await ext.stop();
    });

    it("answers a bare diagnostics query with discovery facts only", async () => {
        const hue = createNewHueBulb("0x01", "Hue A");
        const runtime = createMockRuntime([hue]);
        const ext = createExtension(runtime);
        await ext.start();

        runtime.eventBus.emitMQTTMessage({
            topic: "zigbee2mqtt/Hue A/universal_effect",
            message: JSON.stringify({diagnostics: true}),
        });
        await new Promise((resolve) => setImmediate(resolve));

        const reply = runtime.publishedMqtt.find((m) => m.topic === "zigbee2mqtt/Hue A/diagnostics");
        const parsed = JSON.parse(reply!.payload) as {explanation: {resolution?: unknown}};
        expect(parsed.explanation.resolution).toBeUndefined();

        await ext.stop();
    });
});
