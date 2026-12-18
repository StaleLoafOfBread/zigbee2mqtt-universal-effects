import {readdirSync, readFileSync, statSync} from "node:fs";
import path from "node:path";
import {describe, expect, it, vi} from "vitest";
import {EFFECT_CYCLE_TIMING, UNIVERSAL_EFFECTS} from "../src/constants/index.js";
import {
    createExtension,
    createIkeaRgbBulb,
    createLegacyHueBulb,
    createMockGroup,
    createMockRuntime,
    createNewHueBulb,
    type MockRuntime,
} from "./fixtures.js";

function errorLogs(runtime: MockRuntime): string[] {
    return runtime.logs.filter((entry) => entry.level === "error").map((entry) => entry.message);
}

/**
 * Fires a hook that is expected to fail, then asserts exactly one error line names the handler,
 * what it was working on, and why it failed.
 */
async function expectSingleFailure(
    runtime: MockRuntime,
    emit: () => void,
    expected: {readonly description: string; readonly context: string; readonly reason: string},
): Promise<void> {
    emit();
    await new Promise((resolve) => setImmediate(resolve));

    const errors = errorLogs(runtime);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain(`Failed to handle ${expected.description} for '${expected.context}'`);
    expect(errors[0]).toContain(expected.reason);
}

function failPublishes(runtime: MockRuntime, message: string): void {
    runtime.mqtt.publish = async () => {
        throw new Error(message);
    };
}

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

