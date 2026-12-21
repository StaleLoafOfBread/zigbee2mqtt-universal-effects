import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {validateConfig} from "../src/config/validation.js";
import {EFFECT_CYCLE_TIMING, EFFECT_SPEED_LIMITS} from "../src/constants/index.js";
import {DiagnosticLogger} from "../src/diagnostics/logger.js";
import {buildEffectDefinition, EFFECT_DEFINITIONS} from "../src/core/effects/definitions.js";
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
import type {EffectDefinition, NormalizedColor, RgbTuple} from "../src/types/effects.js";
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

    it("breaks area ties by least-used colour globally, then randomly when global usage also ties", () => {
        const palette = normalizeCyclePalette(EFFECT_DEFINITIONS.halloween.palette);
        const green = palette[0]!;
        const purple = palette[1]!;
        const orange = palette[2]!;

        // Area has only green, so purple and orange tie at 0 in the area; globally purple is in use,
        // so orange wins regardless of randomFn.
        expect(pickNextCycleIndex(palette, 0, [green], "random", ZERO_RANDOM, [green, purple])).toBe(2);
        expect(pickNextCycleIndex(palette, 0, [green], "random", () => 0.99, [green, purple])).toBe(2);

        // When both purple and orange tie globally as well, randomFn breaks the remaining tie.
        expect(pickNextCycleIndex(palette, 0, [green], "random", ZERO_RANDOM, [green, purple, orange])).toBe(1);
        expect(pickNextCycleIndex(palette, 0, [green], "random", () => 0.99, [green, purple, orange])).toBe(2);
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

    it("retries a skipped change after a short dwell instead of the normal one", async () => {
        const runtime = createMockRuntime([]);
        const scheduler = new PaletteCycleScheduler(new DiagnosticLogger(runtime.logger, "error"));
        let picks = 0;
        let ticks = 0;

        scheduler.start({
            deviceId: "0x01",
            effectName: "prism",
            palette: EFFECT_DEFINITIONS.prism.palette,
            initialColor: CHRISTMAS_RED,
            mode: "sequence",
            randomFn: ZERO_RANDOM,
            nextIndexPicker: (_palette, currentIndex) => {
                picks += 1;
                return currentIndex;
            },
            onTick: async () => {
                ticks += 1;
            },
        });

        expect(scheduler.getTiming("0x01")!.dwellSeconds).toBe(
            EFFECT_CYCLE_TIMING.INITIAL_MIN_DWELL_MS / 1000,
        );
        await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.INITIAL_MIN_DWELL_MS);
        expect(picks).toBe(1);
        expect(ticks).toBe(0);
        expect(scheduler.getTiming("0x01")!.dwellSeconds).toBe(
            EFFECT_CYCLE_TIMING.SKIP_RETRY_DWELL_MS / 1000,
        );

        await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.SKIP_RETRY_DWELL_MS - 1);
        expect(picks).toBe(1);
        await vi.advanceTimersByTimeAsync(1);
        expect(picks).toBe(2);
        expect(ticks).toBe(0);

        scheduler.cancelAll();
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

    it("applies accent slots and gives each repeated slot its own dwell in sequence mode", async () => {
        const bulb = createIkeaRgbBulb("0x01", "Hallway", []);
        const runtime = createMockRuntime([bulb]);
        const transport = new RecordingTransport();
        const executor = createExecutor(runtime, transport);

        await executor.execute(
            bulb,
            parseEffectRequest({
                effect: "christmas",
                effect_palette_mode: "accent",
                effect_mode: "sequence",
            })!,
            {randomFn: ZERO_RANDOM},
        );

        expect(transport.commands[0]!.payload.color).toEqual({r: 255, g: 0, b: 0});
        await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.MIN_DWELL_MS);
        expect(transport.commands[1]!.payload.color).toEqual({r: 0, g: 255, b: 0});
        await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.MIN_DWELL_MS);
        expect(transport.commands[2]!.payload.color).toEqual({r: 255, g: 200, b: 20});

        // The second gold slot is a normal dwell on the same colour: no redundant command, no stall.
        await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.MIN_DWELL_MS);
        expect(transport.commands).toHaveLength(3);
        await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.MIN_DWELL_MS);
        expect(transport.commands).toHaveLength(4);
        expect(transport.commands[3]!.payload.color).toEqual({r: 255, g: 0, b: 0});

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
            [{effect: "prism", effect_palette_mode: "glow"}, "effect_palette_mode"],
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
        const currentColors = new Map(
            transport.commands.map((command) => [command.targetId, command.payload.color]),
        );

        for (let round = 1; round <= 4; round += 1) {
            const before = transport.commands.length;
            await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.MIN_DWELL_MS);
            const steps = transport.commands.slice(before);
            // Bulbs alone on a colour skip their change to keep that colour present, but the
            // group has more bulbs than colours, so some bulb always has a shared colour to move.
            expect(steps.length).toBeGreaterThan(0);
            for (const step of steps) {
                expect(paletteColors).toContainEqual(step.payload.color);
                expect(step.payload.color).not.toEqual(currentColors.get(step.targetId));
                currentColors.set(step.targetId, step.payload.color);
            }
            // Every palette colour stays represented across the group.
            const shown = [...currentColors.values()].map((color) => JSON.stringify(color));
            expect(new Set(shown).size).toBe(3);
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

    it("shares colour and timing across ungrouped bulbs with the same effect_sync_id", async () => {
        const bulbA = createNewHueBulb("0x01", "Tall Lamp Center");
        const bulbB = createNewHueBulb("0x02", "Tall Lamp Outer 01");
        const runtime = createMockRuntime([bulbA, bulbB]);
        const transport = new RecordingTransport();
        const executor = new EffectExecutor({
            zigbee: runtime.zigbee,
            state: runtime.state,
            config: validateConfig({palette_selection: {strategy: "random"}}),
            stateStore: new LogicalStateStore(),
            transport,
            diagnostics: new DiagnosticLogger(runtime.logger, "info"),
        });

        await executor.execute(
            bulbA,
            parseEffectRequest({effect: "halloween", effect_sync_id: "tall_lamp"})!,
            {randomFn: () => 0.99},
        );
        await executor.execute(
            bulbB,
            parseEffectRequest({effect: "halloween", effect_sync_id: "tall_lamp"})!,
            {randomFn: ZERO_RANDOM},
        );

        expect(transport.commands).toHaveLength(2);
        const startA = transport.commands[0]!.payload.color;
        const startB = transport.commands[1]!.payload.color;
        expect(startB).toEqual(startA);

        // One shared timer tick advances both bulbs to the same colour with the same transition.
        await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.INITIAL_MAX_DWELL_MS);
        expect(transport.commands).toHaveLength(4);
        const stepA = transport.commands.find((cmd, idx) => idx >= 2 && cmd.targetId === bulbA.ieeeAddr)!;
        const stepB = transport.commands.find((cmd, idx) => idx >= 2 && cmd.targetId === bulbB.ieeeAddr)!;
        expect(stepA.payload.color).toEqual(stepB.payload.color);
        expect(stepA.payload.transition).toBe(stepB.payload.transition);
        expect(stepA.payload.color).not.toEqual(startA);

        // Cancelling bulbA leaves bulbB cycling on the shared schedule.
        executor.cancelEffectCycle(bulbA.ieeeAddr);
        const countAfterCancelA = transport.commands.length;
        await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.MAX_DWELL_MS);
        expect(transport.commands.length).toBe(countAfterCancelA + 1);
        expect(transport.commands.at(-1)!.targetId).toBe(bulbB.ieeeAddr);

        // Cancelling bulbB stops the shared schedule completely.
        executor.cancelEffectCycle(bulbB.ieeeAddr);
        const countAfterCancelB = transport.commands.length;
        await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.MAX_DWELL_MS * 2);
        expect(transport.commands.length).toBe(countAfterCancelB);
    });

    it("avoids race when concurrent requests share an effect_sync_id", async () => {
        const bulbA = createNewHueBulb("0x01", "Tall Lamp Center");
        const bulbB = createNewHueBulb("0x02", "Tall Lamp Outer 01");
        const runtime = createMockRuntime([bulbA, bulbB]);
        const transport = new RecordingTransport();
        const executor = new EffectExecutor({
            zigbee: runtime.zigbee,
            state: runtime.state,
            config: validateConfig({palette_selection: {strategy: "random"}}),
            stateStore: new LogicalStateStore(),
            transport,
            diagnostics: new DiagnosticLogger(runtime.logger, "info"),
        });

        await Promise.all([
            executor.execute(bulbA, parseEffectRequest({effect: "halloween", effect_sync_id: "tall_lamp"})!, {
                randomFn: () => 0.99,
            }),
            executor.execute(bulbB, parseEffectRequest({effect: "halloween", effect_sync_id: "tall_lamp"})!, {
                randomFn: ZERO_RANDOM,
            }),
        ]);

        expect(transport.commands).toHaveLength(2);
        expect(transport.commands[1]!.payload.color).toEqual(transport.commands[0]!.payload.color);

        await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.MAX_DWELL_MS);
        expect(transport.commands).toHaveLength(4);
        expect(transport.commands[2]!.payload.color).toEqual(transport.commands[3]!.payload.color);
        expect(transport.commands[2]!.payload.transition).toBe(transport.commands[3]!.payload.transition);

        executor.cancelEffectCycle();
    });

    it("balances concurrent ungrouped bulbs in the same Zigbee group across distinct colours", async () => {
        const bulbA = createNewHueBulb("0x01", "TV Left");
        const bulbB = createNewHueBulb("0x02", "TV Right");
        const familyRoom = createMockGroup(4, "Family Room", [bulbA, bulbB]);
        const runtime = createMockRuntime([bulbA, bulbB], [familyRoom]);
        const transport = new RecordingTransport();
        const executor = new EffectExecutor({
            zigbee: runtime.zigbee,
            state: runtime.state,
            config: validateConfig({palette_selection: {strategy: "random"}}),
            stateStore: new LogicalStateStore(),
            transport,
            diagnostics: new DiagnosticLogger(runtime.logger, "info"),
        });

        // Both use ZERO_RANDOM simultaneously; bulbB must see bulbA's optimistic choice and pick a different colour.
        await Promise.all([
            executor.execute(bulbA, parseEffectRequest({effect: "halloween"})!, {randomFn: ZERO_RANDOM}),
            executor.execute(bulbB, parseEffectRequest({effect: "halloween"})!, {randomFn: ZERO_RANDOM}),
        ]);

        expect(transport.commands).toHaveLength(2);
        expect(transport.commands[0]!.payload.color).not.toEqual(transport.commands[1]!.payload.color);

        // On subsequent ticks, both bulbs keep balancing against the room (not landing on the same colour).
        await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.MIN_DWELL_MS);
        expect(transport.commands).toHaveLength(4);
        expect(transport.commands[2]!.payload.color).not.toEqual(transport.commands[3]!.payload.color);

        executor.cancelEffectCycle();
    });

    it("syncs ungrouped bulbs configured in sync_groups without effect_sync_id in the request", async () => {
        const bulbA = createNewHueBulb("0x01", "Tall Lamp Center");
        const bulbB = createNewHueBulb("0x02", "Tall Lamp Outer 01");
        const runtime = createMockRuntime([bulbA, bulbB]);
        const transport = new RecordingTransport();
        const executor = new EffectExecutor({
            zigbee: runtime.zigbee,
            state: runtime.state,
            config: validateConfig({
                palette_selection: {strategy: "random"},
                sync_groups: {
                    tall_lamp: ["Tall Lamp Center", "Tall Lamp Outer 01"],
                },
            }),
            stateStore: new LogicalStateStore(),
            transport,
            diagnostics: new DiagnosticLogger(runtime.logger, "info"),
        });

        await executor.execute(bulbA, parseEffectRequest({effect: "halloween"})!, {randomFn: () => 0.99});
        await executor.execute(bulbB, parseEffectRequest({effect: "halloween"})!, {randomFn: ZERO_RANDOM});

        expect(transport.commands).toHaveLength(2);
        expect(transport.commands[1]!.payload.color).toEqual(transport.commands[0]!.payload.color);

        await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.MAX_DWELL_MS);
        expect(transport.commands).toHaveLength(4);
        expect(transport.commands[2]!.payload.color).toEqual(transport.commands[3]!.payload.color);
        expect(transport.commands[2]!.payload.transition).toBe(transport.commands[3]!.payload.transition);

        executor.cancelEffectCycle();
    });

    it("syncs configured sync_groups within a Zigbee group while keeping other members distinct", async () => {
        const tallA = createNewHueBulb("0x01", "Tall Lamp Center");
        const tallB = createNewHueBulb("0x02", "Tall Lamp Outer 01");
        const tvLeft = createNewHueBulb("0x03", "TV Left");
        const jellyfish = createNewHueBulb("0x04", "Jellyfish Lamp");
        const familyRoom = createMockGroup(4, "Family Room", [tallA, tallB, tvLeft, jellyfish]);
        const runtime = createMockRuntime([tallA, tallB, tvLeft, jellyfish], [familyRoom]);
        const transport = new RecordingTransport();
        const executor = new EffectExecutor({
            zigbee: runtime.zigbee,
            state: runtime.state,
            config: validateConfig({
                palette_selection: {strategy: "random"},
                effect_group_mode: "individual_distinct",
                sync_groups: {
                    tall_lamp: ["Tall Lamp Center", "Tall Lamp Outer 01"],
                },
            }),
            stateStore: new LogicalStateStore(),
            transport,
            diagnostics: new DiagnosticLogger(runtime.logger, "info"),
        });

        await executor.execute(familyRoom, parseEffectRequest({effect: "halloween"})!, {randomFn: ZERO_RANDOM});

        expect(transport.commands).toHaveLength(4);
        const byTarget = new Map(transport.commands.map((cmd) => [cmd.targetId, cmd.payload.color]));
        const tallColor = byTarget.get(tallA.ieeeAddr);
        expect(byTarget.get(tallB.ieeeAddr)).toEqual(tallColor);
        expect(byTarget.get(tvLeft.ieeeAddr)).not.toEqual(tallColor);
        expect(byTarget.get(jellyfish.ieeeAddr)).not.toEqual(tallColor);
        expect(byTarget.get(tvLeft.ieeeAddr)).not.toEqual(byTarget.get(jellyfish.ieeeAddr));

        // On tick, tallA and tallB move together on one shared schedule while tvLeft and jellyfish step independently.
        await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.MIN_DWELL_MS);
        const stepCommands = transport.commands.slice(4);
        expect(stepCommands).toHaveLength(4);
        const stepByTarget = new Map(stepCommands.map((cmd) => [cmd.targetId, cmd.payload]));
        expect(stepByTarget.get(tallA.ieeeAddr)!.color).toEqual(stepByTarget.get(tallB.ieeeAddr)!.color);
        expect(stepByTarget.get(tallA.ieeeAddr)!.transition).toBe(stepByTarget.get(tallB.ieeeAddr)!.transition);
        expect(stepByTarget.get(tallA.ieeeAddr)!.color).not.toEqual(tallColor);

        executor.cancelEffectCycle();
    });

    it("restarts a sync_group schedule when effect_palette_mode changes", async () => {
        const bulbA = createNewHueBulb("0x01", "Tall Lamp Center");
        const bulbB = createNewHueBulb("0x02", "Tall Lamp Outer 01");
        const runtime = createMockRuntime([bulbA, bulbB]);
        const transport = new RecordingTransport();
        const executor = new EffectExecutor({
            zigbee: runtime.zigbee,
            state: runtime.state,
            config: validateConfig({
                palette_selection: {strategy: "first"},
                sync_groups: {tall_lamp: [bulbA.name, bulbB.name]},
            }),
            stateStore: new LogicalStateStore(),
            transport,
            diagnostics: new DiagnosticLogger(runtime.logger, "info"),
        });

        const pure = parseEffectRequest({effect: "christmas", effect_mode: "sequence"})!;
        await executor.execute(bulbA, pure, {randomFn: ZERO_RANDOM});
        await executor.execute(bulbB, pure, {randomFn: ZERO_RANDOM});
        await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.MIN_DWELL_MS);
        expect(transport.commands.slice(-2).map((cmd) => cmd.payload.color)).toEqual([
            {r: 0, g: 255, b: 0},
            {r: 0, g: 255, b: 0},
        ]);

        const accent = parseEffectRequest({
            effect: "christmas",
            effect_mode: "sequence",
            effect_palette_mode: "accent",
        })!;
        await executor.execute(bulbA, accent, {randomFn: ZERO_RANDOM});
        await executor.execute(bulbB, accent, {randomFn: ZERO_RANDOM});
        // Both keep the current green, but the restarted sync schedule now uses the accent palette.
        expect(transport.commands.slice(-2).map((cmd) => cmd.payload.color)).toEqual([
            {r: 0, g: 255, b: 0},
            {r: 0, g: 255, b: 0},
        ]);

        // Pure Christmas goes green to red; accent Christmas goes green to gold.
        await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.MIN_DWELL_MS);
        expect(transport.commands.slice(-2).map((cmd) => cmd.payload.color)).toEqual([
            {r: 255, g: 200, b: 20},
            {r: 255, g: 200, b: 20},
        ]);

        executor.cancelEffectCycle();
    });

    it("keeps all sync_group members aligned when all 4 bulbs are concurrently re-triggered", async () => {
        const tallA = createNewHueBulb("0x01", "Tall Lamp Center");
        const tallB = createNewHueBulb("0x02", "Tall Lamp Outer 01");
        const tallC = createNewHueBulb("0x03", "Tall Lamp Outer 02");
        const tallD = createNewHueBulb("0x04", "Tall Lamp Outer 03");
        const bulbs = [tallA, tallB, tallC, tallD];
        const runtime = createMockRuntime(bulbs);
        const transport = new RecordingTransport();
        const executor = new EffectExecutor({
            zigbee: runtime.zigbee,
            state: runtime.state,
            config: validateConfig({
                palette_selection: {strategy: "random"},
                sync_groups: {
                    tall_lamp: bulbs.map((b) => b.name),
                },
            }),
            stateStore: new LogicalStateStore(),
            transport,
            diagnostics: new DiagnosticLogger(runtime.logger, "info"),
        });

        // Initial run puts all 4 bulbs in an active sync cycle on palette[0].
        await Promise.all(
            bulbs.map((bulb) =>
                executor.execute(bulb, parseEffectRequest({effect: "halloween"})!, {randomFn: ZERO_RANDOM}),
            ),
        );
        expect(transport.commands).toHaveLength(4);
        const initialColor = transport.commands[0]!.payload.color;

        // Re-triggering all 4 concurrently: bulb 4 cancels the last member of the old sync cycle
        // while bulbs 1-3 are still in-flight. Ref-counted pendingSyncColors keeps all 4 aligned.
        await Promise.all(
            bulbs.map((bulb, idx) =>
                executor.execute(bulb, parseEffectRequest({effect: "halloween"})!, {
                    randomFn: idx === 3 ? () => 0.99 : ZERO_RANDOM,
                }),
            ),
        );
        const retriggerCommands = transport.commands.slice(4);
        expect(retriggerCommands).toHaveLength(4);
        for (const cmd of retriggerCommands) {
            expect(cmd.payload.color).toEqual(initialColor);
        }

        // Subsequent timer tick moves all 4 bulbs together to the same next colour.
        await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.MIN_DWELL_MS);
        const tickCommands = transport.commands.slice(8);
        expect(tickCommands).toHaveLength(4);
        const nextColor = tickCommands[0]!.payload.color;
        expect(nextColor).not.toEqual(initialColor);
        for (const cmd of tickCommands) {
            expect(cmd.payload.color).toEqual(nextColor);
        }

        executor.cancelEffectCycle();
    });

    it("keeps a bulb's existing palette colour when first applied and carries effect_overlay across ticks", async () => {
        const bulb = createNewHueBulb("0x01", "TV Left");
        const runtime = createMockRuntime([bulb]);
        // Bulb is already on Hue gamut blue ({hue: 240, saturation: 100}).
        runtime.physicalStates.set(bulb.ID, {
            state: "ON",
            brightness: 254,
            color_mode: "xy",
            color: {x: 0.1355, y: 0.0399, hue: 240, saturation: 100},
        });
        const transport = new RecordingTransport();
        const executor = new EffectExecutor({
            zigbee: runtime.zigbee,
            state: runtime.state,
            config: validateConfig({palette_selection: {strategy: "random"}}),
            stateStore: new LogicalStateStore(),
            transport,
            diagnostics: new DiagnosticLogger(runtime.logger, "info"),
        });

        const customPalette: RgbTuple[] = [
            [255, 0, 0],
            [0, 255, 0],
            [0, 0, 255],
        ];
        // Even with ZERO_RANDOM (which would otherwise pick index 0 = red), blue is preserved.
        await executor.execute(
            bulb,
            parseEffectRequest({effect: "prism", effect_color: customPalette, effect_overlay: "sunbeam"})!,
            {randomFn: ZERO_RANDOM},
        );

        expect(transport.commands).toHaveLength(1);
        expect(transport.commands[0]!.payload.color).toEqual({r: 0, g: 0, b: 255});
        expect(transport.commands[0]!.payload.effect).toBe("sunbeam");

        // Cycle tick keeps effect: "sunbeam" on the next palette step.
        await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.MIN_DWELL_MS);
        expect(transport.commands).toHaveLength(2);
        expect(transport.commands[1]!.payload.effect).toBe("sunbeam");
        const activeColor = transport.commands[1]!.payload.color;
        expect(activeColor).not.toEqual({r: 0, g: 0, b: 255});

        // Toggling overlay off (e.g. TV resumed) keeps the bulb on its current palette colour.
        await executor.execute(
            bulb,
            parseEffectRequest({effect: "prism", effect_color: customPalette})!,
            {randomFn: () => 0.99},
        );
        expect(transport.commands).toHaveLength(3);
        expect(transport.commands[2]!.payload.color).toEqual(activeColor);
        expect(transport.commands[2]!.payload.effect).toBe("stop_hue_effect");

        executor.cancelEffectCycle();
    });

    it("reports live dwellSeconds, transitionSeconds, and nextChangeAt from PaletteCycleScheduler.getTiming", () => {
        const scheduler = new PaletteCycleScheduler(new DiagnosticLogger(undefined, "error"));
        expect(scheduler.getTiming("0x01")).toBeUndefined();

        scheduler.start({
            deviceId: "0x01",
            effectName: "christmas",
            palette: EFFECT_DEFINITIONS.christmas.palette,
            onTick: async () => {},
            randomFn: ZERO_RANDOM,
        });

        const timing = scheduler.getTiming("0x01");
        expect(timing).toBeDefined();
        expect(timing!.dwellSeconds).toBe(Math.round(EFFECT_CYCLE_TIMING.INITIAL_MIN_DWELL_MS / 1000));
        expect(timing!.transitionSeconds).toBe(
            Math.round((EFFECT_CYCLE_TIMING.MIN_TRANSITION_SECONDS + EFFECT_CYCLE_TIMING.MAX_TRANSITION_SECONDS) / 2),
        );
        expect(Number.isNaN(Date.parse(timing!.nextChangeAt))).toBe(false);

        scheduler.cancel("0x01");
        expect(scheduler.getTiming("0x01")).toBeUndefined();
    });

    it("runs fallback palette cycles only on basic_rgb devices, honoring defaultSpeed/defaultMode and request overrides", async () => {
        const sunbeamFallbackDefinitions: Readonly<Record<string, EffectDefinition>> = {
            ...EFFECT_DEFINITIONS,
            sunbeam: buildEffectDefinition("sunbeam", {
                ...EFFECT_DEFINITIONS.sunbeam,
                paletteCycle: {
                    trigger: "fallback",
                    palette: [
                        [255, 195, 75],
                        [255, 165, 45],
                    ],
                    defaultSpeed: 2,
                    defaultMode: "sequence",
                },
            }),
        };

        const hue = createNewHueBulb("0xhue", "Hue");
        const ikea = createIkeaRgbBulb("0xikea", "IKEA", ["stop_effect"]);
        const group = createMockGroup(10, "Living Room", [hue, ikea]);
        const runtime = createMockRuntime([hue, ikea], [group]);
        const transport = new RecordingTransport();
        const stateStore = new LogicalStateStore();
        const executor = new EffectExecutor({
            zigbee: runtime.zigbee,
            state: runtime.state,
            config: validateConfig({
                effect_group_mode: "individual_distinct",
                palette_selection: {strategy: "first"},
            }),
            stateStore,
            transport,
            diagnostics: new DiagnosticLogger(runtime.logger, "info"),
            effectDefinitions: sunbeamFallbackDefinitions,
        });

        const report = await executor.execute(group, parseEffectRequest({effect: "sunbeam"})!, {
            randomFn: ZERO_RANDOM,
        });
        expect(report.resolvedPlans.map((p) => [p.friendlyName, p.renderingStrategy, p.usesPaletteCycle])).toEqual([
            ["Hue", "native", false],
            ["IKEA", "basic_rgb", true],
        ]);
        expect(executor.getCycleTiming(hue)).toBeUndefined();
        expect(executor.getCycleTiming(ikea)).toBeDefined();
        // defaultSpeed: 2 => 2 minute dwell (120s).
        expect(executor.getCycleTiming(ikea)!.dwellSeconds).toBe(120);

        expect(transport.commands).toHaveLength(2);
        expect(transport.commands[0]!.payload).toEqual({state: "ON", effect: "sunbeam"});
        expect(transport.commands[1]!.payload).toEqual({
            state: "ON",
            effect: "stop_effect",
            color: {r: 255, g: 195, b: 75},
            brightness: 229,
        });

        // Reconciling a stop_effect report or a colour fade keeps the logical effect on the basic_rgb fallback bulb.
        const stopReport = reconcileStateReport(
            ikea.ieeeAddr,
            {state: "ON", effect: "stop_effect"},
            stateStore,
            Date.now(),
            sunbeamFallbackDefinitions,
        );
        expect(stopReport.action).toBe("kept");
        expect(stopReport.state.requested_effect).toBe("sunbeam");

        const fadeReport = reconcileStateReport(
            ikea.ieeeAddr,
            {state: "ON", color: {r: 255, g: 180, b: 60}},
            stateStore,
            Date.now() + 10_000,
            sunbeamFallbackDefinitions,
        );
        expect(fadeReport.action).toBe("kept");
        expect(fadeReport.state.requested_effect).toBe("sunbeam");

        // Advancing 2 minutes ticks IKEA sequentially to the second palette colour; Hue stays untouched.
        await vi.advanceTimersByTimeAsync(2 * 60 * 1000);
        expect(transport.commands).toHaveLength(3);
        expect(transport.commands[2]!.targetName).toBe("IKEA");
        expect(transport.commands[2]!.payload.color).toEqual({r: 255, g: 165, b: 45});

        // Request-level effect_speed overrides paletteCycle.defaultSpeed.
        await executor.execute(ikea, parseEffectRequest({effect: "sunbeam", effect_speed: 5})!, {
            randomFn: ZERO_RANDOM,
        });
        expect(executor.getCycleTiming(ikea)!.dwellSeconds).toBe(300);

        executor.cancelEffectCycle();
    });

    it("supports per-effect custom timing on PaletteCycleScheduler and respects speed scaling", async () => {
        const scheduler = new PaletteCycleScheduler(new DiagnosticLogger(undefined, "error"));
        const ticks: Array<{color: NormalizedColor; transition: number}> = [];
        const policeTiming = EFFECT_DEFINITIONS.police.paletteCycle!.timing!;

        scheduler.start({
            deviceId: "0x01",
            effectName: "police",
            palette: EFFECT_DEFINITIONS.police.palette,
            initialColor: normalizedColor([255, 0, 0]),
            mode: "sequence",
            timing: policeTiming,
            onTick: async (color, transition) => {
                ticks.push({color, transition});
            },
            randomFn: ZERO_RANDOM,
        });

        expect(scheduler.getTiming("0x01")).toMatchObject({
            dwellSeconds: 1.5,
            transitionSeconds: 0,
        });

        await vi.advanceTimersByTimeAsync(1499);
        expect(ticks).toHaveLength(0);

        await vi.advanceTimersByTimeAsync(1);
        expect(ticks).toEqual([{color: normalizedColor([0, 0, 255]), transition: 0}]);

        await vi.advanceTimersByTimeAsync(1500);
        expect(ticks).toEqual([
            {color: normalizedColor([0, 0, 255]), transition: 0},
            {color: normalizedColor([255, 0, 0]), transition: 0},
        ]);

        // Speed 1 scales the dwell 4x faster (1500ms / 4 = 375ms); speed 0 scales 4x slower (6000ms).
        ticks.length = 0;
        scheduler.start({
            deviceId: "0x01",
            effectName: "police",
            palette: EFFECT_DEFINITIONS.police.palette,
            initialColor: normalizedColor([255, 0, 0]),
            mode: "sequence",
            speed: 1,
            timing: policeTiming,
            onTick: async (color, transition) => {
                ticks.push({color, transition});
            },
            randomFn: ZERO_RANDOM,
        });
        expect(scheduler.getTiming("0x01")!.dwellSeconds).toBe(0.38);
        await vi.advanceTimersByTimeAsync(375);
        expect(ticks).toHaveLength(1);

        ticks.length = 0;
        scheduler.start({
            deviceId: "0x01",
            effectName: "police",
            palette: EFFECT_DEFINITIONS.police.palette,
            initialColor: normalizedColor([255, 0, 0]),
            mode: "sequence",
            speed: 0,
            timing: policeTiming,
            onTick: async (color, transition) => {
                ticks.push({color, transition});
            },
            randomFn: ZERO_RANDOM,
        });
        expect(scheduler.getTiming("0x01")!.dwellSeconds).toBe(6);
        await vi.advanceTimersByTimeAsync(5999);
        expect(ticks).toHaveLength(0);
        await vi.advanceTimersByTimeAsync(1);
        expect(ticks).toHaveLength(1);

        scheduler.cancelAll();
    });

    it("executes police effect with brisk red/blue alternation and crisp 0s transitions", async () => {
        const bulb = createNewHueBulb("0x01", "Porch");
        const runtime = createMockRuntime([bulb]);
        const transport = new RecordingTransport();
        const executor = createExecutor(runtime, transport);

        await executor.execute(bulb, parseEffectRequest({effect: "police"})!, {randomFn: ZERO_RANDOM});
        expect(transport.commands).toHaveLength(1);
        expect(transport.commands[0]!.payload).toEqual({
            state: "ON",
            effect: "stop_hue_effect",
            color: {r: 255, g: 0, b: 0},
            brightness: 254,
        });
        expect(executor.getCycleTiming(bulb)).toMatchObject({
            dwellSeconds: 1.5,
            transitionSeconds: 0,
        });

        await vi.advanceTimersByTimeAsync(1500);
        expect(transport.commands).toHaveLength(2);
        expect(transport.commands[1]!.payload).toEqual({
            state: "ON",
            effect: "stop_hue_effect",
            color: {r: 0, g: 0, b: 255},
            brightness: 254,
            transition: 0,
        });

        await vi.advanceTimersByTimeAsync(1500);
        expect(transport.commands).toHaveLength(3);
        expect(transport.commands[2]!.payload).toEqual({
            state: "ON",
            effect: "stop_hue_effect",
            color: {r: 255, g: 0, b: 0},
            brightness: 254,
            transition: 0,
        });

        executor.cancelEffectCycle();
    });

    it("keeps prism sync_groups synchronized and picks the least-used color in their area", async () => {
        const tallA = createNewHueBulb("0x01", "Tall Lamp Center");
        const tallB = createNewHueBulb("0x02", "Tall Lamp Outer 01");
        const roomLamp = createNewHueBulb("0x03", "Ikea Lamp");
        const kitchenBulb = createNewHueBulb("0x04", "Kitchen Lamp");
        const livingRoom = createMockGroup(1, "Living Room", [tallA, tallB, roomLamp]);
        const runtime = createMockRuntime([tallA, tallB, roomLamp, kitchenBulb], [livingRoom]);
        const transport = new RecordingTransport();
        const executor = new EffectExecutor({
            zigbee: runtime.zigbee,
            state: runtime.state,
            config: validateConfig({
                palette_selection: {strategy: "random"},
                effect_group_mode: "individual_distinct",
                sync_groups: {
                    tall_lamp: ["Tall Lamp Center", "Tall Lamp Outer 01"],
                },
            }),
            stateStore: new LogicalStateStore(),
            transport,
            diagnostics: new DiagnosticLogger(runtime.logger, "info"),
        });

        const prismPalette: readonly [number, number, number][] = [
            [255, 0, 0], // red
            [0, 255, 0], // green
            [0, 0, 255], // blue
        ];
        const prismRequest = parseEffectRequest({
            effect: "prism",
            effect_color: prismPalette,
        })!;

        // Kitchen bulb holds blue globally outside Living Room.
        await executor.execute(kitchenBulb, parseEffectRequest({effect: "prism", effect_color: [[0, 0, 255], [255, 0, 0]]})!, {
            randomFn: ZERO_RANDOM,
        });

        // Start Living Room: tall_lamp syncs on red; roomLamp gets green.
        await executor.execute(livingRoom, prismRequest, {randomFn: ZERO_RANDOM});
        const initialLiving = transport.commands.slice(1);
        expect(initialLiving).toHaveLength(3);
        const initialByTarget = new Map(initialLiving.map((cmd) => [cmd.targetId, cmd.payload.color]));
        expect(initialByTarget.get(tallA.ieeeAddr)).toEqual({r: 255, g: 0, b: 0});
        expect(initialByTarget.get(tallB.ieeeAddr)).toEqual({r: 255, g: 0, b: 0});
        expect(initialByTarget.get(roomLamp.ieeeAddr)).toEqual({r: 0, g: 255, b: 0});

        // Wait just enough for one dwell; tall_lamp must pick blue (unused in Living Room)
        // rather than green (already shown by roomLamp), even though blue is used in Kitchen.
        transport.commands.length = 0;
        await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.MIN_DWELL_MS);
        const stepByTarget = new Map(transport.commands.map((cmd) => [cmd.targetId, cmd.payload.color]));
        expect(stepByTarget.get(tallA.ieeeAddr)).toEqual({r: 0, g: 0, b: 255});
        expect(stepByTarget.get(tallB.ieeeAddr)).toEqual({r: 0, g: 0, b: 255});

        executor.cancelEffectCycle();
    });

    it("caps the first dwell to INITIAL_MAX_DWELL_MS while subsequent dwells use the full range", async () => {
        const runtime = createMockRuntime([]);
        const scheduler = new PaletteCycleScheduler(new DiagnosticLogger(runtime.logger, "error"));
        const ticks: Array<{color: NormalizedColor; transitionSeconds: number}> = [];

        scheduler.start({
            deviceId: "0x01",
            effectName: "christmas",
            palette: EFFECT_DEFINITIONS.christmas.palette,
            initialColor: CHRISTMAS_RED,
            randomFn: () => 1,
            onTick: async (color, transitionSeconds) => {
                ticks.push({color, transitionSeconds});
            },
        });

        expect(scheduler.getTiming("0x01")?.dwellSeconds).toBe(
            EFFECT_CYCLE_TIMING.INITIAL_MAX_DWELL_MS / 1000,
        );

        await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.INITIAL_MAX_DWELL_MS - 1);
        expect(ticks).toHaveLength(0);

        await vi.advanceTimersByTimeAsync(1);
        expect(ticks).toHaveLength(1);
        expect(scheduler.getTiming("0x01")?.dwellSeconds).toBe(
            EFFECT_CYCLE_TIMING.MAX_DWELL_MS / 1000,
        );

        await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.MAX_DWELL_MS - 1);
        expect(ticks).toHaveLength(1);

        await vi.advanceTimersByTimeAsync(1);
        expect(ticks).toHaveLength(2);

        scheduler.cancelAll();
    });

    it("scales the first dwell with effect_speed and preserves explicit minute-mode dwell", () => {
        const runtime = createMockRuntime([]);
        const scheduler = new PaletteCycleScheduler(new DiagnosticLogger(runtime.logger, "error"));

        scheduler.start({
            deviceId: "0x01",
            effectName: "christmas",
            palette: EFFECT_DEFINITIONS.christmas.palette,
            initialColor: CHRISTMAS_RED,
            speed: EFFECT_SPEED_LIMITS.MAX,
            randomFn: () => 1,
            onTick: async () => {},
        });

        expect(scheduler.getTiming("0x01")?.dwellSeconds).toBe(
            Math.round(
                EFFECT_CYCLE_TIMING.INITIAL_MAX_DWELL_MS /
                    resolveCycleSpeedFactor(EFFECT_SPEED_LIMITS.MAX),
            ) / 1000,
        );

        scheduler.start({
            deviceId: "0x02",
            effectName: "christmas",
            palette: EFFECT_DEFINITIONS.christmas.palette,
            initialColor: CHRISTMAS_RED,
            speed: 10,
            randomFn: () => 1,
            onTick: async () => {},
        });

        expect(scheduler.getTiming("0x02")?.dwellSeconds).toBe(10 * 60);

        scheduler.cancelAll();
    });

    it("shifts accent bulbs off gold/white on accent-to-pure swap (100% first, 75% rest)", async () => {
        const bulbA = createNewHueBulb("0x01", "Living Room Ceiling 01");
        const bulbB = createNewHueBulb("0x02", "Living Room Ceiling 02");
        const bulbC = createNewHueBulb("0x03", "Living Room Ceiling 03");
        const group = createMockGroup(10, "Living Room", [bulbA, bulbB, bulbC]);
        const palette: readonly [number, number, number][] = [
            [148, 27, 12], // red
            [235, 177, 19], // gold
            [0, 86, 45], // green
            [17, 58, 99], // blue
        ];
        const accentReq = parseEffectRequest({
            effect: "prism",
            effect_palette_mode: "accent",
            effect_color: palette,
        })!;
        const pureReq = parseEffectRequest({
            effect: "prism",
            effect_palette_mode: "pure",
            effect_color: palette,
        })!;
        const gold = {r: 235, g: 177, b: 19};

        // Case 1: randomFn = 0.24 (< 0.25 preserve threshold)
        // 1st accent bulb must still switch off gold (0% preserve / 100% change);
        // 2nd & 3rd accent bulbs preserve gold (25% preserve).
        {
            const runtime = createMockRuntime([bulbA, bulbB, bulbC], [group]);
            const transport = new RecordingTransport();
            const executor = createExecutor(runtime, transport);

            for (const bulb of [bulbA, bulbB, bulbC]) {
                runtime.physicalStates.set(bulb.ieeeAddr, {state: "ON", color: gold});
            }
            // Start all 3 cycles explicitly on gold in accent mode.
            await executor.execute(group, accentReq, {randomFn: () => 0.0});
            await executor.execute(group, accentReq, {randomFn: () => 0.0});
            transport.commands.length = 0;

            const report = await executor.execute(group, pureReq, {randomFn: () => 0.24});
            const selectedByDevice = new Map(report.resolvedPlans.map((plan) => [plan.deviceId, plan.selectedColor]));
            expect(selectedByDevice.get(bulbA.ieeeAddr)).not.toEqual({format: "rgb", value: gold});
            expect(selectedByDevice.get(bulbB.ieeeAddr)).toEqual({format: "rgb", value: gold});
            expect(selectedByDevice.get(bulbC.ieeeAddr)).toEqual({format: "rgb", value: gold});

            executor.cancelEffectCycle();
        }

        // Case 2: randomFn = 0.26 (> 0.25 preserve threshold)
        // All 3 accent bulbs switch off gold to non-accent colours.
        {
            const runtime = createMockRuntime([bulbA, bulbB, bulbC], [group]);
            const transport = new RecordingTransport();
            const executor = createExecutor(runtime, transport);

            for (const bulb of [bulbA, bulbB, bulbC]) {
                runtime.physicalStates.set(bulb.ieeeAddr, {state: "ON", color: gold});
            }
            await executor.execute(group, accentReq, {randomFn: () => 0.0});
            await executor.execute(group, accentReq, {randomFn: () => 0.0});
            transport.commands.length = 0;

            const report = await executor.execute(group, pureReq, {randomFn: () => 0.26});
            const selectedByDevice = new Map(report.resolvedPlans.map((plan) => [plan.deviceId, plan.selectedColor]));
            expect(selectedByDevice.get(bulbA.ieeeAddr)).not.toEqual({format: "rgb", value: gold});
            expect(selectedByDevice.get(bulbB.ieeeAddr)).not.toEqual({format: "rgb", value: gold});
            expect(selectedByDevice.get(bulbC.ieeeAddr)).not.toEqual({format: "rgb", value: gold});

            executor.cancelEffectCycle();
        }
    });

    it("always assigns accent colour (100%) to non-synced main_bulb devices in accent mode", async () => {
        const mainBulb = createNewHueBulb("0x01", "Main Lamp");
        const palette: readonly [number, number, number][] = [
            [148, 27, 12],
            [235, 177, 19], // gold
            [0, 86, 45],
        ];
        const gold = {format: "rgb", value: {r: 235, g: 177, b: 19}} as const;
        const red = {format: "rgb", value: {r: 148, g: 27, b: 12}} as const;
        const pureReq = parseEffectRequest({
            effect: "prism",
            effect_palette_mode: "pure",
            effect_color: palette,
        })!;
        const accentReq = parseEffectRequest({
            effect: "prism",
            effect_palette_mode: "accent",
            effect_color: palette,
        })!;

        const runtime = createMockRuntime([mainBulb]);
        const transport = new RecordingTransport();
        const executor = new EffectExecutor({
            zigbee: runtime.zigbee,
            state: runtime.state,
            config: validateConfig({
                palette_selection: {strategy: "first"},
                device_overrides: {"Main Lamp": {main_bulb: true}},
            }),
            stateStore: new LogicalStateStore(),
            transport,
            diagnostics: new DiagnosticLogger(runtime.logger, "info"),
        });

        // Fresh start in accent mode always gets gold.
        runtime.physicalStates.set(mainBulb.ieeeAddr, {state: "ON", color: red.value});
        const freshReport = await executor.execute(mainBulb, accentReq, {randomFn: ZERO_RANDOM});
        expect(freshReport.resolvedPlans[0]?.selectedColor).toEqual(gold);

        // Switching from pure (red) to accent also always gets gold.
        await executor.execute(mainBulb, pureReq, {randomFn: ZERO_RANDOM});
        runtime.physicalStates.set(mainBulb.ieeeAddr, {state: "ON", color: red.value});
        const swapReport = await executor.execute(mainBulb, accentReq, {randomFn: ZERO_RANDOM});
        expect(swapReport.resolvedPlans[0]?.selectedColor).toEqual(gold);

        executor.cancelEffectCycle();
    });

    it("always assigns accent colour (100%) to synced main_bulb group members and shifts off on pure", async () => {
        const tallCenter = createNewHueBulb("0x01", "Tall Lamp Center");
        const tallOuter1 = createNewHueBulb("0x02", "Tall Lamp Outer 01");
        const tallOuter2 = createNewHueBulb("0x03", "Tall Lamp Outer 02");
        const tallOuter3 = createNewHueBulb("0x04", "Tall Lamp Outer 03");
        const group = createMockGroup(20, "Tall Lamp", [tallCenter, tallOuter1, tallOuter2, tallOuter3]);
        const palette: readonly [number, number, number][] = [
            [148, 27, 12],
            [235, 177, 19], // gold
            [0, 86, 45],
        ];
        const gold = {format: "rgb", value: {r: 235, g: 177, b: 19}} as const;
        const red = {format: "rgb", value: {r: 148, g: 27, b: 12}} as const;
        const pureReq = parseEffectRequest({
            effect: "prism",
            effect_palette_mode: "pure",
            effect_color: palette,
        })!;
        const accentReq = parseEffectRequest({
            effect: "prism",
            effect_palette_mode: "accent",
            effect_color: palette,
        })!;

        const runtime = createMockRuntime([tallCenter, tallOuter1, tallOuter2, tallOuter3], [group]);
        const transport = new RecordingTransport();
        const executor = new EffectExecutor({
            zigbee: runtime.zigbee,
            state: runtime.state,
            config: validateConfig({
                palette_selection: {strategy: "first"},
                sync_groups: {
                    tall_lamp: ["Tall Lamp Center", "Tall Lamp Outer 01", "Tall Lamp Outer 02", "Tall Lamp Outer 03"],
                },
                device_overrides: {
                    "Tall Lamp Center": {main_bulb: true},
                    "Tall Lamp Outer 01": {main_bulb: true},
                    "Tall Lamp Outer 02": {main_bulb: true},
                    "Tall Lamp Outer 03": {main_bulb: true},
                },
            }),
            stateStore: new LogicalStateStore(),
            transport,
            diagnostics: new DiagnosticLogger(runtime.logger, "info"),
        });

        // Start in pure mode on red.
        for (const bulb of [tallCenter, tallOuter1, tallOuter2, tallOuter3]) {
            runtime.physicalStates.set(bulb.ieeeAddr, {state: "ON", color: red.value});
        }
        await executor.execute(group, pureReq, {randomFn: ZERO_RANDOM});

        // Switching to accent puts every synced Tall Lamp bulb on gold (100%).
        const accentReport = await executor.execute(group, accentReq, {randomFn: ZERO_RANDOM});
        for (const plan of accentReport.resolvedPlans) {
            expect(plan.selectedColor).toEqual(gold);
        }

        // Switching back to pure shifts the synced Tall Lamp bulbs off gold to a non-accent colour.
        for (const bulb of [tallCenter, tallOuter1, tallOuter2, tallOuter3]) {
            runtime.physicalStates.set(bulb.ieeeAddr, {state: "ON", color: gold.value});
        }
        const backToPureReport = await executor.execute(group, pureReq, {randomFn: ZERO_RANDOM});
        for (const plan of backToPureReport.resolvedPlans) {
            expect(plan.selectedColor).not.toEqual(gold);
        }

        executor.cancelEffectCycle();
    });

    it("always shifts non-synced main_bulb devices off gold/white (100%) on accent-to-pure swap", async () => {
        const mainA = createNewHueBulb("0x01", "Main Lamp A");
        const mainB = createNewHueBulb("0x02", "Main Lamp B");
        const group = createMockGroup(21, "Main Lamps", [mainA, mainB]);
        const palette: readonly [number, number, number][] = [
            [148, 27, 12],
            [235, 177, 19], // gold
            [0, 86, 45],
        ];
        const gold = {format: "rgb", value: {r: 235, g: 177, b: 19}} as const;
        const accentReq = parseEffectRequest({
            effect: "prism",
            effect_palette_mode: "accent",
            effect_color: palette,
        })!;
        const pureReq = parseEffectRequest({
            effect: "prism",
            effect_palette_mode: "pure",
            effect_color: palette,
        })!;

        const runtime = createMockRuntime([mainA, mainB], [group]);
        const transport = new RecordingTransport();
        const executor = new EffectExecutor({
            zigbee: runtime.zigbee,
            state: runtime.state,
            config: validateConfig({
                palette_selection: {strategy: "first"},
                device_overrides: {
                    "Main Lamp A": {main_bulb: true},
                    "Main Lamp B": {main_bulb: true},
                },
            }),
            stateStore: new LogicalStateStore(),
            transport,
            diagnostics: new DiagnosticLogger(runtime.logger, "info"),
        });

        await executor.execute(group, accentReq, {randomFn: ZERO_RANDOM});
        for (const bulb of [mainA, mainB]) {
            runtime.physicalStates.set(bulb.ieeeAddr, {state: "ON", color: gold.value});
        }

        // Even with randomFn = 0 (which would normally preserve the 2nd bulb at 25%), both
        // main_bulb devices must shift off gold to non-accent colours.
        const report = await executor.execute(group, pureReq, {randomFn: ZERO_RANDOM});
        for (const plan of report.resolvedPlans) {
            expect(plan.selectedColor).not.toEqual(gold);
        }

        executor.cancelEffectCycle();
    });

    it("keeps non-synced and synced main_bulb devices on gold/white throughout accent mode", async () => {
        const mainBulb = createNewHueBulb("0x01", "Main Lamp");
        const tallCenter = createNewHueBulb("0x02", "Tall Lamp Center");
        const tallOuter = createNewHueBulb("0x03", "Tall Lamp Outer 01");
        const group = createMockGroup(22, "Tall Lamp", [tallCenter, tallOuter]);
        const palette: readonly [number, number, number][] = [
            [148, 27, 12],
            [235, 177, 19], // gold
            [0, 86, 45],
        ];
        const gold = {format: "rgb", value: {r: 235, g: 177, b: 19}} as const;
        const accentReq = parseEffectRequest({
            effect: "prism",
            effect_palette_mode: "accent",
            effect_color: palette,
        })!;
        const pureReq = parseEffectRequest({
            effect: "prism",
            effect_palette_mode: "pure",
            effect_color: palette,
        })!;

        const runtime = createMockRuntime([mainBulb, tallCenter, tallOuter], [group]);
        const transport = new RecordingTransport();
        const executor = new EffectExecutor({
            zigbee: runtime.zigbee,
            state: runtime.state,
            config: validateConfig({
                palette_selection: {strategy: "first"},
                sync_groups: {
                    tall_lamp: ["Tall Lamp Center", "Tall Lamp Outer 01"],
                },
                device_overrides: {
                    "Main Lamp": {main_bulb: true},
                    "Tall Lamp Center": {main_bulb: true},
                    "Tall Lamp Outer 01": {main_bulb: true},
                },
            }),
            stateStore: new LogicalStateStore(),
            transport,
            diagnostics: new DiagnosticLogger(runtime.logger, "info"),
        });

        await executor.execute(mainBulb, accentReq, {randomFn: ZERO_RANDOM});
        await executor.execute(group, accentReq, {randomFn: ZERO_RANDOM});
        expect(executor.getCycleTiming(mainBulb)?.paletteMode).toBe("accent");
        expect(executor.getCycleTiming(tallCenter)?.paletteMode).toBe("accent");

        // Advancing through initial and full dwell ticks must not move any main_bulb off gold.
        transport.commands.length = 0;
        await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.INITIAL_MAX_DWELL_MS);
        await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.MAX_DWELL_MS);
        expect(transport.commands).toHaveLength(0);
        expect(executor.getCycleTiming(mainBulb)?.paletteMode).toBe("accent");
        expect(executor.getCycleTiming(tallCenter)?.paletteMode).toBe("accent");

        // Switching back to pure still shifts them off gold.
        for (const bulb of [mainBulb, tallCenter, tallOuter]) {
            runtime.physicalStates.set(bulb.ieeeAddr, {state: "ON", color: gold.value});
        }
        const pureMainReport = await executor.execute(mainBulb, pureReq, {randomFn: ZERO_RANDOM});
        const pureGroupReport = await executor.execute(group, pureReq, {randomFn: ZERO_RANDOM});
        expect(pureMainReport.resolvedPlans[0]?.selectedColor).not.toEqual(gold);
        for (const plan of pureGroupReport.resolvedPlans) {
            expect(plan.selectedColor).not.toEqual(gold);
        }

        executor.cancelEffectCycle();
    });

    it("uses the normal dwell instead of the short initial dwell when swapping pure and accent", async () => {
        const bulb = createNewHueBulb("0x01", "Living Room Lamp");
        const runtime = createMockRuntime([bulb]);
        const transport = new RecordingTransport();
        const executor = createExecutor(runtime, transport);

        const pureChristmas = parseEffectRequest({effect: "christmas", effect_palette_mode: "pure"})!;
        const accentChristmas = parseEffectRequest({effect: "christmas", effect_palette_mode: "accent"})!;
        const halloween = parseEffectRequest({effect: "halloween", effect_palette_mode: "pure"})!;

        // Fresh start uses the short initial dwell (max 30s).
        await executor.execute(bulb, pureChristmas, {randomFn: () => 1});
        expect(executor.getCycleTiming(bulb)?.dwellSeconds).toBe(
            EFFECT_CYCLE_TIMING.INITIAL_MAX_DWELL_MS / 1000,
        );

        // Switching pure -> accent on the same effect uses the normal dwell (max 1800s).
        await executor.execute(bulb, accentChristmas, {randomFn: () => 1});
        expect(executor.getCycleTiming(bulb)?.dwellSeconds).toBe(
            EFFECT_CYCLE_TIMING.MAX_DWELL_MS / 1000,
        );

        // Switching accent -> pure on the same effect also uses the normal dwell.
        await executor.execute(bulb, pureChristmas, {randomFn: () => 1});
        expect(executor.getCycleTiming(bulb)?.dwellSeconds).toBe(
            EFFECT_CYCLE_TIMING.MAX_DWELL_MS / 1000,
        );

        // Switching to a different effect uses the short initial dwell again.
        await executor.execute(bulb, halloween, {randomFn: () => 1});
        expect(executor.getCycleTiming(bulb)?.dwellSeconds).toBe(
            EFFECT_CYCLE_TIMING.INITIAL_MAX_DWELL_MS / 1000,
        );

        executor.cancelEffectCycle();
    });
});
