import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {validateConfig} from "../src/config/validation.js";
import {EFFECT_CYCLE_TIMING} from "../src/constants/index.js";
import {DiagnosticLogger} from "../src/diagnostics/logger.js";
import {EFFECT_DEFINITIONS} from "../src/effects/definitions.js";
import {EffectExecutor} from "../src/execution/executor.js";
import {PaletteCycleScheduler, resolveCycleColors} from "../src/execution/palette-cycle.js";
import {parseEffectRequest} from "../src/resolution/color.js";
import {LogicalStateStore} from "../src/state/logical-state.js";
import {reconcileStateReport} from "../src/state/normalization.js";
import type {NormalizedColor, RgbTuple} from "../src/types/effects.js";
import {createIkeaRgbBulb, createMockRuntime, RecordingTransport} from "./fixtures.js";

const ZERO_RANDOM = (): number => 0;

function normalizedColor(tuple: RgbTuple): NormalizedColor {
    return {format: "rgb", value: {r: tuple[0], g: tuple[1], b: tuple[2]}};
}

function payloadColor(tuple: RgbTuple): {r: number; g: number; b: number} {
    return {r: tuple[0], g: tuple[1], b: tuple[2]};
}

const CHRISTMAS_RED = normalizedColor(EFFECT_DEFINITIONS.christmas.palette[0]!);
const CHRISTMAS_GREEN = normalizedColor(EFFECT_DEFINITIONS.christmas.palette[1]!);

describe("Animated palette effects", () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.clearAllTimers();
        vi.useRealTimers();
    });

    it("alternates a two-colour palette in both directions", () => {
        const fromRed = resolveCycleColors(EFFECT_DEFINITIONS.christmas.palette, CHRISTMAS_RED, ZERO_RANDOM);
        expect(fromRed.currentColor).toEqual(CHRISTMAS_RED);
        expect(fromRed.nextColor).toEqual(CHRISTMAS_GREEN);

        const fromGreen = resolveCycleColors(EFFECT_DEFINITIONS.christmas.palette, CHRISTMAS_GREEN, ZERO_RANDOM);
        expect(fromGreen.currentColor).toEqual(CHRISTMAS_GREEN);
        expect(fromGreen.nextColor).toEqual(CHRISTMAS_RED);

        // An explicit user colour is not a palette colour, so the cycle starts on the first one.
        const fromPurple = resolveCycleColors(
            EFFECT_DEFINITIONS.halloween.palette,
            {format: "rgb", value: {r: 0, g: 0, b: 0}},
            ZERO_RANDOM,
        );
        expect(fromPurple.currentColor).toEqual(normalizedColor(EFFECT_DEFINITIONS.halloween.palette[0]!));
    });

    it("never picks the colour a bulb is already on for a multi-colour palette", () => {
        for (const effect of [EFFECT_DEFINITIONS.halloween, EFFECT_DEFINITIONS.patriotic]) {
            const paletteColors = effect.palette.map(normalizedColor);

            for (const value of [0, 0.17, 0.5, 0.83, 0.999]) {
                const {currentColor, nextColor} = resolveCycleColors(effect.palette, undefined, () => value);
                expect(paletteColors).toContainEqual(currentColor);
                expect(paletteColors).toContainEqual(nextColor);
                expect(nextColor).not.toEqual(currentColor);
            }
        }
    });

    it("cycles colour after each dwell, fades over a 15-30s transition, and stops when cancelled", async () => {
        const runtime = createMockRuntime([]);
        const scheduler = new PaletteCycleScheduler(new DiagnosticLogger(runtime.logger, "error"));
        const ticks: Array<{color: NormalizedColor; transitionSeconds: number}> = [];

        scheduler.start(
            "0x01",
            "christmas",
            EFFECT_DEFINITIONS.christmas.palette,
            CHRISTMAS_RED,
            async (color, transitionSeconds) => {
                ticks.push({color, transitionSeconds});
            },
            ZERO_RANDOM,
        );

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

        scheduler.start(
            "0x01",
            "halloween",
            EFFECT_DEFINITIONS.halloween.palette,
            green,
            async (color) => {
                ticks.push(color);
            },
            randomFn,
        );

        await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.MIN_DWELL_MS);
        await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.MIN_DWELL_MS);

        // Green starts, then purple, then orange. A scheduler that swapped two stored colours could
        // never leave the green/purple pair, so this is the regression guard for that bug.
        expect(ticks).toEqual([purple, orange]);
        expect(scheduler.isActive("0x01")).toBe(true);

        scheduler.cancelAll();
    });

    it("keeps a previous step's failure from stopping the cycle", async () => {
        const runtime = createMockRuntime([]);
        const scheduler = new PaletteCycleScheduler(new DiagnosticLogger(runtime.logger, "error"));
        let attempts = 0;

        scheduler.start(
            "0x01",
            "halloween",
            EFFECT_DEFINITIONS.halloween.palette,
            undefined,
            async () => {
                attempts += 1;
                throw new Error("transport closed");
            },
            ZERO_RANDOM,
        );

        await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.MIN_DWELL_MS * 2);
        expect(attempts).toBe(2);
        expect(
            runtime.logs.some(
                (entry) => entry.level === "error" && entry.message.includes("transport closed"),
            ),
        ).toBe(true);

        scheduler.cancelAll();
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
            color: {r: 220, g: 30, b: 30},
            brightness: 178,
        });

        await vi.advanceTimersByTimeAsync(EFFECT_CYCLE_TIMING.MIN_DWELL_MS);
        expect(transport.commands).toHaveLength(2);
        expect(transport.commands[1]!.payload).toEqual({
            state: "ON",
            color: {r: 0, g: 140, b: 60},
            brightness: 178,
            transition: EFFECT_CYCLE_TIMING.MIN_TRANSITION_SECONDS,
        });

        // A colour reported mid-fade is the fade, not the user leaving the effect.
        const reconciliation = reconcileStateReport(
            "0x01",
            {state: "ON", color: {r: 128, g: 90, b: 40}, brightness: 178},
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
        const executor = new EffectExecutor({
            zigbee: runtime.zigbee,
            state: runtime.state,
            config: validateConfig({palette_selection: {strategy: "first"}}),
            stateStore: new LogicalStateStore(),
            transport,
            diagnostics: new DiagnosticLogger(runtime.logger, "info"),
        });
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