describe("Zigbee2MQTT Extension Integration & No-Animation Verification", () => {
    it("keeps internal guard helpers out of the package entry point", async () => {
        const packageApi = await import("../src/index.js");
        expect(packageApi).not.toHaveProperty("isRecord");
        expect(packageApi).not.toHaveProperty("isFiniteNumber");
    });

    it("patches Home Assistant light discovery payloads without creating MQTT loops", async () => {
        const hue = createNewHueBulb("0x01", "living_room/lamp");
        const runtime = createMockRuntime([hue]);
        const ext = createExtension(runtime);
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
        // Vendor effects stay available: only the missing universal ones are appended.
        const nativeEffects = ["blink", "breathe"];
        expect(parsed.effect_list).toEqual([
            ...nativeEffects,
            ...UNIVERSAL_EFFECTS.filter((effect) => !nativeEffects.includes(effect)),
        ]);

        // Re-publishing the patched config must not start an MQTT loop.
        runtime.eventBus.emitMQTTMessagePublished({
            topic: discoveryTopic,
            payload: patchedPublishes[0]!.payload,
        });
        await Promise.resolve();
        expect(runtime.publishedMqtt.filter((m) => m.topic === discoveryTopic)).toHaveLength(1);

        // Empty removal payload must not be republished.
        runtime.eventBus.emitMQTTMessagePublished({
            topic: discoveryTopic,
            payload: "",
        });
        await Promise.resolve();
        expect(runtime.publishedMqtt.filter((m) => m.topic === discoveryTopic)).toHaveLength(1);

        await ext.stop();
    });

    it("republishes the patched discovery config after Zigbee2MQTT's own publish", async () => {
        const hue = createNewHueBulb("0x01", "hue_lamp");
        const runtime = createMockRuntime([hue]);
        const ext = createExtension(runtime);
        await ext.start();

        const order: string[] = [];
        const publish = runtime.mqtt.publish;
        runtime.mqtt.publish = async (topic, payload, options) => {
            order.push(`patched:${topic}`);
            await publish(topic, payload, options);
        };

        const relativeTopic = "light/0x01/light/config";
        const discoveryTopic = `homeassistant/${relativeTopic}`;
        const originalPayload = JSON.stringify({
            schema: "json",
            command_topic: "zigbee2mqtt/hue_lamp/set",
            effect: true,
            effect_list: ["blink"],
        });

        // Mirrors lib/mqtt.ts, which emits the event before handing the payload to the client:
        // the original retained config is on the wire after the listener returns.
        runtime.eventBus.emitMQTTMessagePublished({topic: discoveryTopic, payload: originalPayload});
        order.push(`original:${discoveryTopic}`);

        await new Promise((resolve) => setImmediate(resolve));

        // The patched payload must be the one that lands last on the retained topic.
        expect(order).toEqual([`original:${discoveryTopic}`, `patched:${relativeTopic}`]);

        await ext.stop();
    });

    it("leaves a Hue effect list untouched when every universal effect is already present", async () => {
        const hue = createNewHueBulb("0x01", "hue_lamp");
        const runtime = createMockRuntime([hue]);
        const ext = createExtension(runtime);
        await ext.start();

        const discoveryTopic = "homeassistant/light/0x01/light/config";
        const hueEffectList = [
            ...UNIVERSAL_EFFECTS,
            "channel_change",
            "finish_effect",
            "stop_effect",
            "stop_hue_effect",
        ];
        runtime.eventBus.emitMQTTMessagePublished({
            topic: discoveryTopic,
            payload: JSON.stringify({
                schema: "json",
                command_topic: "zigbee2mqtt/hue_lamp/set",
                effect: true,
                effect_list: hueEffectList,
            }),
        });
        await Promise.resolve();

        const published = runtime.publishedMqtt.filter((message) => message.topic === discoveryTopic);
        expect(published).toHaveLength(1);
        const parsed = JSON.parse(published[0]!.payload) as Record<string, unknown>;
        expect(parsed.command_topic).toBe("zigbee2mqtt/hue_lamp/universal_effect");
        expect(parsed.effect_list).toEqual(hueEffectList);

        await ext.stop();
    });

    it("keeps a group's vendor effects while adding the universal list", async () => {
        const hue = createNewHueBulb("0x01", "hue_lamp");
        const group = createMockGroup(1, "family_room", [hue]);
        const runtime = createMockRuntime([hue], [group]);
        const ext = createExtension(runtime);
        await ext.start();

        const discoveryTopic = "homeassistant/light/family_room/light/config";
        const groupEffectList = ["stop_hue_effect", "channel_change", "colorloop"];
        runtime.eventBus.emitMQTTMessagePublished({
            topic: discoveryTopic,
            payload: JSON.stringify({
                schema: "json",
                command_topic: "zigbee2mqtt/family_room/set",
                effect: true,
                effect_list: groupEffectList,
            }),
        });
        await Promise.resolve();

        const published = runtime.publishedMqtt.filter((message) => message.topic === discoveryTopic);
        expect(published).toHaveLength(1);
        const parsed = JSON.parse(published[0]!.payload) as Record<string, unknown>;
        expect(parsed.command_topic).toBe("zigbee2mqtt/family_room/universal_effect");
        expect(parsed.effect_list).toEqual([
            ...groupEffectList,
            ...UNIVERSAL_EFFECTS.filter((effect) => !groupEffectList.includes(effect)),
        ]);

        await ext.stop();
    });

    it("patches retained light discovery configs when they arrive on the discovery topic", async () => {
        const hue = createNewHueBulb("0x01", "hue_lamp");
        const runtime = createMockRuntime([hue]);
        const ext = createExtension(runtime);
        await ext.start();

        expect(runtime.subscribedTopics).toContain("homeassistant/light/+/+/config");

        const discoveryTopic = "homeassistant/light/0x01/light/config";
        runtime.eventBus.emitMQTTMessage({
            topic: discoveryTopic,
            message: JSON.stringify({
                schema: "json",
                command_topic: "zigbee2mqtt/hue_lamp/set",
                effect: true,
                effect_list: ["blink", "breathe"],
            }),
        });
        await Promise.resolve();

        const published = runtime.publishedMqtt.filter((message) => message.topic === discoveryTopic);
        expect(published).toHaveLength(1);
        const parsed = JSON.parse(published[0]!.payload) as Record<string, unknown>;
        expect(parsed.command_topic).toBe("zigbee2mqtt/hue_lamp/universal_effect");
        expect(parsed.effect_list).toEqual([
            "blink",
            "breathe",
            ...UNIVERSAL_EFFECTS.filter((effect) => effect !== "blink" && effect !== "breathe"),
        ]);
        expect(published[0]!.options?.clientOptions).toMatchObject({retain: true, qos: 1});

        await ext.stop();
    });

    it("patches a retained group discovery config", async () => {
        const hue = createNewHueBulb("0x01", "hue_lamp");
        const group = createMockGroup(1, "family_room", [hue]);
        const runtime = createMockRuntime([hue], [group]);
        const ext = createExtension(runtime);
        await ext.start();

        const discoveryTopic = "homeassistant/light/family_room/light/config";
        runtime.eventBus.emitMQTTMessage({
            topic: discoveryTopic,
            message: JSON.stringify({
                schema: "json",
                command_topic: "zigbee2mqtt/family_room/set",
                effect: true,
                effect_list: ["stop_hue_effect"],
            }),
        });
        await Promise.resolve();

        const published = runtime.publishedMqtt.filter((message) => message.topic === discoveryTopic);
        expect(published).toHaveLength(1);
        const parsed = JSON.parse(published[0]!.payload) as Record<string, unknown>;
        expect(parsed.command_topic).toBe("zigbee2mqtt/family_room/universal_effect");
        expect(parsed.effect_list).toEqual(expect.arrayContaining(["stop_hue_effect", ...UNIVERSAL_EFFECTS]));

        await ext.stop();
    });

    it("does not republish a retained discovery config that is already patched", async () => {
        const hue = createNewHueBulb("0x01", "hue_lamp");
        const runtime = createMockRuntime([hue]);
        const ext = createExtension(runtime);
        await ext.start();

        const discoveryTopic = "homeassistant/light/0x01/light/config";
        runtime.eventBus.emitMQTTMessage({
            topic: discoveryTopic,
            message: JSON.stringify({
                schema: "json",
                command_topic: "zigbee2mqtt/hue_lamp/universal_effect",
                effect: true,
                effect_list: [...UNIVERSAL_EFFECTS],
            }),
        });
        await Promise.resolve();

        expect(runtime.publishedMqtt.filter((message) => message.topic === discoveryTopic)).toHaveLength(0);

        await ext.stop();
    });

    it("leaves the retained config of an unknown entity for Zigbee2MQTT to clean up", async () => {
        const hue = createNewHueBulb("0x01", "hue_lamp");
        const runtime = createMockRuntime([hue]);
        const ext = createExtension(runtime);
        await ext.start();

        runtime.eventBus.emitMQTTMessage({
            topic: "homeassistant/light/0x99/light/config",
            message: JSON.stringify({
                schema: "json",
                command_topic: "zigbee2mqtt/removed_lamp/set",
                effect: true,
                effect_list: ["blink"],
            }),
        });
        await Promise.resolve();

        expect(runtime.publishedMqtt).toHaveLength(0);

        await ext.stop();
    });

    it("ignores retained discovery configs that are not lights", async () => {
        const hue = createNewHueBulb("0x01", "hue_lamp");
        const runtime = createMockRuntime([hue]);
        const ext = createExtension(runtime);
        await ext.start();

        runtime.eventBus.emitMQTTMessage({
            topic: "homeassistant/sensor/0x01/temperature/config",
            message: JSON.stringify({command_topic: "zigbee2mqtt/hue_lamp/set", effect: true, effect_list: []}),
        });
        await Promise.resolve();

        expect(runtime.publishedMqtt).toHaveLength(0);

        await ext.stop();
    });

    it("translates universal effect requests, normalizes HA state, and preserves normal light commands", async () => {
        const legacyHue = createLegacyHueBulb("0x01", "living_room/lamp");
        const runtime = createMockRuntime([legacyHue], [], {
            palette_selection: {strategy: "first"},
        });
        const ext = createExtension(runtime);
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

        // 3. Brightness-only command forwards cleanly to /set while keeping the logical effect alive.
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
        expect(ext.getLogicalStateStore().getDeviceState("0x01")?.requested_effect).toBe("cosmos");
        expect(ext.getLogicalStateStore().getDeviceState("0x01")?.selected_brightness).toBe(120);

        // 4. Manual colour command forwards cleanly to /set and clears the logical effect.
        runtime.eventBus.emitMQTTMessage({
            topic: "zigbee2mqtt/living_room/lamp/universal_effect",
            message: JSON.stringify({state: "ON", color: {r: 255, g: 0, b: 0}}),
        });
        await new Promise((resolve) => setImmediate(resolve));

        expect(ext.getLogicalStateStore().getDeviceState("0x01")?.requested_effect).toBeNull();

        // 5. Restarting the extension resets unconfirmed logical state cleanly.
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
        const ext = createExtension(runtime);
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

    it("translates a universal effect that arrives on the standard set topic", async () => {
        // A Home Assistant entity still holding an unpatched discovery config, or a direct MQTT
        // publish, sends the effect to /set, where the converter only knows its own effect values.
        const ikea = createIkeaRgbBulb("0x02", "IKEA B", []);
        const runtime = createMockRuntime([ikea], [], {
            palette_selection: {strategy: "first"},
        });
        const ext = createExtension(runtime);
        await ext.start();

        runtime.eventBus.emitMQTTMessage({
            topic: "zigbee2mqtt/IKEA B/set",
            message: JSON.stringify({state: "ON", effect: "cosmos"}),
        });
        await new Promise((resolve) => setImmediate(resolve));

        // The fixture records the incoming publish too; the last entry is the translated command,
        // and its own dispatch is consumed internally instead of being translated a second time.
        const dispatched = runtime.emittedMqttMessages.filter((m) => m.topic === "zigbee2mqtt/IKEA B/set");
        expect(dispatched).toHaveLength(2);
        expect(JSON.parse(dispatched.at(-1)!.message)).toEqual({
            state: "ON",
            color: {r: 46, g: 0, b: 165},
            brightness: 178,
        });

        await ext.stop();
    });

    it("stops every member's palette cycle when a plain group /set command arrives", async () => {
        // Only the dwell timers are faked; the event bus reaches the handlers through setImmediate.
        vi.useFakeTimers({toFake: ["setTimeout", "clearTimeout"]});
        try {
            const hueA = createNewHueBulb("0x01", "Hue A");
            const hueB = createNewHueBulb("0x02", "Hue B");
            const room = createMockGroup(7, "Living Room", [hueA, hueB]);
            const runtime = createMockRuntime([hueA, hueB], [room], {
                palette_selection: {strategy: "first"},
            });
            const ext = createExtension(runtime);
            await ext.start();

            runtime.eventBus.emitMQTTMessage({
                topic: "zigbee2mqtt/Living Room/universal_effect",
                message: JSON.stringify({effect: "christmas"}),
            });
            await new Promise((resolve) => setImmediate(resolve));

            // Only palette steps carry a colour; the incoming group command itself is recorded too.
            const paletteSteps = (): string[] =>
                runtime.emittedMqttMessages
                    .filter((message) => message.topic.endsWith("/set"))
                    .filter((message) => JSON.parse(message.message).color !== undefined)
                    .map((message) => message.topic);
            const afterRequest = paletteSteps().length;
            expect(afterRequest).toBeGreaterThan(0);

            // A plain group command, such as the user dimming or setting a colour temperature,
            // leaves the effect: no member may fire another palette step afterwards.
            runtime.eventBus.emitMQTTMessage({
                topic: "zigbee2mqtt/Living Room/set",
                message: JSON.stringify({state: "ON", brightness: 254, color_temp: 318}),
            });
            await new Promise((resolve) => setImmediate(resolve));

            await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.MAX_DWELL_MS * 2);
            expect(paletteSteps()).toHaveLength(afterRequest);

            await ext.stop();
        } finally {
            vi.clearAllTimers();
            vi.useRealTimers();
        }
    });

    it("keeps palette cycles running on brightness commands with updated brightness and stops them on colour commands", async () => {
        vi.useFakeTimers({toFake: ["setTimeout", "clearTimeout"]});
        try {
            const hueA = createNewHueBulb("0x01", "Hue A");
            const hueB = createNewHueBulb("0x02", "Hue B");
            const room = createMockGroup(7, "Living Room", [hueA, hueB]);
            const runtime = createMockRuntime([hueA, hueB], [room], {
                palette_selection: {strategy: "first"},
            });
            const ext = createExtension(runtime);
            await ext.start();

            runtime.eventBus.emitMQTTMessage({
                topic: "zigbee2mqtt/Living Room/universal_effect",
                message: JSON.stringify({effect: "christmas"}),
            });
            await new Promise((resolve) => setImmediate(resolve));

            const paletteSteps = (): Array<Record<string, unknown>> =>
                runtime.emittedMqttMessages
                    .filter((message) => message.topic.endsWith("/set"))
                    .map((message) => JSON.parse(message.message) as Record<string, unknown>)
                    .filter((payload) => payload.color !== undefined);
            const afterRequest = paletteSteps().length;
            expect(afterRequest).toBeGreaterThan(0);

            // Home Assistant sends a plain brightness command to the patched command topic.
            runtime.eventBus.emitMQTTMessage({
                topic: "zigbee2mqtt/Living Room/universal_effect",
                message: JSON.stringify({state: "ON", brightness: 120}),
            });
            await new Promise((resolve) => setImmediate(resolve));

            const forwarded = runtime.emittedMqttMessages.filter(
                (message) => message.topic === "zigbee2mqtt/Living Room/set",
            );
            expect(JSON.parse(forwarded.at(-1)!.message)).toEqual({state: "ON", brightness: 120});

            // Cycle continues and subsequent ticks carry the updated brightness.
            await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.MAX_DWELL_MS + 100);
            const afterBrightnessSteps = paletteSteps();
            expect(afterBrightnessSteps.length).toBeGreaterThan(afterRequest);
            expect(afterBrightnessSteps.at(-1)?.brightness).toBe(120);

            // A manual colour command stops every member's palette cycle.
            runtime.eventBus.emitMQTTMessage({
                topic: "zigbee2mqtt/Living Room/universal_effect",
                message: JSON.stringify({state: "ON", color: {r: 255, g: 255, b: 255}}),
            });
            await new Promise((resolve) => setImmediate(resolve));
            const countBeforeAdvance = paletteSteps().length;

            await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.MAX_DWELL_MS * 2);
            expect(paletteSteps()).toHaveLength(countBeforeAdvance);

            await ext.stop();
        } finally {
            vi.clearAllTimers();
            vi.useRealTimers();
        }
    });

    it("translates effect 'none' and 'off' to a device's supported stop_effect value", async () => {
        const nightlight = createIkeaRgbBulb("0x01", "Nightlight", [
            "blink",
            "breathe",
            "okay",
            "channel_change",
            "finish_effect",
            "stop_effect",
        ]);
        const hue = createIkeaRgbBulb("0x02", "Hue Lamp", ["stop_hue_effect", "candle"]);
        const runtime = createMockRuntime([nightlight, hue]);
        const ext = createExtension(runtime);
        await ext.start();

        runtime.eventBus.emitMQTTMessage({
            topic: "zigbee2mqtt/Nightlight/universal_effect",
            message: JSON.stringify({effect: "none"}),
        });
        runtime.eventBus.emitMQTTMessage({
            topic: "zigbee2mqtt/Hue Lamp/universal_effect",
            message: JSON.stringify({effect: "off"}),
        });
        await new Promise((resolve) => setImmediate(resolve));

        const nightlightSet = runtime.emittedMqttMessages.filter(
            (message) => message.topic === "zigbee2mqtt/Nightlight/set",
        );
        const hueSet = runtime.emittedMqttMessages.filter(
            (message) => message.topic === "zigbee2mqtt/Hue Lamp/set",
        );
        expect(nightlightSet.map((message) => JSON.parse(message.message))).toEqual([{effect: "stop_effect"}]);
        expect(hueSet.map((message) => JSON.parse(message.message))).toEqual([{effect: "stop_hue_effect"}]);

        await ext.stop();
    });

    it("strips unsupported stop effects on devices without native effects and keeps other properties", async () => {
        const plainLight = createIkeaRgbBulb("0x01", "Plain Light", []);
        const runtime = createMockRuntime([plainLight]);
        runtime.physicalStates.set(plainLight.ID, {state: "ON", brightness: 200});
        const ext = createExtension(runtime);
        await ext.start();

        runtime.eventBus.emitMQTTMessage({
            topic: "zigbee2mqtt/Plain Light/universal_effect",
            message: JSON.stringify({effect: "off"}),
        });
        await new Promise((resolve) => setImmediate(resolve));

        expect(runtime.emittedMqttMessages.filter((message) => message.topic === "zigbee2mqtt/Plain Light/set")).toEqual(
            [],
        );
        expect(runtime.publishedMqtt.some((entry) => entry.topic === "zigbee2mqtt/Plain Light")).toBe(true);

        runtime.eventBus.emitMQTTMessage({
            topic: "zigbee2mqtt/Plain Light/universal_effect",
            message: JSON.stringify({effect: "off", brightness: 128}),
        });
        await new Promise((resolve) => setImmediate(resolve));

        const setMessages = runtime.emittedMqttMessages.filter(
            (message) => message.topic === "zigbee2mqtt/Plain Light/set",
        );
        expect(setMessages.map((message) => JSON.parse(message.message))).toEqual([{brightness: 128}]);

        await ext.stop();
    });

    it("forwards per-member stop effects when a group has mixed stop-effect support", async () => {
        const nightlight = createIkeaRgbBulb("0x01", "Nightlight", ["blink", "finish_effect", "stop_effect"]);
        const hue = createIkeaRgbBulb("0x02", "Hue Lamp", ["stop_hue_effect", "candle"]);
        const room = createMockGroup(12, "Mixed Room", [nightlight, hue]);
        const runtime = createMockRuntime([nightlight, hue], [room]);
        const ext = createExtension(runtime);
        await ext.start();

        runtime.eventBus.emitMQTTMessage({
            topic: "zigbee2mqtt/Mixed Room/universal_effect",
            message: JSON.stringify({effect: "off"}),
        });
        await new Promise((resolve) => setImmediate(resolve));

        const groupSets = runtime.emittedMqttMessages.filter(
            (message) => message.topic === "zigbee2mqtt/Mixed Room/set",
        );
        const nightlightSet = runtime.emittedMqttMessages.filter(
            (message) => message.topic === "zigbee2mqtt/Nightlight/set",
        );
        const hueSet = runtime.emittedMqttMessages.filter(
            (message) => message.topic === "zigbee2mqtt/Hue Lamp/set",
        );
        expect(groupSets).toEqual([]);
        expect(nightlightSet.map((message) => JSON.parse(message.message))).toEqual([{effect: "stop_effect"}]);
        expect(hueSet.map((message) => JSON.parse(message.message))).toEqual([{effect: "stop_hue_effect"}]);

        await ext.stop();
    });

    it("sends one group stop command when off or unavailable members cause mixed stop-effect support", async () => {
        const hueA = createNewHueBulb("0x01", "Hue A");
        const hueB = createNewHueBulb("0x02", "Hue B");
        const nightlightOff = createIkeaRgbBulb("0x03", "Nightlight Off", ["blink", "finish_effect", "stop_effect"]);
        const nightlightOffline = createIkeaRgbBulb("0x04", "Nightlight Offline", ["blink", "finish_effect", "stop_effect"]);
        const home = createMockGroup(1, "Home", [hueA, hueB, nightlightOff, nightlightOffline]);
        const runtime = createMockRuntime([hueA, hueB, nightlightOff, nightlightOffline], [home]);
        runtime.physicalStates.set(hueA.ID, {state: "ON"});
        runtime.physicalStates.set(hueB.ID, {state: "ON"});
        runtime.physicalStates.set(nightlightOff.ID, {state: "OFF"});
        runtime.physicalStates.set(nightlightOffline.ID, {state: "ON"});

        const ext = createExtension(runtime);
        await ext.start();

        // Mark the fourth member offline via Z2M availability topic.
        runtime.eventBus.emitMQTTMessage({
            topic: "zigbee2mqtt/Nightlight Offline/availability",
            message: "offline",
        });
        await Promise.resolve();

        runtime.eventBus.emitMQTTMessage({
            topic: "zigbee2mqtt/Home/universal_effect",
            message: JSON.stringify({effect: "none"}),
        });
        await new Promise((resolve) => setImmediate(resolve));

        const groupSets = runtime.emittedMqttMessages.filter((message) => message.topic === "zigbee2mqtt/Home/set");
        const deviceSets = runtime.emittedMqttMessages.filter(
            (message) => message.topic.endsWith("/set") && message.topic !== "zigbee2mqtt/Home/set",
        );
        expect(groupSets.map((message) => JSON.parse(message.message))).toEqual([{effect: "none"}]);
        expect(deviceSets).toEqual([]);

        await ext.stop();
    });

    it("uses a single group stop for the majority and unicasts only to active minority members", async () => {
        const hueA = createNewHueBulb("0x01", "Hue A");
        const hueB = createNewHueBulb("0x02", "Hue B");
        const nightlightOn = createIkeaRgbBulb("0x03", "Nightlight On", ["blink", "finish_effect", "stop_effect"]);
        const home = createMockGroup(1, "Home", [hueA, hueB, nightlightOn]);
        const runtime = createMockRuntime([hueA, hueB, nightlightOn], [home]);
        runtime.physicalStates.set(hueA.ID, {state: "ON"});
        runtime.physicalStates.set(hueB.ID, {state: "ON"});
        runtime.physicalStates.set(nightlightOn.ID, {state: "ON"});

        const ext = createExtension(runtime);
        await ext.start();

        runtime.eventBus.emitMQTTMessage({
            topic: "zigbee2mqtt/Home/universal_effect",
            message: JSON.stringify({effect: "none"}),
        });
        await new Promise((resolve) => setImmediate(resolve));

        const groupSets = runtime.emittedMqttMessages.filter((message) => message.topic === "zigbee2mqtt/Home/set");
        const nightlightSet = runtime.emittedMqttMessages.filter(
            (message) => message.topic === "zigbee2mqtt/Nightlight On/set",
        );
        const hueSets = runtime.emittedMqttMessages.filter(
            (message) => message.topic === "zigbee2mqtt/Hue A/set" || message.topic === "zigbee2mqtt/Hue B/set",
        );

        expect(groupSets.map((message) => JSON.parse(message.message))).toEqual([{effect: "none"}]);
        expect(nightlightSet.map((message) => JSON.parse(message.message))).toEqual([{effect: "stop_effect"}]);
        expect(hueSets).toEqual([]);

        await ext.stop();
    });

    it("keeps cycling a group member that was running a native effect when the request arrived", async () => {
        vi.useFakeTimers({toFake: ["setTimeout", "clearTimeout"]});
        try {
            const deskLamp = createNewHueBulb("0x001788010bb15a32", "Desk Lamp");
            const ceiling = createNewHueBulb("0x001788010bb1957d", "Office Ceiling");
            const office = createMockGroup(5, "Office", [deskLamp, ceiling]);
            const runtime = createMockRuntime([deskLamp, ceiling], [office], {
                palette_selection: {strategy: "random"},
            });
            // Distinct per-device start colours keep the two bulbs on separate commands, as they are
            // on real hardware, instead of collapsing into one groupcast.
            const random = vi.spyOn(Math, "random");
            random.mockReturnValueOnce(0).mockReturnValueOnce(0.99);
            // The desk lamp was running the bulb's own sunbeam effect when the request arrived.
            runtime.physicalStates.set(deskLamp.ID, {
                state: "ON",
                effect: "sunbeam",
                brightness: 254,
                color: {h: 31, hue: 31, s: 85, saturation: 85, x: 0.2195, y: 0.2472},
                color_mode: "xy",
                color_temp: 389,
            });
            runtime.physicalStates.set(ceiling.ID, {
                state: "ON",
                effect: "none",
                brightness: 254,
                color_mode: "color_temp",
                color_temp: 389,
            });

            const ext = createExtension(runtime);
            await ext.start();

            runtime.eventBus.emitMQTTMessage({
                topic: "zigbee2mqtt/Office/universal_effect",
                message: JSON.stringify({effect: "christmas"}),
            });
            await new Promise((resolve) => setImmediate(resolve));
            random.mockRestore();

            // The reports Zigbee2MQTT really publishes: the stale native effect first, then the stop
            // value once the bulb has applied our command.
            await runtime.simulateEntityStatePublish(deskLamp, {
                state: "ON",
                effect: "sunbeam",
                brightness: 254,
                color: {h: 31, hue: 31, s: 85, saturation: 85, x: 0.2195, y: 0.2472},
                color_mode: "xy",
                color_temp: 389,
            });
            await runtime.simulateEntityStatePublish(deskLamp, {
                state: "ON",
                effect: "none",
                brightness: 254,
                color: {h: 0, hue: 0, s: 98, saturation: 98, x: 0.6795, y: 0.301},
                color_mode: "xy",
                color_temp: 179,
            });

            const deskSteps = (): number =>
                runtime.emittedMqttMessages.filter((message) => message.topic === "zigbee2mqtt/Desk Lamp/set")
                    .length;
            const before = deskSteps();
            await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.MAX_DWELL_MS * 2);
            expect(deskSteps()).toBeGreaterThan(before);

            await ext.stop();
        } finally {
            vi.clearAllTimers();
            vi.useRealTimers();
        }
    });

    it("logs a thrown publish from the deduplicated-report path instead of dropping it", async () => {
        const hue = createNewHueBulb("0x01", "Hue A");
        const runtime = createMockRuntime([hue]);
        runtime.physicalStates.set(hue.ID, {state: "ON", effect: "cosmos"});
        failPublishes(runtime, "broker unavailable");

        const ext = createExtension(runtime);
        await ext.start();

        // The request was fully deduplicated, so reporting logical state is the only publish left.
        await expectSingleFailure(
            runtime,
            () =>
                runtime.eventBus.emitMQTTMessage({
                    topic: "zigbee2mqtt/Hue A/universal_effect",
                    message: JSON.stringify({effect: "cosmos"}),
                }),
            {
                description: "MQTT message",
                context: "zigbee2mqtt/Hue A/universal_effect",
                reason: "broker unavailable",
            },
        );

        await ext.stop();
    });

    it("logs a thrown republish of a discovery payload and keeps handling later messages", async () => {
        const hue = createNewHueBulb("0x01", "Hue A");
        const runtime = createMockRuntime([hue]);
        const originalPublish = runtime.mqtt.publish;
        failPublishes(runtime, "broker unavailable");

        const ext = createExtension(runtime);
        await ext.start();

        const discoveryPayload = JSON.stringify({command_topic: "zigbee2mqtt/Hue A/set"});
        await expectSingleFailure(
            runtime,
            () =>
                runtime.eventBus.emitMQTTMessagePublished({
                    topic: "homeassistant/light/0x01/light/config",
                    payload: discoveryPayload,
                }),
            {
                description: "published message",
                context: "homeassistant/light/0x01/light/config",
                reason: "broker unavailable",
            },
        );

        // Containment: the extension still handles the next discovery message once publishing works.
        runtime.mqtt.publish = originalPublish;
        runtime.eventBus.emitMQTTMessagePublished({
            topic: "homeassistant/light/0x02/light/config",
            payload: discoveryPayload,
        });
        await new Promise((resolve) => setImmediate(resolve));

        expect(runtime.publishedMqtt.map((message) => message.topic)).toContain(
            "homeassistant/light/0x02/light/config",
        );

        await ext.stop();
    });

    it("logs a thrown normalization hook instead of aborting the state publication", async () => {
        const hue = createNewHueBulb("0x01", "Hue A");
        const group = createMockGroup(7, "Living Room", [hue]);
        group.membersDevices = () => {
            throw new Error("group membership unavailable");
        };
        const runtime = createMockRuntime([hue], [group]);
        const ext = createExtension(runtime);
        await ext.start();

        await expectSingleFailure(
            runtime,
            () => ext.adjustMessageBeforePublish(group, {state: "ON"}),
            {
                description: "message normalization",
                context: "Living Room",
                reason: "group membership unavailable",
            },
        );

        await ext.stop();
    });

    it("logs a thrown state-change handler instead of letting it escape the event bus", async () => {
        const hue = createNewHueBulb("0x01", "Hue A");
        const runtime = createMockRuntime([hue]);
        (hue as unknown as {isDevice: () => boolean}).isDevice = () => {
            throw new Error("device state unavailable");
        };

        const ext = createExtension(runtime);
        await ext.start();

        await expectSingleFailure(
            runtime,
            () => runtime.eventBus.emitStateChange({entity: hue, from: {}, to: {state: "ON"}, update: {state: "ON"}}),
            {
                description: "state change",
                context: "Hue A",
                reason: "device state unavailable",
            },
        );

        await ext.stop();
    });

    it("logs a thrown lifecycle hook instead of letting it escape the event bus", async () => {
        const hue = createNewHueBulb("0x01", "Hue A");
        const runtime = createMockRuntime([hue]);
        const ext = createExtension(runtime);
        await ext.start();

        (hue as unknown as {isDevice: () => boolean}).isDevice = () => {
            throw new Error("entity registry unavailable");
        };

        await expectSingleFailure(runtime, () => runtime.eventBus.emitEntityRemoved({entity: hue}), {
            description: "entity removal",
            context: "Hue A",
            reason: "entity registry unavailable",
        });

        await ext.stop();
    });

    it("confines animation timers to the christmas scheduler across the src/ tree", () => {
        const srcRoot = path.resolve(process.cwd(), "src");
        const files = listSourceFiles(srcRoot);
        expect(files.length).toBeGreaterThan(10);

        const forbiddenPatterns = [
            /\bsetInterval\s*\(/,
            /\bsetTimeout\s*\(/,
            /\brequestAnimationFrame\s*\(/,
        ];
        const allowedTimerOwner = path.join(srcRoot, "execution", "palette-cycle.ts");

        const offenders = files.filter((file) => {
            const content = readFileSync(file, "utf8");
            return forbiddenPatterns.some((pattern) => pattern.test(content));
        });

        // Only the animated palette effects cycle over time: every other effect is one static
        // command, and this asserts the timer exception cannot spread beyond its single module.
        expect(offenders).toEqual([allowedTimerOwner]);
    });

    it("exposes effect cycle timing attributes in adjustMessageBeforePublish and discovery config", async () => {
        const hue = createNewHueBulb("0x01", "living_room/lamp");
        const runtime = createMockRuntime([hue]);
        const ext = createExtension(runtime);
        await ext.start();

        // Discovery patches json_attributes_topic and json_attributes_template when state_topic is present.
        const discoveryTopic = "homeassistant/light/0x01/light/config";
        runtime.eventBus.emitMQTTMessagePublished({
            topic: discoveryTopic,
            payload: JSON.stringify({
                schema: "json",
                command_topic: "zigbee2mqtt/living_room/lamp/set",
                state_topic: "zigbee2mqtt/living_room/lamp",
                effect: true,
                effect_list: ["blink"],
            }),
        });
        await Promise.resolve();
        const patched = JSON.parse(
            runtime.publishedMqtt.find((m) => m.topic === discoveryTopic)!.payload,
        ) as Record<string, unknown>;
        expect(patched.json_attributes_topic).toBe("zigbee2mqtt/living_room/lamp");
        expect(typeof patched.json_attributes_template).toBe("string");
        expect(String(patched.json_attributes_template)).toContain("effect_dwell_seconds");
        expect(String(patched.json_attributes_template)).toContain("effect_transition_seconds");
        expect(String(patched.json_attributes_template)).toContain("effect_next_change");

        // When idle, timing attributes are cleared to null.
        const idleOutgoing: Record<string, unknown> = {state: "ON"};
        ext.adjustMessageBeforePublish(hue, idleOutgoing);
        expect(idleOutgoing.effect_dwell_seconds).toBeNull();
        expect(idleOutgoing.effect_transition_seconds).toBeNull();
        expect(idleOutgoing.effect_next_change).toBeNull();

        // Start an animated cycle and verify timing attributes are populated.
        runtime.eventBus.emitMQTTMessage({
            topic: "zigbee2mqtt/living_room/lamp/universal_effect",
            message: JSON.stringify({effect: "christmas"}),
        });
        await new Promise((resolve) => setImmediate(resolve));

        const activeOutgoing: Record<string, unknown> = {state: "ON", effect: "none"};
        ext.adjustMessageBeforePublish(hue, activeOutgoing);
        expect(typeof activeOutgoing.effect_dwell_seconds).toBe("number");
        expect(typeof activeOutgoing.effect_transition_seconds).toBe("number");
        expect(typeof activeOutgoing.effect_next_change).toBe("string");
        expect(Number.isNaN(Date.parse(String(activeOutgoing.effect_next_change)))).toBe(false);

        await ext.stop();
    });

    it("preserves hanukkah and cycle timing after a follow-up brightness-only command", async () => {
        vi.useFakeTimers({toFake: ["setTimeout", "clearTimeout"]});
        try {
            const hue = createNewHueBulb("0x01", "Kitchen Table 01");
            const runtime = createMockRuntime([hue]);
            const ext = createExtension(runtime);
            await ext.start();

            runtime.eventBus.emitMQTTMessage({
                topic: "zigbee2mqtt/Kitchen Table 01/universal_effect",
                message: JSON.stringify({effect: "hanukkah"}),
            });
            await new Promise((resolve) => setImmediate(resolve));

            // Bulb reports no native effect running.
            await runtime.simulateEntityStatePublish(hue, {state: "ON", effect: "none"});

            // Brightness-only verification command arrives ~4 seconds later (as from verify_effect_brightness_100).
            runtime.eventBus.emitMQTTMessage({
                topic: "zigbee2mqtt/Kitchen Table 01/set",
                message: JSON.stringify({state: "ON", brightness: 255, transition: 0.5}),
            });
            await new Promise((resolve) => setImmediate(resolve));

            expect(ext.getLogicalStateStore().getDeviceState("0x01")?.requested_effect).toBe("hanukkah");
            const outgoing: Record<string, unknown> = {state: "ON", effect: "none", brightness: 255};
            ext.adjustMessageBeforePublish(hue, outgoing);
            expect(outgoing.effect).toBe("hanukkah");
            expect(typeof outgoing.effect_dwell_seconds).toBe("number");
            expect(typeof outgoing.effect_transition_seconds).toBe("number");
            expect(typeof outgoing.effect_next_change).toBe("string");

            const initialSteps = runtime.emittedMqttMessages.filter(
                (m) => m.topic === "zigbee2mqtt/Kitchen Table 01/set" && JSON.parse(m.message).color !== undefined,
            ).length;
            await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.MAX_DWELL_MS + 100);
            const afterSteps = runtime.emittedMqttMessages.filter(
                (m) => m.topic === "zigbee2mqtt/Kitchen Table 01/set" && JSON.parse(m.message).color !== undefined,
            );
            expect(afterSteps.length).toBeGreaterThan(initialSteps);
            expect(JSON.parse(afterSteps.at(-1)!.message).brightness).toBe(254);

            await ext.stop();
        } finally {
            vi.clearAllTimers();
            vi.useRealTimers();
        }
    });
});
