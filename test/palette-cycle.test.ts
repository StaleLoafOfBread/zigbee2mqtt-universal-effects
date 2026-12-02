import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {validateConfig} from "../src/config/validation.js";
import {EFFECT_CYCLE_TIMING, EFFECT_SPEED_LIMITS} from "../src/constants/index.js";
import {DiagnosticLogger} from "../src/diagnostics/logger.js";
import {EFFECT_DEFINITIONS} from "../src/core/effects/definitions.js";
import {EffectExecutor} from "../src/execution/executor.js";
import {
    normalizeCyclePalette,
    PaletteCycleScheduler,
    pickInitialCycleIndex,
    pickNextCycleIndex,
    resolveCycleSpeedFactor,
} from "../src/execution/palette-cycle.js";
import {parseEffectRequest} from "../src/core/resolution/color.js";
import {LogicalStateStore} from "../src/state/logical-state.js";
import {reconcileStateReport} from "../src/state/normalization.js";
import type {NormalizedColor, RgbTuple} from "../src/types/effects.js";
import {
    createIkeaRgbBulb,
    createLegacyHueBulb,
    createMockGroup,
    createMockRuntime,
    createNewHueBulb,
    RecordingTransport,
} from "./fixtures.js";

const ZERO_RANDOM = (): number => 0;

function normalizedColor(tuple: RgbTuple): NormalizedColor {
    return {format: "rgb", value: {r: tuple[0], g: tuple[1], b: tuple[2]}};
}

function payloadColor(tuple: RgbTuple): {r: number; g: number; b: number} {
    return {r: tuple[0], g: tuple[1], b: tuple[2]};
}

const CHRISTMAS_RED = normalizedColor(EFFECT_DEFINITIONS.christmas.palette[0]!);
const CHRISTMAS_GREEN = normalizedColor(EFFECT_DEFINITIONS.christmas.palette[1]!);

function createExecutor(
    runtime: ReturnType<typeof createMockRuntime>,
    transport: RecordingTransport,
): EffectExecutor {
    return new EffectExecutor({
        zigbee: runtime.zigbee,
        state: runtime.state,
        config: validateConfig({palette_selection: {strategy: "first"}}),
        stateStore: new LogicalStateStore(),
        transport,
        diagnostics: new DiagnosticLogger(runtime.logger, "info"),
    });
}

