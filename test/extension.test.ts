import {readdirSync, readFileSync, statSync} from "node:fs";
import path from "node:path";
import {describe, expect, it} from "vitest";
import {UNIVERSAL_EFFECTS} from "../src/constants/index.js";
import UniversalLightEffectsExtension from "../src/index.js";
import {
    createIkeaRgbBulb,
    createLegacyHueBulb,
    createMockGroup,
    createMockRuntime,
    createNewHueBulb,
} from "./fixtures.js";

function listSourceFiles(dir: string): string[] {
    const entries = readdirSync(dir);
    const files: string[] = [];
    for (const entry of entries) {
        const full = path.join(dir, entry);
        if (statSync(full).isDirectory()) {
            files.push(...listSourceFiles(full));
        } else if (full.endsWith(".ts")) {
            files.push(full);
        }
    }
    return files;
}

describe("Zigbee2MQTT Extension Integration & No-Animation Verification (§14.6)", () => {
    it("keeps internal guard helpers out of the package entry point", async () => {
        const packageApi = await import("../src/index.js");
        expect(packageApi).not.toHaveProperty("isRecord");
        expect(packageApi).not.toHaveProperty("isFiniteNumber");
    });

    it("patches Home Assistant light discovery payloads without creating MQTT loops", async () => {
        const hue = createNewHueBulb("0x01", "living_room/lamp");
        const runtime = createMockRuntime([hue]);
        const ext = new UniversalLightEffectsExtension(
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
        await ext.start();

        const discoveryTopic = "homeassistant/light/0x01/light/config";
        const originalPayload = JSON.stringify({
            name: null,
            schema: "json",
            command_topic: "zigbee2mqtt/living_room/lamp/set",
            state_topic: "zigbee2mqtt/living_room/lamp",
            effect: true,
            effect_list: ["blink", "breathe"],
        });

        runtime.eventBus.emitMQTTMessagePublished({
            topic: discoveryTopic,
            payload: originalPayload,
        });

        // Wait for async listener microtask.
        await Promise.resolve();

        const patchedPublishes = runtime.publishedMqtt.filter((m) => m.topic === discoveryTopic);
        expect(patchedPublishes).toHaveLength(1);
        const parsed = JSON.parse(patchedPublishes[0]!.payload) as Record<string, unknown>;
        expect(parsed.command_topic).toBe("zigbee2mqtt/living_room/lamp/universal_effect");
        expect(parsed.effect).toBe(true);
        expect(parsed.effect_list).toEqual([...UNIVERSAL_EFFECTS]);

        // Empty removal payload must not be republished.
        runtime.eventBus.emitMQTTMessagePublished({
            topic: discoveryTopic,
            payload: "",
        });
        await Promise.resolve();
        expect(runtime.publishedMqtt.filter((m) => m.topic === discoveryTopic)).toHaveLength(1);

        await ext.stop();
    });

    it("translates universal effect requests, normalizes HA state, and preserves normal light commands", async () => {
        const legacyHue = createLegacyHueBulb("0x01", "living_room/lamp");
        const runtime = createMockRuntime([legacyHue], [], {
            palette_selection: {strategy: "first"},
        });
        const ext = new UniversalLightEffectsExtension(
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
        runtime.attachExtensionAdjuster((entity, message) => ext.adjustMessageBeforePublish(entity, message));
        await ext.start();

        // 1. User requests 'cosmos' via Home Assistant universal_effect command topic.
        runtime.eventBus.emitMQTTMessage({
            topic: "zigbee2mqtt/living_room/lamp/universal_effect",
            message: JSON.stringify({effect: "cosmos", rgb_color: [255, 0, 0]}),
        });
        await new Promise((resolve) => setImmediate(resolve));

        // Extension dispatched physical substitute 'candle' + explicit red to Z2M's standard /set topic.
        const dispatchedSet = runtime.emittedMqttMessages.find(
            (m) => m.topic === "zigbee2mqtt/living_room/lamp/set",
        );
        expect(dispatchedSet).toBeDefined();
        expect(JSON.parse(dispatchedSet!.message)).toEqual({
            state: "ON",
            effect: "candle",
            color: {r: 255, g: 0, b: 0},
            brightness: 178,
        });

        // 2. Bulb reports physical 'candle'; Home Assistant receives normalized 'cosmos',
        //    while Z2M's internal physical state cache retains 'candle'.
        const outgoing = await runtime.simulateEntityStatePublish(legacyHue, {state: "ON", effect: "candle"});
        expect(outgoing.effect).toBe("cosmos");
        expect(runtime.physicalStates.get(legacyHue.ID)?.effect).toBe("candle");

        // 3. Normal non-effect command (brightness change) forwards cleanly to /set and clears logical effect.
        runtime.eventBus.emitMQTTMessage({
            topic: "zigbee2mqtt/living_room/lamp/universal_effect",
            message: JSON.stringify({state: "ON", brightness: 120}),
        });
        await new Promise((resolve) => setImmediate(resolve));

        const forwardedNormal = runtime.emittedMqttMessages.filter(
            (m) => m.topic === "zigbee2mqtt/living_room/lamp/set",
        );
        expect(forwardedNormal).toHaveLength(2);
        expect(JSON.parse(forwardedNormal[1]!.message)).toEqual({state: "ON", brightness: 120});
        expect(ext.getLogicalStateStore().getDeviceState("0x01")?.requested_effect).toBeNull();

        // 4. Restarting the extension resets unconfirmed logical state cleanly.
        await ext.stop();
        await ext.start();
        expect(ext.getLogicalStateStore().getDeviceState("0x01")).toBeUndefined();
        await ext.stop();
    });

    it("handles availability offline messages and group universal effect requests end-to-end", async () => {
        const legacyHue = createLegacyHueBulb("0x01", "Hue A");
        const ikea = createIkeaRgbBulb("0x02", "IKEA B", []);
        const group = createMockGroup(5, "Living Room", [legacyHue, ikea]);
        const runtime = createMockRuntime([legacyHue, ikea], [group], {
            palette_selection: {strategy: "first"},
        });
        const ext = new UniversalLightEffectsExtension(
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
        await ext.start();

        // Mark IKEA B offline via Z2M availability topic.
        runtime.eventBus.emitMQTTMessagePublished({
            topic: "zigbee2mqtt/IKEA B/availability",
            payload: JSON.stringify({state: "offline"}),
        });
        await Promise.resolve();

        expect(ext.getLogicalStateStore().isDeviceAvailable("0x02")).toBe(false);

        runtime.eventBus.emitMQTTMessage({
            topic: "zigbee2mqtt/Living Room/universal_effect",
            message: JSON.stringify({effect: "cosmos"}),
        });
        await new Promise((resolve) => setImmediate(resolve));

        // Only Hue A receives a command; offline IKEA B does not.
        const setTopics = runtime.emittedMqttMessages
            .filter((m) => m.topic.endsWith("/set"))
            .map((m) => m.topic);
        expect(setTopics).toEqual(["zigbee2mqtt/Hue A/set"]);

        await ext.stop();
    });

    it("contains zero animation timers or periodic loops across the entire src/ tree (§14.6)", () => {
        const srcRoot = path.resolve(process.cwd(), "src");
        const files = listSourceFiles(srcRoot);
        expect(files.length).toBeGreaterThan(10);

        const forbiddenPatterns = [
            /\bsetInterval\s*\(/,
            /\bsetTimeout\s*\(/,
            /\brequestAnimationFrame\s*\(/,
        ];

        for (const file of files) {
            const content = readFileSync(file, "utf8");
            for (const pattern of forbiddenPatterns) {
                expect(content, `Forbidden timer/animation pattern ${pattern} found in ${file}`).not.toMatch(
                    pattern,
                );
            }
        }
    });
});
