import {randomUUID} from "node:crypto";
import {discoverDeviceCapabilities} from "../capabilities/discovery.js";
import {CAPABILITY_CACHE_TTL_MS} from "../constants/index.js";
import type {DiagnosticLogger} from "../diagnostics/logger.js";
import {getEffectDefinition} from "../effects/definitions.js";
import {toStandardSetTopic} from "../extension/topic.js";
import {selectPaletteColor} from "../resolution/color.js";
import {resolveEffectForDevice} from "../resolution/resolver.js";
import type {LogicalStateStore} from "../state/logical-state.js";
import type {CompatibilityOverrideRule, DeviceCapabilities} from "../types/capabilities.js";
import type {UniversalEffectsConfig} from "../types/config.js";
import type {EffectRequestParameters, NormalizedColor, PaletteSelectionStrategy} from "../types/effects.js";
import type {
    CommandTransport,
    DiscoveryExplanation,
    ExecutionBatch,
    ExecutionCommandResult,
    ExecutionReport,
    PhysicalCommandPayload,
    ResolvedEffectPlan,
} from "../types/execution.js";
import type {KeyValue, Z2MDevice, Z2MEntity, Z2MEventBus, Z2MGroup, Z2MState, Z2MZigbee} from "../types/z2m.js";
import {planExecutionBatches} from "./grouping.js";

export interface ExecuteRequestOptions {
    readonly endpointName?: string;
    readonly randomFn?: () => number;
    readonly now?: number;
}

/**
 * Default Zigbee2MQTT transport that dispatches resolved physical commands through Z2M's
 * standard `<base_topic>/<entity>/set` EventBus channel, leveraging Z2M's own `toZigbee`
 * converters, color-space conversion, and native Zigbee groupcast support while marking
 * dispatches as internal so they are never mistaken for manual user commands.
 */
export class Z2MCommandTransport implements CommandTransport {
    constructor(
        private readonly eventBus: Z2MEventBus,
        private readonly stateStore: LogicalStateStore,
        private readonly baseTopic: string,
    ) {}

    public async sendDeviceCommand(
        _deviceId: string,
        friendlyName: string,
        payload: PhysicalCommandPayload,
        endpointName?: string,
    ): Promise<void> {
        const topic = toStandardSetTopic(this.baseTopic, friendlyName, endpointName);
        const message = JSON.stringify(payload);
        this.stateStore.markInternalCommandDispatched(topic, message);
        this.eventBus.emitMQTTMessage({topic, message});
    }

    public async sendGroupCommand(
        _groupId: number,
        groupName: string,
        payload: PhysicalCommandPayload,
    ): Promise<void> {
        const topic = toStandardSetTopic(this.baseTopic, groupName);
        const message = JSON.stringify(payload);
        this.stateStore.markInternalCommandDispatched(topic, message);
        this.eventBus.emitMQTTMessage({topic, message});
    }
}

interface CachedCapabilities {
    readonly capabilities: DeviceCapabilities;
    readonly discoveredAt: number;
}

export interface EffectExecutorDependencies {
    readonly zigbee: Z2MZigbee;
    readonly state: Z2MState;
    readonly config: UniversalEffectsConfig;
    readonly stateStore: LogicalStateStore;
    readonly transport: CommandTransport;
    readonly diagnostics: DiagnosticLogger;
    readonly customOverrideRules?: readonly CompatibilityOverrideRule[];
}

export class EffectExecutor {
    private readonly capabilityCache = new Map<string, CachedCapabilities>();

    constructor(private readonly deps: EffectExecutorDependencies) {}

