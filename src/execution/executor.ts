import {randomUUID} from "node:crypto";
import {
    findMatchingPaletteColor,
    getEffectDefinition,
    getUserDeviceOverride,
    hasPaletteCycle,
    isAccentSlot,
    resolveEffectCyclePalette,
    shareEffectCommandCompatibility,
} from "../core/index.js";
import {discoverDeviceCapabilities} from "../core/capabilities/discovery.js";
import {intersectCapabilities} from "../core/capabilities/group-common.js";
import {
    ANIMATED_EFFECT_NAMES,
    CAPABILITY_CACHE_TTL_MS,
    GROUP_CYCLE_KEY_PREFIX,
    LIGHT_PROPERTY,
    LIGHT_STATES,
    PALETTE_ACCENT_PRESERVE_CHANCES,
    PALETTE_PURE_FROM_ACCENT_PRESERVE_CHANCES,
    STATE_TOLERANCES,
    SYNC_CYCLE_KEY_PREFIX,
} from "../constants/index.js";
import type {DiagnosticLogger} from "../diagnostics/logger.js";
import {toStandardSetTopic} from "../extension/topic.js";
import {colorToPayloadValue, colorsApproximatelyMatch, selectPaletteColor} from "../core/resolution/color.js";
import {resolveEffectForDevice} from "../core/resolution/resolver.js";
import type {LogicalStateStore} from "../state/logical-state.js";
import type {CompatibilityOverrideRule, DeviceCapabilities} from "../types/capabilities.js";
import type {UniversalEffectsConfig} from "../types/config.js";
import type {
    EffectDefinition,
    EffectPaletteMode,
    EffectRequestParameters,
    GroupEffectMode,
    NormalizedColor,
    PaletteSelectionStrategy,
    RgbTuple,
    UniversalEffectName,
} from "../types/effects.js";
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
import {isFiniteNumber} from "../utils/guards.js";
import {
    createColorCoverageIndexPicker,
    createDistinctCycleIndexPicker,
    ensureDistinctStartColors,
} from "./distinct-colors.js";
import {planExecutionBatches, planGroupBatch} from "../core/planning/grouping.js";
import {
    normalizeCyclePalette,
    PaletteCycleScheduler,
    type PaletteCycleTimingInfo,
    pickLeastUsedIndex,
} from "./palette-cycle.js";

export interface ExecuteRequestOptions {
    readonly endpointName?: string;
    readonly randomFn?: () => number;
    readonly now?: number;
}

/**
 * Builds one palette-cycle colour step from the plan's own payload, so brightness, passthrough
 * properties and the effect stop survive while the previous colour and any colour temperature are
 * replaced.
 */