describe("Animated palette effects", () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.clearAllTimers();
        vi.useRealTimers();
    });

    it("starts on the plan colour when it is a palette colour, otherwise on a random palette entry", () => {
        const christmas = normalizeCyclePalette(EFFECT_DEFINITIONS.christmas.palette);
        expect(pickInitialCycleIndex(christmas, CHRISTMAS_RED, ZERO_RANDOM)).toBe(0);
        expect(pickInitialCycleIndex(christmas, CHRISTMAS_GREEN, ZERO_RANDOM)).toBe(1);

        // An explicit user colour is not a palette colour, so the start is a random palette entry.
        const halloween = normalizeCyclePalette(EFFECT_DEFINITIONS.halloween.palette);
        const purple = {format: "rgb", value: {r: 0, g: 0, b: 0}} as const;
        expect(pickInitialCycleIndex(halloween, purple, ZERO_RANDOM)).toBe(0);
        expect(pickInitialCycleIndex(halloween, purple, () => 0.99)).toBe(2);
    });

    it("random mode never picks the colour a bulb is already on", () => {
        for (const effect of [EFFECT_DEFINITIONS.halloween, EFFECT_DEFINITIONS.patriotic, EFFECT_DEFINITIONS.prism]) {
            const palette = normalizeCyclePalette(effect.palette);

            for (const value of [0, 0.17, 0.5, 0.83, 0.999]) {
                for (let index = 0; index < palette.length; index += 1) {
                    const nextIndex = pickNextCycleIndex(palette, index, [], "random", () => value);
                    expect(palette[nextIndex]).not.toEqual(palette[index]);
                }
            }
        }
    });

    it("random mode picks the colour fewest bulbs in the room show and breaks ties randomly", () => {
        const palette = normalizeCyclePalette(EFFECT_DEFINITIONS.halloween.palette);
        const green = palette[0]!;
        const purple = palette[1]!;
        const orange = palette[2]!;

        // One other bulb shows purple and this one shows green, so orange is the only colour left.
        expect(pickNextCycleIndex(palette, 0, [green, purple], "random", ZERO_RANDOM)).toBe(2);
        expect(pickNextCycleIndex(palette, 0, [green, purple], "random", () => 0.99)).toBe(2);

        // Purple and orange are equally unused: the tie is broken randomly between them.
        expect(pickNextCycleIndex(palette, 0, [green], "random", ZERO_RANDOM)).toBe(1);
        expect(pickNextCycleIndex(palette, 0, [green], "random", () => 0.99)).toBe(2);

        // The colour already showing is never a candidate, even when another bulb shows it too.
        expect(pickNextCycleIndex(palette, 1, [purple, orange], "random", ZERO_RANDOM)).toBe(0);
    });

    it("follows the room's current colours, not their history", () => {
        const red = normalizedColor([255, 0, 0]);
        const white = normalizedColor([255, 255, 255]);
        const blue = normalizedColor([0, 0, 255]);
        const palette = [red, white, blue];

        // The room is red, white, blue, red. The blue bulb steps: white and blue are tied for
        // rarest, but this bulb is already blue, so white wins whatever the dice say.
        const room = [red, white, blue, red];
        expect(pickNextCycleIndex(palette, 2, room, "random", ZERO_RANDOM)).toBe(1);
        expect(pickNextCycleIndex(palette, 2, room, "random", () => 0.99)).toBe(1);
    });

    it("sequence mode walks the palette in order and wraps", () => {
        const palette = normalizeCyclePalette(EFFECT_DEFINITIONS.halloween.palette);

        expect(pickNextCycleIndex(palette, 0, [], "sequence")).toBe(1);
        expect(pickNextCycleIndex(palette, 1, [], "sequence")).toBe(2);
        expect(pickNextCycleIndex(palette, 2, [], "sequence")).toBe(0);
    });

    it("cycles colour after each dwell, fades over a 15-30s transition, and stops when cancelled", async () => {
        const runtime = createMockRuntime([]);
        const scheduler = new PaletteCycleScheduler(new DiagnosticLogger(runtime.logger, "error"));
        const ticks: Array<{color: NormalizedColor; transitionSeconds: number}> = [];

        scheduler.start({
            deviceId: "0x01",
            effectName: "christmas",
            palette: EFFECT_DEFINITIONS.christmas.palette,
            initialColor: CHRISTMAS_RED,
            mode: "sequence",
            randomFn: ZERO_RANDOM,
            onTick: async (color, transitionSeconds) => {
                ticks.push({color, transitionSeconds});
            },
        });

        expect(scheduler.isActive("0x01")).toBe(true);
        expect(ticks).toHaveLength(0);

        await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.MIN_DWELL_MS);
        expect(ticks).toHaveLength(1);
        expect(ticks[0]!.color).toEqual(CHRISTMAS_GREEN);
        expect(ticks[0]!.transitionSeconds).toBe(EFFECT_CYCLE_TIMING.MIN_TRANSITION_SECONDS);

        await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.MIN_DWELL_MS);
        expect(ticks).toHaveLength(2);
        expect(ticks[1]!.color).toEqual(CHRISTMAS_RED);

        scheduler.cancel("0x01");
        await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.MAX_DWELL_MS);
        expect(ticks).toHaveLength(2);
        expect(scheduler.isActive("0x01")).toBe(false);
    });

    it("re-picks the next colour on every step so a three-colour palette can reach all three", async () => {
        const runtime = createMockRuntime([]);
        const scheduler = new PaletteCycleScheduler(new DiagnosticLogger(runtime.logger, "error"));
        const ticks: NormalizedColor[] = [];
        // Draws in order: dwell, colour, transition, dwell, colour, transition. The first colour
        // draw returns 0 (purple) and the second 0.99 (orange, the other alternative of purple).
        const randomValues = [0, 0, 0, 0, 0.99, 0];
        let draw = 0;
        const randomFn = (): number => randomValues[draw++] ?? 0;
        const [green, purple, orange] = EFFECT_DEFINITIONS.halloween.palette.map(normalizedColor);

        scheduler.start({
            deviceId: "0x01",
            effectName: "halloween",
            palette: EFFECT_DEFINITIONS.halloween.palette,
            initialColor: green,
            randomFn,
            onTick: async (color) => {
                ticks.push(color);
            },
        });

        await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.MIN_DWELL_MS);
        await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.MIN_DWELL_MS);

        // Green starts, then purple, then orange. A scheduler that swapped two stored colours could
        // never leave the green/purple pair, so this is the regression guard for that bug.
        expect(ticks).toEqual([purple, orange]);
        expect(scheduler.isActive("0x01")).toBe(true);

        scheduler.cancelAll();
    });

    it("scales the dwell and the fade with effect_speed", async () => {
        const runtime = createMockRuntime([]);
        const scheduler = new PaletteCycleScheduler(new DiagnosticLogger(runtime.logger, "error"));
        const ticks: Array<{color: NormalizedColor; transitionSeconds: number}> = [];

        scheduler.start({
            deviceId: "0x01",
            effectName: "christmas",
            palette: EFFECT_DEFINITIONS.christmas.palette,
            initialColor: CHRISTMAS_RED,
            mode: "sequence",
            speed: EFFECT_SPEED_LIMITS.MAX,
            randomFn: ZERO_RANDOM,
            onTick: async (color, transitionSeconds) => {
                ticks.push({color, transitionSeconds});
            },
        });

        const speedFactor = resolveCycleSpeedFactor(EFFECT_SPEED_LIMITS.MAX);
        await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.MIN_DWELL_MS / speedFactor);

        expect(ticks).toHaveLength(1);
        expect(ticks[0]!.color).toEqual(CHRISTMAS_GREEN);
        expect(ticks[0]!.transitionSeconds).toBe(
            Math.round(EFFECT_CYCLE_TIMING.MIN_TRANSITION_SECONDS / speedFactor),
        );

        scheduler.cancelAll();
    });

    it("treats effect_speed above 1 as the dwell in minutes", async () => {
        const runtime = createMockRuntime([]);
        const scheduler = new PaletteCycleScheduler(new DiagnosticLogger(runtime.logger, "error"));
        const ticks: Array<{color: NormalizedColor; transitionSeconds: number}> = [];

        scheduler.start({
            deviceId: "0x01",
            effectName: "christmas",
            palette: EFFECT_DEFINITIONS.christmas.palette,
            initialColor: CHRISTMAS_RED,
            mode: "sequence",
            speed: 2,
            randomFn: ZERO_RANDOM,
            onTick: async (color, transitionSeconds) => {
                ticks.push({color, transitionSeconds});
            },
        });

        // Above 1 the value is the dwell itself, not a draw off the default schedule.
        await vi.advanceTimersByTimeAsync(2 * EFFECT_CYCLE_TIMING.MILLISECONDS_PER_MINUTE - 1);
        expect(ticks).toHaveLength(0);
        await vi.advanceTimersByTimeAsync(1);
        expect(ticks[0]!.color).toEqual(CHRISTMAS_GREEN);
        // The fade keeps the fastest Hue-scale timing instead of shrinking toward zero.
        expect(ticks[0]!.transitionSeconds).toBe(
            Math.round(
                EFFECT_CYCLE_TIMING.MIN_TRANSITION_SECONDS /
                    resolveCycleSpeedFactor(EFFECT_SPEED_LIMITS.MAX),
            ),
        );

        scheduler.cancelAll();
    });

    it("keeps a previous step's failure from stopping the cycle", async () => {
        const runtime = createMockRuntime([]);
        const scheduler = new PaletteCycleScheduler(new DiagnosticLogger(runtime.logger, "error"));
        let attempts = 0;

        scheduler.start({
            deviceId: "0x01",
            effectName: "halloween",
            palette: EFFECT_DEFINITIONS.halloween.palette,
            randomFn: ZERO_RANDOM,
            onTick: async () => {
                attempts += 1;
                throw new Error("transport closed");
            },
        });

        await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.MIN_DWELL_MS * 2);
        expect(attempts).toBe(2);
        expect(
            runtime.logs.some(
                (entry) => entry.level === "error" && entry.message.includes("transport closed"),
            ),
        ).toBe(true);

        scheduler.cancelAll();
    });

    it("stays on the old colour when a per-bulb step fails and does not count the attempt", async () => {
        const bulb = createIkeaRgbBulb("0x01", "Porch Light", []);
        const runtime = createMockRuntime([bulb]);
        const transport = new RecordingTransport();
        const executor = createExecutor(runtime, transport);
        const palette = EFFECT_DEFINITIONS.halloween.palette.map(payloadColor);
        const green = palette[0]!;
        const purple = palette[1]!;

        await executor.execute(bulb, parseEffectRequest({effect: "halloween"})!, {randomFn: ZERO_RANDOM});
        expect(transport.commands[0]!.payload.color).toEqual(green);

        transport.failForTargets.add("0x01");
        await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.MIN_DWELL_MS);
        // The failed purple step sent nothing, so the bulb is still green.
        expect(transport.commands).toHaveLength(1);

        transport.failForTargets.clear();
        await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.MIN_DWELL_MS);
        // Purple is tried again. If the cycle had advanced past the failure it would now pick
        // orange, and if the attempt had counted as occupancy purple would also look taken.
        expect(transport.commands).toHaveLength(2);
        expect(transport.commands[1]!.payload.color).toEqual(purple);

        executor.cancelEffectCycle();
    });

    it("stays on the old colour when a group step fails and retries it", async () => {
        const hueA = createNewHueBulb("0x01", "Hue A");
        const hueB = createNewHueBulb("0x02", "Hue B");
        const room = createMockGroup(10, "Stairwell", [hueA, hueB]);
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
        const palette = EFFECT_DEFINITIONS.christmas.palette.map(payloadColor);
        const red = palette[0]!;
        const green = palette[1]!;

        await executor.execute(room, parseEffectRequest({effect: "christmas"})!, {randomFn: ZERO_RANDOM});
        expect(transport.commands).toHaveLength(1);
        expect(transport.commands[0]!.payload.color).toEqual(red);

        transport.failForTargets.add(room.ID);
        await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.MIN_DWELL_MS);
        expect(transport.commands).toHaveLength(1);

        transport.failForTargets.clear();
        await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.MIN_DWELL_MS);
        // The group is still red, so the failed green step is retried instead of wrapping to red.
        expect(transport.commands).toHaveLength(2);
        expect(transport.commands[1]!.payload.color).toEqual(green);

        executor.cancelEffectCycle();
    });

    it("sends a colour step for a christmas request and keeps repeating it", async () => {
        const bulb = createIkeaRgbBulb("0x01", "Tree Bulb", []);
        const runtime = createMockRuntime([bulb]);
        const transport = new RecordingTransport();
        const stateStore = new LogicalStateStore();
        const executor = new EffectExecutor({
            zigbee: runtime.zigbee,
            state: runtime.state,
            config: validateConfig({palette_selection: {strategy: "first"}}),
            stateStore,
            transport,
            diagnostics: new DiagnosticLogger(runtime.logger, "info"),
        });

        const report = await executor.execute(bulb, parseEffectRequest({effect: "christmas"})!, {
            randomFn: ZERO_RANDOM,
        });
        expect(report.individualCommandsSent).toBe(1);
        expect(transport.commands[0]!.payload).toEqual({
            state: "ON",
            color: {r: 255, g: 0, b: 0},
            brightness: 254,
        });

        await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.MIN_DWELL_MS);
        expect(transport.commands).toHaveLength(2);
        expect(transport.commands[1]!.payload).toEqual({
            state: "ON",
            color: {r: 0, g: 255, b: 0},
            brightness: 254,
            transition: EFFECT_CYCLE_TIMING.MIN_TRANSITION_SECONDS,
        });

        // A colour reported mid-fade is the fade, not the user leaving the effect.
        const reconciliation = reconcileStateReport(
            "0x01",
            {state: "ON", color: {r: 128, g: 90, b: 40}, brightness: 254},
            stateStore,
        );
        expect(reconciliation.action).not.toBe("cleared");

        // A later request replaces the cycle instead of stacking a second one.
        await executor.execute(bulb, parseEffectRequest({effect: "cosmos"})!, {randomFn: ZERO_RANDOM});
        const commandsAfterReplacement = transport.commands.length;
        await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.MAX_DWELL_MS);
        expect(transport.commands).toHaveLength(commandsAfterReplacement);
    });

    it("cycles a halloween bulb through its three-colour palette", async () => {
        const bulb = createIkeaRgbBulb("0x01", "Porch Light", []);
        const runtime = createMockRuntime([bulb]);
        const transport = new RecordingTransport();
        const executor = createExecutor(runtime, transport);
        const paletteColors = EFFECT_DEFINITIONS.halloween.palette.map(payloadColor);

        await executor.execute(bulb, parseEffectRequest({effect: "halloween"})!, {randomFn: ZERO_RANDOM});
        const firstColor = transport.commands[0]!.payload.color;
        expect(paletteColors).toContainEqual(firstColor);

        await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.MIN_DWELL_MS);
        const secondColor = transport.commands[1]!.payload.color;
        expect(paletteColors).toContainEqual(secondColor);
        expect(secondColor).not.toEqual(firstColor);

        await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.MIN_DWELL_MS);
        const thirdColor = transport.commands[2]!.payload.color;
        expect(paletteColors).toContainEqual(thirdColor);
        expect(thirdColor).not.toEqual(secondColor);

        executor.cancelEffectCycle();
    });

    it("defaults every animated palette to 100% brightness", () => {
        for (const effect of [
            EFFECT_DEFINITIONS.christmas,
            EFFECT_DEFINITIONS.halloween,
            EFFECT_DEFINITIONS.patriotic,
            EFFECT_DEFINITIONS.prism,
        ]) {
            expect(effect.defaultBrightnessPct).toBe(100);
        }
    });

    it("defaults prism to pure, fully saturated hues at 100% brightness", async () => {
        // Fully saturated and fully bright: every channel sits at 0 or 255, except the 50% channel
        // an orange or violet hue needs.
        expect(EFFECT_DEFINITIONS.prism.palette).toEqual([
            [255, 0, 0],
            [255, 128, 0],
            [255, 255, 0],
            [128, 255, 0],
            [0, 255, 0],
            [0, 255, 128],
            [0, 255, 255],
            [0, 128, 255],
            [0, 0, 255],
            [128, 0, 255],
            [255, 0, 255],
            [255, 0, 128],
        ]);
        for (const tuple of EFFECT_DEFINITIONS.prism.palette) {
            expect(Math.max(...tuple)).toBe(255);
            expect(Math.min(...tuple)).toBe(0);
        }

        const bulb = createIkeaRgbBulb("0x01", "TV Lamp", []);
        const runtime = createMockRuntime([bulb]);
        const transport = new RecordingTransport();
        const executor = createExecutor(runtime, transport);
        const paletteColors = EFFECT_DEFINITIONS.prism.palette.map(payloadColor);

        await executor.execute(bulb, parseEffectRequest({effect: "prism"})!, {randomFn: ZERO_RANDOM});
        expect(transport.commands[0]!.payload).toEqual({
            state: "ON",
            color: {r: 255, g: 0, b: 0},
            brightness: 254,
        });
        expect(paletteColors).toContainEqual(transport.commands[0]!.payload.color);

        await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.MIN_DWELL_MS);
        expect(paletteColors).toContainEqual(transport.commands[1]!.payload.color);
        expect(transport.commands[1]!.payload.color).not.toEqual(transport.commands[0]!.payload.color);

        executor.cancelEffectCycle();
    });

    it("accepts a brightness override for prism on RGB and Hue bulbs", async () => {
        const ikea = createIkeaRgbBulb("0x01", "IKEA Lamp", []);
        const ikeaRuntime = createMockRuntime([ikea]);
        const ikeaTransport = new RecordingTransport();
        const ikeaExecutor = createExecutor(ikeaRuntime, ikeaTransport);

        await ikeaExecutor.execute(ikea, parseEffectRequest({effect: "prism", brightness_pct: 40})!, {
            randomFn: ZERO_RANDOM,
        });
        expect(ikeaTransport.commands[0]!.payload.brightness).toBe(102);
        ikeaExecutor.cancelEffectCycle();

        const hue = createNewHueBulb("0x02", "Hue Lamp");
        const hueRuntime = createMockRuntime([hue]);
        const hueTransport = new RecordingTransport();
        const hueExecutor = createExecutor(hueRuntime, hueTransport);

        await hueExecutor.execute(hue, parseEffectRequest({effect: "prism", brightness_pct: 40})!, {
            randomFn: ZERO_RANDOM,
        });
        // Prism is a plain colour cycle on Hue too, so its brightness rides along with the colour
        // instead of needing the deferred follow-up an activating native effect requires.
        expect(hueTransport.commands[0]!.payload).toEqual({
            state: "ON",
            effect: "stop_hue_effect",
            color: {r: 255, g: 0, b: 0},
            brightness: 102,
        });

        // Every cycle step keeps the override.
        await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.MIN_DWELL_MS);
        expect(hueTransport.commands[1]!.payload).toEqual({
            state: "ON",
            effect: "stop_hue_effect",
            color: {r: 255, g: 128, b: 0},
            brightness: 102,
            transition: EFFECT_CYCLE_TIMING.MIN_TRANSITION_SECONDS,
        });
        hueExecutor.cancelEffectCycle();
    });

    it("cycles a palette supplied with effect_color and never forwards the setting", async () => {
        const bulb = createIkeaRgbBulb("0x01", "TV Lamp", []);
        const runtime = createMockRuntime([bulb]);
        const transport = new RecordingTransport();
        const executor = createExecutor(runtime, transport);

        const report = await executor.execute(
            bulb,
            parseEffectRequest({
                effect: "prism",
                effect_color: ["#ff0000", {r: 0, g: 255, b: 0}, [0, 0, 255]],
            })!,
            {randomFn: ZERO_RANDOM},
        );

        expect(report.resolvedPlans[0]!.renderingStrategy).toBe("basic_rgb");
        expect(transport.commands[0]!.payload).toEqual({
            state: "ON",
            color: {r: 255, g: 0, b: 0},
            brightness: 254,
        });

        await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.MIN_DWELL_MS);
        expect(transport.commands[1]!.payload.color).toEqual({r: 0, g: 255, b: 0});
        expect(transport.commands[1]!.payload.transition).toBe(EFFECT_CYCLE_TIMING.MIN_TRANSITION_SECONDS);

        // Every step stays inside the supplied palette.
        await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.MIN_DWELL_MS);
        expect([
            {r: 255, g: 0, b: 0},
            {r: 0, g: 255, b: 0},
            {r: 0, g: 0, b: 255},
        ]).toContainEqual(transport.commands[2]!.payload.color);

        executor.cancelEffectCycle();
    });

    it("applies effect_color, effect_speed, and effect_mode to any animated effect", async () => {
        const bulb = createIkeaRgbBulb("0x01", "Hallway", []);
        const runtime = createMockRuntime([bulb]);
        const transport = new RecordingTransport();
        const executor = createExecutor(runtime, transport);
        const speed = EFFECT_SPEED_LIMITS.MAX;

        await executor.execute(
            bulb,
            parseEffectRequest({
                effect: "halloween",
                effect_color: ["#ff0000", "#00ff00", "#0000ff"],
                effect_speed: speed,
                effect_mode: "sequence",
            })!,
            {randomFn: ZERO_RANDOM},
        );

        expect(transport.commands[0]!.payload.color).toEqual({r: 255, g: 0, b: 0});

        const fastDwellMs = EFFECT_CYCLE_TIMING.MIN_DWELL_MS / resolveCycleSpeedFactor(speed);
        await vi.advanceTimersByTimeAsync(fastDwellMs);
        expect(transport.commands[1]!.payload.color).toEqual({r: 0, g: 255, b: 0});

        await vi.advanceTimersByTimeAsync(fastDwellMs);
        expect(transport.commands[2]!.payload.color).toEqual({r: 0, g: 0, b: 255});
        expect(transport.commands[2]!.payload.transition).toBe(
            Math.round(EFFECT_CYCLE_TIMING.MIN_TRANSITION_SECONDS / resolveCycleSpeedFactor(speed)),
        );

        executor.cancelEffectCycle();
    });

    it("clamps effect_speed to its bounds", () => {
        expect(parseEffectRequest({effect: "prism", effect_speed: 100})!.effectSpeed).toBe(
            EFFECT_SPEED_LIMITS.MINUTES_MODE_MAX,
        );
        expect(parseEffectRequest({effect: "prism", effect_speed: -1})!.effectSpeed).toBe(
            EFFECT_SPEED_LIMITS.MIN,
        );
        expect(parseEffectRequest({effect: "prism", effect_speed: 0.25})!.effectSpeed).toBe(0.25);
    });

    it("rejects malformed effect settings instead of applying a default", async () => {
        const bulb = createIkeaRgbBulb("0x01", "TV Lamp", []);
        const runtime = createMockRuntime([bulb]);
        const transport = new RecordingTransport();
        const executor = createExecutor(runtime, transport);

        const cases: ReadonlyArray<readonly [Record<string, unknown>, string]> = [
            [{effect: "prism", effect_color: ["#ff0000"]}, "effect_color"],
            [{effect: "prism", effect_color: ["#ff0000", "not-a-colour"]}, "effect_color"],
            [{effect: "prism", effect_speed: "fast"}, "effect_speed"],
            [{effect: "prism", effect_mode: "rainbow"}, "effect_mode"],
        ];

        for (const [payload, setting] of cases) {
            const request = parseEffectRequest(payload)!;
            expect(request.effectSettingsError).toContain(setting);
            const report = await executor.execute(bulb, request, {randomFn: ZERO_RANDOM});
            expect(report.resolvedPlans).toHaveLength(0);
        }

        expect(transport.commands).toHaveLength(0);
        expect(
            runtime.logs.some((entry) => entry.level === "warn" && entry.message.includes("effect_color")),
        ).toBe(true);
    });

    it("renders prism as a plain colour cycle on Hue, stopping any running effect first", async () => {
        const hue = createNewHueBulb("0x01", "Hue Lamp");
        const runtime = createMockRuntime([hue]);
        const transport = new RecordingTransport();
        const executor = createExecutor(runtime, transport);

        const report = await executor.execute(hue, parseEffectRequest({effect: "prism"})!, {
            randomFn: ZERO_RANDOM,
        });
        // A native effect would supply its own colours and timing, so prism never activates one.
        expect(report.resolvedPlans[0]!.renderingStrategy).toBe("basic_rgb");
        expect(report.resolvedPlans[0]!.physicalEffect).toBeNull();
        expect(transport.commands[0]!.payload).toEqual({
            state: "ON",
            effect: "stop_hue_effect",
            color: {r: 255, g: 0, b: 0},
            brightness: 254,
        });

        await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.MIN_DWELL_MS);
        expect(transport.commands[1]!.payload).toEqual({
            state: "ON",
            effect: "stop_hue_effect",
            color: {r: 255, g: 128, b: 0},
            brightness: 254,
            transition: EFFECT_CYCLE_TIMING.MIN_TRANSITION_SECONDS,
        });

        executor.cancelEffectCycle();
    });

    it("defers an explicit brightness for a native Hue effect and sends it once", async () => {
        const hue = createNewHueBulb("0x01", "Hue Lamp");
        const runtime = createMockRuntime([hue]);
        const transport = new RecordingTransport();
        const executor = createExecutor(runtime, transport);

        await executor.execute(hue, parseEffectRequest({effect: "sunbeam", brightness_pct: 40})!, {
            randomFn: ZERO_RANDOM,
        });
        // Activating the native effect resets brightness, so the effect goes out without it.
        expect(transport.commands[0]!.payload.brightness).toBeUndefined();
        expect(transport.commands[0]!.payload.effect).toBe("sunbeam");

        // The bulb's first report still shows the reset level: one follow-up restores the request.
        await executor.flushDeferredBrightness(hue.ieeeAddr, {state: "ON", brightness: 254, effect: "sunbeam"});
        expect(transport.commands[1]!.payload).toEqual({state: "ON", brightness: 102});

        // The queue is consumed by that send, so a confirmed report sends nothing more.
        await executor.flushDeferredBrightness(hue.ieeeAddr, {state: "ON", brightness: 102, effect: "sunbeam"});
        expect(transport.commands).toHaveLength(2);

        executor.cancelEffectCycle();
    });

    it("scales prism's own schedule with effect_speed without sending it to the bulb", async () => {
        const hue = createNewHueBulb("0x01", "Hue Lamp");
        const runtime = createMockRuntime([hue]);
        const transport = new RecordingTransport();
        const executor = createExecutor(runtime, transport);

        await executor.execute(hue, parseEffectRequest({effect: "prism", effect_speed: 0.8})!, {
            randomFn: ZERO_RANDOM,
        });

        expect(transport.commands[0]!.payload.effect_speed).toBeUndefined();
        expect(transport.commands[0]!.payload.effect).toBe("stop_hue_effect");

        // Prism's pace comes from the extension's scheduler, so the speed only shortens the dwell.
        await vi.advanceTimersByTimeAsync(
            Math.round(EFFECT_CYCLE_TIMING.MIN_DWELL_MS / resolveCycleSpeedFactor(0.8)),
        );
        expect(transport.commands).toHaveLength(2);
        expect(transport.commands[1]!.payload.effect_speed).toBeUndefined();

        executor.cancelEffectCycle();
    });

    it("keeps a legacy Hue bulb on plain palette colours, stopping any native effect", async () => {
        const legacy = createLegacyHueBulb("0x01", "Old Hue Lamp");
        const runtime = createMockRuntime([legacy]);
        const transport = new RecordingTransport();
        const executor = createExecutor(runtime, transport);
        const [red, green] = EFFECT_DEFINITIONS.christmas.palette.map(payloadColor);

        const report = await executor.execute(legacy, parseEffectRequest({effect: "christmas"})!, {
            randomFn: ZERO_RANDOM,
        });
        expect(report.resolvedPlans[0]!.renderingStrategy).toBe("basic_rgb");
        expect(report.resolvedPlans[0]!.physicalEffect).toBeNull();
        expect(transport.commands[0]!.payload).toEqual({
            state: "ON",
            effect: "stop_hue_effect",
            color: red,
            brightness: 254,
        });

        await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.MIN_DWELL_MS);
        expect(transport.commands[1]!.payload).toEqual({
            state: "ON",
            effect: "stop_hue_effect",
            color: green,
            brightness: 254,
            transition: EFFECT_CYCLE_TIMING.MIN_TRANSITION_SECONDS,
        });

        executor.cancelEffectCycle();
    });

    it("applies effect_speed and effect_color to a legacy Hue palette cycle", async () => {
        const legacy = createLegacyHueBulb("0x01", "Old Hue Lamp");
        const runtime = createMockRuntime([legacy]);
        const transport = new RecordingTransport();
        const executor = createExecutor(runtime, transport);

        const report = await executor.execute(
            legacy,
            parseEffectRequest({
                effect: "christmas",
                effect_color: ["#112233", "#445566"],
                effect_speed: 0.8,
            })!,
            {randomFn: ZERO_RANDOM},
        );

        expect(report.resolvedPlans[0]!.renderingStrategy).toBe("basic_rgb");
        // The request's palette replaces the built-in christmas one, and the speed stays internal.
        expect(transport.commands[0]!.payload).toEqual({
            state: "ON",
            effect: "stop_hue_effect",
            color: {r: 0x11, g: 0x22, b: 0x33},
            brightness: 254,
        });

        const speedFactor = resolveCycleSpeedFactor(0.8);
        await vi.advanceTimersByTimeAsync(
            Math.round(EFFECT_CYCLE_TIMING.MIN_DWELL_MS / speedFactor),
        );
        expect(transport.commands[1]!.payload).toEqual({
            state: "ON",
            effect: "stop_hue_effect",
            color: {r: 0x44, g: 0x55, b: 0x66},
            brightness: 254,
            transition: Math.round(EFFECT_CYCLE_TIMING.MIN_TRANSITION_SECONDS / speedFactor),
        });

        executor.cancelEffectCycle();
    });

    it("gives every group member its own ordered cycle and can stop one member", async () => {
        const hueA = createNewHueBulb("0x01", "Hue A");
        const hueB = createNewHueBulb("0x02", "Hue B");
        const room = createMockGroup(7, "Living Room", [hueA, hueB]);
        const runtime = createMockRuntime([hueA, hueB], [room]);
        const transport = new RecordingTransport();
        const executor = new EffectExecutor({
            zigbee: runtime.zigbee,
            state: runtime.state,
            // Even with group-consistent selection on, animated palettes keep per-bulb starts.
            config: validateConfig({palette_selection: {strategy: "random", group_consistent: true}}),
            stateStore: new LogicalStateStore(),
            transport,
            diagnostics: new DiagnosticLogger(runtime.logger, "info"),
        });

        // Plan order: A's start draw 0 -> red, B's start draw 0.7 -> blue.
        const startDraws = [0, 0.7];
        let draw = 0;
        const randomFn = (): number => startDraws[draw++] ?? 0;

        const report = await executor.execute(
            room,
            parseEffectRequest({effect: "prism", effect_mode: "sequence"})!,
            {randomFn},
        );

        // Different start colours mean no single groupcast payload serves both bulbs.
        expect(report.individualCommandsSent).toBe(2);
        expect(transport.commands.map((command) => [command.targetId, command.payload.color])).toEqual([
            ["0x01", {r: 255, g: 0, b: 0}],
            ["0x02", {r: 0, g: 0, b: 255}],
        ]);

        // Each bulb walks the palette in order from its own start, on its own timer.
        await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.MIN_DWELL_MS);
        const afterOneStep = new Map(
            transport.commands.slice(2).map((command) => [command.targetId, command.payload.color]),
        );
        expect(afterOneStep.get("0x01")).toEqual({r: 255, g: 128, b: 0});
        expect(afterOneStep.get("0x02")).toEqual({r: 128, g: 0, b: 255});

        // Stopping one member leaves the other member's cycle running.
        executor.cancelEffectCycle("0x01");
        await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.MIN_DWELL_MS);
        const afterCancel = transport.commands.slice(4);
        expect(afterCancel).toHaveLength(1);
        expect(afterCancel[0]!.targetId).toBe("0x02");
        expect(afterCancel[0]!.payload.color).toEqual({r: 255, g: 0, b: 255});

        executor.cancelEffectCycle();
    });

    it("balances random palette steps across the whole group, not each bulb alone", async () => {
        const hueA = createNewHueBulb("0x01", "Hue A");
        const hueB = createNewHueBulb("0x02", "Hue B");
        const room = createMockGroup(8, "Hallway", [hueA, hueB]);
        const runtime = createMockRuntime([hueA, hueB], [room]);
        const transport = new RecordingTransport();
        const executor = new EffectExecutor({
            zigbee: runtime.zigbee,
            state: runtime.state,
            // group_best keeps both opening colours identical (the `first` strategy), so only a
            // tally shared across the group can stop their first random step repeating a colour.
            config: validateConfig({
                effect_group_mode: "group_best",
                palette_selection: {strategy: "first"},
            }),
            stateStore: new LogicalStateStore(),
            transport,
            diagnostics: new DiagnosticLogger(runtime.logger, "info"),
        });

        await executor.execute(
            room,
            parseEffectRequest({
                effect: "prism",
                effect_color: [
                    [255, 0, 0],
                    [0, 255, 0],
                    [0, 0, 255],
                    [255, 255, 0],
                ],
                effect_mode: "random",
            })!,
            {randomFn: ZERO_RANDOM},
        );

        // Both bulbs open on red, so every other colour is unused and tied.
        expect(transport.commands[0]!.payload.color).toEqual({r: 255, g: 0, b: 0});

        await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.MIN_DWELL_MS);
        const steps = new Map(
            transport.commands.slice(1).map((command) => [command.targetId, command.payload.color]),
        );
        expect(steps.get("0x01")).toEqual({r: 0, g: 255, b: 0});
        // The first bulb's new green is now in the room, so the same dice send the second bulb to
        // the next unused colour instead; the group reaches both in one round.
        expect(steps.get("0x02")).toEqual({r: 0, g: 0, b: 255});

        executor.cancelEffectCycle();
    });

    it("keeps a group larger than its palette cycling, reusing colours without stalling", async () => {
        const bulbs = ["0x01", "0x02", "0x03", "0x04"].map((address, index) =>
            createNewHueBulb(address, `Hue ${index + 1}`),
        );
        const room = createMockGroup(9, "Big Room", bulbs);
        const runtime = createMockRuntime(bulbs, [room]);
        const transport = new RecordingTransport();
        const executor = new EffectExecutor({
            zigbee: runtime.zigbee,
            state: runtime.state,
            // individual_distinct cannot give four bulbs three distinct colours, so the palette
            // also runs out while the opening colours are being assigned.
            config: validateConfig({palette_selection: {strategy: "first"}}),
            stateStore: new LogicalStateStore(),
            transport,
            diagnostics: new DiagnosticLogger(runtime.logger, "info"),
        });
        const paletteTuples: RgbTuple[] = [
            [255, 0, 0],
            [0, 255, 0],
            [0, 0, 255],
        ];
        const paletteColors = paletteTuples.map(payloadColor);

        await executor.execute(
            room,
            parseEffectRequest({effect: "prism", effect_color: paletteTuples})!,
            {randomFn: ZERO_RANDOM},
        );

        // Three bulbs open on distinct colours; the fourth reuses one once the palette is exhausted.
        const startColors = transport.commands.map((command) => command.payload.color);
        expect(startColors).toHaveLength(4);
        expect(new Set(startColors.map((color) => JSON.stringify(color))).size).toBe(3);
        for (const color of startColors) {
            expect(paletteColors).toContainEqual(color);
        }
        let previousColors = new Map(
            transport.commands.map((command) => [command.targetId, command.payload.color]),
        );

        for (let round = 1; round <= 2; round += 1) {
            const before = transport.commands.length;
            await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.MIN_DWELL_MS);
            const steps = transport.commands.slice(before);
            expect(steps).toHaveLength(4);
            for (const step of steps) {
                expect(paletteColors).toContainEqual(step.payload.color);
                // Every bulb still steps; a palette smaller than the group cannot stop that.
                expect(step.payload.color).not.toEqual(previousColors.get(step.targetId));
            }
            previousColors = new Map(steps.map((step) => [step.targetId, step.payload.color]));
        }

        executor.cancelEffectCycle();
    });

    it("leaves bulbs without colour on their static fallback", async () => {
        const bulb = createIkeaRgbBulb("0x01", "White Only Bulb", []);
        const runtime = createMockRuntime([bulb]);
        const transport = new RecordingTransport();
        const executor = new EffectExecutor({
            zigbee: runtime.zigbee,
            state: runtime.state,
            config: validateConfig({device_overrides: {"White Only Bulb": {supports_color: false}}}),
            stateStore: new LogicalStateStore(),
            transport,
            diagnostics: new DiagnosticLogger(runtime.logger, "info"),
        });

        await executor.execute(bulb, parseEffectRequest({effect: "patriotic"})!, {randomFn: ZERO_RANDOM});
        expect(transport.commands[0]!.payload.color).toBeUndefined();

        await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.MAX_DWELL_MS);
        expect(transport.commands).toHaveLength(1);
    });
});
