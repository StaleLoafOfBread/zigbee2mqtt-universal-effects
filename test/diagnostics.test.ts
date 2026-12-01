import {describe, expect, it} from "vitest";
import {formatDiscoveryExplanation} from "../src/diagnostics/logger.js";
import type {ResolutionStep} from "../src/types/execution.js";
import {
    createBrightnessOnlyBulb,
    createExtension,
    createMockGroup,
    createMockRuntime,
    createNewHueBulb,
    createNonLightDevice,
} from "./fixtures.js";

interface ReplyShape {
    readonly entity: string;
    readonly effect?: string;
    readonly reason?: string;
    readonly explanations: ReadonlyArray<{
        readonly capabilities: {readonly friendlyName: string; readonly supportsColor: boolean};
        readonly available: boolean;
        readonly resolution?: {
            readonly selectedStrategy?: string;
            readonly reason?: string;
            readonly steps: readonly ResolutionStep[];
        };
    }>;
}

function stepFor(steps: readonly ResolutionStep[], strategy: ResolutionStep["strategy"]): ResolutionStep {
    const step = steps.find((candidate) => candidate.strategy === strategy);
    if (!step) {
        throw new Error(`No resolution step recorded for '${strategy}'.`);
    }
    return step;
}

/** Asks for diagnostics over MQTT and returns the parsed reply the extension published. */
async function diagnosticsFor(
    runtime: ReturnType<typeof createMockRuntime>,
    entityName: string,
    query: unknown,
): Promise<ReplyShape> {
    const ext = createExtension(runtime);
    await ext.start();

    runtime.eventBus.emitMQTTMessage({
        topic: `zigbee2mqtt/${entityName}/universal_effect`,
        message: JSON.stringify({diagnostics: query}),
    });
    await new Promise((resolve) => setImmediate(resolve));

    await ext.stop();

    const reply = runtime.publishedMqtt.find(
        (message) => message.topic === `zigbee2mqtt/${entityName}/diagnostics`,
    );
    if (!reply) {
        throw new Error(`No diagnostics reply published for '${entityName}'.`);
    }
    return JSON.parse(reply.payload) as ReplyShape;
}

