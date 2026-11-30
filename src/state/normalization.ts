import {LIGHT_PROPERTY, LIGHT_STATES, STATE_TOLERANCES} from "../constants/index.js";
import {isUniversalEffect} from "../effects/definitions.js";
import {
    colorsApproximatelyMatch,
    extractUserBrightness,
    extractUserColor,
    extractUserColorTempMireds,
} from "../resolution/color.js";
import type {UniversalEffectsConfig} from "../types/config.js";
import type {LogicalEffectState, ReconciliationResult} from "../types/state.js";
import type {KeyValue, Z2MEntity} from "../types/z2m.js";
import {isFiniteNumber} from "../utils/guards.js";
import type {LogicalStateStore} from "./logical-state.js";

const STOP_EFFECT_VALUES = new Set<string>(["stop_effect", "finish_effect", "none", "off", ""]);

function doesReportMatchExpectedPhysicalState(
    current: LogicalEffectState,
    report: KeyValue,
    isPendingEcho: boolean,
): boolean {
    const reportedEffect = report[LIGHT_PROPERTY.EFFECT];
    if (typeof reportedEffect === "string" && reportedEffect.length > 0) {
        if (current.physical_effect !== null && reportedEffect === current.physical_effect) {
            return true;
        }
        return false;
    }

    // If the report has brightness, color_temp, or color, compare against expected values.
    let comparedAny = false;

    const reportedBrightness = report[LIGHT_PROPERTY.BRIGHTNESS];
    if (isFiniteNumber(reportedBrightness) && current.selected_brightness !== undefined) {
        comparedAny = true;
        if (Math.abs(reportedBrightness - current.selected_brightness) > STATE_TOLERANCES.BRIGHTNESS_DELTA) {
            return false;
        }
    }

    const reportedColorTemp = report[LIGHT_PROPERTY.COLOR_TEMP];
    if (isFiniteNumber(reportedColorTemp) && current.selected_color_temperature !== undefined) {
        comparedAny = true;
        if (Math.abs(reportedColorTemp - current.selected_color_temperature) > STATE_TOLERANCES.COLOR_TEMP_MIRED_DELTA) {
            return false;
        }
    }

    if (report[LIGHT_PROPERTY.COLOR] !== undefined && current.selected_color !== undefined) {
        comparedAny = true;
        const selectedColor = current.selected_color;
        const reportedColor = extractUserColor(report);
        const exactMatch = reportedColor !== undefined && colorsApproximatelyMatch(selectedColor, reportedColor);

        if (!exactMatch) {
            // Allow cross-colorspace reports (e.g., RGB command -> XY bulb report) only while confirming
            // our pending command echo.
            const crossSpaceDuringPending =
                isPendingEcho && reportedColor !== undefined && reportedColor.format !== selectedColor.format;
            if (!crossSpaceDuringPending) {
                return false;
            }
        }
    }

    if (report[LIGHT_PROPERTY.STATE] === LIGHT_STATES.ON && !comparedAny) {
        return true;
    }

    return comparedAny;
}

/**
 * Reconciles a physical state report from Zigbee2MQTT (`onStateChange` / device report)
 * against the extension's tracked logical state, distinguishing internal command echoes
 * from genuine external state changes.
 */
