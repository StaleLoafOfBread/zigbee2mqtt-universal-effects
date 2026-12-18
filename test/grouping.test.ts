import {describe, expect, it, vi} from "vitest";
import {EFFECT_CYCLE_TIMING} from "../src/constants/index.js";
import {DEFAULT_CONFIG} from "../src/config/defaults.js";
import {validateConfig} from "../src/config/validation.js";
import {DiagnosticLogger} from "../src/diagnostics/logger.js";
import {EffectExecutor} from "../src/execution/executor.js";
import {parseEffectRequest} from "../src/core/resolution/color.js";
import {LogicalStateStore} from "../src/state/logical-state.js";
import {
    createIkeaRgbBulb,
    createLegacyHueBulb,
    createMockGroup,
    createMockRuntime,
    createNewHueBulb,
    createTunableWhiteBulb,
    RecordingTransport,
} from "./fixtures.js";

describe("Group Execution & Zigbee Traffic Optimization", () => {
    it("sends ONE Zigbee group command when all members support the same native effect", async () => {
        const hueA = createNewHueBulb("0x01", "Hue A");
        const hueB = createNewHueBulb("0x02", "Hue B");
        const livingRoom = createMockGroup(1, "Living Room", [hueA, hueB]);
        const runtime = createMockRuntime([hueA, hueB], [livingRoom]);
        const transport = new RecordingTransport();
        const stateStore = new LogicalStateStore();

        const executor = new EffectExecutor({
            zigbee: runtime.zigbee,
            state: runtime.state,
            config: DEFAULT_CONFIG,
            stateStore,
            transport,
            diagnostics: new DiagnosticLogger(runtime.logger, "info"),
        });

        const report = await executor.execute(livingRoom, parseEffectRequest({effect: "cosmos"})!);

        expect(report.zigbeeGroupCommandsSent).toBe(1);
        expect(report.individualCommandsSent).toBe(0);
        expect(transport.commands).toHaveLength(1);
        expect(transport.commands[0]).toMatchObject({
            kind: "group",
            targetId: 1,
            targetName: "Living Room",
            payload: {state: "ON", effect: "cosmos"},
        });

        // Logical state tracked independently per device.
        expect(stateStore.getDeviceState("0x01")?.requested_effect).toBe("cosmos");
        expect(stateStore.getDeviceState("0x02")?.requested_effect).toBe("cosmos");
    });

    it("sends ONE Zigbee group command when all legacy Hue bulbs resolve to the same native substitute", async () => {
        const legacyA = createLegacyHueBulb("0x01", "Legacy A");
        const legacyB = createLegacyHueBulb("0x02", "Legacy B");
        const room = createMockGroup(2, "Dining Room", [legacyA, legacyB]);
        const runtime = createMockRuntime([legacyA, legacyB], [room]);
        const transport = new RecordingTransport();
        const stateStore = new LogicalStateStore();

        const executor = new EffectExecutor({
            zigbee: runtime.zigbee,
            state: runtime.state,
            config: DEFAULT_CONFIG,
            stateStore,
            transport,
            diagnostics: new DiagnosticLogger(runtime.logger, "info"),
        });

        const report = await executor.execute(room, parseEffectRequest({effect: "cosmos"})!, {
            randomFn: () => 0.4,
        });

        expect(report.zigbeeGroupCommandsSent).toBe(1);
        expect(report.individualCommandsSent).toBe(0);
        expect(transport.commands[0]?.payload).toMatchObject({
            state: "ON",
            effect: "candle",
            color: {r: 111, g: 0, b: 215},
        });
    });

    it("selects random palette ONCE per group request for group-consistent basic RGB fallback", async () => {
        const ikeaA = createIkeaRgbBulb("0x01", "IKEA A", []);
        const ikeaB = createIkeaRgbBulb("0x02", "IKEA B", []);
        const room = createMockGroup(3, "Office", [ikeaA, ikeaB]);
        const runtime = createMockRuntime([ikeaA, ikeaB], [room]);
        const transport = new RecordingTransport();
        const stateStore = new LogicalStateStore();

        let randomCalls = 0;
        const executor = new EffectExecutor({
            zigbee: runtime.zigbee,
            state: runtime.state,
            config: DEFAULT_CONFIG,
            stateStore,
            transport,
            diagnostics: new DiagnosticLogger(runtime.logger, "info"),
        });

        const report = await executor.execute(room, parseEffectRequest({effect: "cosmos"})!, {
            randomFn: () => {
                randomCalls += 1;
                return 0.7; // selects 3rd palette color [0, 28, 205]
            },
        });

        expect(randomCalls).toBe(1);
        expect(report.zigbeeGroupCommandsSent).toBe(1);
        expect(report.individualCommandsSent).toBe(0);
        expect(transport.commands[0]?.payload.color).toEqual({r: 0, g: 28, b: 205});
    });

    it("sends ONE Zigbee group command when all members need the same color-temperature fallback", async () => {
        const ctA = createTunableWhiteBulb("0x01", "CT A", 250, 454);
        const ctB = createTunableWhiteBulb("0x02", "CT B", 250, 454);
        const hall = createMockGroup(4, "Hallway", [ctA, ctB]);
        const runtime = createMockRuntime([ctA, ctB], [hall]);
        const transport = new RecordingTransport();
        const stateStore = new LogicalStateStore();

        const executor = new EffectExecutor({
            zigbee: runtime.zigbee,
            state: runtime.state,
            config: DEFAULT_CONFIG,
            stateStore,
            transport,
            diagnostics: new DiagnosticLogger(runtime.logger, "info"),
        });

        const report = await executor.execute(hall, parseEffectRequest({effect: "sunset"})!);

        expect(report.zigbeeGroupCommandsSent).toBe(1);
        expect(report.individualCommandsSent).toBe(0);
        expect(transport.commands[0]?.payload).toEqual({
            state: "ON",
            color_temp: 454,
            brightness: 140,
        });
    });

    it("partitions mixed groups, reuses compatible Zigbee subgroups, and never sends unsupported effects to incompatible bulbs", async () => {
        const legacyA = createLegacyHueBulb("0x01", "Hue Bulb A");
        const legacyB = createLegacyHueBulb("0x02", "Hue Bulb B");
        const ikeaC = createIkeaRgbBulb("0x03", "IKEA Bulb C", []);
        const livingRoom = createMockGroup(10, "Living Room", [legacyA, legacyB, ikeaC]);
        const hueSubgroup = createMockGroup(11, "Living Room Hue", [legacyA, legacyB]);

        const runtime = createMockRuntime([legacyA, legacyB, ikeaC], [livingRoom, hueSubgroup]);
        const transport = new RecordingTransport();
        const stateStore = new LogicalStateStore();

        const executor = new EffectExecutor({
            zigbee: runtime.zigbee,
            state: runtime.state,
            config: DEFAULT_CONFIG,
            stateStore,
            transport,
            diagnostics: new DiagnosticLogger(runtime.logger, "debug"),
        });

        const report = await executor.execute(livingRoom, parseEffectRequest({effect: "cosmos"})!, {
            randomFn: () => 0.0,
        });

        expect(report.zigbeeGroupCommandsSent).toBe(1);
        expect(report.individualCommandsSent).toBe(1);

        const groupCmd = transport.commands.find((c) => c.kind === "group");
        const individualCmd = transport.commands.find((c) => c.kind === "device");

        expect(groupCmd?.targetName).toBe("Living Room Hue");
        expect(groupCmd?.payload.effect).toBe("candle");
        expect(groupCmd?.payload.color).toEqual({r: 46, g: 0, b: 165});

        expect(individualCmd?.targetName).toBe("IKEA Bulb C");
        expect(individualCmd?.payload.effect).toBeUndefined();
        expect(individualCmd?.payload.color).toEqual({r: 46, g: 0, b: 165});
    });

    it("applies user-supplied color across a mixed RGB + tunable-white group without sending RGB to CT bulbs", async () => {
        const ikeaA = createIkeaRgbBulb("0x01", "IKEA A", []);
        const ikeaB = createIkeaRgbBulb("0x02", "IKEA B", []);
        const ctC = createTunableWhiteBulb("0x03", "CT C");
        const mixed = createMockGroup(20, "Mixed Room", [ikeaA, ikeaB, ctC]);
        const rgbSub = createMockGroup(21, "RGB Sub", [ikeaA, ikeaB]);

        const runtime = createMockRuntime([ikeaA, ikeaB, ctC], [mixed, rgbSub]);
        const transport = new RecordingTransport();
        const stateStore = new LogicalStateStore();

        const executor = new EffectExecutor({
            zigbee: runtime.zigbee,
            state: runtime.state,
            config: DEFAULT_CONFIG,
            stateStore,
            transport,
            diagnostics: new DiagnosticLogger(runtime.logger, "info"),
        });

        const report = await executor.execute(
            mixed,
            parseEffectRequest({effect: "cosmos", rgb_color: [255, 0, 0]})!,
        );

        expect(report.zigbeeGroupCommandsSent).toBe(1);
        expect(report.individualCommandsSent).toBe(1);

        const rgbCmd = transport.commands.find((c) => c.kind === "group");
        const ctCmd = transport.commands.find((c) => c.kind === "device");
        expect(rgbCmd?.payload.color).toEqual({r: 255, g: 0, b: 0});
        expect(ctCmd?.payload.color).toBeUndefined();
        expect(ctCmd?.payload.color_temp).toBe(250);
    });

    it("skips unavailable group members and does not mark them active", async () => {
        const hueA = createNewHueBulb("0x01", "Hue A");
        const hueB = createNewHueBulb("0x02", "Hue B");
        const room = createMockGroup(30, "Bedroom", [hueA, hueB]);
        const runtime = createMockRuntime([hueA, hueB], [room]);
        const transport = new RecordingTransport();
        const stateStore = new LogicalStateStore();
        stateStore.setDeviceAvailability("0x02", false);

        const executor = new EffectExecutor({
            zigbee: runtime.zigbee,
            state: runtime.state,
            config: DEFAULT_CONFIG,
            stateStore,
            transport,
            diagnostics: new DiagnosticLogger(runtime.logger, "info"),
        });

        const report = await executor.execute(room, parseEffectRequest({effect: "cosmos"})!);

        expect(report.unavailableDeviceIds).toEqual(["0x02"]);
        expect(report.resolvedPlans.map((p) => p.deviceId)).toEqual(["0x01"]);
        expect(stateStore.getDeviceState("0x01")?.requested_effect).toBe("cosmos");
        expect(stateStore.getDeviceState("0x02")?.requested_effect).toBeNull();
        expect(stateStore.getDeviceState("0x02")?.available).toBe(false);
    });

    it("allows per-device random palette selection when group_consistent is false", async () => {
        const ikeaA = createIkeaRgbBulb("0x01", "IKEA A", []);
        const ikeaB = createIkeaRgbBulb("0x02", "IKEA B", []);
        const room = createMockGroup(31, "Studio", [ikeaA, ikeaB]);
        const config = validateConfig({
            palette_selection: {strategy: "random", group_consistent: false},
        });
        const runtime = createMockRuntime([ikeaA, ikeaB], [room]);
        const transport = new RecordingTransport();
        const stateStore = new LogicalStateStore();

        const seq = [0.0, 0.9];
        let idx = 0;
        const executor = new EffectExecutor({
            zigbee: runtime.zigbee,
            state: runtime.state,
            config,
            stateStore,
            transport,
            diagnostics: new DiagnosticLogger(runtime.logger, "info"),
        });

        const report = await executor.execute(room, parseEffectRequest({effect: "cosmos"})!, {
            randomFn: () => seq[idx++] ?? 0,
        });

        expect(report.individualCommandsSent).toBe(2);
        expect(report.zigbeeGroupCommandsSent).toBe(0);
        expect(transport.commands[0]?.payload.color).not.toEqual(transport.commands[1]?.payload.color);
    });

    it("commands every member individually and keeps their colours apart in the default mode", async () => {
        vi.useFakeTimers({toFake: ["setTimeout", "clearTimeout"]});
        try {
            const hueA = createNewHueBulb("0x01", "Hue A");
            const hueB = createNewHueBulb("0x02", "Hue B");
            const room = createMockGroup(40, "Playroom", [hueA, hueB]);
            const runtime = createMockRuntime([hueA, hueB], [room]);
            const transport = new RecordingTransport();

            const executor = new EffectExecutor({
                zigbee: runtime.zigbee,
                state: runtime.state,
                config: DEFAULT_CONFIG,
                stateStore: new LogicalStateStore(),
                transport,
                diagnostics: new DiagnosticLogger(runtime.logger, "info"),
            });

            const report = await executor.execute(
                room,
                parseEffectRequest({
                    effect: "prism",
                    effect_color: [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0]],
                })!,
                {randomFn: () => 0},
            );

            expect(report.individualCommandsSent).toBe(2);
            expect(report.zigbeeGroupCommandsSent).toBe(0);
            expect(transport.commands.map((command) => command.kind)).toEqual(["device", "device"]);

            // Both bulbs would start on the palette's first colour, so the second one leaves it.
            expect(transport.commands[0]?.payload.color).toBeDefined();
            expect(transport.commands[1]?.payload.color).not.toEqual(transport.commands[0]?.payload.color);

            // Then both take their first step, and neither copies what the other is showing.
            await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.MIN_DWELL_MS);
            const firstStep = transport.commands[2];
            const secondStep = transport.commands[3];
            expect(firstStep?.targetId).toBe("0x01");
            expect(secondStep?.targetId).toBe("0x02");
            expect(firstStep?.payload.color).not.toEqual(transport.commands[1]?.payload.color);
            expect(secondStep?.payload.color).not.toEqual(firstStep?.payload.color);

            executor.cancelEffectCycle();
        } finally {
            vi.clearAllTimers();
            vi.useRealTimers();
        }
    });

    it("opens an individual_distinct group on different colours under a shared strategy", async () => {
        const hueA = createNewHueBulb("0x01", "Hue A");
        const hueB = createNewHueBulb("0x02", "Hue B");
        const room = createMockGroup(45, "Landed", [hueA, hueB]);
        const runtime = createMockRuntime([hueA, hueB], [room]);
        const transport = new RecordingTransport();

        const executor = new EffectExecutor({
            zigbee: runtime.zigbee,
            state: runtime.state,
            config: validateConfig({palette_selection: {strategy: "first"}}),
            stateStore: new LogicalStateStore(),
            transport,
            diagnostics: new DiagnosticLogger(runtime.logger, "info"),
        });

        await executor.execute(
            room,
            parseEffectRequest({
                effect: "prism",
                effect_color: [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0]],
            })!,
            {randomFn: () => 0},
        );

        // `first` would hand every member red; the second one takes the next unused colour.
        expect(transport.commands[0]?.payload.color).toEqual({r: 255, g: 0, b: 0});
        expect(transport.commands[1]?.payload.color).toEqual({r: 0, g: 255, b: 0});

        executor.cancelEffectCycle();
    });

    it("keeps ONE group command for a static effect in the default mode", async () => {
        const hueA = createNewHueBulb("0x01", "Hue A");
        const hueB = createNewHueBulb("0x02", "Hue B");
        const room = createMockGroup(41, "Hall", [hueA, hueB]);
        const runtime = createMockRuntime([hueA, hueB], [room]);
        const transport = new RecordingTransport();

        const executor = new EffectExecutor({
            zigbee: runtime.zigbee,
            state: runtime.state,
            config: DEFAULT_CONFIG,
            stateStore: new LogicalStateStore(),
            transport,
            diagnostics: new DiagnosticLogger(runtime.logger, "info"),
        });

        const report = await executor.execute(room, parseEffectRequest({effect: "cosmos"})!, {
            randomFn: () => 0,
        });

        expect(report.zigbeeGroupCommandsSent).toBe(1);
        expect(report.individualCommandsSent).toBe(0);
    });

    it("sends native effects individually when a group mixes Hue models", async () => {
        const tv = createNewHueBulb("0x01", "TV Left");
        const lampBase = createNewHueBulb("0x02", "Jellyfish Lamp", "1.164.2");
        const jellyfish = {
            ...lampBase,
            zh: {...lampBase.zh, modelID: "LCA014"},
            definition: {...lampBase.definition!, model: "929003853803"},
        };
        const room = createMockGroup(44, "Family Room", [tv, jellyfish]);
        const runtime = createMockRuntime([tv, jellyfish], [room]);
        const transport = new RecordingTransport();
        const stateStore = new LogicalStateStore();

        const executor = new EffectExecutor({
            zigbee: runtime.zigbee,
            state: runtime.state,
            config: DEFAULT_CONFIG,
            stateStore,
            transport,
            diagnostics: new DiagnosticLogger(runtime.logger, "info"),
        });

        const report = await executor.execute(room, parseEffectRequest({effect: "fireplace"})!);

        expect(report.zigbeeGroupCommandsSent).toBe(0);
        expect(report.individualCommandsSent).toBe(2);
        expect(transport.commands.map((command) => command.kind)).toEqual(["device", "device"]);
        expect(transport.commands.map((command) => command.targetName)).toEqual(["TV Left", "Jellyfish Lamp"]);
        expect(transport.commands.every((command) => command.payload.effect === "fireplace")).toBe(true);
    });

    it("resolves group_common native effects per device when the group mixes models", async () => {
        const tv = createNewHueBulb("0x01", "TV Left");
        const lampBase = createNewHueBulb("0x02", "Jellyfish Lamp", "1.164.2");
        const jellyfish = {
            ...lampBase,
            zh: {...lampBase.zh, modelID: "LCA014"},
            definition: {...lampBase.definition!, model: "929003853803"},
        };
        const room = createMockGroup(45, "Family Room", [tv, jellyfish]);
        const runtime = createMockRuntime([tv, jellyfish], [room]);
        const transport = new RecordingTransport();
        const stateStore = new LogicalStateStore();

        const executor = new EffectExecutor({
            zigbee: runtime.zigbee,
            state: runtime.state,
            config: validateConfig({effect_group_mode: "group_common"}),
            stateStore,
            transport,
            diagnostics: new DiagnosticLogger(runtime.logger, "info"),
        });

        const report = await executor.execute(room, parseEffectRequest({effect: "fireplace"})!);

        expect(report.zigbeeGroupCommandsSent).toBe(0);
        expect(report.individualCommandsSent).toBe(2);
        expect(transport.commands.map((command) => command.kind)).toEqual(["device", "device"]);
        expect(transport.commands.every((command) => command.payload.effect === "fireplace")).toBe(true);
    });

    it("keeps ONE group command for an animated palette in group_best mode", async () => {
        vi.useFakeTimers({toFake: ["setTimeout", "clearTimeout"]});
        try {
            const hueA = createNewHueBulb("0x01", "Hue A");
            const hueB = createNewHueBulb("0x02", "Hue B");
            const room = createMockGroup(42, "Tree", [hueA, hueB]);
            const runtime = createMockRuntime([hueA, hueB], [room]);
            const transport = new RecordingTransport();

            const executor = new EffectExecutor({
                zigbee: runtime.zigbee,
                state: runtime.state,
                config: validateConfig({effect_group_mode: "group_best"}),
                stateStore: new LogicalStateStore(),
                transport,
                diagnostics: new DiagnosticLogger(runtime.logger, "info"),
            });

            const report = await executor.execute(room, parseEffectRequest({effect: "christmas"})!, {
                randomFn: () => 0,
            });

            expect(report.zigbeeGroupCommandsSent).toBe(1);
            expect(report.individualCommandsSent).toBe(0);

            executor.cancelEffectCycle();
        } finally {
            vi.clearAllTimers();
            vi.useRealTimers();
        }
    });

    it("sends the lowest common solution to a mixed group as one group command in group_common mode", async () => {
        const hue = createNewHueBulb("0x01", "Hue A");
        const ikea = createIkeaRgbBulb("0x02", "IKEA B", []);
        const room = createMockGroup(43, "Mixed Room", [hue, ikea]);
        const runtime = createMockRuntime([hue, ikea], [room]);
        const transport = new RecordingTransport();

        const executor = new EffectExecutor({
            zigbee: runtime.zigbee,
            state: runtime.state,
            config: validateConfig({
                effect_group_mode: "group_common",
                palette_selection: {strategy: "first"},
            }),
            stateStore: new LogicalStateStore(),
            transport,
            diagnostics: new DiagnosticLogger(runtime.logger, "info"),
        });

        const report = await executor.execute(room, parseEffectRequest({effect: "cosmos"})!, {
            randomFn: () => 0,
        });

        // The Hue bulb gives up its native effect so the IKEA bulb can render the same command.
        expect(report.resolvedPlans.map((plan) => plan.renderingStrategy)).toEqual(["basic_rgb", "basic_rgb"]);
        expect(report.zigbeeGroupCommandsSent).toBe(1);
        expect(report.individualCommandsSent).toBe(0);
        expect(transport.commands[0]).toMatchObject({kind: "group", targetId: 43, targetName: "Mixed Room"});
        expect(transport.commands[0]?.payload.effect).toBeUndefined();
        expect(transport.commands[0]?.payload.color).toEqual({r: 46, g: 0, b: 165});
    });

    it("takes the group_common palette colour from effect_color", async () => {
        vi.useFakeTimers({toFake: ["setTimeout", "clearTimeout"]});
        try {
            const hueA = createNewHueBulb("0x01", "Hue A");
            const hueB = createNewHueBulb("0x02", "Hue B");
            const room = createMockGroup(46, "Supplied", [hueA, hueB]);
            const runtime = createMockRuntime([hueA, hueB], [room]);
            const transport = new RecordingTransport();

            const executor = new EffectExecutor({
                zigbee: runtime.zigbee,
                state: runtime.state,
                config: validateConfig({
                    effect_group_mode: "group_common",
                    palette_selection: {strategy: "first"},
                }),
                stateStore: new LogicalStateStore(),
                transport,
                diagnostics: new DiagnosticLogger(runtime.logger, "info"),
            });

            await executor.execute(
                room,
                parseEffectRequest({
                    effect: "christmas",
                    effect_color: [[10, 20, 30], [40, 50, 60]],
                })!,
                {randomFn: () => 0},
            );

            // The shared colour has to come from the supplied palette, not the effect's own.
            expect(transport.commands[0]).toMatchObject({kind: "group", targetId: 46});
            expect(transport.commands[0]?.payload.color).toEqual({r: 10, g: 20, b: 30});

            executor.cancelEffectCycle();
        } finally {
            vi.clearAllTimers();
            vi.useRealTimers();
        }
    });

    it("cycles a group_common palette with one group command per step", async () => {
        vi.useFakeTimers({toFake: ["setTimeout", "clearTimeout"]});
        try {
            const hueA = createNewHueBulb("0x01", "Hue A");
            const hueB = createNewHueBulb("0x02", "Hue B");
            const room = createMockGroup(44, "Lockstep", [hueA, hueB]);
            const runtime = createMockRuntime([hueA, hueB], [room]);
            const transport = new RecordingTransport();

            const executor = new EffectExecutor({
                zigbee: runtime.zigbee,
                state: runtime.state,
                config: validateConfig({effect_group_mode: "group_common"}),
                stateStore: new LogicalStateStore(),
                transport,
                diagnostics: new DiagnosticLogger(runtime.logger, "info"),
            });

            await executor.execute(room, parseEffectRequest({effect: "christmas"})!, {randomFn: () => 0});
            expect(transport.commands).toHaveLength(1);
            expect(transport.commands[0]).toMatchObject({kind: "group", targetId: 44});

            await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.MIN_DWELL_MS);
            expect(transport.commands).toHaveLength(2);
            expect(transport.commands[1]).toMatchObject({kind: "group", targetId: 44});
            expect(transport.commands[1]?.payload.color).toEqual({r: 0, g: 255, b: 0});

            executor.cancelEffectCycle();
        } finally {
            vi.clearAllTimers();
            vi.useRealTimers();
        }
    });
});
