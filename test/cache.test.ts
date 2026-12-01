import {afterEach, describe, expect, it, vi} from "vitest";
import {CAPABILITY_CACHE_TTL_MS} from "../src/constants/index.js";
import UniversalLightEffectsExtension from "../src/index.js";
import type {Z2MDevice, Z2MExpose, Z2MGroup} from "../src/types/z2m.js";
import {
    createMockGroup,
    createMockRuntime,
    createNewHueBulb,
    type MockRuntime,
} from "./fixtures.js";

interface ExposesTracker {
    readonly calls: number;
    replace(next: readonly Z2MExpose[]): void;
}

/**
 * Counts `exposes()` reads, which is exactly how capability discovery observes a device.
 * Installing the tracker resets the counter to zero.
 */
function trackExposes(device: Z2MDevice, initial: readonly Z2MExpose[]): ExposesTracker {
    let exposes = initial;
    let calls = 0;

    (device as unknown as {exposes: () => readonly Z2MExpose[]}).exposes = () => {
        calls += 1;
        return exposes;
    };

    return {
        get calls() {
            return calls;
        },
        replace(next) {
            exposes = next;
        },
    };
}

/** Frozen start for the TTL tests; advance it with `vi.setSystemTime(Date.now() + ...)`. */
const FROZEN_CLOCK_START_MS = Date.parse("2026-01-01T00:00:00.000Z");

function freezeClock(): void {
    vi.useFakeTimers();
    vi.setSystemTime(FROZEN_CLOCK_START_MS);
}