describe("Capability Discovery Explanations", () => {
    it("reports what discovery found for a device", () => {
        const hue = createNewHueBulb("0x01", "Hue A");
        const ext = createExtension(createMockRuntime([hue]));

        const {capabilities, available, resolution} = ext.explainCapabilities(hue);

        expect(resolution).toBeUndefined();
        expect(available).toBe(true);
        expect(capabilities.friendlyName).toBe("Hue A");
        expect(capabilities.isLight).toBe(true);
        expect(capabilities.supportsColor).toBe(true);
        expect(capabilities.supportedColorModes).toEqual(["xy", "hs", "color_temp"]);
        expect(capabilities.supportedNativeEffects).toContain("cosmos");
    });

    it("explains every rejected tier behind a brightness-only fallback", () => {
        const dimmable = createBrightnessOnlyBulb("0x05", "Dimmable Bulb");
        const ext = createExtension(createMockRuntime([dimmable]));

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
        const ext = createExtension(createMockRuntime([hue]));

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

    it("reports an unknown effect name instead of looking like a discovery-only answer", () => {
        const hue = createNewHueBulb("0x01", "Hue A");
        const ext = createExtension(createMockRuntime([hue]));

        const explanation = ext.explainCapabilities(hue, "cosmosz");

        expect(explanation.resolution?.selectedStrategy).toBeUndefined();
        expect(explanation.resolution?.steps).toEqual([]);
        expect(explanation.resolution?.reason).toContain("Unsupported universal effect 'cosmosz'");

        expect(formatDiscoveryExplanation(explanation)).toContain(
            "no strategy applied: Unsupported universal effect 'cosmosz'",
        );
    });

    it("reports a device that exposes no light capability", () => {
        const sensor = createNonLightDevice("0x99", "Temp Sensor");
        const ext = createExtension(createMockRuntime([sensor]));

        const explanation = ext.explainCapabilities(sensor, "cosmos");

        expect(explanation.resolution?.selectedStrategy).toBeUndefined();
        expect(explanation.resolution?.reason).toContain("does not expose light capabilities");
    });

    it("reports an offline device so its strategy is not mistaken for a live command", () => {
        const hue = createNewHueBulb("0x01", "Hue A");
        const ext = createExtension(createMockRuntime([hue]));
        ext.getLogicalStateStore().setDeviceAvailability("0x01", false);

        const explanation = ext.explainCapabilities(hue, "cosmos");

        expect(explanation.available).toBe(false);
        expect(formatDiscoveryExplanation(explanation)).toContain("offline (requests are skipped)");
    });

    it("renders a human-readable report naming each tier in attempt order", () => {
        const dimmable = createBrightnessOnlyBulb("0x05", "Dimmable Bulb");
        const ext = createExtension(createMockRuntime([dimmable]));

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

        const reply = await diagnosticsFor(runtime, "Dimmable Bulb", "cosmos");

        expect(runtime.emittedMqttMessages.filter((message) => message.topic.endsWith("/set"))).toEqual([]);
        expect(reply.entity).toBe("Dimmable Bulb");
        expect(reply.effect).toBe("cosmos");
        expect(reply.explanations).toHaveLength(1);
        expect(reply.explanations[0]?.capabilities.supportsColor).toBe(false);
        expect(reply.explanations[0]?.resolution?.selectedStrategy).toBe("brightness_only");
    });

    it("summarises the answer at info and writes the full report only at debug", async () => {
        const dimmable = createBrightnessOnlyBulb("0x05", "Dimmable Bulb");
        const quiet = createMockRuntime([dimmable]);
        await diagnosticsFor(quiet, "Dimmable Bulb", "cosmos");

        const infoMessages = quiet.logs.filter((entry) => entry.level === "info").map((entry) => entry.message);
        expect(infoMessages.some((message) => message.includes("Discovered 'Dimmable Bulb'"))).toBe(true);
        expect(infoMessages.some((message) => message.includes("strategy=brightness only"))).toBe(true);
        expect(infoMessages.some((message) => message.includes("Capability discovery for"))).toBe(false);

        const verbose = createMockRuntime([dimmable], [], {logging: {level: "debug"}});
        await diagnosticsFor(verbose, "Dimmable Bulb", "cosmos");

        const debugMessages = verbose.logs.filter((entry) => entry.level === "debug").map((entry) => entry.message);
        expect(debugMessages.some((message) => message.includes("Capability discovery for 'Dimmable Bulb'"))).toBe(
            true,
        );
        expect(debugMessages.some((message) => message.includes("selected   brightness only"))).toBe(true);
    });

    it("answers a bare diagnostics query with discovery facts only", async () => {
        const hue = createNewHueBulb("0x01", "Hue A");

        const reply = await diagnosticsFor(createMockRuntime([hue]), "Hue A", true);

        expect(reply.effect).toBeUndefined();
        expect(reply.explanations).toHaveLength(1);
        expect(reply.explanations[0]?.resolution).toBeUndefined();
    });

    it("explains every member of a group rather than one member's view", async () => {
        const hue = createNewHueBulb("0x01", "Hue A");
        const dimmable = createBrightnessOnlyBulb("0x05", "Dimmable Bulb");
        const group = createMockGroup(7, "Living Room", [hue, dimmable]);
        const runtime = createMockRuntime([hue, dimmable], [group]);

        const reply = await diagnosticsFor(runtime, "Living Room", "cosmos");

        expect(reply.entity).toBe("Living Room");
        expect(reply.explanations.map((entry) => entry.capabilities.friendlyName)).toEqual([
            "Hue A",
            "Dimmable Bulb",
        ]);
        expect(reply.explanations.map((entry) => entry.resolution?.selectedStrategy)).toEqual([
            "native",
            "brightness_only",
        ]);
    });

    it("puts the failure reason in the info line, not only in the debug report", async () => {
        const hue = createNewHueBulb("0x01", "Hue A");
        const runtime = createMockRuntime([hue]);

        await diagnosticsFor(runtime, "Hue A", "cosmosz");

        const infoMessages = runtime.logs.filter((entry) => entry.level === "info").map((entry) => entry.message);
        expect(
            infoMessages.some((message) =>
                message.includes("strategy=none (Unsupported universal effect 'cosmosz'.)"),
            ),
        ).toBe(true);
    });

    it("logs a failed diagnostics reply instead of dropping it", async () => {
        const hue = createNewHueBulb("0x01", "Hue A");
        const runtime = createMockRuntime([hue]);
        const ext = createExtension(runtime);
        await ext.start();

        runtime.mqtt.publish = async () => {
            throw new Error("broker unavailable");
        };
        runtime.eventBus.emitMQTTMessage({
            topic: "zigbee2mqtt/Hue A/universal_effect",
            message: JSON.stringify({diagnostics: true}),
        });
        await new Promise((resolve) => setImmediate(resolve));

        const errors = runtime.logs.filter((entry) => entry.level === "error").map((entry) => entry.message);
        expect(errors).toHaveLength(1);
        expect(errors[0]).toContain("diagnostics reply");
        expect(errors[0]).toContain("broker unavailable");

        await ext.stop();
    });

    it("answers a query addressed to an endpoint for the whole device", async () => {
        const hue = createNewHueBulb("0x01", "Hue A");
        const runtime = createMockRuntime([hue]);
        const ext = createExtension(runtime);
        await ext.start();

        runtime.eventBus.emitMQTTMessage({
            topic: "zigbee2mqtt/Hue A/1/universal_effect",
            message: JSON.stringify({diagnostics: "cosmos"}),
        });
        await new Promise((resolve) => setImmediate(resolve));
        await ext.stop();

        const reply = runtime.publishedMqtt.find(
            (message) => message.topic === "zigbee2mqtt/Hue A/diagnostics",
        );
        expect(reply).toBeDefined();
        const parsed = JSON.parse(reply!.payload) as ReplyShape;
        expect(parsed.explanations).toHaveLength(1);
        expect(parsed.explanations[0]?.resolution?.selectedStrategy).toBe("native");
    });

    it("explains why an empty group has nothing to report", async () => {
        const group = createMockGroup(9, "Empty Group", []);
        const runtime = createMockRuntime([], [group]);

        const reply = await diagnosticsFor(runtime, "Empty Group", "cosmos");

        expect(reply.explanations).toEqual([]);
        expect(reply.reason).toContain("no member devices to explain");
        expect(runtime.logs.filter((entry) => entry.level === "error")).toEqual([]);
    });
});