export function reconcileStateReport(
    deviceId: string,
    report: KeyValue,
    stateStore: LogicalStateStore,
    now: number = Date.now(),
): ReconciliationResult {
    const current = stateStore.getDeviceState(deviceId);

    if (report[LIGHT_PROPERTY.STATE] === LIGHT_STATES.OFF) {
        const cleared = stateStore.clearLogicalEffect(deviceId, null, now);
        return {action: "cleared", reason: "device_turned_off", state: cleared};
    }

    const reportedEffect = report[LIGHT_PROPERTY.EFFECT];

    if (!current || !current.requested_effect) {
        if (typeof reportedEffect === "string" && !STOP_EFFECT_VALUES.has(reportedEffect.toLowerCase())) {
            const mapped = isUniversalEffect(reportedEffect) ? reportedEffect : null;
            const updated = stateStore.setExternalEffect(deviceId, mapped, reportedEffect, now);
            return {action: "updated", reason: "external_effect_reported", state: updated};
        }

        const idle = current ?? stateStore.clearLogicalEffect(deviceId, null, now);
        return {action: "ignored", reason: "no_active_logical_effect", state: idle};
    }

    if (!current.available) {
        return {action: "ignored", reason: "device_unavailable", state: current};
    }

    const pending = stateStore.getPendingCommand(deviceId);
    const isWithinEchoWindow =
        pending !== undefined && now - pending.dispatchedAt <= STATE_TOLERANCES.ECHO_CONFIRMATION_GRACE_MS;

    // Case 1: Device reports an explicit physical effect value.
    if (typeof reportedEffect === "string" && reportedEffect.length > 0) {
        if (STOP_EFFECT_VALUES.has(reportedEffect.toLowerCase())) {
            const cleared = stateStore.clearLogicalEffect(deviceId, null, now);
            return {action: "cleared", reason: "effect_stopped", state: cleared};
        }

        if (current.physical_effect !== null && reportedEffect === current.physical_effect) {
            const confirmed = stateStore.markCommandConfirmed(deviceId, reportedEffect, now) ?? current;
            return {action: "confirmed", reason: "expected_physical_effect_echo", state: confirmed};
        }

        // Device reported a different physical effect than what we requested/substituted.
        const externalUniversal = isUniversalEffect(reportedEffect) ? reportedEffect : null;
        const updated = stateStore.setExternalEffect(deviceId, externalUniversal, reportedEffect, now);
        return {action: "updated", reason: "different_physical_effect_reported", state: updated};
    }

    // Case 2: Report contains light property updates without an effect field.
    const hasLightPropertyChange =
        report[LIGHT_PROPERTY.COLOR] !== undefined ||
        report[LIGHT_PROPERTY.COLOR_TEMP] !== undefined ||
        report[LIGHT_PROPERTY.BRIGHTNESS] !== undefined ||
        report[LIGHT_PROPERTY.STATE] === LIGHT_STATES.ON;

    if (!hasLightPropertyChange) {
        return {action: "kept", reason: "non_light_attribute_report", state: current};
    }

    if (doesReportMatchExpectedPhysicalState(current, report, isWithinEchoWindow)) {
        const confirmed =
            pending !== undefined
                ? (stateStore.markCommandConfirmed(deviceId, current.physical_effect, now) ?? current)
                : current;
        return {action: pending ? "confirmed" : "kept", reason: "expected_physical_state_echo", state: confirmed};
    }

    // For native effects that do not fix a specific static color or brightness, ignore
    // normal brightness/color reports that occur while the native effect is running unless
    // we explicitly tracked a conflicting value.
    if (
        (current.rendering_strategy === "native" || current.rendering_strategy === "native_substitution") &&
        current.selected_color === undefined &&
        report[LIGHT_PROPERTY.COLOR] !== undefined &&
        isWithinEchoWindow
    ) {
        return {action: "kept", reason: "native_effect_echo", state: current};
    }

    const cleared = stateStore.clearLogicalEffect(deviceId, null, now);
    return {action: "cleared", reason: "external_light_property_changed", state: cleared};
}

/**
 * Reconciles an explicit external manual command (e.g. direct MQTT /set or non-effect HA control)
 * against tracked logical effect state.
 */
export function reconcileManualCommand(
    deviceId: string,
    payload: KeyValue,
    stateStore: LogicalStateStore,
    now: number = Date.now(),
): ReconciliationResult {
    if (payload[LIGHT_PROPERTY.STATE] === LIGHT_STATES.OFF) {
        const cleared = stateStore.clearLogicalEffect(deviceId, null, now);
        return {action: "cleared", reason: "manual_turn_off", state: cleared};
    }

    const rawEffect = payload[LIGHT_PROPERTY.EFFECT];
    if (typeof rawEffect === "string" && rawEffect.trim().length > 0) {
        const effectName = rawEffect.trim();
        if (STOP_EFFECT_VALUES.has(effectName.toLowerCase())) {
            const cleared = stateStore.clearLogicalEffect(deviceId, null, now);
            return {action: "cleared", reason: "manual_stop_effect", state: cleared};
        }

        const mapped = isUniversalEffect(effectName) ? effectName : null;
        const updated = stateStore.setExternalEffect(deviceId, mapped, effectName, now);
        return {action: "updated", reason: "manual_effect_change", state: updated};
    }

    const hasColorChange = extractUserColor(payload) !== undefined;
    const hasColorTempChange = extractUserColorTempMireds(payload) !== undefined;
    const hasBrightnessChange = extractUserBrightness(payload) !== undefined;

    if (hasColorChange || hasColorTempChange || hasBrightnessChange) {
        const cleared = stateStore.clearLogicalEffect(deviceId, null, now);
        return {action: "cleared", reason: "manual_property_override", state: cleared};
    }

    const current = stateStore.getDeviceState(deviceId) ?? stateStore.clearLogicalEffect(deviceId, null, now);
    return {action: "kept", reason: "non_invalidating_manual_command", state: current};
}

/**
 * Normalizes an outgoing Zigbee2MQTT state payload inside `adjustMessageBeforePublish`
 * so Home Assistant sees the user's logical requested effect without mutating internal physical state.
 */
export function normalizeMessageBeforePublish(
    entity: Z2MEntity,
    message: KeyValue,
    stateStore: LogicalStateStore,
    config: UniversalEffectsConfig,
): boolean {
    if (!config.state_normalization.enabled) {
        return false;
    }

    if (message[LIGHT_PROPERTY.STATE] === LIGHT_STATES.OFF) {
        return false;
    }

    if (entity.isDevice()) {
        const logical = stateStore.getDeviceState(entity.ieeeAddr);
        if (!logical || !logical.available || !logical.requested_effect) {
            return false;
        }
        message[LIGHT_PROPERTY.EFFECT] = logical.requested_effect;
        return true;
    }

    if (entity.isGroup()) {
        const memberIds: string[] = [];
        for (const member of entity.membersDevices()) {
            memberIds.push(member.ieeeAddr);
        }
        const groupEffect = stateStore.resolveGroupLogicalEffect(memberIds);
        if (!groupEffect) {
            return false;
        }
        message[LIGHT_PROPERTY.EFFECT] = groupEffect;
        return true;
    }

    return false;
}
