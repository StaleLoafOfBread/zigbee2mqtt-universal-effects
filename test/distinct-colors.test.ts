import {describe, expect, it} from "vitest";
import {createDistinctCycleIndexPicker, ensureDistinctStartColors} from "../src/execution/distinct-colors.js";
import {rgbTupleToNormalizedColor} from "../src/core/resolution/color.js";
import type {NormalizedColor} from "../src/types/effects.js";
import type {ResolvedEffectPlan} from "../src/types/execution.js";

const RED = rgbTupleToNormalizedColor([255, 0, 0]);
const GREEN = rgbTupleToNormalizedColor([0, 255, 0]);
const BLUE = rgbTupleToNormalizedColor([0, 0, 255]);
const YELLOW = rgbTupleToNormalizedColor([255, 255, 0]);

function picker(deviceId: string, memberIds: readonly string[], colors: ReadonlyMap<string, NormalizedColor>) {
    return createDistinctCycleIndexPicker(deviceId, memberIds, colors);
}

function plan(deviceId: string, color: NormalizedColor): ResolvedEffectPlan {
    return {deviceId, selectedColor: color, payload: {}} as unknown as ResolvedEffectPlan;
}

describe("Distinct opening colours (individual_distinct group mode)", () => {
    const palette = [RED, GREEN, BLUE, YELLOW];

    it("keeps every bulb's first colour distinct", () => {
        const plans = [plan("a", RED), plan("b", RED), plan("c", RED)];

        const adjusted = ensureDistinctStartColors(plans, palette, () => 0);

        expect(adjusted[0]!.selectedColor).toBe(RED);
        expect(adjusted[1]!.selectedColor).not.toBe(RED);
        expect(adjusted[2]!.selectedColor).not.toBe(RED);
        expect(adjusted[1]!.selectedColor).not.toBe(adjusted[2]!.selectedColor);
    });

    it("leaves already distinct first colours alone", () => {
        const plans = [plan("a", RED), plan("b", GREEN), plan("c", BLUE)];

        const adjusted = ensureDistinctStartColors(plans, palette, () => 0);

        expect(adjusted.map((entry) => entry.selectedColor)).toEqual([RED, GREEN, BLUE]);
    });

    it("repeats a colour only when the palette has run out", () => {
        const plans = [plan("a", RED), plan("b", GREEN), plan("c", RED)];

        const adjusted = ensureDistinctStartColors(plans, [RED, GREEN], () => 0);

        expect(adjusted.map((entry) => entry.selectedColor)).toEqual([RED, GREEN, RED]);
    });

    it("breaks unused start-colour ties by global usage, then randomly", () => {
        const plans = [plan("a", RED), plan("b", RED)];

        // Unused candidates for `b` are GREEN, BLUE, YELLOW; GREEN and BLUE are used globally, so YELLOW wins.
        const adjusted = ensureDistinctStartColors(plans, palette, () => 0, [GREEN, BLUE]);
        expect(adjusted.map((entry) => entry.selectedColor)).toEqual([RED, YELLOW]);

        // When BLUE and YELLOW tie globally (both count 0), randomFn breaks the tie.
        const tiedLow = ensureDistinctStartColors(plans, palette, () => 0, [GREEN]);
        const tiedHigh = ensureDistinctStartColors(plans, palette, () => 0.99, [GREEN]);
        expect(tiedLow[1]!.selectedColor).toBe(BLUE);
        expect(tiedHigh[1]!.selectedColor).toBe(YELLOW);
    });
});