    /**
     * Returns cached capabilities for a device, discovering them at most once per device until
     * exposes, identity, or group membership change, or until the entry is older than
     * `CAPABILITY_CACHE_TTL_MS`. Config is immutable for the executor's lifetime.
     *
     * Lifecycle events are the fast path; the TTL covers Zigbee2MQTT builds that never emit them.
     */
    private getCapabilities(device: Z2MDevice, groups: readonly Z2MGroup[], now: number): DeviceCapabilities {
        const cached = this.capabilityCache.get(device.ieeeAddr);
        if (cached && now - cached.discoveredAt < CAPABILITY_CACHE_TTL_MS) {
            return cached.capabilities;
        }

        const capabilities = discoverDeviceCapabilities(
            device,
            this.deps.config,
            groups,
            this.deps.customOverrideRules,
        );
        this.capabilityCache.set(device.ieeeAddr, {capabilities, discoveredAt: now});
        return capabilities;
    }

    /**
     * Explains what discovery found for a device and, when an effect is given, which rendering
     * strategy that effect resolves to and why every stronger strategy was rejected. This is the
     * diagnostic entry point for questions such as why a bulb fell back to brightness-only.
     */
    public explainDevice(
        device: Z2MDevice,
        request?: EffectRequestParameters,
        now: number = Date.now(),
    ): DiscoveryExplanation {
        const capabilities = this.getCapabilities(device, [...this.deps.zigbee.groupsIterator()], now);
        const available = this.deps.stateStore.isDeviceAvailable(device.ieeeAddr);
        if (!request) {
            return {capabilities, available};
        }

        // Every outcome carries an explanation, including early rejections such as an unknown
        // effect name, so the answer never looks like a plain discovery report.
        const outcome = resolveEffectForDevice(request, capabilities, {
            config: this.deps.config,
            randomFn: () => 0,
        });
        return {capabilities, available, resolution: outcome.explanation};
    }

    /**
     * Drops cached capabilities after exposes, identity, rename, or group membership changes.
     * Omit the device id to invalidate every device.
     */
    public invalidateCapabilityCache(deviceId?: string): void {
        if (deviceId === undefined) {
            this.capabilityCache.clear();
            return;
        }
        this.capabilityCache.delete(deviceId);
    }

    private resolveGroupPaletteSettings(group: Z2MGroup): {
        readonly strategy: PaletteSelectionStrategy;
        readonly groupConsistent: boolean;
    } {
        const override =
            this.deps.config.group_overrides[String(group.ID)] ?? this.deps.config.group_overrides[group.name];

        return {
            strategy: override?.palette_selection?.strategy ?? this.deps.config.palette_selection.strategy,
            groupConsistent:
                override?.palette_selection?.group_consistent ?? this.deps.config.palette_selection.group_consistent,
        };
    }

    private getPhysicalStateForDevice(device: Z2MDevice): KeyValue | undefined {
        if (!this.deps.state.exists(device)) {
            return undefined;
        }
        return this.deps.state.get(device);
    }

    private async dispatchBatch(batch: ExecutionBatch, now: number): Promise<ExecutionCommandResult> {
        if (batch.skippedByDeduplication) {
            // Device physical state already satisfies the requested effect; confirm logical state.
            for (const plan of batch.memberPlans) {
                const commandId = randomUUID();
                this.deps.stateStore.recordCommandPending(plan, commandId, plan.payload, now);
                this.deps.stateStore.markCommandConfirmed(plan.deviceId, plan.physicalEffect, now);
            }
            return {batch, success: true};
        }

        const commandIds = new Map<string, string>();
        for (const plan of batch.memberPlans) {
            const commandId = randomUUID();
            commandIds.set(plan.deviceId, commandId);
            this.deps.stateStore.recordCommandPending(plan, commandId, batch.payload, now);
        }

        try {
            if (batch.kind === "zigbee_group") {
                await this.deps.transport.sendGroupCommand(
                    batch.targetId as number,
                    batch.targetName,
                    batch.payload,
                );
            } else {
                await this.deps.transport.sendDeviceCommand(
                    batch.targetId as string,
                    batch.targetName,
                    batch.payload,
                    batch.endpointName,
                );
            }

            for (const plan of batch.memberPlans) {
                this.deps.stateStore.markCommandSent(plan.deviceId, commandIds.get(plan.deviceId)!, now);
            }

            return {batch, success: true};
        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : String(error);
            for (const plan of batch.memberPlans) {
                this.deps.stateStore.markCommandFailed(plan.deviceId, commandIds.get(plan.deviceId)!, now);
            }
            return {batch, success: false, error: errorMessage};
        }
    }

