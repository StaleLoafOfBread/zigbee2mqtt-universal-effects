import type {DeviceCapabilities} from "./capabilities.js";
import type {
    GroupEffectMode,
    NormalizedColor,
    RenderingStrategy,
    UniversalEffectName,
} from "./effects.js";

export interface PhysicalCommandPayload {
    state?: "ON" | "OFF";
    effect?: string;
    color?: {r: number; g: number; b: number} | {x: number; y: number} | {hue: number; saturation: number} | {hex: string};
    color_temp?: number;
    brightness?: number;
    transition?: number;
    [key: string]: unknown;
}

export interface ResolvedEffectPlan {
    readonly deviceId: string;
    readonly friendlyName: string;
    readonly endpointName?: string;
    readonly requestedEffect: UniversalEffectName;
    readonly renderingStrategy: RenderingStrategy;
    readonly physicalEffect: string | null;
    readonly usesPaletteCycle: boolean;
    readonly payload: PhysicalCommandPayload;
    readonly selectedColor?: NormalizedColor;
    readonly selectedBrightness?: number;
    readonly selectedColorTemperatureMireds?: number;
    /**
     * True when a Hue native effect carries an explicitly requested brightness. Hue resets
     * brightness when the effect activates, so the executor sends the brightness afterwards.
     */
    readonly deferBrightness: boolean;
    readonly userColorTookPrecedence: boolean;
    readonly unsupportedUserColor: boolean;
    readonly appliedOverrides: readonly string[];
    readonly capabilities: DeviceCapabilities;
    readonly skippedReason?: string;
}

export interface ExecutionBatch {
    readonly kind: "zigbee_group" | "individual";
    readonly targetId: string | number;
    readonly targetName: string;
    readonly endpointName?: string;
    readonly payload: PhysicalCommandPayload;
    readonly memberPlans: readonly ResolvedEffectPlan[];
    readonly skippedByDeduplication: boolean;
}

export interface ExecutionCommandResult {
    readonly batch: ExecutionBatch;
    readonly success: boolean;
    readonly error?: string;
}

export interface ExecutionReport {
    readonly requestedEffect: string;
    readonly targetName: string;
    readonly targetType: "device" | "group";
    readonly resolvedPlans: readonly ResolvedEffectPlan[];
    readonly unavailableDeviceIds: readonly string[];
    readonly batches: readonly ExecutionBatch[];
    readonly results: readonly ExecutionCommandResult[];
    readonly zigbeeGroupCommandsSent: number;
    readonly individualCommandsSent: number;
    readonly deduplicatedCount: number;
    readonly failedCount: number;
    /** Set for a group request: the `effect_group_mode` the request was executed with. */
    readonly groupMode?: GroupEffectMode;
}

/**
 * Why resolution settled on the rendering strategy it chose: the tier it stopped at, the tiers it
 * rejected, and the capability facts behind those rejections.
 */
export interface ResolutionExplanation {
    /** The tier that produced a plan. Absent when no tier applies at all. */
    readonly selectedStrategy?: RenderingStrategy;
    readonly steps: readonly ResolutionStep[];
    /** Why no strategy applied; present only when `selectedStrategy` is absent. */
    readonly reason?: string;
}

export interface ResolutionStep {
    readonly strategy: RenderingStrategy;
    readonly outcome: "selected" | "rejected";
    readonly reason?: string;
}

export interface DiscoveryExplanation {
    readonly capabilities: DeviceCapabilities;
    /** False when Zigbee2MQTT reports the device offline, so a request would be skipped. */
    readonly available: boolean;
    readonly resolution?: ResolutionExplanation;
}

export interface CommandTransport {
    sendDeviceCommand(
        deviceId: string,
        friendlyName: string,
        payload: PhysicalCommandPayload,
        endpointName?: string,
    ): Promise<void>;
    sendGroupCommand(
        groupId: number,
        groupName: string,
        payload: PhysicalCommandPayload,
    ): Promise<void>;
}
