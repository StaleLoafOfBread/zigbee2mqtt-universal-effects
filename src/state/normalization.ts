import {
    LIGHT_PROPERTY,
    LIGHT_STATES,
    STATE_TOLERANCES,
    STOP_EFFECT_VALUE_SET,
} from "../constants/index.js";
import {
    EFFECT_DEFINITIONS,
    getEffectDefinition,
    hasPaletteCycle,
    isUniversalEffect,
} from "../core/effects/definitions.js";
import {
    colorsApproximatelyMatch,
    extractUserBrightness,
    extractUserColor,
    extractUserColorTempMireds,
} from "../core/resolution/color.js";
import type {UniversalEffectsConfig} from "../types/config.js";
import type {EffectDefinition, UniversalEffectName} from "../types/effects.js";
import type {LogicalEffectState, ReconciliationResult} from "../types/state.js";
import type {KeyValue, Z2MEntity} from "../types/z2m.js";
import {isFiniteNumber} from "../utils/guards.js";
import type {LogicalStateStore} from "./logical-state.js";

/**
 * How a physical report compares with the state our own command expects. `inconclusive` covers the
 * reports that cannot prove anything either way: a bulb ramping toward a commanded brightness, a
 * running effect that varies brightness by design, or a colour echoed back in another colour space
 * (an RGB command reported as XY).
 */
type PhysicalStateComparison = "matched" | "inconclusive" | "contradicted";

/**
 * An animated palette that renders as plain colours has no physical effect to report, so an effect
 * stop value in its state reports is expected rather than a sign the user left the effect.
 */
function isStaticPaletteState(
    current: LogicalEffectState,
    effectDefinitions: Readonly<Record<string, EffectDefinition>>,
): boolean {
    return (
        current.rendering_strategy === "basic_rgb" &&
        current.physical_effect === null &&
        current.requested_effect !== null &&
        hasPaletteCycle(current.requested_effect, effectDefinitions)
    );
}

