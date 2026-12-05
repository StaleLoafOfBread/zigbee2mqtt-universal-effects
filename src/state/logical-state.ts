import {HUE_BRIGHTNESS_RESTORE_WINDOW_MS} from "../constants/index.js";
import type {UniversalEffectName} from "../types/effects.js";
import type {PhysicalCommandPayload, ResolvedEffectPlan} from "../types/execution.js";
import type {DeferredBrightnessRestore, LogicalEffectState, PendingCommandRecord} from "../types/state.js";

/**
 * Single builder for logical state records so every transition starts from the same shape
 * and only overrides what it actually changes.
 */
function createEmptyState(
    deviceId: string,
    available: boolean,
    now: number,
    overrides: Partial<LogicalEffectState> = {},
): LogicalEffectState {
    return {
        deviceId,
        requested_effect: null,
        physical_effect: null,
        rendering_strategy: null,
        selected_color: undefined,
        selected_brightness: undefined,
        selected_color_temperature: undefined,
        command_status: "unknown",
        available,
        updated_at: now,
        ...overrides,
    };
}

function buildInternalCommandSignature(topic: string, message: string): string {
    return `${topic}\u0000${message}`;
}

/**
 * Maintains per-device logical effect state independently from Zigbee2MQTT's physical state cache.
 * Starts empty on every extension/Z2M startup so unconfirmed effects are never falsely restored.
 */
export class LogicalStateStore {
    private readonly deviceStates = new Map<string, LogicalEffectState>();
    private readonly pendingCommands = new Map<string, PendingCommandRecord>();
    private readonly availability = new Map<string, boolean>();
    private readonly reportedPower = new Map<string, boolean>();
    private readonly inFlightInternalCommands = new Map<string, number>();
    private readonly deferredBrightnessRestores = new Map<string, DeferredBrightnessRestore>();

    public getDeviceState(deviceId: string): LogicalEffectState | undefined {
        return this.deviceStates.get(deviceId);
    }

    public getAllDeviceStates(): ReadonlyMap<string, LogicalEffectState> {
        return this.deviceStates;
    }

    public getPendingCommand(deviceId: string): PendingCommandRecord | undefined {
        return this.pendingCommands.get(deviceId);
    }

    public isDeviceAvailable(deviceId: string): boolean {
        return this.availability.get(deviceId) ?? true;
    }

    /**
     * Records the on/off state a device last reported. A report that repeats an off state the device
     * already had was produced before a command that turns it on, so it cannot be the user switching
     * the light off.
     */
    public setReportedPowerState(deviceId: string, isOn: boolean): void {
        this.reportedPower.set(deviceId, isOn);
    }

    public getReportedPowerState(deviceId: string): boolean | undefined {
        return this.reportedPower.get(deviceId);
    }

    public setDeviceAvailability(deviceId: string, available: boolean, now: number = Date.now()): LogicalEffectState {
        this.availability.set(deviceId, available);
        const existing = this.deviceStates.get(deviceId);

        if (!available) {
            // When a device becomes unavailable, do not report it as actively executing an effect.
            this.pendingCommands.delete(deviceId);
            const cleared = createEmptyState(deviceId, false, now, {
                physical_effect: existing?.physical_effect ?? null,
            });
            this.deviceStates.set(deviceId, cleared);
            return cleared;
        }

        const next = existing
            ? {...existing, available: true, updated_at: now}
            : createEmptyState(deviceId, true, now);
        this.deviceStates.set(deviceId, next);
        return next;
    }

    public recordCommandPending(
        plan: ResolvedEffectPlan,
        commandId: string,
        expectedPayload: PhysicalCommandPayload = plan.payload,
        now: number = Date.now(),
    ): LogicalEffectState {
        const next = createEmptyState(plan.deviceId, this.isDeviceAvailable(plan.deviceId), now, {
            requested_effect: plan.requestedEffect,
            physical_effect: plan.physicalEffect,
            rendering_strategy: plan.renderingStrategy,
            selected_color: plan.selectedColor,
            selected_brightness: plan.selectedBrightness,
            selected_color_temperature: plan.selectedColorTemperatureMireds,
            command_status: "pending",
        });

        this.deviceStates.set(plan.deviceId, next);
        this.pendingCommands.set(plan.deviceId, {
            commandId,
            deviceId: plan.deviceId,
            requestedEffect: plan.requestedEffect,
            expectedPayload: {...expectedPayload},
            dispatchedAt: now,
        });
        return next;
    }

    public markCommandSent(deviceId: string, commandId: string, now: number = Date.now()): LogicalEffectState | undefined {
        const current = this.deviceStates.get(deviceId);
        const pending = this.pendingCommands.get(deviceId);
        if (!current || (pending && pending.commandId !== commandId)) {
            return current;
        }

        const next: LogicalEffectState = {
            ...current,
            command_status: "sent",
            updated_at: now,
        };
        this.deviceStates.set(deviceId, next);
        return next;
    }

    public markCommandConfirmed(
        deviceId: string,
        physicalEffect?: string | null,
        now: number = Date.now(),
    ): LogicalEffectState | undefined {
        const current = this.deviceStates.get(deviceId);
        if (!current) {
            return undefined;
        }

        this.pendingCommands.delete(deviceId);
        const next: LogicalEffectState = {
            ...current,
            physical_effect: physicalEffect !== undefined ? physicalEffect : current.physical_effect,
            command_status: "confirmed",
            updated_at: now,
        };
        this.deviceStates.set(deviceId, next);
        return next;
    }