describe("Distinct palette picks (individual_distinct group mode)", () => {
    it("takes the normal choice when it does not match what every other bulb shows", () => {
        const colors = new Map([["b", RED]]);
        const palette = [RED, GREEN, BLUE, YELLOW];

        // All colours are unused, so the normal least-used pick is a tie, and the other bulb is
        // showing red, which is not a candidate anyway.
        expect(picker("a", ["a", "b"], colors)(palette, 0, [], "random", () => 0)).toBe(1);
    });

    it("moves to another palette colour when the normal choice would make every bulb identical", () => {
        const colors = new Map([["b", GREEN]]);
        const palette = [RED, GREEN, BLUE, YELLOW];

        // Green is what the normal pick would choose and what the other bulb already shows.
        const index = picker("a", ["a", "b"], colors)(palette, 0, [], "random", () => 0);
        expect(index).not.toBe(1);
        expect(index).toBe(2);
    });

    it("keeps three bulbs on distinct colours while the three-colour palette has a free one", () => {
        const palette = [RED, GREEN, BLUE];
        // This bulb and one neighbour both show red, the third bulb shows green; blue is unused.
        const colors = new Map([["b", RED], ["c", GREEN]]);
        // Green is the normal tied choice, but the third bulb already shows it. Blue keeps the
        // group distinct where the old "every other bulb" check would have accepted green.
        expect(picker("a", ["a", "b", "c"], colors)(palette, 0, [], "random", () => 0)).toBe(2);
    });

    it("prefers the least-shown colour when the group already uses the whole palette", () => {
        const palette = [RED, GREEN, BLUE, YELLOW];
        // Six bulbs: this one and `b` on red, two on green, one on blue, one on yellow. Every
        // palette colour is taken, so a duplicate is unavoidable.
        const colors = new Map([
            ["b", RED],
            ["c", GREEN],
            ["d", GREEN],
            ["e", BLUE],
            ["f", YELLOW],
        ]);
        const room = [RED, RED, GREEN, GREEN, BLUE, YELLOW];

        // The normal pick is yellow, which another bulb shows. Green (shown twice) and blue (shown
        // once) are both alternatives, and blue is the least shown, so the dice do not decide.
        expect(
            picker("a", ["a", "b", "c", "d", "e", "f"], colors)(palette, 0, room, "random", () => 0.99),
        ).toBe(2);
    });

    it("honours sequence order until it would repeat the other bulb's colour", () => {
        const colors = new Map([["b", GREEN]]);
        const palette = [RED, GREEN, BLUE, YELLOW];

        const index = picker("a", ["a", "b"], colors)(palette, 0, [], "sequence", () => 0);
        expect(index).toBe(2);
    });

    it("keeps the normal choice when the palette has no other colour to offer", () => {
        const colors = new Map([["b", GREEN]]);
        const palette = [RED, GREEN];

        // A two-colour palette cannot keep two bulbs apart once the other one has moved.
        expect(picker("a", ["a", "b"], colors)(palette, 0, [], "random", () => 0)).toBe(1);
    });

    it("ignores members with no recorded colour", () => {
        const colors = new Map<string, NormalizedColor>();
        const palette = [RED, GREEN, BLUE, YELLOW];

        expect(picker("a", ["a", "b"], colors)(palette, 0, [], "random", () => 0)).toBe(1);
    });

    it("is a no-op for a single-member group", () => {
        const colors = new Map([["a", RED]]);
        const palette = [RED, GREEN, BLUE];

        expect(picker("a", ["a"], colors)(palette, 0, [], "random", () => 0)).toBe(1);
    });

    it("skips a change that would remove the bulb's colour when there are more bulbs than palette colours", () => {
        const palette = [RED, GREEN, BLUE];
        // Four bulbs, three colours: this bulb is alone on red while the other three share green
        // and blue, so leaving red would make red disappear from the room.
        const colors = new Map([["b", GREEN], ["c", GREEN], ["d", BLUE]]);

        expect(picker("a", ["a", "b", "c", "d"], colors)(palette, 0, [], "sequence", () => 0)).toBe(0);
    });

    it("allows a change away from a shared colour when bulbs outnumber palette colours", () => {
        const palette = [RED, GREEN, BLUE];
        const colors = new Map([["b", RED], ["c", GREEN], ["d", BLUE]]);

        // Another bulb also shows red, so red remains present when this bulb moves.
        expect(
            picker("a", ["a", "b", "c", "d"], colors)(palette, 0, [], "sequence", () => 0),
        ).not.toBe(0);
    });

    it("does not skip changes when there are no more bulbs than palette colours", () => {
        const three = [RED, GREEN, BLUE];
        // Three bulbs, three colours: every bulb is alone on its colour, so skipping would freeze
        // the whole cycle. The change must happen.
        const equal = new Map([["b", GREEN], ["c", BLUE]]);
        expect(
            picker("a", ["a", "b", "c"], equal)(three, 0, [], "sequence", () => 0),
        ).not.toBe(0);

        // Fewer bulbs than colours is the same case for a single-bulb room or a two-bulb group.
        expect(
            picker("a", ["a", "b"], equal)(three, 0, [], "sequence", () => 0),
        ).not.toBe(0);
        expect(picker("a", ["a"], new Map())(three, 0, [], "sequence", () => 0)).not.toBe(0);
    });

    it("counts distinct palette colours, not duplicate palette entries", () => {
        const palette = [RED, RED, GREEN];
        // Three bulbs but only two distinct colours: the green bulb is alone on green, so it
        // skips instead of removing green from the room.
        const colors = new Map([["b", RED], ["c", RED]]);
        expect(picker("a", ["a", "b", "c"], colors)(palette, 2, [], "sequence", () => 0)).toBe(2);
    });

    it("breaks area ties in distinct fallback by least global usage, then randomly", () => {
        const colors = new Map([["b", GREEN]]);
        const palette = [RED, GREEN, BLUE, YELLOW];

        // Area snapshot omits GREEN (`b`'s colour), so `pickNextCycleIndex` picks GREEN (0 area use).
        // `b` already shows GREEN, forcing `createDistinctCycleIndexPicker` into its fallback between
        // BLUE and YELLOW (both at 1 in area). Globally BLUE is shown, so YELLOW wins regardless of dice.
        expect(
            picker("a", ["a", "b"], colors)(palette, 0, [RED, BLUE, YELLOW], "random", () => 0, [BLUE]),
        ).toBe(3);

        // When BLUE and YELLOW tie globally too, randomFn breaks the remaining tie.
        expect(
            picker("a", ["a", "b"], colors)(palette, 0, [RED, BLUE, YELLOW], "random", () => 0, [BLUE, YELLOW]),
        ).toBe(2);
        expect(
            picker("a", ["a", "b"], colors)(palette, 0, [RED, BLUE, YELLOW], "random", () => 0.99, [BLUE, YELLOW]),
        ).toBe(3);
    });
});
