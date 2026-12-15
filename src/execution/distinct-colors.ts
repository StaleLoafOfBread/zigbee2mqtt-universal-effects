import {colorToPayloadValue, colorsApproximatelyMatch} from "../core/resolution/color.js";
import type {NormalizedColor} from "../types/effects.js";
import type {ResolvedEffectPlan} from "../types/execution.js";
import {
    type PaletteCycleIndexPicker,
    pickLeastUsedIndex,
    pickNextCycleIndex,
} from "./palette-cycle.js";

function countDistinctPaletteColors(palette: readonly NormalizedColor[]): number {
    const distinct: NormalizedColor[] = [];
    for (const color of palette) {
        if (!distinct.some((existing) => colorsApproximatelyMatch(existing, color))) {
            distinct.push(color);
        }
    }
    return distinct.length;
}

/**
 * Whether changing this bulb away from its current palette colour would remove that colour from
 * the room. The rule only applies when there are more active bulbs than palette colours: with as
 * many colours as bulbs every bulb can be alone on its colour, so skipping every such change would
 * stop the cycle for good. More bulbs than colours always leaves at least one shared colour that
 * can move while every colour stays represented.
 */
function shouldPreserveCurrentColor(
    deviceId: string,
    memberIds: readonly string[],
    coverageMemberIds: readonly string[],
    colors: ReadonlyMap<string, NormalizedColor>,
    palette: readonly NormalizedColor[],
    currentIndex: number,
): boolean {
    const currentColor = palette[currentIndex];
    if (currentColor === undefined) {
        return false;
    }
    const paletteColorCount = countDistinctPaletteColors(palette);
    if (paletteColorCount < 2) {
        return false;
    }
    const activeBulbCount = coverageMemberIds.filter(
        (memberId) => memberId === deviceId || colors.has(memberId),
    ).length;
    if (activeBulbCount <= paletteColorCount) {
        return false;
    }
    const shownByAnother = memberIds.some((memberId) => {
        if (memberId === deviceId) {
            return false;
        }
        const shownColor = colors.get(memberId);
        return shownColor !== undefined && colorsApproximatelyMatch(shownColor, currentColor);
    });
    return !shownByAnother;
}

/**
 * Wraps a palette index picker with the colour-preservation rule: a bulb does not leave a colour
 * that no other bulb is showing, as long as there are more bulbs than palette colours so that
 * movement remains possible. It returns the current index to skip the change.
 */
export function createColorCoverageIndexPicker(
    deviceId: string,
    memberIds: readonly string[],
    colors: ReadonlyMap<string, NormalizedColor>,
    coverageMemberIds: readonly string[] = memberIds,
    basePicker: PaletteCycleIndexPicker = pickNextCycleIndex,
): PaletteCycleIndexPicker {
    return (palette, currentIndex, colorsInUse, mode, randomFn, globalColorsInUse = []) => {
        if (
            shouldPreserveCurrentColor(
                deviceId,
                memberIds,
                coverageMemberIds,
                colors,
                palette,
                currentIndex,
            )
        ) {
            return currentIndex;
        }
        return basePicker(palette, currentIndex, colorsInUse, mode, randomFn, globalColorsInUse);
    };
}

function pickUnusedColor(
    palette: readonly NormalizedColor[],
    shown: readonly NormalizedColor[],
    randomFn: () => number,
    globalColorsInUse: readonly NormalizedColor[],
): NormalizedColor | undefined {
    const unused = palette.filter(
        (candidate) => !shown.some((color) => colorsApproximatelyMatch(color, candidate)),
    );
    if (unused.length === 0) {
        return undefined;
    }
    const candidates = unused.map((_, index) => index);
    const pickedIndex = pickLeastUsedIndex(unused, candidates, [], [...globalColorsInUse, ...shown], randomFn);
    return unused[pickedIndex];
}

/**
 * Gives an `individual_distinct` group its first colours without two bulbs starting on the same
 * one. Plans are resolved one bulb at a time, so a shared `palette_selection` choice (or `first`)
 * would otherwise hand several members the same colour until their first step. A plan whose colour
 * no earlier member is showing keeps the colour resolution chose; a repeated one moves to a palette
 * colour nobody has yet, as long as the palette still has one, breaking ties by least global
 * usage and then randomly.
 */
export function ensureDistinctStartColors(
    plans: readonly ResolvedEffectPlan[],
    palette: readonly NormalizedColor[],
    randomFn: () => number,
    globalColorsInUse: readonly NormalizedColor[] = [],
    alreadyShownInGroup: readonly NormalizedColor[] = [],
): readonly ResolvedEffectPlan[] {
    const cyclingPlans = plans.filter((plan) => plan.selectedColor !== undefined);
    if (
        cyclingPlans.length === 0 ||
        palette.length < 2 ||
        (cyclingPlans.length < 2 && alreadyShownInGroup.length === 0)
    ) {
        return plans;
    }

    const shown: NormalizedColor[] = [...alreadyShownInGroup];
    const replacements = new Map<string, ResolvedEffectPlan>();

    for (const plan of cyclingPlans) {
        const color = plan.selectedColor!;
        const colorAlreadyShown = shown.some((shownColor) => colorsApproximatelyMatch(shownColor, color));

        if (colorAlreadyShown) {
            const replacement = pickUnusedColor(palette, shown, randomFn, globalColorsInUse);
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

/**
 * Builds the picker an `individual_distinct` group uses so a palette step never puts two bulbs on
 * one colour while another palette colour is free, and never leaves every bulb on one colour once
 * the group is larger than the palette.
 *
 * The bulb first takes the scheduler's normal choice. When another member already shows that
 * colour, it moves to a palette colour nobody else shows; only when there is no such colour,
 * because the group already uses the whole palette, does it fall back to the least-shown colour
 * in the area that does not leave the group identical. Both choices break area ties by lowest
 * global usage and then randomly.
 *
 * `colors` is the live record of what each member is showing, shared with the executor that updates
 * it on every step and on every request.
 */
export function createDistinctCycleIndexPicker(
    deviceId: string,
    memberIds: readonly string[],
    colors: ReadonlyMap<string, NormalizedColor>,
    coverageMemberIds: readonly string[] = memberIds,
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

    return (palette, currentIndex, colorsInUse, mode, randomFn, globalColorsInUse = []) => {
        if (
            shouldPreserveCurrentColor(
                deviceId,
                memberIds,
                coverageMemberIds,
                colors,
                palette,
                currentIndex,
            )
        ) {
            return currentIndex;
        }

        const picked = pickNextCycleIndex(palette, currentIndex, colorsInUse, mode, randomFn, globalColorsInUse);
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

        return pickLeastUsedIndex(palette, candidates, colorsInUse, globalColorsInUse, randomFn);
    };
}
