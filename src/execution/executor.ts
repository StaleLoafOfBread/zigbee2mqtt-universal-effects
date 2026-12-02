import {randomUUID} from "node:crypto";
import {discoverDeviceCapabilities} from "../core/capabilities/discovery.js";
import {intersectCapabilities} from "../core/capabilities/group-common.js";
import {
    ANIMATED_EFFECT_NAMES,
    CAPABILITY_CACHE_TTL_MS,
    GROUP_CYCLE_KEY_PREFIX,
    LIGHT_PROPERTY,
    LIGHT_STATES,
    STATE_TOLERANCES,
} from "../constants/index.js";
import type {DiagnosticLogger} from "../diagnostics/logger.js";
import {getEffectDefinition, isAnimatedEffect} from "../core/effects/definitions.js";
import {toStandardSetTopic} from "../extension/topic.js";
import {colorToPayloadValue, colorsApproximatelyMatch, selectPaletteColor} from "../core/resolution/color.js";
import {resolveEffectForDevice} from "../core/resolution/resolver.js";
import type {LogicalStateStore} from "../state/logical-state.js";
import type {CompatibilityOverrideRule, DeviceCapabilities} from "../types/capabilities.js";
import type {UniversalEffectsConfig} from "../types/config.js";
import type {
    EffectRequestParameters,
    GroupEffectMode,
    NormalizedColor,
    PaletteSelectionStrategy,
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
import {createDistinctCycleIndexPicker, ensureDistinctStartColors} from "./distinct-colors.js";
import {planExecutionBatches, planGroupBatch} from "../core/planning/grouping.js";
import {normalizeCyclePalette, PaletteCycleScheduler} from "./palette-cycle.js";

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
    private readonly overriddenNativeEffectsReported = new Set<string>();
    private readonly paletteCycles: PaletteCycleScheduler;
    /** What each device, and each group-wide schedule, is currently showing. */
    private readonly cycleColors = new Map<string, NormalizedColor>();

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
        return configured === "individual_distinct" && !isAnimatedEffect(request.effect)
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

        const commonCapabilities = intersectCapabilities(
            devices.map((device) => this.getCapabilities(device, availableGroups, now)),
            {groupId: group.ID, groupName: group.name},
        );
        const outcome = resolveEffectForDevice(request, commonCapabilities, {
            config: this.deps.config,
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
        // One group command carries one colour, so a `group_common` request shares its palette
        // choice with the whole group. Every other mode keeps an animated palette's per-bulb start
        // colours: a shared one would flatten the effect into a single uniform colour.
        const mustShareColor = groupMode === "group_common";
        if (
            !targetGroup ||
            request.color !== undefined ||
            (!mustShareColor && isAnimatedEffect(request.effect))
        ) {
            return {};
        }

        const effectDef = getEffectDefinition(request.effect);
        if (!effectDef) {
            return {};
        }

        const {strategy, groupConsistent} = this.resolveGroupPaletteSettings(targetGroup);
        // A palette supplied with the request replaces the effect's own, so the shared colour has to
        // come from that one, exactly like a per-device resolution would choose it.
        const palette = request.effectColor ?? effectDef.palette;
        return {
            strategy,
            color: mustShareColor || groupConsistent ? selectPaletteColor(palette, strategy, randomFn) : undefined,
        };
    }

    /**
     * Registers a palette cycle for every animated plan that carries a colour and whose command
     * succeeded. Bulbs that fell back to tunable white, brightness, or on/off keep their static
     * result: there is no colour to cycle through. The request's `effect_color`, `effect_speed`, and
     * `effect_mode` settings apply to every animated effect.
     *
     * A `group_common` request registers ONE schedule for the whole group, so its steps stay a
     * single group command. Every other mode keeps one schedule per bulb.
     */
    private startEffectCycles(
        plans: readonly ResolvedEffectPlan[],
        results: readonly ExecutionCommandResult[],
        request: EffectRequestParameters,
        randomFn: () => number,
        options: {readonly groupMode?: GroupEffectMode; readonly targetGroup?: Z2MGroup} = {},
    ): void {
        const succeeded = results.some((result) => result.success);

        if (options.groupMode === "group_common" && options.targetGroup !== undefined) {
            const first = plans[0];
            const firstDef = first ? getEffectDefinition(first.requestedEffect) : undefined;
            if (
                succeeded &&
                first !== undefined &&
                firstDef !== undefined &&
                first.selectedColor !== undefined &&
                isAnimatedEffect(first.requestedEffect)
            ) {
                const cycleKey = `${GROUP_CYCLE_KEY_PREFIX}${options.targetGroup.ID}`;
                const members = [...plans];
                this.rememberCycleColor(cycleKey, first.selectedColor);
                for (const member of members) {
                    this.rememberCycleColor(member.deviceId, first.selectedColor);
                }
                this.paletteCycles.start({
                    deviceId: cycleKey,
                    effectName: first.requestedEffect,
                    palette: request.effectColor ?? firstDef.palette,
                    initialColor: first.selectedColor,
                    mode: request.effectMode,
                    speed: request.effectSpeed,
                    onTick: (color, transitionSeconds) =>
                        this.applyGroupCycleColor(options.targetGroup!, members, color, transitionSeconds),
                    randomFn,
                });
            }
            return;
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

        const memberIds = plans.map((plan) => plan.deviceId);
        // Read the room's live colours on every step: `random` picks the colour the fewest members
        // are showing, so a member's step has to see what the others have moved to before it.
        const colorsInUse = (): readonly NormalizedColor[] =>
            memberIds
                .map((memberId) => this.cycleColors.get(memberId))
                .filter((color): color is NormalizedColor => color !== undefined);

        for (const plan of plans) {
            // Only a plan with a colour has something to fade between; animated effects never
            // resolve to a native effect, and a non-colour tier has no palette to continue.
            if (!isAnimatedEffect(plan.requestedEffect) || plan.selectedColor === undefined) {
                continue;
            }
            if (!succeededDeviceIds.has(plan.deviceId)) {
                continue;
            }

            const effectDef = getEffectDefinition(plan.requestedEffect);
            if (!effectDef) {
                continue;
            }

            this.rememberCycleColor(plan.deviceId, plan.selectedColor);
            this.paletteCycles.start({
                deviceId: plan.deviceId,
                effectName: plan.requestedEffect,
                palette: request.effectColor ?? effectDef.palette,
                initialColor: plan.selectedColor,
                mode: request.effectMode,
                speed: request.effectSpeed,
                colorsInUse,
                onTick: (color, transitionSeconds) => this.applyCycleColor(plan, color, transitionSeconds),
                randomFn,
                ...(options.groupMode === "individual_distinct"
                    ? {
                          nextIndexPicker: createDistinctCycleIndexPicker(
                              plan.deviceId,
                              memberIds,
                              this.cycleColors,
                          ),
                      }
                    : {}),
            });
        }
    }

    /**
     * `individual_distinct` keeps the FIRST colour of an animated palette apart too, so a group
     * whose members would all start on the same colour (a shared `first` strategy, for instance)
     * still opens on different ones. A colour supplied with the request is left alone.
     */
    private applyDistinctStartColors(
        plans: ResolvedEffectPlan[],
        request: EffectRequestParameters,
        randomFn: () => number,
    ): void {
        const effectDef = getEffectDefinition(request.effect);
        if (!effectDef || request.color !== undefined || plans.length < 2) {
            return;
        }

        const adjusted = ensureDistinctStartColors(
            plans,
            normalizeCyclePalette(request.effectColor ?? effectDef.palette),
            randomFn,
        );
        plans.splice(0, plans.length, ...adjusted);
    }

    private rememberCycleColor(key: string, color: NormalizedColor): void {
        this.cycleColors.set(key, color);
    }

    /** Sends one palette-cycle colour step for a single bulb and reports a failed step. */
    private async applyCycleColor(
        plan: ResolvedEffectPlan,
        color: NormalizedColor,
        transitionSeconds: number,
    ): Promise<void> {
        const payload = buildCycleTickPayload(plan, color, transitionSeconds);
        // The step replaces the colour model, so a colour temperature from the original request
        // must not stay behind as an expectation the bulb can now contradict.
        const tickPlan: ResolvedEffectPlan = {
            ...plan,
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

        const payload = buildCycleTickPayload(first, color, transitionSeconds);
        const tickPlans: ResolvedEffectPlan[] = members.map((member) => ({
            ...member,
            payload,
            selectedColor: color,
            selectedColorTemperatureMireds: undefined,
        }));

        // Record every member optimistically so a sibling cycle starting in the same tick sees the
        // room as it will be, then put the old colours back if the group command fails.
        const cycleKey = `${GROUP_CYCLE_KEY_PREFIX}${group.ID}`;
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

    /**
     * Stops the palette cycle for one device, or for every device when no id is given. Called when
     * the owning entity gets another request, is manually controlled, turns off, is reported
     * offline, is removed, or when the extension stops.
     */
    public cancelEffectCycle(deviceId?: string): void {
        if (deviceId === undefined) {
            this.paletteCycles.cancelAll();
            this.cycleColors.clear();
            return;
        }

        this.paletteCycles.cancel(deviceId);
        this.cycleColors.delete(deviceId);

        // A group-wide schedule commands every member at once, so one member leaving the effect
        // stops it for the whole group instead of fighting the bulb that changed.
        for (const group of this.deps.zigbee.groupsIterator()) {
            if (![...group.membersDevices()].some((device) => device.ieeeAddr === deviceId)) {
                continue;
            }
            const cycleKey = `${GROUP_CYCLE_KEY_PREFIX}${group.ID}`;
            this.paletteCycles.cancel(cycleKey);
            this.cycleColors.delete(cycleKey);
        }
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

        // Any new request replaces what these entities were running, including a fresh animated
        // request, whose cycle is registered again once its commands have been dispatched.
        for (const device of targetDevices) {
            this.cancelEffectCycle(device.ieeeAddr);
            this.deps.stateStore.clearDeferredBrightnessRestore(device.ieeeAddr);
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
            groupMode === "group_common" && targetGroup !== undefined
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

            if (groupMode === "individual_distinct") {
                this.applyDistinctStartColors(resolvedPlans, request, options.randomFn ?? Math.random);
            }

            batches = planExecutionBatches(resolvedPlans, {
                config: this.deps.config,
                targetGroup,
                availableGroups,
                getPhysicalState,
                unavailableDeviceIds: new Set(unavailableDeviceIds),
                allowEffectRestart: request.restart === true,
                forceIndividual: groupMode === "individual_distinct",
            });
        }

        const results: ExecutionCommandResult[] = [];
        for (const batch of batches) {
            results.push(await this.dispatchBatch(batch, now));
        }

        this.startEffectCycles(resolvedPlans, results, request, options.randomFn ?? Math.random, {
            groupMode,
            targetGroup,
        });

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
