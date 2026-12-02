import {colorToPayloadValue, colorsApproximatelyMatch} from "../core/resolution/color.js";
import type {NormalizedColor} from "../types/effects.js";
import type {ResolvedEffectPlan} from "../types/execution.js";
import {countPaletteUsage, type PaletteCycleIndexPicker, pickNextCycleIndex} from "./palette-cycle.js";

function pickUnusedColor(
    palette: readonly NormalizedColor[],
    shown: readonly NormalizedColor[],
    randomFn: () => number,
): NormalizedColor | undefined {
    const unused = palette.filter(
        (candidate) => !shown.some((color) => colorsApproximatelyMatch(color, candidate)),
    );
    if (unused.length === 0) {
        return undefined;
    }
    return unused[Math.min(unused.length - 1, Math.floor(randomFn() * unused.length))];
}

/**
 * Gives an `individual_distinct` group its first colours without two bulbs starting on the same
 * one. Plans are resolved one bulb at a time, so a shared `palette_selection` choice (or `first`)
 * would otherwise hand several members the same colour until their first step. A plan whose colour
 * no earlier member is showing keeps the colour resolution chose; a repeated one moves to a palette
 * colour nobody has yet, as long as the palette still has one.
 */
export function ensureDistinctStartColors(
    plans: readonly ResolvedEffectPlan[],
    palette: readonly NormalizedColor[],
    randomFn: () => number,
): readonly ResolvedEffectPlan[] {
    const cyclingPlans = plans.filter((plan) => plan.selectedColor !== undefined);
    if (cyclingPlans.length < 2 || palette.length < 2) {
        return plans;
    }

    const shown: NormalizedColor[] = [];
    const replacements = new Map<string, ResolvedEffectPlan>();

    for (const plan of cyclingPlans) {
        const color = plan.selectedColor!;
        const colorAlreadyShown = shown.some((shownColor) => colorsApproximatelyMatch(shownColor, color));

        if (colorAlreadyShown) {
            const replacement = pickUnusedColor(palette, shown, randomFn);
            if (replacement !== undefined) {
                replacements.set(plan.deviceId, {
                    ...plan,
                    selectedColor: replacement,
                    payload: {...plan.payload, color: colorToPayloadValue(replacement)},
                });
                shown.push(replacement);
                continue;
            }
        }

        shown.push(color);
    }

    return plans.map((plan) => replacements.get(plan.deviceId) ?? plan);
}

/** Picks the least-used of `candidates`, breaking ties randomly. `candidates` must not be empty. */
function pickBalancedIndex(
    candidates: readonly number[],
    usage: readonly number[],
    randomFn: () => number,
): number {
    const leastUsed = Math.min(...candidates.map((index) => usage[index] ?? 0));
    const balanced = candidates.filter((index) => (usage[index] ?? 0) === leastUsed);
    return balanced[Math.min(balanced.length - 1, Math.floor(randomFn() * balanced.length))]!;
}

/**
 * Builds the picker an `individual_distinct` group uses so a palette step never puts two bulbs on
 * one colour while another palette colour is free, and never leaves every bulb on one colour once
 * the group is larger than the palette.
 *
 * The bulb first takes the scheduler's normal choice. When another member already shows that
 * colour, it moves to a palette colour nobody else shows; only when there is no such colour,
 * because the group already uses the whole palette, does it fall back to the least-shown colour
 * that does not leave the group identical. Both choices break ties randomly.
 *
 * `colors` is the live record of what each member is showing, shared with the executor that updates
 * it on every step and on every request.
 */
export function createDistinctCycleIndexPicker(
    deviceId: string,
    memberIds: readonly string[],
    colors: ReadonlyMap<string, NormalizedColor>,
): PaletteCycleIndexPicker {
    const others = memberIds.filter((memberId) => memberId !== deviceId);
    const isShownByAnotherMember = (color: NormalizedColor): boolean =>
        others.some((memberId) => {
            const current = colors.get(memberId);
            return current !== undefined && colorsApproximatelyMatch(current, color);
        });
    const matchesEveryOtherMember = (color: NormalizedColor): boolean =>
        others.every((memberId) => {
            const current = colors.get(memberId);
            return current !== undefined && colorsApproximatelyMatch(current, color);
        });

    return (palette, currentIndex, colorsInUse, mode, randomFn) => {
        const picked = pickNextCycleIndex(palette, currentIndex, colorsInUse, mode, randomFn);
        const pickedColor = palette[picked];
        if (others.length === 0 || pickedColor === undefined || !isShownByAnotherMember(pickedColor)) {
            return picked;
        }

        // A colour no other member shows keeps this bulb distinct. That only runs out when the group
        // already uses every palette colour, which means there are more bulbs than colours.
        const currentColor = palette[currentIndex]!;
        const free = palette
            .map((_, index) => index)
            .filter(
                (index) =>
                    !colorsApproximatelyMatch(palette[index]!, currentColor) &&
                    !isShownByAnotherMember(palette[index]!),
            );
        // With no free colour a duplicate is unavoidable; at least never leave the group identical.
        const candidates =
            free.length > 0
                ? free
                : palette
                      .map((_, index) => index)
                      .filter(
                          (index) =>
                              index !== currentIndex &&
                              index !== picked &&
                              !matchesEveryOtherMember(palette[index]!),
                      );
        if (candidates.length === 0) {
            return picked;
        }

        return pickBalancedIndex(candidates, countPaletteUsage(palette, colorsInUse), randomFn);
    };
}