function buildCycleTickPayload(
    plan: ResolvedEffectPlan,
    color: NormalizedColor,
    transitionSeconds: number,
): PhysicalCommandPayload {
    const payload: PhysicalCommandPayload = {
        state: LIGHT_STATES.ON,
        color: colorToPayloadValue(color),
    };

    // A bulb without level control has nothing to fade: it still gets the next palette colour, just
    // without a transition property it cannot act on.
    if (plan.capabilities.supportsBrightness) {
        payload.transition = transitionSeconds;
    }

    for (const [key, value] of Object.entries(plan.payload)) {
        if (
            key === LIGHT_PROPERTY.STATE ||
            key === LIGHT_PROPERTY.COLOR ||
            key === LIGHT_PROPERTY.COLOR_TEMP ||
            key === LIGHT_PROPERTY.TRANSITION
        ) {
            continue;
        }
        payload[key] = value;
    }

    return payload;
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

interface DeferredBrightnessCommand {
    readonly payload: PhysicalCommandPayload;
    readonly brightness: number;
}

interface SyncCycleState {
    readonly syncId: string;
    readonly cycleKey: string;
    readonly effectName: UniversalEffectName;
    readonly effectOverlay?: string;
    readonly palette: readonly RgbTuple[];
    readonly members: Map<string, ResolvedEffectPlan>;
    color: NormalizedColor;
}

interface PendingSyncColor {
    readonly effectName: UniversalEffectName;
    readonly palette: readonly RgbTuple[];
    readonly color: NormalizedColor;
    refs: number;
}

function isNormalizedAccentColor(color: NormalizedColor): boolean {
    return color.format === "rgb" && isAccentSlot([color.value.r, color.value.g, color.value.b]);
}

function cyclePalettesMatch(left: readonly RgbTuple[], right: readonly RgbTuple[]): boolean {
    return (
        left.length === right.length &&
        left.every((color, index) => {
            const other = right[index];
            return (
                other !== undefined &&
                color.every((channel, channelIndex) => channel === other[channelIndex])
            );
        })
    );
}

export interface EffectExecutorDependencies {
    readonly zigbee: Z2MZigbee;
    readonly state: Z2MState;
    readonly config: UniversalEffectsConfig;
    readonly stateStore: LogicalStateStore;
    readonly transport: CommandTransport;
    readonly diagnostics: DiagnosticLogger;
    readonly customOverrideRules?: readonly CompatibilityOverrideRule[];
    readonly effectDefinitions?: Readonly<Record<string, EffectDefinition>>;
}

export class EffectExecutor {
    private readonly capabilityCache = new Map<string, CachedCapabilities>();
    private readonly overriddenNativeEffectsReported = new Set<string>();
    private readonly paletteCycles: PaletteCycleScheduler;
    /** What each device, group-wide schedule, and sync schedule is currently showing. */
    private readonly cycleColors = new Map<string, NormalizedColor>();
    /** Manual brightness overrides applied while a palette cycle keeps running. */
    private readonly cycleBrightnessOverrides = new Map<string, number>();
    private readonly syncCycles = new Map<string, SyncCycleState>();
    /** Sync colours chosen before the first member's initial command has finished dispatching. */
    private readonly pendingSyncColors = new Map<string, PendingSyncColor>();

    constructor(private readonly deps: EffectExecutorDependencies) {
        this.paletteCycles = new PaletteCycleScheduler(this.deps.diagnostics);
    }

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
        this.reportOverriddenNativeEffects(capabilities);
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
            effectDefinitions: this.deps.effectDefinitions,
            randomFn: () => 0,
        });
        return {capabilities, available, resolution: outcome.explanation};
    }

    /**
     * Reports, once per device and Z2M run, that a native effect this extension deliberately renders
     * as a plain colour cycle is available. Discovery is where it belongs: the warning explains an
     * install-time choice, so it must not repeat on every request.
     */
    private reportOverriddenNativeEffects(capabilities: DeviceCapabilities): void {
        for (const effectName of ANIMATED_EFFECT_NAMES) {
            if (!capabilities.advertisedEffects.includes(effectName)) {
                continue;
            }
            const key = `${capabilities.deviceId}\u0000${effectName}`;
            if (this.overriddenNativeEffectsReported.has(key)) {
                continue;
            }
            this.overriddenNativeEffectsReported.add(key);
            this.deps.diagnostics.warn(
                `Native effect '${effectName}' on '${capabilities.friendlyName}' is not used: ` +
                    `'${effectName}' always renders as a plain colour cycle.`,
            );
        }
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

    /**
     * The group mode for this request: the mode the request itself supplies, else the configured
     * one. `individual_distinct` only has something to coordinate when the palette changes colour
     * per bulb, so a static effect keeps today's group-wide behaviour instead of sending identical
     * commands one member at a time.
     */
    private resolveGroupEffectMode(request: EffectRequestParameters): GroupEffectMode {
        const configured = request.groupMode ?? this.deps.config.effect_group_mode;
        return configured === "individual_distinct" && !hasPaletteCycle(request.effect, this.deps.effectDefinitions)
            ? "group_best"
            : configured;
    }

    /**
     * Resolves one plan against the capabilities every member shares, so a single group command is
     * correct for the whole group (the lowest common solution). Returns undefined, after saying
     * why, when that is impossible so the caller can fall back to per-device resolution.
     */
    private resolveCommonGroupPlan(
        group: Z2MGroup,
        devices: readonly Z2MDevice[],
        availableGroups: readonly Z2MGroup[],
        request: EffectRequestParameters,
        groupPalette: {readonly color?: NormalizedColor; readonly strategy?: PaletteSelectionStrategy},
        options: ExecuteRequestOptions,
        now: number,
    ): ResolvedEffectPlan | undefined {
        if (devices.length === 0) {
            return undefined;
        }

        // A group command cannot carry an endpoint, so an endpoint-qualified request has to stay
        // per device or it would quietly reach the wrong endpoint on every member.
        if (options.endpointName !== undefined) {
            this.deps.diagnostics.warn(
                `effect_group_mode 'group_common' cannot address endpoint '${options.endpointName}' with a group command; '${group.name}' is resolved per device instead.`,
            );
            return undefined;
        }

        const {group_optimization} = this.deps.config;
        if (!group_optimization.enabled || !group_optimization.prefer_zigbee_group_commands) {
            this.deps.diagnostics.warn(
                `effect_group_mode 'group_common' needs Zigbee group commands; '${group.name}' is resolved per device instead.`,
            );
            return undefined;
        }

        const memberCapabilities = devices.map((device) => this.getCapabilities(device, availableGroups, now));
        const commonCapabilities = intersectCapabilities(memberCapabilities, {
            groupId: group.ID,
            groupName: group.name,
        });
        const outcome = resolveEffectForDevice(request, commonCapabilities, {
            config: this.deps.config,
            effectDefinitions: this.deps.effectDefinitions,
            preselectedPaletteColor: groupPalette.color,
            paletteStrategyOverride: groupPalette.strategy,
            endpointName: options.endpointName,
            randomFn: options.randomFn,
        });

        if (!outcome.ok) {
            this.deps.diagnostics.warn(
                `No solution is common to every member of '${group.name}'; '${request.effect}' is resolved per device instead: ${outcome.reason}`,
            );
            return undefined;
        }

        if (
            typeof outcome.plan.payload[LIGHT_PROPERTY.EFFECT] === "string" &&
            !shareEffectCommandCompatibility(memberCapabilities)
        ) {
            this.deps.diagnostics.warn(
                `Group '${group.name}' mixes device models or firmware; '${request.effect}' is resolved per device instead of sent as a group effect command.`,
            );
            return undefined;
        }

        return outcome.plan;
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

    /**
     * Splits an explicit brightness off a Hue effect command. A Hue effect resets brightness when
     * it activates, so brightness sent in the same payload as the effect is discarded by the bulb.
     */
    private splitDeferredBrightness(batch: ExecutionBatch): DeferredBrightnessCommand | undefined {
        // Only a batch whose every member resets brightness may drop it: a mixed group keeps it in
        // the groupcast so the bulbs that do honour it are not dimmed to their defaults.
        if (
            batch.skippedByDeduplication ||
            batch.memberPlans.length === 0 ||
            !batch.memberPlans.every((plan) => plan.deferBrightness)
        ) {
            return undefined;
        }

        const brightness = batch.payload.brightness;
        if (typeof batch.payload.effect !== "string" || !isFiniteNumber(brightness)) {
            return undefined;
        }

        const {brightness: _deferred, ...effectPayload} = batch.payload;
        return {payload: effectPayload, brightness};
    }

    /**
     * Queues the brightness a Hue effect request asked for. Zigbee2MQTT handles a `/set` message
     * through its light converter before its effect converter, so a brightness sent alongside the
     * effect is always overwritten. Sending it as an immediate second message races the effect
     * write; instead it goes out once the bulb reports the activated effect.
     */
    private scheduleDeferredBrightness(batch: ExecutionBatch, brightness: number, now: number): void {
        for (const plan of batch.memberPlans) {
            if (!plan.deferBrightness) {
                continue;
            }
            this.deps.stateStore.setDeferredBrightnessRestore({
                deviceId: plan.deviceId,
                friendlyName: plan.friendlyName,
                endpointName: plan.endpointName,
                brightness,
                requestedAt: now,
            });
        }
    }

    /**
     * Sends a queued brightness once the bulb has reported the effect that reset it. Called from the
     * state-report path, so the command follows the effect instead of racing it; the queue entry is
     * consumed here, so one report produces at most one follow-up. A failed follow-up is logged but
     * never turns a dispatched effect into a failed request.
     */
    public async flushDeferredBrightness(deviceId: string, report?: KeyValue): Promise<void> {
        const pending = this.deps.stateStore.takeDeferredBrightnessRestore(deviceId);
        if (!pending) {
            return;
        }

        // A newer request, a manual command, or a turn-off clears the queue before it reaches this
        // point, so only unavailability still needs a check.
        const logical = this.deps.stateStore.getDeviceState(deviceId);
        if (!logical || !logical.available) {
            return;
        }

        // The bulb's own report of the requested level needs no command at all.
        const reportedBrightness = report?.[LIGHT_PROPERTY.BRIGHTNESS];
        if (
            typeof reportedBrightness === "number" &&
            Math.abs(reportedBrightness - pending.brightness) <= STATE_TOLERANCES.BRIGHTNESS_DELTA
        ) {
            return;
        }

        const payload: PhysicalCommandPayload = {state: LIGHT_STATES.ON, brightness: pending.brightness};
        try {
            await this.deps.transport.sendDeviceCommand(
                pending.deviceId,
                pending.friendlyName,
                payload,
                pending.endpointName,
            );
        } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            this.deps.diagnostics.warn(`Deferred brightness for '${pending.friendlyName}' failed: ${reason}`);
        }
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

        const deferred = this.splitDeferredBrightness(batch);
        const commandPayload = deferred?.payload ?? batch.payload;

        const commandIds = new Map<string, string>();
        for (const plan of batch.memberPlans) {
            const commandId = randomUUID();
            commandIds.set(plan.deviceId, commandId);
            this.deps.stateStore.recordCommandPending(plan, commandId, commandPayload, now);
        }

        try {
            if (batch.kind === "zigbee_group") {
                await this.deps.transport.sendGroupCommand(
                    batch.targetId as number,
                    batch.targetName,
                    commandPayload,
                );
            } else {
                await this.deps.transport.sendDeviceCommand(
                    batch.targetId as string,
                    batch.targetName,
                    commandPayload,
                    batch.endpointName,
                );
            }

            for (const plan of batch.memberPlans) {
                this.deps.stateStore.markCommandSent(plan.deviceId, commandIds.get(plan.deviceId)!, now);
            }

            if (deferred) {
                this.scheduleDeferredBrightness(batch, deferred.brightness, now);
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
        groupMode?: GroupEffectMode,
    ): {readonly color?: NormalizedColor; readonly strategy?: PaletteSelectionStrategy} {
        // One group command carries one colour, so a `group_common` or `effect_sync_id` request
        // shares its palette choice with the whole group. Every other mode keeps an animated
        // palette's per-bulb start colours: a shared one would flatten the effect into one colour.
        const mustShareColor = groupMode === "group_common" || request.effectSyncId !== undefined;
        const usesCycle = hasPaletteCycle(request.effect, this.deps.effectDefinitions);
        if (
            !targetGroup ||
            request.color !== undefined ||
            (!mustShareColor && usesCycle)
        ) {
            return {};
        }

        const effectDef = getEffectDefinition(request.effect, this.deps.effectDefinitions);
        if (!effectDef) {
            return {};
        }

        const {strategy, groupConsistent} = this.resolveGroupPaletteSettings(targetGroup);
        // A palette supplied with the request replaces the effect's own, so the shared colour has to
        // come from that one, exactly like a per-device resolution would choose it.
        const palette = usesCycle
            ? resolveEffectCyclePalette(effectDef, request)
            : request.effectColor ?? effectDef.palette;
        return {
            strategy,
            color: mustShareColor || groupConsistent ? selectPaletteColor(palette, strategy, randomFn) : undefined,
        };
    }

    /**
     * Registers a palette cycle for every animated plan that carries a colour and whose command
     * succeeded. Bulbs that fell back to tunable white, brightness, or on/off keep their static
     * result: there is no colour to cycle through. The request's `effect_color`, `effect_palette_mode`,
     * `effect_speed`, and `effect_mode` settings apply to every animated effect.
     *
     * A `group_common` request registers ONE schedule for the whole group, so its steps stay a
     * single group command. Every other mode keeps one schedule per bulb.
     */
    private startEffectCycles(
        plans: readonly ResolvedEffectPlan[],
        results: readonly ExecutionCommandResult[],
        request: EffectRequestParameters,
        randomFn: () => number,
        options: {
            readonly groupMode?: GroupEffectMode;
            readonly targetGroup?: Z2MGroup;
            readonly deviceSyncIds?: ReadonlyMap<string, string>;
            readonly paletteModeSwapDeviceIds?: ReadonlySet<string>;
        } = {},
    ): void {
        const succeeded = results.some((result) => result.success);
        const succeededDeviceIds = new Set<string>();
        for (const result of results) {
            if (!result.success) {
                continue;
            }
            for (const plan of result.batch.memberPlans) {
                succeededDeviceIds.add(plan.deviceId);
            }
        }
        const globalColorsInUse = (): readonly NormalizedColor[] => [...this.cycleColors.values()];
        const deviceSyncIds = options.deviceSyncIds ?? new Map<string, string>();

        if (options.groupMode === "group_common" && options.targetGroup !== undefined && deviceSyncIds.size === 0) {
            const first = plans[0];
            const firstDef = first
                ? getEffectDefinition(first.requestedEffect, this.deps.effectDefinitions)
                : undefined;
            if (
                succeeded &&
                first !== undefined &&
                firstDef !== undefined &&
                first.selectedColor !== undefined &&
                first.usesPaletteCycle
            ) {
                const cycleKey = `${GROUP_CYCLE_KEY_PREFIX}${options.targetGroup.ID}`;
                const members = [...plans];
                this.cycleBrightnessOverrides.delete(cycleKey);
                this.rememberCycleColor(cycleKey, first.selectedColor);
                for (const member of members) {
                    this.cycleBrightnessOverrides.delete(member.deviceId);
                    this.rememberCycleColor(member.deviceId, first.selectedColor);
                }
                this.paletteCycles.start({
                    deviceId: cycleKey,
                    effectName: first.requestedEffect,
                    palette: resolveEffectCyclePalette(firstDef, request),
                    initialColor: first.selectedColor,
                    mode: request.effectMode ?? firstDef.paletteCycle?.defaultMode,
                    paletteMode: request.effectPaletteMode ?? "pure",
                    speed: request.effectSpeed ?? firstDef.paletteCycle?.defaultSpeed,
                    timing: firstDef.paletteCycle?.timing,
                    globalColorsInUse,
                    onTick: (color, transitionSeconds) =>
                        this.applyGroupCycleColor(options.targetGroup!, members, color, transitionSeconds),
                    randomFn,
                });
            }
            return;
        }

        const syncedPlansById = new Map<string, ResolvedEffectPlan[]>();
        const nonSyncedPlans: ResolvedEffectPlan[] = [];
        for (const plan of plans) {
            const syncId = deviceSyncIds.get(plan.deviceId);
            if (syncId !== undefined) {
                const list = syncedPlansById.get(syncId) ?? [];
                list.push(plan);
                syncedPlansById.set(syncId, list);
            } else {
                nonSyncedPlans.push(plan);
            }
        }

        const availableGroups = [...this.deps.zigbee.groupsIterator()];
        const getAreaColorsInUse =
            (memberIds: readonly string[]): (() => readonly NormalizedColor[]) =>
            () =>
                memberIds
                    .map((memberId) => this.cycleColors.get(memberId))
                    .filter((color): color is NormalizedColor => color !== undefined);

        for (const [syncId, syncPlans] of syncedPlansById) {
            const firstSyncPlan = syncPlans[0];
            const syncAreaMemberIds =
                options.targetGroup !== undefined
                    ? plans.map((plan) => plan.deviceId)
                    : firstSyncPlan !== undefined
                      ? this.getAreaMemberIds(firstSyncPlan.deviceId, availableGroups)
                      : [];
            this.startSyncEffectCycle(
                syncId,
                syncPlans,
                succeededDeviceIds,
                request,
                randomFn,
                getAreaColorsInUse(syncAreaMemberIds),
                globalColorsInUse,
                options.paletteModeSwapDeviceIds,
            );
        }

        if (nonSyncedPlans.length === 0) {
            return;
        }

        const memberIds =
            options.targetGroup === undefined && nonSyncedPlans.length === 1
                ? this.getAreaMemberIds(nonSyncedPlans[0]!.deviceId, availableGroups)
                : plans.map((plan) => plan.deviceId);
        // Synced members change colour together as one unit, so they cannot guarantee that a
        // colour stays present; only independently cycling bulbs count for colour coverage.
        const coverageMemberIds =
            options.targetGroup === undefined && nonSyncedPlans.length === 1
                ? memberIds
                : nonSyncedPlans.map((plan) => plan.deviceId);
        // Read the room's live colours on every step: `random` picks the colour the fewest members
        // are showing, so a member's step has to see what the others have moved to before it.
        const colorsInUse = getAreaColorsInUse(memberIds);

        for (const plan of nonSyncedPlans) {
            // Only a plan that uses a palette cycle and carries a colour has something to fade
            // between; native effects and non-colour tiers have no palette cycle to continue.
            if (!plan.usesPaletteCycle || plan.selectedColor === undefined) {
                continue;
            }
            if (!succeededDeviceIds.has(plan.deviceId)) {
                continue;
            }

            const effectDef = getEffectDefinition(plan.requestedEffect, this.deps.effectDefinitions);
            if (!effectDef) {
                continue;
            }

            this.cycleBrightnessOverrides.delete(plan.deviceId);
            this.rememberCycleColor(plan.deviceId, plan.selectedColor);
            const isMain =
                getUserDeviceOverride(
                    {deviceId: plan.deviceId, friendlyName: plan.friendlyName},
                    this.deps.config,
                )?.main_bulb === true;
            this.paletteCycles.start({
                deviceId: plan.deviceId,
                effectName: plan.requestedEffect,
                palette: this.resolveDeviceCyclePalette(effectDef, request, isMain),
                initialColor: plan.selectedColor,
                mode: request.effectMode ?? effectDef.paletteCycle?.defaultMode,
                paletteMode: request.effectPaletteMode ?? "pure",
                speed: request.effectSpeed ?? effectDef.paletteCycle?.defaultSpeed,
                timing: effectDef.paletteCycle?.timing,
                colorsInUse,
                globalColorsInUse,
                useShortInitialDwell: !options.paletteModeSwapDeviceIds?.has(plan.deviceId),
                onTick: (color, transitionSeconds) => this.applyCycleColor(plan, color, transitionSeconds),
                randomFn,
                nextIndexPicker:
                    options.groupMode === "individual_distinct"
                        ? createDistinctCycleIndexPicker(
                              plan.deviceId,
                              memberIds,
                              this.cycleColors,
                              coverageMemberIds,
                          )
                        : createColorCoverageIndexPicker(
                              plan.deviceId,
                              memberIds,
                              this.cycleColors,
                              coverageMemberIds,
                          ),
            });
        }
    }

    /**
     * `individual_distinct` keeps the FIRST colour of an animated palette apart too, so a group
     * whose members would all start on the same colour (a shared `first` strategy, for instance)
     * still opens on different ones. A colour supplied with the request is left alone.
     */
    private buildDistinctStartColors(
        plans: readonly ResolvedEffectPlan[],
        request: EffectRequestParameters,
        randomFn: () => number,
        globalColorsInUse: readonly NormalizedColor[],
        alreadyShownInGroup: readonly NormalizedColor[],
    ): readonly ResolvedEffectPlan[] {
        const effectDef = getEffectDefinition(request.effect, this.deps.effectDefinitions);
        if (!effectDef || request.color !== undefined || plans.length === 0) {
            return plans;
        }

        const cyclingPlans = plans.filter((plan) => plan.usesPaletteCycle);
        if (cyclingPlans.length === 0) {
            return plans;
        }

        const adjusted = ensureDistinctStartColors(
            cyclingPlans,
            normalizeCyclePalette(resolveEffectCyclePalette(effectDef, request)),
            randomFn,
            globalColorsInUse,
            alreadyShownInGroup,
        );
        const adjustedById = new Map(adjusted.map((plan) => [plan.deviceId, plan]));
        return plans.map((plan) => adjustedById.get(plan.deviceId) ?? plan);
    }

    private rememberCycleColor(key: string, color: NormalizedColor): void {
        this.cycleColors.set(key, color);
    }

    private applyBrightnessOverride(plan: ResolvedEffectPlan, overrideKey: string): ResolvedEffectPlan {
        const overrideBrightness = this.cycleBrightnessOverrides.get(overrideKey);
        if (overrideBrightness === undefined || !plan.capabilities.supportsBrightness) {
            return plan;
        }
        return {
            ...plan,
            selectedBrightness: overrideBrightness,
            payload: {
                ...plan.payload,
                brightness: overrideBrightness,
            },
        };
    }

    /** Sends one palette-cycle colour step for a single bulb and reports a failed step. */
    private async applyCycleColor(
        plan: ResolvedEffectPlan,
        color: NormalizedColor,
        transitionSeconds: number,
    ): Promise<void> {
        const effectivePlan = this.applyBrightnessOverride(plan, plan.deviceId);
        const payload = buildCycleTickPayload(effectivePlan, color, transitionSeconds);
        // The step replaces the colour model, so a colour temperature from the original request
        // must not stay behind as an expectation the bulb can now contradict.
        const tickPlan: ResolvedEffectPlan = {
            ...effectivePlan,
            payload,
            selectedColor: color,
            selectedColorTemperatureMireds: undefined,
        };
        const previousColor = this.cycleColors.get(plan.deviceId);
        this.rememberCycleColor(plan.deviceId, color);
        const result = await this.dispatchBatch(
            {
                kind: "individual",
                targetId: plan.deviceId,
                targetName: plan.friendlyName,
                endpointName: plan.endpointName,
                payload,
                memberPlans: [tickPlan],
                skippedByDeduplication: false,
            },
            Date.now(),
        );

        if (!result.success) {
            // The bulb is still showing its old colour. Putting the record back keeps room occupancy
            // and the distinctness check truthful; the scheduler keeps the cycle on that colour and
            // reports the failure.
            const current = this.cycleColors.get(plan.deviceId);
            if (current !== undefined && colorsApproximatelyMatch(current, color)) {
                if (previousColor === undefined) {
                    this.cycleColors.delete(plan.deviceId);
                } else {
                    this.rememberCycleColor(plan.deviceId, previousColor);
                }
            }
            throw new Error(`${plan.friendlyName}: ${result.error ?? "unknown error"}`);
        }
    }

    /**
     * Sends one palette colour to a whole group as a single group command. Every member plan records
     * the step for its own logical state, exactly as a per-device step would, so state
     * reconciliation still works member by member.
     */
    private async applyGroupCycleColor(
        group: Z2MGroup,
        members: readonly ResolvedEffectPlan[],
        color: NormalizedColor,
        transitionSeconds: number,
    ): Promise<void> {
        const first = members[0];
        if (first === undefined) {
            return;
        }

        const cycleKey = `${GROUP_CYCLE_KEY_PREFIX}${group.ID}`;
        const effectiveFirst = this.applyBrightnessOverride(first, cycleKey);
        const payload = buildCycleTickPayload(effectiveFirst, color, transitionSeconds);
        const tickPlans: ResolvedEffectPlan[] = members.map((member) => {
            const effectiveMember = this.applyBrightnessOverride(member, cycleKey);
            return {
                ...effectiveMember,
                payload,
                selectedColor: color,
                selectedColorTemperatureMireds: undefined,
            };
        });

        // Record every member optimistically so a sibling cycle starting in the same tick sees the
        // room as it will be, then put the old colours back if the group command fails.
        const previousColors = new Map<string, NormalizedColor | undefined>();
        const remember = (key: string): void => {
            previousColors.set(key, this.cycleColors.get(key));
            this.rememberCycleColor(key, color);
        };
        remember(cycleKey);
        for (const member of tickPlans) {
            remember(member.deviceId);
        }

        const result = await this.dispatchBatch(
            {
                kind: "zigbee_group",
                targetId: group.ID,
                targetName: group.name,
                payload,
                memberPlans: tickPlans,
                skippedByDeduplication: false,
            },
            Date.now(),
        );

        if (!result.success) {
            // The command never reached the group, so every member is still its old colour. The
            // scheduler keeps the cycle where it was; restoring the records stops the attempt from
            // counting as occupancy, unless a cancellation or a newer request replaced them first.
            for (const [key, previousColor] of previousColors) {
                const current = this.cycleColors.get(key);
                if (current === undefined || !colorsApproximatelyMatch(current, color)) {
                    continue;
                }
                if (previousColor === undefined) {
                    this.cycleColors.delete(key);
                } else {
                    this.rememberCycleColor(key, previousColor);
                }
            }
            throw new Error(`${group.name}: ${result.error ?? "unknown error"}`);
        }
    }

    private startSyncEffectCycle(
        syncId: string,
        plans: readonly ResolvedEffectPlan[],
        succeededDeviceIds: ReadonlySet<string>,
        request: EffectRequestParameters,
        randomFn: () => number,
        areaColorsInUse: () => readonly NormalizedColor[],
        globalColorsInUse: () => readonly NormalizedColor[],
        paletteModeSwapDeviceIds?: ReadonlySet<string>,
    ): void {
        const syncPlans = plans.filter(
            (plan) =>
                plan.usesPaletteCycle &&
                plan.selectedColor !== undefined &&
                succeededDeviceIds.has(plan.deviceId),
        );
        const first = syncPlans[0];
        if (!first) {
            return;
        }

        const effectName = first.requestedEffect;
        const effectDef = getEffectDefinition(effectName, this.deps.effectDefinitions);
        if (!effectDef) {
            return;
        }

        const cycleKey = `${SYNC_CYCLE_KEY_PREFIX}${syncId}`;
        const isMain = syncPlans.some(
            (plan) =>
                getUserDeviceOverride(
                    {deviceId: plan.deviceId, friendlyName: plan.friendlyName},
                    this.deps.config,
                )?.main_bulb === true,
        );
        const palette = this.resolveDeviceCyclePalette(effectDef, request, isMain);
        const existingSync = this.syncCycles.get(syncId);

        // Join an already-running sync schedule without resetting its timer so all members stay
        // aligned on both colour and step timing. A changed palette restarts the shared schedule
        // instead, so a new effect_palette_mode or effect_color takes effect for the sync group.
        if (
            existingSync &&
            existingSync.effectName === effectName &&
            existingSync.effectOverlay === request.effectOverlay &&
            cyclePalettesMatch(existingSync.palette, palette) &&
            this.paletteCycles.isActive(cycleKey)
        ) {
            for (const plan of syncPlans) {
                this.cycleBrightnessOverrides.delete(plan.deviceId);
                existingSync.members.set(plan.deviceId, plan);
                this.rememberCycleColor(plan.deviceId, existingSync.color);
            }
            return;
        }

        const syncState: SyncCycleState = {
            syncId,
            cycleKey,
            effectName,
            effectOverlay: request.effectOverlay,
            palette,
            members: new Map(syncPlans.map((plan) => [plan.deviceId, plan])),
            color: first.selectedColor!,
        };
        this.syncCycles.set(syncId, syncState);
        this.cycleBrightnessOverrides.delete(cycleKey);
        this.rememberCycleColor(cycleKey, syncState.color);
        for (const plan of syncPlans) {
            this.cycleBrightnessOverrides.delete(plan.deviceId);
            this.rememberCycleColor(plan.deviceId, syncState.color);
        }

        this.paletteCycles.start({
            deviceId: cycleKey,
            effectName,
            palette,
            initialColor: syncState.color,
            mode: request.effectMode ?? effectDef.paletteCycle?.defaultMode,
            paletteMode: request.effectPaletteMode ?? "pure",
            speed: request.effectSpeed ?? effectDef.paletteCycle?.defaultSpeed,
            timing: effectDef.paletteCycle?.timing,
            colorsInUse: areaColorsInUse,
            globalColorsInUse,
            useShortInitialDwell: !syncPlans.some((plan) => paletteModeSwapDeviceIds?.has(plan.deviceId)),
            onTick: (color, transitionSeconds) => this.applySyncCycleColor(syncState, color, transitionSeconds),
            randomFn,
        });
    }

    private async applySyncCycleColor(
        syncState: SyncCycleState,
        color: NormalizedColor,
        transitionSeconds: number,
    ): Promise<void> {
        const members = [...syncState.members.values()];
        if (members.length === 0) {
            return;
        }

        const previousColor = syncState.color;
        syncState.color = color;
        this.rememberCycleColor(syncState.cycleKey, color);

        const settled = await Promise.allSettled(
            members.map((member) => this.applyCycleColor(member, color, transitionSeconds)),
        );
        const failures = settled.filter((result): result is PromiseRejectedResult => result.status === "rejected");
        if (failures.length === members.length) {
            if (this.syncCycles.get(syncState.syncId) === syncState) {
                syncState.color = previousColor;
                this.rememberCycleColor(syncState.cycleKey, previousColor);
            }
            const firstReason = failures[0]!.reason;
            throw firstReason instanceof Error ? firstReason : new Error(String(firstReason));
        }
    }

    public getCycleTiming(entity: Z2MEntity): PaletteCycleTimingInfo | undefined {
        if (entity.isDevice()) {
            return this.getDeviceCycleTiming(entity.ieeeAddr);
        }

        const groupTiming = this.paletteCycles.getTiming(`${GROUP_CYCLE_KEY_PREFIX}${entity.ID}`);
        if (groupTiming) {
            return groupTiming;
        }

        let earliest: PaletteCycleTimingInfo | undefined;
        let earliestMs = Number.POSITIVE_INFINITY;
        for (const member of entity.membersDevices()) {
            const memberTiming = this.getDeviceCycleTiming(member.ieeeAddr);
            if (!memberTiming) {
                continue;
            }
            const nextMs = Date.parse(memberTiming.nextChangeAt);
            if (!earliest || nextMs < earliestMs) {
                earliest = memberTiming;
                earliestMs = nextMs;
            }
        }
        return earliest;
    }

    private getDeviceCycleTiming(deviceId: string): PaletteCycleTimingInfo | undefined {
        const direct = this.paletteCycles.getTiming(deviceId);
        if (direct) {
            return direct;
        }

        for (const syncState of this.syncCycles.values()) {
            if (syncState.members.has(deviceId)) {
                const syncTiming = this.paletteCycles.getTiming(syncState.cycleKey);
                if (syncTiming) {
                    return syncTiming;
                }
            }
        }

        for (const group of this.deps.zigbee.groupsIterator()) {
            if (![...group.membersDevices()].some((device) => device.ieeeAddr === deviceId)) {
                continue;
            }
            const groupTiming = this.paletteCycles.getTiming(`${GROUP_CYCLE_KEY_PREFIX}${group.ID}`);
            if (groupTiming) {
                return groupTiming;
            }
        }

        return undefined;
    }

    /**
     * Records a manual brightness change for any active palette cycle covering the device so
     * subsequent colour steps preserve that brightness instead of snapping back.
     */
    public updateEffectCycleBrightness(deviceId: string, brightness: number): void {
        const inSyncCycle = [...this.syncCycles.values()].some((syncState) => syncState.members.has(deviceId));
        if (this.paletteCycles.isActive(deviceId) || inSyncCycle) {
            this.cycleBrightnessOverrides.set(deviceId, brightness);
        }

        for (const group of this.deps.zigbee.groupsIterator()) {
            if (![...group.membersDevices()].some((device) => device.ieeeAddr === deviceId)) {
                continue;
            }
            const cycleKey = `${GROUP_CYCLE_KEY_PREFIX}${group.ID}`;
            if (this.paletteCycles.isActive(cycleKey)) {
                this.cycleBrightnessOverrides.set(cycleKey, brightness);
            }
        }
    }

    /**
     * Stops the palette cycle for one device, or for every device when no id is given. Called when
     * the owning entity gets another request, is manually controlled, turns off, is reported
     * offline, is removed, or when the extension stops.
     */
    public cancelEffectCycle(deviceId?: string): void {
        if (deviceId === undefined) {
            this.paletteCycles.cancelAll();
            this.cycleColors.clear();
            this.cycleBrightnessOverrides.clear();
            this.syncCycles.clear();
            this.pendingSyncColors.clear();
            return;
        }

        this.paletteCycles.cancel(deviceId);
        this.cycleColors.delete(deviceId);
        this.cycleBrightnessOverrides.delete(deviceId);

        for (const [syncId, syncState] of [...this.syncCycles.entries()]) {
            if (syncState.members.delete(deviceId) && syncState.members.size === 0) {
                this.paletteCycles.cancel(syncState.cycleKey);
                this.cycleColors.delete(syncState.cycleKey);
                this.syncCycles.delete(syncId);
            }
        }

        // A group-wide schedule commands every member at once, so one member leaving the effect
        // stops it for the whole group instead of fighting the bulb that changed.
        for (const group of this.deps.zigbee.groupsIterator()) {
            if (![...group.membersDevices()].some((device) => device.ieeeAddr === deviceId)) {
                continue;
            }
            const cycleKey = `${GROUP_CYCLE_KEY_PREFIX}${group.ID}`;
            this.paletteCycles.cancel(cycleKey);
            this.cycleColors.delete(cycleKey);
            this.cycleBrightnessOverrides.delete(cycleKey);
        }
    }

    private getAreaMemberIds(deviceId: string, availableGroups: readonly Z2MGroup[]): readonly string[] {
        let bestMemberIds: readonly string[] | undefined;
        for (const group of availableGroups) {
            const memberIds = [...group.membersDevices()].map((member) => member.ieeeAddr);
            if (!memberIds.includes(deviceId)) {
                continue;
            }
            if (bestMemberIds === undefined) {
                bestMemberIds = memberIds;
                continue;
            }
            const bestIsMulti = bestMemberIds.length > 1;
            const currentIsMulti = memberIds.length > 1;
            if (
                (currentIsMulti && !bestIsMulti) ||
                (currentIsMulti === bestIsMulti && memberIds.length < bestMemberIds.length)
            ) {
                bestMemberIds = memberIds;
            }
        }
        return bestMemberIds ?? [deviceId];
    }

    private resolveDeviceSyncId(device: Z2MDevice, request: EffectRequestParameters): string | undefined {
        if (request.effectSyncId !== undefined) {
            return request.effectSyncId;
        }
        for (const [syncId, members] of Object.entries(this.deps.config.sync_groups)) {
            if (members.includes(device.name) || members.includes(device.ieeeAddr)) {
                return syncId;
            }
        }
        return undefined;
    }

    private resolveSyncPreselectedColor(
        syncId: string | undefined,
        request: EffectRequestParameters,
    ): NormalizedColor | undefined {
        if (
            syncId === undefined ||
            request.color !== undefined ||
            !hasPaletteCycle(request.effect, this.deps.effectDefinitions)
        ) {
            return undefined;
        }
        const effectDef = getEffectDefinition(request.effect, this.deps.effectDefinitions);
        if (!effectDef) {
            return undefined;
        }
        const palette = resolveEffectCyclePalette(effectDef, request);
        const existingSync = this.syncCycles.get(syncId);
        if (
            existingSync &&
            existingSync.effectName === request.effect &&
            cyclePalettesMatch(existingSync.palette, palette) &&
            this.paletteCycles.isActive(existingSync.cycleKey)
        ) {
            return existingSync.color;
        }
        const pending = this.pendingSyncColors.get(syncId);
        if (
            pending &&
            pending.effectName === request.effect &&
            cyclePalettesMatch(pending.palette, palette)
        ) {
            return pending.color;
        }
        return undefined;
    }

    private selectAreaAwareSingleColor(
        device: Z2MDevice,
        capabilities: DeviceCapabilities,
        request: EffectRequestParameters,
        availableGroups: readonly Z2MGroup[],
        strategyOverride: PaletteSelectionStrategy | undefined,
        randomFn: () => number,
    ): NormalizedColor | undefined {
        if (request.color !== undefined || !hasPaletteCycle(request.effect, this.deps.effectDefinitions)) {
            return undefined;
        }
        const strategy =
            strategyOverride ??
            getUserDeviceOverride(capabilities, this.deps.config)?.palette_selection?.strategy ??
            this.deps.config.palette_selection.strategy;
        if (strategy !== "random") {
            return undefined;
        }
        const effectDef = getEffectDefinition(request.effect, this.deps.effectDefinitions);
        if (!effectDef) {
            return undefined;
        }

        const palette = normalizeCyclePalette(resolveEffectCyclePalette(effectDef, request));
        const areaMemberIds = this.getAreaMemberIds(device.ieeeAddr, availableGroups);
        const areaColors = areaMemberIds
            .map((id) => this.cycleColors.get(id))
            .filter((color): color is NormalizedColor => color !== undefined);
        const globalColors = [...this.cycleColors.values()];
        const candidates = palette.map((_, index) => index);
        const pickedIndex = pickLeastUsedIndex(palette, candidates, areaColors, globalColors, randomFn);
        return palette[pickedIndex];
    }

    private isMainBulb(device: Z2MDevice): boolean {
        return (
            getUserDeviceOverride(
                {deviceId: device.ieeeAddr, friendlyName: device.name},
                this.deps.config,
            )?.main_bulb === true
        );
    }

    private resolveDeviceCyclePalette(
        effectDef: EffectDefinition,
        request: EffectRequestParameters,
        isMainBulb: boolean,
    ): readonly RgbTuple[] {
        const palette = resolveEffectCyclePalette(effectDef, request);
        if (request.effectPaletteMode === "accent" && isMainBulb) {
            const accentOnly = palette.filter(isAccentSlot);
            if (accentOnly.length > 0) {
                return accentOnly;
            }
        }
        return palette;
    }

    private selectAccentPaletteColor(
        request: EffectRequestParameters,
        randomFn: () => number,
    ): NormalizedColor | undefined {
        const effectDef = getEffectDefinition(request.effect, this.deps.effectDefinitions);
        if (!effectDef) {
            return undefined;
        }
        const accentColors = resolveEffectCyclePalette(effectDef, request).filter(isAccentSlot);
        if (accentColors.length === 0) {
            return undefined;
        }
        const index = Math.min(
            accentColors.length - 1,
            Math.floor(Math.max(0, Math.min(1, randomFn())) * accentColors.length),
        );
        return normalizeCyclePalette(accentColors)[index];
    }

    private selectNonAccentPaletteColor(
        request: EffectRequestParameters,
        areaColors: readonly NormalizedColor[],
        globalColors: readonly NormalizedColor[],
        randomFn: () => number,
    ): NormalizedColor | undefined {
        const effectDef = getEffectDefinition(request.effect, this.deps.effectDefinitions);
        if (!effectDef) {
            return undefined;
        }
        const nonAccentColors = resolveEffectCyclePalette(effectDef, request).filter(
            (color) => !isAccentSlot(color),
        );
        if (nonAccentColors.length === 0) {
            return undefined;
        }
        const palette = normalizeCyclePalette(nonAccentColors);
        const candidates = palette.map((_, index) => index);
        return palette[pickLeastUsedIndex(palette, candidates, areaColors, globalColors, randomFn)];
    }

    private matchExistingPaletteColor(
        deviceId: string,
        request: EffectRequestParameters,
        getPhysicalState: (deviceId: string) => KeyValue | undefined,
        priorCycleColors: ReadonlyMap<string, NormalizedColor>,
    ): NormalizedColor | undefined {
        if (
            request.color !== undefined ||
            request.restart === true ||
            !hasPaletteCycle(request.effect, this.deps.effectDefinitions)
        ) {
            return undefined;
        }
        const effectDef = getEffectDefinition(request.effect, this.deps.effectDefinitions);
        if (!effectDef) {
            return undefined;
        }
        const palette = normalizeCyclePalette(resolveEffectCyclePalette(effectDef, request));
        return findMatchingPaletteColor(palette, getPhysicalState(deviceId), priorCycleColors.get(deviceId));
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

        // Capture each device's prior cycle colour, effect, and palette mode before cancelling so
        // re-applying an animated effect keeps bulbs on the palette colour they are already showing
        // and uses a normal dwell when merely toggling pure/accent.
        const priorCycleColors = new Map<string, NormalizedColor>();
        const priorPaletteModes = new Map<string, EffectPaletteMode>();
        const priorEffectNames = new Map<string, UniversalEffectName>();
        for (const device of targetDevices) {
            const existingColor = this.cycleColors.get(device.ieeeAddr);
            if (existingColor !== undefined) {
                priorCycleColors.set(device.ieeeAddr, existingColor);
            }
            const existingTiming = this.paletteCycles.getTiming(device.ieeeAddr);
            if (existingTiming !== undefined) {
                priorPaletteModes.set(device.ieeeAddr, existingTiming.paletteMode);
                priorEffectNames.set(device.ieeeAddr, existingTiming.effectName);
            } else {
                for (const syncState of this.syncCycles.values()) {
                    if (!syncState.members.has(device.ieeeAddr)) {
                        continue;
                    }
                    const syncTiming = this.paletteCycles.getTiming(syncState.cycleKey);
                    if (syncTiming !== undefined) {
                        priorPaletteModes.set(device.ieeeAddr, syncTiming.paletteMode);
                        priorEffectNames.set(device.ieeeAddr, syncTiming.effectName);
                    }
                    break;
                }
            }
            this.cancelEffectCycle(device.ieeeAddr);
            this.deps.stateStore.clearDeferredBrightnessRestore(device.ieeeAddr);
        }

        const requestedPaletteMode = request.effectPaletteMode ?? "pure";
        const paletteModeSwapDeviceIds = new Set<string>();
        for (const device of targetDevices) {
            if (
                priorEffectNames.get(device.ieeeAddr) === request.effect &&
                priorPaletteModes.get(device.ieeeAddr) !== undefined &&
                priorPaletteModes.get(device.ieeeAddr) !== requestedPaletteMode
            ) {
                paletteModeSwapDeviceIds.add(device.ieeeAddr);
            }
        }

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

        const deviceSyncIds = new Map<string, string>();
        for (const device of availableDevices) {
            const syncId = this.resolveDeviceSyncId(device, request);
            if (syncId !== undefined) {
                deviceSyncIds.set(device.ieeeAddr, syncId);
            }
        }

        const groupMode = targetGroup ? this.resolveGroupEffectMode(request) : undefined;
        const groupPalette = this.preselectGroupPaletteColor(
            targetGroup,
            request,
            options.randomFn,
            groupMode,
        );
        const getPhysicalState = (deviceId: string): KeyValue | undefined => {
            const device = deviceLookup.get(deviceId);
            return device ? this.getPhysicalStateForDevice(device) : undefined;
        };

        const commonPlan =
            groupMode === "group_common" && targetGroup !== undefined && deviceSyncIds.size === 0
                ? this.resolveCommonGroupPlan(
                      targetGroup,
                      availableDevices,
                      availableGroups,
                      request,
                      groupPalette,
                      options,
                      now,
                  )
                : undefined;

        const resolvedPlans: ResolvedEffectPlan[] = [];
        let batches: readonly ExecutionBatch[];

        if (commonPlan !== undefined && targetGroup !== undefined) {
            // Every member takes the same payload, the lowest common solution, in one group command.
            for (const device of availableDevices) {
                resolvedPlans.push({...commonPlan, deviceId: device.ieeeAddr, friendlyName: device.name});
            }
            batches = [
                planGroupBatch(resolvedPlans, targetGroup, {
                    config: this.deps.config,
                    getPhysicalState,
                    allowEffectRestart: request.restart === true,
                }),
            ];
        } else {
            const randomFn = options.randomFn ?? Math.random;
            const batchSyncColors = new Map<string, NormalizedColor>();
            const syncedPlans: ResolvedEffectPlan[] = [];
            const nonSyncedPlans: ResolvedEffectPlan[] = [];
            const preservedDeviceIds = new Set<string>();
            let accentCandidateIndex = 0;
            let pureFromAccentIndex = 0;

            for (const device of availableDevices) {
                const capabilities = this.getCapabilities(device, availableGroups, now);
                const deviceSyncId = deviceSyncIds.get(device.ieeeAddr);
                let preselectedColor = groupPalette.color;

                if (deviceSyncId !== undefined) {
                    const existingSyncColor =
                        batchSyncColors.get(deviceSyncId) ?? this.resolveSyncPreselectedColor(deviceSyncId, request);
                    const matchedExisting =
                        existingSyncColor === undefined
                            ? this.matchExistingPaletteColor(device.ieeeAddr, request, getPhysicalState, priorCycleColors)
                            : undefined;
                    if (existingSyncColor !== undefined) {
                        preselectedColor = existingSyncColor;
                    } else if (request.effectPaletteMode === "accent" && this.isMainBulb(device)) {
                        preselectedColor =
                            this.selectAccentPaletteColor(request, randomFn) ??
                            matchedExisting ??
                            this.selectAreaAwareSingleColor(
                                device,
                                capabilities,
                                request,
                                availableGroups,
                                groupPalette.strategy,
                                randomFn,
                            );
                    } else if (
                        matchedExisting !== undefined &&
                        (request.effectPaletteMode ?? "pure") === "pure" &&
                        priorPaletteModes.get(device.ieeeAddr) === "accent" &&
                        isNormalizedAccentColor(matchedExisting)
                    ) {
                        const areaColors = [...syncedPlans, ...nonSyncedPlans]
                            .map((plan) => plan.selectedColor)
                            .filter((color): color is NormalizedColor => color !== undefined);
                        const globalColors = [...this.cycleColors.values(), ...areaColors];
                        preselectedColor =
                            this.selectNonAccentPaletteColor(request, areaColors, globalColors, randomFn) ??
                            matchedExisting;
                    } else {
                        preselectedColor =
                            matchedExisting ??
                            this.selectAreaAwareSingleColor(
                                device,
                                capabilities,
                                request,
                                availableGroups,
                                groupPalette.strategy,
                                randomFn,
                            );
                    }
                } else if (preselectedColor === undefined) {
                    const mainBulbAccentColor =
                        request.effectPaletteMode === "accent" && this.isMainBulb(device)
                            ? this.selectAccentPaletteColor(request, randomFn)
                            : undefined;
                    if (mainBulbAccentColor !== undefined) {
                        preselectedColor = mainBulbAccentColor;
                        preservedDeviceIds.add(device.ieeeAddr);
                    } else {
                        const matchedExisting = this.matchExistingPaletteColor(
                            device.ieeeAddr,
                            request,
                            getPhysicalState,
                            priorCycleColors,
                        );
                        if (matchedExisting !== undefined) {
                            const enteringAccent =
                                request.effectPaletteMode === "accent" &&
                                priorPaletteModes.get(device.ieeeAddr) !== "accent";
                            const leavingAccent =
                                (request.effectPaletteMode ?? "pure") === "pure" &&
                                priorPaletteModes.get(device.ieeeAddr) === "accent" &&
                                isNormalizedAccentColor(matchedExisting);
                            if (enteringAccent) {
                                const preserveChance =
                                    PALETTE_ACCENT_PRESERVE_CHANCES[
                                        accentCandidateIndex % PALETTE_ACCENT_PRESERVE_CHANCES.length
                                    ]!;
                                accentCandidateIndex += 1;
                                if (randomFn() < preserveChance) {
                                    preselectedColor = matchedExisting;
                                    preservedDeviceIds.add(device.ieeeAddr);
                                } else {
                                    const accentColor = this.selectAccentPaletteColor(request, randomFn);
                                    if (accentColor !== undefined) {
                                        preselectedColor = accentColor;
                                        preservedDeviceIds.add(device.ieeeAddr);
                                    }
                                }
                            } else if (leavingAccent) {
                                let shouldPreserve = false;
                                if (!this.isMainBulb(device)) {
                                    const preserveChance =
                                        PALETTE_PURE_FROM_ACCENT_PRESERVE_CHANCES[
                                            Math.min(
                                                pureFromAccentIndex,
                                                PALETTE_PURE_FROM_ACCENT_PRESERVE_CHANCES.length - 1,
                                            )
                                        ]!;
                                    pureFromAccentIndex += 1;
                                    shouldPreserve = randomFn() < preserveChance;
                                }
                                if (shouldPreserve) {
                                    preselectedColor = matchedExisting;
                                    preservedDeviceIds.add(device.ieeeAddr);
                                } else {
                                    const areaColors = [...syncedPlans, ...nonSyncedPlans]
                                        .map((plan) => plan.selectedColor)
                                        .filter((color): color is NormalizedColor => color !== undefined);
                                    const globalColors = [...this.cycleColors.values(), ...areaColors];
                                    const nonAccentColor = this.selectNonAccentPaletteColor(
                                        request,
                                        areaColors,
                                        globalColors,
                                        randomFn,
                                    );
                                    if (nonAccentColor !== undefined) {
                                        preselectedColor = nonAccentColor;
                                        preservedDeviceIds.add(device.ieeeAddr);
                                    }
                                }
                            } else {
                                preselectedColor = matchedExisting;
                                preservedDeviceIds.add(device.ieeeAddr);
                            }
                        } else if (!targetGroup) {
                            preselectedColor = this.selectAreaAwareSingleColor(
                                device,
                                capabilities,
                                request,
                                availableGroups,
                                groupPalette.strategy,
                                randomFn,
                            );
                        }
                    }
                }

                const outcome = resolveEffectForDevice(request, capabilities, {
                    config: this.deps.config,
                    effectDefinitions: this.deps.effectDefinitions,
                    preselectedPaletteColor: preselectedColor,
                    paletteStrategyOverride: groupPalette.strategy,
                    endpointName: options.endpointName,
                    randomFn: options.randomFn,
                });

                if (outcome.ok) {
                    if (deviceSyncId !== undefined) {
                        if (outcome.plan.selectedColor !== undefined && !batchSyncColors.has(deviceSyncId)) {
                            batchSyncColors.set(deviceSyncId, outcome.plan.selectedColor);
                        }
                        syncedPlans.push(outcome.plan);
                    } else {
                        nonSyncedPlans.push(outcome.plan);
                    }
                    resolvedPlans.push(outcome.plan);
                } else {
                    this.deps.diagnostics.warn(outcome.reason);
                }
            }

            if (
                groupMode === "individual_distinct" &&
                (nonSyncedPlans.length > 1 || (nonSyncedPlans.length > 0 && syncedPlans.length > 0))
            ) {
                const syncedColors = syncedPlans
                    .map((plan) => plan.selectedColor)
                    .filter((color): color is NormalizedColor => color !== undefined);
                // Keep preserved and accent-shifted bulbs locked to their chosen colours; only
                // deduplicate newly joining / unpreserved bulbs against them.
                const lockedPlans = nonSyncedPlans.filter((plan) => preservedDeviceIds.has(plan.deviceId));
                const unlockedPlans = nonSyncedPlans.filter((plan) => !preservedDeviceIds.has(plan.deviceId));
                const lockedColors = lockedPlans
                    .map((plan) => plan.selectedColor)
                    .filter((color): color is NormalizedColor => color !== undefined);
                const adjustedUnlocked = this.buildDistinctStartColors(
                    unlockedPlans,
                    request,
                    randomFn,
                    [...this.cycleColors.values(), ...syncedColors, ...lockedColors],
                    [...syncedColors, ...lockedColors],
                );
                const adjustedById = new Map(adjustedUnlocked.map((plan) => [plan.deviceId, plan]));
                for (let index = 0; index < resolvedPlans.length; index += 1) {
                    const updated = adjustedById.get(resolvedPlans[index]!.deviceId);
                    if (updated) {
                        resolvedPlans[index] = updated;
                    }
                }
            }

            batches = planExecutionBatches(resolvedPlans, {
                config: this.deps.config,
                targetGroup,
                availableGroups,
                getPhysicalState,
                unavailableDeviceIds: new Set(unavailableDeviceIds),
                allowEffectRestart: request.restart === true,
                forceIndividual:
                    groupMode === "individual_distinct" && resolvedPlans.some((plan) => plan.usesPaletteCycle),
            });
        }

        // Record chosen colours and any newly created sync colours synchronously before awaiting
        // transport so concurrent requests for the same room or sync group see them right away.
        const previousCycleColors = new Map<string, NormalizedColor | undefined>();
        const optimisticAnimatedPlans: ResolvedEffectPlan[] = [];
        for (const plan of resolvedPlans) {
            if (plan.usesPaletteCycle && plan.selectedColor !== undefined) {
                previousCycleColors.set(plan.deviceId, this.cycleColors.get(plan.deviceId));
                this.rememberCycleColor(plan.deviceId, plan.selectedColor);
                optimisticAnimatedPlans.push(plan);
            }
        }

        const acquiredSyncEntries: Array<{readonly key: string; readonly entry: PendingSyncColor}> = [];
        const seenSyncKeys = new Set<string>();
        if (request.color === undefined && hasPaletteCycle(request.effect, this.deps.effectDefinitions)) {
            for (const plan of resolvedPlans) {
                const syncId = deviceSyncIds.get(plan.deviceId);
                if (
                    syncId === undefined ||
                    !plan.usesPaletteCycle ||
                    plan.selectedColor === undefined ||
                    seenSyncKeys.has(syncId)
                ) {
                    continue;
                }
                const effectDef = getEffectDefinition(request.effect, this.deps.effectDefinitions);
                if (!effectDef) {
                    continue;
                }
                const palette = resolveEffectCyclePalette(effectDef, request);
                seenSyncKeys.add(syncId);
                const existingPending = this.pendingSyncColors.get(syncId);
                if (
                    existingPending &&
                    existingPending.effectName === plan.requestedEffect &&
                    cyclePalettesMatch(existingPending.palette, palette)
                ) {
                    existingPending.refs += 1;
                    acquiredSyncEntries.push({key: syncId, entry: existingPending});
                } else {
                    const entry: PendingSyncColor = {
                        effectName: plan.requestedEffect,
                        palette,
                        color: plan.selectedColor,
                        refs: 1,
                    };
                    this.pendingSyncColors.set(syncId, entry);
                    acquiredSyncEntries.push({key: syncId, entry});
                }
            }
        }

        const results: ExecutionCommandResult[] = [];
        try {
            for (const batch of batches) {
                results.push(await this.dispatchBatch(batch, now));
            }

            const succeededDeviceIds = new Set<string>();
            for (const result of results) {
                if (!result.success) {
                    continue;
                }
                for (const plan of result.batch.memberPlans) {
                    succeededDeviceIds.add(plan.deviceId);
                }
            }
            for (const plan of optimisticAnimatedPlans) {
                if (succeededDeviceIds.has(plan.deviceId)) {
                    continue;
                }
                const current = this.cycleColors.get(plan.deviceId);
                if (current !== undefined && colorsApproximatelyMatch(current, plan.selectedColor!)) {
                    const previous = previousCycleColors.get(plan.deviceId);
                    if (previous === undefined) {
                        this.cycleColors.delete(plan.deviceId);
                    } else {
                        this.rememberCycleColor(plan.deviceId, previous);
                    }
                }
            }

            this.startEffectCycles(resolvedPlans, results, request, options.randomFn ?? Math.random, {
                groupMode,
                targetGroup,
                deviceSyncIds,
                paletteModeSwapDeviceIds,
            });
        } finally {
            for (const {key, entry} of acquiredSyncEntries) {
                if (this.pendingSyncColors.get(key) !== entry) {
                    continue;
                }
                entry.refs -= 1;
                if (entry.refs <= 0) {
                    this.pendingSyncColors.delete(key);
                }
            }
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
            groupMode,
        };

        this.deps.diagnostics.logExecutionReport(report);
        return report;
    }
}