    public markCommandFailed(deviceId: string, commandId: string, now: number = Date.now()): LogicalEffectState | undefined {
        const current = this.deviceStates.get(deviceId);
        const pending = this.pendingCommands.get(deviceId);
        if (!current || (pending && pending.commandId !== commandId)) {
            return current;
        }

        this.pendingCommands.delete(deviceId);
        const next: LogicalEffectState = {
            ...current,
            requested_effect: null,
            command_status: "failed",
            updated_at: now,
        };
        this.deviceStates.set(deviceId, next);
        return next;
    }

    public setExternalEffect(
        deviceId: string,
        requestedEffect: UniversalEffectName | null,
        physicalEffect: string | null,
        now: number = Date.now(),
    ): LogicalEffectState {
        this.pendingCommands.delete(deviceId);
        const next = createEmptyState(deviceId, this.isDeviceAvailable(deviceId), now, {
            requested_effect: requestedEffect,
            physical_effect: physicalEffect,
            rendering_strategy: requestedEffect ? "native" : null,
            command_status: requestedEffect ? "confirmed" : "unknown",
        });
        this.deviceStates.set(deviceId, next);
        return next;
    }

    public clearLogicalEffect(
        deviceId: string,
        physicalEffect: string | null = null,
        now: number = Date.now(),
    ): LogicalEffectState {
        this.pendingCommands.delete(deviceId);
        const next = createEmptyState(deviceId, this.isDeviceAvailable(deviceId), now, {
            physical_effect: physicalEffect,
        });
        this.deviceStates.set(deviceId, next);
        return next;
    }

    /** Updates tracked brightness when a brightness-only manual command adjusts an active effect. */
    public updateSelectedBrightness(
        deviceId: string,
        brightness: number,
        now: number = Date.now(),
    ): LogicalEffectState | undefined {
        const existing = this.deviceStates.get(deviceId);
        if (!existing) {
            return undefined;
        }
        const next: LogicalEffectState = {
            ...existing,
            selected_brightness: brightness,
            updated_at: now,
        };
        this.deviceStates.set(deviceId, next);
        return next;
    }

    /** Queues the brightness a Hue effect request asked for until the bulb reports the effect. */
    public setDeferredBrightnessRestore(record: DeferredBrightnessRestore): void {
        this.deferredBrightnessRestores.set(record.deviceId, record);
    }

    /**
     * Returns and consumes the queued brightness, dropping an entry whose report never arrived
     * within `HUE_BRIGHTNESS_RESTORE_WINDOW_MS`.
     */
    public takeDeferredBrightnessRestore(
        deviceId: string,
        now: number = Date.now(),
    ): DeferredBrightnessRestore | undefined {
        const pending = this.deferredBrightnessRestores.get(deviceId);
        if (!pending) {
            return undefined;
        }
        this.deferredBrightnessRestores.delete(deviceId);
        return now - pending.requestedAt <= HUE_BRIGHTNESS_RESTORE_WINDOW_MS ? pending : undefined;
    }

    public clearDeferredBrightnessRestore(deviceId?: string): void {
        if (deviceId === undefined) {
            this.deferredBrightnessRestores.clear();
            return;
        }
        this.deferredBrightnessRestores.delete(deviceId);
    }

    public removeDevice(deviceId: string): void {
        this.deviceStates.delete(deviceId);
        this.pendingCommands.delete(deviceId);
        this.availability.delete(deviceId);
        this.reportedPower.delete(deviceId);
        this.deferredBrightnessRestores.delete(deviceId);
    }

    public reset(): void {
        this.deviceStates.clear();
        this.pendingCommands.clear();
        this.availability.clear();
        this.reportedPower.clear();
        this.inFlightInternalCommands.clear();
        this.deferredBrightnessRestores.clear();
    }

    /**
     * Registers an outgoing internal /set MQTT message before emitting it so our passive
     * MQTT observer recognizes it as an internal dispatch rather than an external manual command.
     */
    public markInternalCommandDispatched(topic: string, message: string): void {
        const sig = buildInternalCommandSignature(topic, message);
        this.inFlightInternalCommands.set(sig, (this.inFlightInternalCommands.get(sig) ?? 0) + 1);
    }

    public consumeInternalCommand(topic: string, message: string): boolean {
        const sig = buildInternalCommandSignature(topic, message);
        const count = this.inFlightInternalCommands.get(sig);
        if (!count || count <= 0) {
            return false;
        }
        if (count === 1) {
            this.inFlightInternalCommands.delete(sig);
        } else {
            this.inFlightInternalCommands.set(sig, count - 1);
        }
        return true;
    }

    /**
     * Computes a Home Assistant-facing logical effect for a group from its available member states.
     */
    public resolveGroupLogicalEffect(memberDeviceIds: readonly string[]): UniversalEffectName | null {
        let sharedEffect: UniversalEffectName | null = null;

        for (const deviceId of memberDeviceIds) {
            if (!this.isDeviceAvailable(deviceId)) {
                continue;
            }
            const state = this.deviceStates.get(deviceId);
            if (!state?.requested_effect) {
                continue;
            }
            if (sharedEffect === null) {
                sharedEffect = state.requested_effect;
            } else if (sharedEffect !== state.requested_effect) {
                return null;
            }
        }

        return sharedEffect;
    }
}
