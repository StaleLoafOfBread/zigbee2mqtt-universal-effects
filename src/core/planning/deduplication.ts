import {LIGHT_PROPERTY, LIGHT_STATES, STATE_TOLERANCES} from "../../constants/index.js";
import {colorsApproximatelyMatch, extractUserColor} from "../resolution/color.js";
import type {PhysicalCommandPayload} from "../../types/execution.js";
import type {KeyValue} from "../../types/z2m.js";
import {isFiniteNumber} from "../../utils/guards.js";

export interface DeduplicationOutcome {
    readonly skipped: boolean;
    readonly payload: PhysicalCommandPayload;
    readonly removedKeys: readonly string[];
}

/**
 * Compares a payload color against a reported device color using the single shared
 * normalization + tolerance implementation.
 */
function colorsMatch(targetColor: PhysicalCommandPayload["color"], currentColor: unknown): boolean {
    if (!targetColor || currentColor === undefined) {
        return false;
    }

    const expected = extractUserColor({[LIGHT_PROPERTY.COLOR]: targetColor});
    const reported = extractUserColor({[LIGHT_PROPERTY.COLOR]: currentColor});

    return (
        expected !== undefined &&
        reported !== undefined &&
        colorsApproximatelyMatch(expected, reported)
    );
}

function isPropertySatisfied(
    key: string,
    value: unknown,
    currentState: KeyValue,
    allowEffectRestart: boolean,
): boolean {
    if (key === LIGHT_PROPERTY.TRANSITION) {
        return false;
    }

    if (key === LIGHT_PROPERTY.STATE) {
        return currentState[key] === value;
    }

    if (key === LIGHT_PROPERTY.EFFECT) {
        if (allowEffectRestart) {
            return false;
        }
        return typeof value === "string" && currentState[key] === value;
    }

    if (key === LIGHT_PROPERTY.BRIGHTNESS) {
        const currentBrightness = currentState[key];
        return (
            isFiniteNumber(value) &&
            isFiniteNumber(currentBrightness) &&
            Math.abs(value - currentBrightness) <= STATE_TOLERANCES.BRIGHTNESS_DELTA
        );
    }

    if (key === LIGHT_PROPERTY.COLOR_TEMP) {
        const currentColorTemp = currentState[key];
        return (
            isFiniteNumber(value) &&
            isFiniteNumber(currentColorTemp) &&
            Math.abs(value - currentColorTemp) <= STATE_TOLERANCES.COLOR_TEMP_MIRED_DELTA
        );
    }

    if (key === LIGHT_PROPERTY.COLOR) {
        return colorsMatch(value as PhysicalCommandPayload["color"], currentState[key]);
    }

    return currentState[key] === value;
}

function stripSatisfiedProperties(
    payload: PhysicalCommandPayload,
    isSatisfied: (key: string, value: unknown) => boolean,
): DeduplicationOutcome {
    const nextPayload: PhysicalCommandPayload = {};
    const removedKeys: string[] = [];

    for (const [key, value] of Object.entries(payload)) {
        if (value === undefined) {
            continue;
        }

        if (isSatisfied(key, value)) {
            removedKeys.push(key);
            continue;
        }

        nextPayload[key] = value;
    }

    const meaningfulKeys = Object.keys(nextPayload).filter((key) => key !== LIGHT_PROPERTY.TRANSITION);
    if (meaningfulKeys.length === 0) {
        return {skipped: true, payload: {}, removedKeys};
    }

    // Preserve explicit transition only if at least one meaningful change remains.
    if (payload.transition !== undefined && nextPayload.transition === undefined) {
        nextPayload.transition = payload.transition;
    }

    return {skipped: false, payload: nextPayload, removedKeys};
}

/**
 * Safely eliminates redundant command properties or entire commands when the target
 * physical state already satisfies them, while preserving explicit effect restart semantics.
 */
export function deduplicatePayloadForDevice(
    payload: PhysicalCommandPayload,
    currentPhysicalState: KeyValue | undefined,
    allowEffectRestart: boolean,
): DeduplicationOutcome {
    if (!currentPhysicalState || Object.keys(currentPhysicalState).length === 0) {
        return {skipped: false, payload: {...payload}, removedKeys: []};
    }

    // Never strip properties when turning a light on from OFF, since bulbs need the full target payload.
    if (
        payload.state === LIGHT_STATES.ON &&
        currentPhysicalState[LIGHT_PROPERTY.STATE] === LIGHT_STATES.OFF
    ) {
        return {skipped: false, payload: {...payload}, removedKeys: []};
    }

    return stripSatisfiedProperties(payload, (key, value) =>
        isPropertySatisfied(key, value, currentPhysicalState, allowEffectRestart),
    );
}

/**
 * Deduplicates a shared group command only when every member in the batch already satisfies
 * a property, ensuring no member misses a required state update.
 */
export function deduplicatePayloadForGroup(
    payload: PhysicalCommandPayload,
    memberStates: readonly (KeyValue | undefined)[],
    allowEffectRestart: boolean,
): DeduplicationOutcome {
    if (memberStates.length === 0 || memberStates.some((state) => !state || Object.keys(state).length === 0)) {
        return {skipped: false, payload: {...payload}, removedKeys: []};
    }

    if (
        payload.state === LIGHT_STATES.ON &&
        memberStates.some((state) => state?.[LIGHT_PROPERTY.STATE] === LIGHT_STATES.OFF)
    ) {
        return {skipped: false, payload: {...payload}, removedKeys: []};
    }

    return stripSatisfiedProperties(payload, (key, value) =>
        memberStates.every(
            (state) => state !== undefined && isPropertySatisfied(key, value, state, allowEffectRestart),
        ),
    );
}