function compareReportToExpectedPhysicalState(
    current: LogicalEffectState,
    report: KeyValue,
    isPendingEcho: boolean,
    effectDefinitions: Readonly<Record<string, EffectDefinition>>,
): PhysicalStateComparison {
    const reportedEffect = report[LIGHT_PROPERTY.EFFECT];
    if (typeof reportedEffect === "string" && reportedEffect.length > 0) {
        return current.physical_effect !== null && reportedEffect === current.physical_effect
            ? "matched"
            : "contradicted";
    }

    let comparedAny = false;
    let sawTransitionalValue = false;

    // Brightness never invalidates a logical effect: firmware ramps toward a commanded level, and
    // native effects such as candle or fireplace vary brightness continuously by design.
    const reportedBrightness = report[LIGHT_PROPERTY.BRIGHTNESS];
    if (isFiniteNumber(reportedBrightness) && current.selected_brightness !== undefined) {
        comparedAny = true;
        if (Math.abs(reportedBrightness - current.selected_brightness) > STATE_TOLERANCES.BRIGHTNESS_DELTA) {
            sawTransitionalValue = true;
        }
    }

    const reportedColorTemp = report[LIGHT_PROPERTY.COLOR_TEMP];
    if (isFiniteNumber(reportedColorTemp) && current.selected_color_temperature !== undefined) {
        comparedAny = true;
        if (Math.abs(reportedColorTemp - current.selected_color_temperature) > STATE_TOLERANCES.COLOR_TEMP_MIRED_DELTA) {
            return "contradicted";
        }
    }

    if (report[LIGHT_PROPERTY.COLOR] !== undefined && current.selected_color !== undefined) {
        comparedAny = true;
        const selectedColor = current.selected_color;
        const reportedColor = extractUserColor(report);
        const exactMatch = reportedColor !== undefined && colorsApproximatelyMatch(selectedColor, reportedColor);

        if (!exactMatch) {
            const crossSpace = reportedColor === undefined || reportedColor.format !== selectedColor.format;
            // An animated palette ramps its bulbs between colours, so a differing colour is the fade
            // in progress, not the user leaving the effect. Manual control still clears it: /set
            // commands, off, offline, and removal all stop the cycle itself.
            const isAnimatingColor =
                current.rendering_strategy === "basic_rgb" &&
                current.requested_effect !== null &&
                hasPaletteCycle(current.requested_effect, effectDefinitions);
            // An incomparable colour space, or a comparable colour still settling inside the echo
            // window, cannot prove the device left our effect; only a comparable colour that differs
            // once the window has passed can.
            if (crossSpace || isPendingEcho || isAnimatingColor) {
                sawTransitionalValue = true;
            } else {
                return "contradicted";
            }
        }
    }

    if (sawTransitionalValue) {
        return "inconclusive";
    }

    if (comparedAny) {
        return "matched";
    }

    return report[LIGHT_PROPERTY.STATE] === LIGHT_STATES.ON ? "matched" : "inconclusive";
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
    effectDefinitions: Readonly<Record<string, EffectDefinition>> = EFFECT_DEFINITIONS,
): ReconciliationResult {
    const current = stateStore.getDeviceState(deviceId);
    const pending = stateStore.getPendingCommand(deviceId);

    if (report[LIGHT_PROPERTY.STATE] === LIGHT_STATES.ON) {
        stateStore.setReportedPowerState(deviceId, true);
    }

    if (report[LIGHT_PROPERTY.STATE] === LIGHT_STATES.OFF) {
        const wasOn = stateStore.getReportedPowerState(deviceId);
        stateStore.setReportedPowerState(deviceId, false);

        // A bulb that reported itself off keeps repeating that off state after the command that turns
        // it on: its reports were produced before the command reached it, so the bulb ramps down and
        // only then lights up in the requested colour. Clearing on that report would drop the effect
        // the user just asked for, and the plain-colour report that follows would read as them
        // leaving it, so Home Assistant would show 'none' for a running effect. Only a known off
        // state proves the report is that stale echo: a bulb that was on is the user switching it
        // off, and an unknown state (nothing has reported on/off yet) cannot show either way, so the
        // off report stands.
        if (
            wasOn === false &&
            current !== undefined &&
            current.requested_effect &&
            pending !== undefined &&
            now - pending.dispatchedAt <= STATE_TOLERANCES.ECHO_CONFIRMATION_GRACE_MS
        ) {
            return {action: "kept", reason: "stale_off_report_after_effect_command", state: current};
        }

        const cleared = stateStore.clearLogicalEffect(deviceId, null, now);
        return {action: "cleared", reason: "device_turned_off", state: cleared};
    }

    const reportedEffect = report[LIGHT_PROPERTY.EFFECT];

    if (!current || !current.requested_effect) {
        if (typeof reportedEffect === "string" && !STOP_EFFECT_VALUE_SET.has(reportedEffect.toLowerCase())) {
            const mapped = getEffectDefinition(reportedEffect, effectDefinitions)
                ? (reportedEffect as UniversalEffectName)
                : null;
            const updated = stateStore.setExternalEffect(deviceId, mapped, reportedEffect, now);
            return {action: "updated", reason: "external_effect_reported", state: updated};
        }

        const idle = current ?? stateStore.clearLogicalEffect(deviceId, null, now);
        return {action: "ignored", reason: "no_active_logical_effect", state: idle};
    }

    if (!current.available) {
        return {action: "ignored", reason: "device_unavailable", state: current};
    }

    const isWithinEchoWindow =
        pending !== undefined && now - pending.dispatchedAt <= STATE_TOLERANCES.ECHO_CONFIRMATION_GRACE_MS;

    // Case 1: Device reports an explicit physical effect value.
    if (typeof reportedEffect === "string" && reportedEffect.length > 0) {
        if (STOP_EFFECT_VALUE_SET.has(reportedEffect.toLowerCase())) {
            if (isStaticPaletteState(current, effectDefinitions)) {
                return {action: "kept", reason: "static_palette_has_no_physical_effect", state: current};
            }
            if (isWithinEchoWindow && current.physical_effect !== null) {
                return {action: "kept", reason: "transient_stop_effect_report", state: current};
            }
            const cleared = stateStore.clearLogicalEffect(deviceId, null, now);
            return {action: "cleared", reason: "effect_stopped", state: cleared};
        }

        if (current.physical_effect !== null && reportedEffect === current.physical_effect) {
            const confirmed = stateStore.markCommandConfirmed(deviceId, reportedEffect, now) ?? current;
            return {action: "confirmed", reason: "expected_physical_effect_echo", state: confirmed};
        }

        // Device reported a different physical effect than what we requested/substituted. A report
        // emitted before our command reached the bulb still carries the effect the bulb was running,
        // so inside the echo window it is that previous effect echoing back rather than the user
        // starting another one. Accepting it would replace the logical effect just dispatched (a
        // stale 'sunbeam' reads as the universal effect of the same name) and the stop value that
        // follows would then look like the user leaving it, cancelling a healthy palette cycle.
        if (isWithinEchoWindow) {
            return {action: "kept", reason: "transient_physical_effect_report", state: current};
        }

        const externalUniversal = getEffectDefinition(reportedEffect, effectDefinitions)
            ? (reportedEffect as UniversalEffectName)
            : null;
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

    const comparison = compareReportToExpectedPhysicalState(current, report, isWithinEchoWindow, effectDefinitions);

    if (comparison === "matched") {
        const confirmed =
            pending !== undefined
                ? (stateStore.markCommandConfirmed(deviceId, current.physical_effect, now) ?? current)
                : current;
        return {action: pending ? "confirmed" : "kept", reason: "expected_physical_state_echo", state: confirmed};
    }

    // A bulb that is still ramping, or a running effect reporting its own brightness variation,
    // must not discard the logical effect the user asked for. Clearing waits for a value that
    // genuinely contradicts that effect.
    if (comparison === "inconclusive" || isWithinEchoWindow) {
        return {action: "kept", reason: "transient_physical_state_report", state: current};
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
        if (STOP_EFFECT_VALUE_SET.has(effectName.toLowerCase())) {
            const cleared = stateStore.clearLogicalEffect(deviceId, null, now);
            return {action: "cleared", reason: "manual_stop_effect", state: cleared};
        }

        const mapped = isUniversalEffect(effectName) ? effectName : null;
        const updated = stateStore.setExternalEffect(deviceId, mapped, effectName, now);
        return {action: "updated", reason: "manual_effect_change", state: updated};
    }

    const hasColorChange = extractUserColor(payload) !== undefined;
    const hasColorTempChange = extractUserColorTempMireds(payload) !== undefined;

    if (hasColorChange || hasColorTempChange) {
        const cleared = stateStore.clearLogicalEffect(deviceId, null, now);
        return {action: "cleared", reason: "manual_property_override", state: cleared};
    }

    // Brightness adjustments are orthogonal to active effects (consistent with
    // compareReportToExpectedPhysicalState), so dimming or restoring 100% keeps the effect alive.
    const manualBrightness = extractUserBrightness(payload);
    if (manualBrightness !== undefined) {
        const updated = stateStore.updateSelectedBrightness(deviceId, manualBrightness, now);
        const current = updated ?? stateStore.clearLogicalEffect(deviceId, null, now);
        return {action: "kept", reason: "non_invalidating_manual_command", state: current};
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