    /**
     * Selects one palette color for a group request when palette selection must stay group-consistent.
     */
    private preselectGroupPaletteColor(
        targetGroup: Z2MGroup | undefined,
        request: EffectRequestParameters,
        randomFn?: () => number,
    ): {readonly color?: NormalizedColor; readonly strategy?: PaletteSelectionStrategy} {
        if (!targetGroup || request.color !== undefined) {
            return {};
        }

        const effectDef = getEffectDefinition(request.effect);
        if (!effectDef) {
            return {};
        }

        const {strategy, groupConsistent} = this.resolveGroupPaletteSettings(targetGroup);
        return {
            strategy,
            color: groupConsistent ? selectPaletteColor(effectDef.palette, strategy, randomFn) : undefined,
        };
    }

    public async execute(
        entity: Z2MEntity,
        request: EffectRequestParameters,
        options: ExecuteRequestOptions = {},
    ): Promise<ExecutionReport> {
        const now = options.now ?? Date.now();
        const isGroup = entity.isGroup();
        const targetGroup = isGroup ? entity : undefined;
        const availableGroups = [...this.deps.zigbee.groupsIterator()];
        const targetDevices: Z2MDevice[] = isGroup ? [...entity.membersDevices()] : [entity];

        const unavailableDeviceIds: string[] = [];
        const availableDevices: Z2MDevice[] = [];
        const deviceLookup = new Map<string, Z2MDevice>();

        for (const device of targetDevices) {
            deviceLookup.set(device.ieeeAddr, device);
            if (!this.deps.stateStore.isDeviceAvailable(device.ieeeAddr)) {
                unavailableDeviceIds.push(device.ieeeAddr);
                continue;
            }
            availableDevices.push(device);
        }

        const groupPalette = this.preselectGroupPaletteColor(targetGroup, request, options.randomFn);

        const resolvedPlans: ResolvedEffectPlan[] = [];
        for (const device of availableDevices) {
            const capabilities = this.getCapabilities(device, availableGroups, now);
            const outcome = resolveEffectForDevice(request, capabilities, {
                config: this.deps.config,
                preselectedPaletteColor: groupPalette.color,
                paletteStrategyOverride: groupPalette.strategy,
                endpointName: options.endpointName,
                randomFn: options.randomFn,
            });

            if (outcome.ok) {
                resolvedPlans.push(outcome.plan);
            } else {
                this.deps.diagnostics.warn(outcome.reason);
            }
        }

        const batches = planExecutionBatches(resolvedPlans, {
            config: this.deps.config,
            targetGroup,
            availableGroups,
            getPhysicalState: (deviceId) => {
                const dev = deviceLookup.get(deviceId);
                return dev ? this.getPhysicalStateForDevice(dev) : undefined;
            },
            unavailableDeviceIds: new Set(unavailableDeviceIds),
            allowEffectRestart: request.restart === true,
        });

        const results: ExecutionCommandResult[] = [];
        for (const batch of batches) {
            results.push(await this.dispatchBatch(batch, now));
        }

        const countedCommand = (kind: ExecutionBatch["kind"]): number =>
            results.filter((r) => r.success && !r.batch.skippedByDeduplication && r.batch.kind === kind).length;

        const report: ExecutionReport = {
            requestedEffect: request.effect,
            targetName: entity.name,
            targetType: isGroup ? "group" : "device",
            resolvedPlans,
            unavailableDeviceIds,
            batches,
            results,
            zigbeeGroupCommandsSent: countedCommand("zigbee_group"),
            individualCommandsSent: countedCommand("individual"),
            deduplicatedCount: results.filter((r) => r.batch.skippedByDeduplication).length,
            failedCount: results.filter((r) => !r.success).length,
        };

        this.deps.diagnostics.logExecutionReport(report);
        return report;
    }
}