function createExtension(runtime: MockRuntime): UniversalLightEffectsExtension {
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

describe("Capability Discovery Cache", () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it("reuses discovered capabilities across repeated effect requests for the same device", async () => {
        const hue = createNewHueBulb("0x01", "Hue A");
        const tracker = trackExposes(hue, hue.exposes());
        const runtime = createMockRuntime([hue]);
        const ext = createExtension(runtime);

        await ext.start();

        const first = await ext.executeUniversalEffect(hue, {effect: "cosmos"});
        expect(tracker.calls).toBe(1);
        expect(first?.resolvedPlans[0]?.renderingStrategy).toBe("native");

        // A different effect on the same device must not trigger a second discovery pass.
        const second = await ext.executeUniversalEffect(hue, {effect: "underwater"});
        expect(tracker.calls).toBe(1);
        expect(second?.resolvedPlans[0]?.renderingStrategy).toBe("native");

        await ext.stop();
    });

    it("rediscovers capabilities after an exposes change event", async () => {
        const hue = createNewHueBulb("0x01", "Hue A");
        const advertised = hue.exposes();
        const tracker = trackExposes(hue, advertised);
        const runtime = createMockRuntime([hue]);
        const ext = createExtension(runtime);

        await ext.start();

        const before = await ext.executeUniversalEffect(hue, {effect: "cosmos"});
        expect(tracker.calls).toBe(1);
        expect(before?.resolvedPlans[0]?.renderingStrategy).toBe("native");

        // Converter stops advertising any native effects.
        tracker.replace(advertised.filter((expose) => expose.name !== "effect"));
        runtime.eventBus.emitExposesChanged({device: hue});

        const after = await ext.executeUniversalEffect(hue, {effect: "cosmos"});
        expect(tracker.calls).toBe(2);
        expect(after?.resolvedPlans[0]?.renderingStrategy).toBe("static_rgb");
        expect(after?.resolvedPlans[0]?.capabilities.advertisedEffects).toEqual([]);

        await ext.stop();
    });

    it("rediscovers capabilities after an entity rename so name-keyed overrides apply", async () => {
        const hue = createNewHueBulb("0x01", "Old Name");
        const tracker = trackExposes(hue, hue.exposes());
        const runtime = createMockRuntime([hue], [], {
            device_overrides: {
                "New Name": {unsupported_effects: ["cosmos"]},
            },
        });
        const ext = createExtension(runtime);

        await ext.start();

        const before = await ext.executeUniversalEffect(hue, {effect: "cosmos"});
        expect(tracker.calls).toBe(1);
        expect(before?.resolvedPlans[0]?.renderingStrategy).toBe("native");
        expect(before?.resolvedPlans[0]?.capabilities.appliedOverrides).toEqual([]);

        (hue as unknown as {name: string}).name = "New Name";
        runtime.eventBus.emitEntityRenamed({entity: hue, from: "Old Name", to: "New Name"});

        const after = await ext.executeUniversalEffect(hue, {effect: "cosmos"});
        expect(tracker.calls).toBe(2);
        expect(after?.resolvedPlans[0]?.renderingStrategy).toBe("native_substitution");
        expect(after?.resolvedPlans[0]?.physicalEffect).toBe("candle");
        expect(after?.resolvedPlans[0]?.capabilities.appliedOverrides).toContain("user:New Name");

        await ext.stop();
    });

    it("invalidates only the changed device's capabilities on an exposes change", async () => {
        const hueA = createNewHueBulb("0x01", "Hue A");
        const hueB = createNewHueBulb("0x02", "Hue B");
        const trackerA = trackExposes(hueA, hueA.exposes());
        const trackerB = trackExposes(hueB, hueB.exposes());
        const runtime = createMockRuntime([hueA, hueB]);
        const ext = createExtension(runtime);

        await ext.start();
        await ext.executeUniversalEffect(hueA, {effect: "cosmos"});
        await ext.executeUniversalEffect(hueB, {effect: "cosmos"});
        expect(trackerA.calls).toBe(1);
        expect(trackerB.calls).toBe(1);

        runtime.eventBus.emitExposesChanged({device: hueA});

        // The untouched device keeps its cached entry...
        await ext.executeUniversalEffect(hueB, {effect: "cosmos"});
        expect(trackerB.calls).toBe(1);

        // ...while the changed device is rediscovered.
        await ext.executeUniversalEffect(hueA, {effect: "cosmos"});
        expect(trackerA.calls).toBe(2);

        await ext.stop();
    });

    it("invalidates only the renamed device's capabilities on a rename", async () => {
        const hueA = createNewHueBulb("0x01", "Hue A");
        const hueB = createNewHueBulb("0x02", "Hue B");
        const trackerA = trackExposes(hueA, hueA.exposes());
        const trackerB = trackExposes(hueB, hueB.exposes());
        const runtime = createMockRuntime([hueA, hueB]);
        const ext = createExtension(runtime);

        await ext.start();
        await ext.executeUniversalEffect(hueA, {effect: "cosmos"});
        await ext.executeUniversalEffect(hueB, {effect: "cosmos"});
        expect(trackerA.calls).toBe(1);
        expect(trackerB.calls).toBe(1);

        (hueA as unknown as {name: string}).name = "Hue A Renamed";
        runtime.eventBus.emitEntityRenamed({entity: hueA, from: "Hue A", to: "Hue A Renamed"});

        await ext.executeUniversalEffect(hueB, {effect: "cosmos"});
        expect(trackerB.calls).toBe(1);

        await ext.executeUniversalEffect(hueA, {effect: "cosmos"});
        expect(trackerA.calls).toBe(2);

        await ext.stop();
    });

    it("rediscovers capabilities for every member after a group membership change", async () => {
        const hueA = createNewHueBulb("0x01", "Hue A");
        const hueB = createNewHueBulb("0x02", "Hue B");
        const hueC = createNewHueBulb("0x03", "Hue C");

        const trackerA = trackExposes(hueA, hueA.exposes());
        const trackerC = trackExposes(hueC, hueC.exposes());

        // createMockGroup keeps the array reference, so pushing mutates live membership.
        const members: Z2MDevice[] = [hueA, hueB];
        const group = createMockGroup(7, "Living Room", members);
        const runtime = createMockRuntime([hueA, hueB, hueC], [group]);
        const ext = createExtension(runtime);

        await ext.start();

        const before = await ext.executeUniversalEffect(group, {effect: "cosmos"});
        expect(trackerA.calls).toBe(1);
        expect(trackerC.calls).toBe(0);
        expect(before?.resolvedPlans.map((plan) => plan.deviceId)).toEqual(["0x01", "0x02"]);

        members.push(hueC);
        runtime.eventBus.emitGroupMembersChanged({group, action: "add"});

        const after = await ext.executeUniversalEffect(group, {effect: "cosmos"});
        expect(trackerA.calls).toBe(2);
        expect(trackerC.calls).toBe(1);
        expect(after?.resolvedPlans.map((plan) => plan.deviceId)).toEqual(["0x01", "0x02", "0x03"]);
        expect(after?.resolvedPlans[2]?.capabilities.groupIds).toEqual([7]);
        expect(after?.zigbeeGroupCommandsSent).toBe(1);

        await ext.stop();
    });

    it("clears cached capabilities across an extension restart", async () => {
        const hue = createNewHueBulb("0x01", "Hue A");
        const tracker = trackExposes(hue, hue.exposes());
        const runtime = createMockRuntime([hue]);
        const ext = createExtension(runtime);

        await ext.start();
        await ext.executeUniversalEffect(hue, {effect: "cosmos"});
        expect(tracker.calls).toBe(1);

        await ext.stop();
        await ext.start();

        await ext.executeUniversalEffect(hue, {effect: "cosmos"});
        expect(tracker.calls).toBe(2);

        await ext.stop();
    });

    it("drops cached capabilities when a device leaves the network", async () => {
        const hue = createNewHueBulb("0x01", "Hue A");
        const tracker = trackExposes(hue, hue.exposes());
        const runtime = createMockRuntime([hue]);
        const ext = createExtension(runtime);

        await ext.start();
        await ext.executeUniversalEffect(hue, {effect: "cosmos"});
        expect(tracker.calls).toBe(1);

        runtime.eventBus.emitDeviceLeave({ieeeAddr: "0x01", name: "Hue A"});

        await ext.executeUniversalEffect(hue, {effect: "cosmos"});
        expect(tracker.calls).toBe(2);

        await ext.stop();
    });

    it("drops cached capabilities when a Zigbee group is removed", async () => {
        const hueA = createNewHueBulb("0x01", "Hue A");
        const hueB = createNewHueBulb("0x02", "Hue B");
        const tracker = trackExposes(hueA, hueA.exposes());
        const group = createMockGroup(7, "Living Room", [hueA, hueB]);
        const groups: Z2MGroup[] = [group];
        const runtime = createMockRuntime([hueA, hueB], groups);
        const ext = createExtension(runtime);

        await ext.start();

        const before = await ext.executeUniversalEffect(hueA, {effect: "cosmos"});
        expect(tracker.calls).toBe(1);
        expect(before?.resolvedPlans[0]?.capabilities.groupIds).toEqual([7]);

        // Zigbee2MQTT drops the group from its registry, then announces the removal.
        groups.length = 0;
        runtime.eventBus.emitEntityRemoved({entity: group});

        const after = await ext.executeUniversalEffect(hueA, {effect: "cosmos"});
        expect(tracker.calls).toBe(2);
        expect(after?.resolvedPlans[0]?.capabilities.groupIds).toEqual([]);

        await ext.stop();
    });

    it("drops cached capabilities when an entity is removed", async () => {
        const hue = createNewHueBulb("0x01", "Hue A");
        const tracker = trackExposes(hue, hue.exposes());
        const runtime = createMockRuntime([hue]);
        const ext = createExtension(runtime);

        await ext.start();
        await ext.executeUniversalEffect(hue, {effect: "cosmos"});
        expect(tracker.calls).toBe(1);

        runtime.eventBus.emitEntityRemoved({entity: hue});

        await ext.executeUniversalEffect(hue, {effect: "cosmos"});
        expect(tracker.calls).toBe(2);

        await ext.stop();
    });

    it("rediscovers capabilities once the TTL expires when no lifecycle event is emitted", async () => {
        freezeClock();

        const hue = createNewHueBulb("0x01", "Hue A");
        const advertised = hue.exposes();
        const tracker = trackExposes(hue, advertised);
        const runtime = createMockRuntime([hue]);
        const ext = createExtension(runtime);

        await ext.start();

        const before = await ext.executeUniversalEffect(hue, {effect: "cosmos"});
        expect(tracker.calls).toBe(1);
        expect(before?.resolvedPlans[0]?.renderingStrategy).toBe("native");

        // The converter stops advertising native effects, but this Z2M build never emits exposesChanged.
        tracker.replace(advertised.filter((expose) => expose.name !== "effect"));
        vi.setSystemTime(Date.now() + CAPABILITY_CACHE_TTL_MS);

        const after = await ext.executeUniversalEffect(hue, {effect: "cosmos"});
        expect(tracker.calls).toBe(2);
        expect(after?.resolvedPlans[0]?.renderingStrategy).toBe("static_rgb");
        expect(after?.resolvedPlans[0]?.capabilities.advertisedEffects).toEqual([]);

        await ext.stop();
    });

    it("keeps reusing capabilities until the TTL has elapsed", async () => {
        freezeClock();

        const hue = createNewHueBulb("0x01", "Hue A");
        const tracker = trackExposes(hue, hue.exposes());
        const runtime = createMockRuntime([hue]);
        const ext = createExtension(runtime);

        await ext.start();
        await ext.executeUniversalEffect(hue, {effect: "cosmos"});
        expect(tracker.calls).toBe(1);

        vi.setSystemTime(Date.now() + CAPABILITY_CACHE_TTL_MS - 1);
        await ext.executeUniversalEffect(hue, {effect: "cosmos"});
        expect(tracker.calls).toBe(1);

        await ext.stop();
    });

    it("applies a name-keyed override after an undetected rename once the TTL expires", async () => {
        freezeClock();

        const hue = createNewHueBulb("0x01", "Old Name");
        const tracker = trackExposes(hue, hue.exposes());
        const runtime = createMockRuntime([hue], [], {
            device_overrides: {
                "New Name": {unsupported_effects: ["cosmos"]},
            },
        });
        const ext = createExtension(runtime);

        await ext.start();

        const before = await ext.executeUniversalEffect(hue, {effect: "cosmos"});
        expect(tracker.calls).toBe(1);
        expect(before?.resolvedPlans[0]?.renderingStrategy).toBe("native");

        // Renamed without any entityRenamed event: only the TTL can pick this up.
        (hue as unknown as {name: string}).name = "New Name";
        vi.setSystemTime(Date.now() + CAPABILITY_CACHE_TTL_MS);

        const after = await ext.executeUniversalEffect(hue, {effect: "cosmos"});
        expect(tracker.calls).toBe(2);
        expect(after?.resolvedPlans[0]?.renderingStrategy).toBe("native_substitution");
        expect(after?.resolvedPlans[0]?.capabilities.appliedOverrides).toContain("user:New Name");

        await ext.stop();
    });
});
