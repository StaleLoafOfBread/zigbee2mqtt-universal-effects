import type {CommandStatus, NormalizedColor, RenderingStrategy, UniversalEffectName} from "./effects.js";
import type {PhysicalCommandPayload} from "./execution.js";

export interface LogicalEffectState {
    readonly deviceId: string;
    readonly requested_effect: UniversalEffectName | null;
    readonly physical_effect: string | null;
    readonly rendering_strategy: RenderingStrategy | null;
    readonly selected_color?: NormalizedColor;
    readonly selected_brightness?: number;
    readonly selected_color_temperature?: number;
    readonly command_status: CommandStatus;
    readonly available: boolean;
    readonly updated_at: number;
}

export interface PendingCommandRecord {
    readonly commandId: string;
    readonly deviceId: string;
    readonly requestedEffect: UniversalEffectName;
    readonly expectedPayload: PhysicalCommandPayload;
    readonly dispatchedAt: number;
}

/**
 * A Hue effect resets brightness when it activates, and Zigbee2MQTT applies the effect converter
 * after the light converter, so brightness cannot ride along with the effect. The requested
 * brightness waits here until the bulb reports the effect, then goes out as its own command.
 */
export interface DeferredBrightnessRestore {
    readonly deviceId: string;
    readonly friendlyName: string;
    readonly endpointName?: string;
    readonly brightness: number;
    readonly requestedAt: number;
}

export interface ReconciliationResult {
    readonly action: "confirmed" | "kept" | "updated" | "cleared" | "ignored";
    readonly reason: string;
    readonly state: LogicalEffectState;
}
