import {loadConfig} from "../config/validation.js";
import {
    AVAILABILITY_STATES,
    DIAGNOSTICS_REQUEST_KEY,
    EFFECT_CYCLE_ATTRIBUTES,
    HA_DISCOVERY_QOS,
    LIGHT_PROPERTY,
    LIGHT_STATES,
    STATE_CHANGE_REASON_UNIVERSAL_EFFECT,
    STOP_EFFECT_VALUE_SET,
    TOPIC_CONSTANTS,
} from "../constants/index.js";
import {DiagnosticLogger} from "../diagnostics/logger.js";
import {extractUserBrightness, resolveStopEffectCommand} from "../core/index.js";
import {isUniversalEffect} from "../core/effects/definitions.js";
import {EffectExecutor, Z2MCommandTransport} from "../execution/executor.js";
import {parseEffectRequest} from "../core/resolution/color.js";
import {LogicalStateStore} from "../state/logical-state.js";
import {
    normalizeMessageBeforePublish,
    reconcileManualCommand,
    reconcileStateReport,
} from "../state/normalization.js";
import type {UniversalEffectsConfig} from "../types/config.js";
import type {CommandTransport, DiscoveryExplanation, ExecutionReport} from "../types/execution.js";
import type {
    KeyValue,
    Z2MDevice,
    Z2MEntity,
    Z2MEventBus,
    Z2MLogger,
    Z2MMqtt,
    Z2MMqttMessageEvent,
    Z2MMqttMessagePublishedEvent,
    Z2MPublishEntityState,
    Z2MSettings,
    Z2MState,
    Z2MStateChangeEvent,
    Z2MZigbee,
} from "../types/z2m.js";
import {isRecord} from "../utils/guards.js";
import {extractLightDiscoveryRelativeTopic, patchLightDiscoveryMessage} from "./discovery.js";
import {parseAvailabilityTopic, parseCommandTopic, toStandardSetTopic} from "./topic.js";

function parseJsonObject(raw: string): KeyValue | undefined {
    try {
        const parsed: unknown = JSON.parse(raw);
        return isRecord(parsed) ? parsed : undefined;
    } catch {
        return undefined;
    }
}

function parseAvailabilityPayload(raw: string): boolean | undefined {
    const trimmed = raw.trim().toLowerCase();
    if (trimmed === AVAILABILITY_STATES.ONLINE) {
        return true;
    }
    if (trimmed === AVAILABILITY_STATES.OFFLINE) {
        return false;
    }

    const parsed = parseJsonObject(raw);
    const stateValue = parsed?.[LIGHT_PROPERTY.STATE];
    if (typeof stateValue === "string") {
        const normalized = stateValue.trim().toLowerCase();
        if (normalized === AVAILABILITY_STATES.ONLINE) {
            return true;
        }
        if (normalized === AVAILABILITY_STATES.OFFLINE) {
            return false;
        }
    }

    return undefined;
}

function buildStopEffectPayload(payload: KeyValue, stopEffect: string | undefined): KeyValue {
    const nextPayload: KeyValue = {...payload};
    if (stopEffect !== undefined) {
        nextPayload[LIGHT_PROPERTY.EFFECT] = stopEffect;
    } else {
        delete nextPayload[LIGHT_PROPERTY.EFFECT];
    }
    return nextPayload;
}

function isPureStopEffectPayload(payload: KeyValue): boolean {
    const keys = Object.keys(payload);
    return keys.length === 1 && keys[0] === LIGHT_PROPERTY.EFFECT;
}

function findMajorityGroupStopEffect(entries: readonly {readonly stopEffect: string | undefined}[]): string | undefined {
    const counts = new Map<string, number>();
    for (const entry of entries) {
        if (entry.stopEffect === undefined) {
            continue;
        }
        counts.set(entry.stopEffect, (counts.get(entry.stopEffect) ?? 0) + 1);
    }

    let bestEffect: string | undefined;
    let bestCount = 0;
    for (const [effect, count] of counts) {
        if (count > bestCount) {
            bestEffect = effect;
            bestCount = count;
        }
    }

    return bestCount >= 2 ? bestEffect : undefined;
}

/**
 * Zigbee2MQTT external extension providing a universal lighting effects interface
 * with dynamic capability discovery, firmware compatibility overrides, group-optimized
 * Zigbee command delivery, and logical effect state normalization.
 */
export class UniversalLightEffectsExtension {
    private readonly zigbee: Z2MZigbee;
    private readonly mqtt: Z2MMqtt;
    private readonly state: Z2MState;
    private readonly publishEntityState: Z2MPublishEntityState;
    private readonly eventBus: Z2MEventBus;
    private readonly settings?: Z2MSettings;
    private readonly rawLogger?: Z2MLogger;

    private readonly config: UniversalEffectsConfig;
    private readonly diagnostics: DiagnosticLogger;
    private readonly stateStore: LogicalStateStore;
    private readonly executor: EffectExecutor;
    private readonly baseTopic: string;
    private readonly discoveryTopic: string;

    constructor(
        zigbee: Z2MZigbee,
        mqtt: Z2MMqtt,
        state: Z2MState,
        publishEntityState: Z2MPublishEntityState,
        eventBus: Z2MEventBus,
        _enableDisableExtension?: (enable: boolean, name: string) => Promise<void>,
        _restartCallback?: () => Promise<void>,
        _addExtension?: (extension: unknown) => Promise<void>,
        settings?: Z2MSettings,
        logger?: Z2MLogger,
        customTransport?: CommandTransport,
    ) {
        this.zigbee = zigbee;
        this.mqtt = mqtt;
        this.state = state;
        this.publishEntityState = publishEntityState;
        this.eventBus = eventBus;
        this.settings = settings;
        this.rawLogger = logger;

        this.config = loadConfig(this.settings);
        this.diagnostics = new DiagnosticLogger(this.rawLogger, this.config.logging.level);
        this.stateStore = new LogicalStateStore();

        const z2mSettings = this.settings?.get();
        this.baseTopic = z2mSettings?.mqtt?.base_topic ?? TOPIC_CONSTANTS.DEFAULT_BASE_TOPIC;
        this.discoveryTopic =
            typeof z2mSettings?.homeassistant === "object" && z2mSettings.homeassistant?.discovery_topic
                ? z2mSettings.homeassistant.discovery_topic
                : TOPIC_CONSTANTS.DEFAULT_HA_DISCOVERY_TOPIC;

        const transport =
            customTransport ?? new Z2MCommandTransport(this.eventBus, this.stateStore, this.baseTopic);

        this.executor = new EffectExecutor({
            zigbee: this.zigbee,
            state: this.state,
            config: this.config,
            stateStore: this.stateStore,
            transport,
            diagnostics: this.diagnostics,
        });
    }

    public getConfig(): UniversalEffectsConfig {
        return this.config;
    }

    public getLogicalStateStore(): LogicalStateStore {
        return this.stateStore;
    }

    public async start(): Promise<void> {
        // Start with clean logical state; never falsely restore unconfirmed effects after restart.
        this.stateStore.reset();
        this.executor.invalidateCapabilityCache();

        if (!this.config.enabled) {
            this.diagnostics.info("Extension is disabled via configuration.");
            return;
        }

        // Zigbee2MQTT's EventBus ignores the promise a listener returns and lets a synchronous
        // throw escape, so every hook is registered through runEventHandler.
        this.eventBus.onMQTTMessage(this, (data) =>
            this.runEventHandler("MQTT message", data.topic, () => this.handleMQTTMessage(data)),
        );
        this.eventBus.onStateChange(this, (data) =>
            this.runEventHandler("state change", data.entity.name, () => this.handleStateChange(data)),
        );
        this.eventBus.onMQTTMessagePublished?.(this, (data) =>
            this.runEventHandler("published message", data.topic, () => this.handleMQTTMessagePublished(data)),
        );
        this.eventBus.onDeviceLeave?.(this, (data) =>
            this.runEventHandler("device leave", data.ieeeAddr, () => this.forgetDevice(data.ieeeAddr)),
        );
        this.eventBus.onEntityRemoved?.(this, (data) =>
            this.runEventHandler("entity removal", data.entity.name, () => this.forgetEntity(data.entity)),
        );
        this.eventBus.onEntityRenamed?.(this, (data) =>
            this.runEventHandler("entity rename", data.entity.name, () => {
                if (data.entity.isDevice()) {
                    // Override lookup keys on friendly name, so cached capabilities must be rebuilt.
                    this.executor.invalidateCapabilityCache(data.entity.ieeeAddr);
                }
            }),
        );
        this.eventBus.onExposesChanged?.(this, (data) =>
            this.runEventHandler("exposes change", data.device.name, () =>
                this.executor.invalidateCapabilityCache(data.device.ieeeAddr),
            ),
        );
        this.eventBus.onGroupMembersChanged?.(this, () =>
            // Capabilities embed group membership; drop them all so the next request rediscovers.
            this.runEventHandler("group membership change", "all groups", () =>
                this.executor.invalidateCapabilityCache(),
            ),
        );

        // A single wildcard subscription already covers every entity and universal effect topic.
        await this.mqtt.subscribe?.(`${this.baseTopic}/#`);

        // Zigbee2MQTT skips retained discovery configs whose payload has not changed, so an
        // install that predates this extension would never receive an outgoing publish to patch.
        // Subscribe to the retained configs directly and republish each one patched.
        await this.mqtt.subscribe?.(
            `${this.discoveryTopic}/${TOPIC_CONSTANTS.HA_LIGHT_COMPONENT}/+/+/${TOPIC_CONSTANTS.HA_CONFIG_SEGMENT}`,
        );

        this.diagnostics.info("Universal Light Effects extension started.");
    }

    public async stop(): Promise<void> {
        this.eventBus.removeListeners(this);
        this.executor.cancelEffectCycle();
        this.stateStore.reset();
        this.diagnostics.info("Universal Light Effects extension stopped.");
    }

    /**
     * Zigbee2MQTT lifecycle hook invoked by Controller.publishEntityState right before MQTT publication.
     * Normalizes Home Assistant-facing `effect` to the logical requested effect without overwriting
     * Zigbee2MQTT's cached physical state or creating MQTT feedback loops.
     */
    public adjustMessageBeforePublish(entity: Z2MEntity, message: KeyValue): void {
        if (!this.config.enabled) {
            return;
        }
        try {
            normalizeMessageBeforePublish(entity, message, this.stateStore, this.config);
            const timing = this.executor.getCycleTiming(entity);
            message[EFFECT_CYCLE_ATTRIBUTES.DWELL_SECONDS] = timing?.dwellSeconds ?? null;
            message[EFFECT_CYCLE_ATTRIBUTES.TRANSITION_SECONDS] = timing?.transitionSeconds ?? null;
            message[EFFECT_CYCLE_ATTRIBUTES.NEXT_CHANGE] = timing?.nextChangeAt ?? null;
            message[EFFECT_CYCLE_ATTRIBUTES.PALETTE_MODE] = timing?.paletteMode ?? null;
        } catch (error) {
            // Zigbee2MQTT calls this inside its own publish path, so letting a throw escape would
            // abort the state publication; report it and let the unnormalized payload through.
            this.reportHandlerFailure("message normalization", entity.name, error);
        }
    }

    /**
     * Explains what capability discovery found for a device and, when an effect is named, which
     * rendering strategy it resolves to and why stronger strategies were rejected. Read-only: it
     * consults the same capability cache the executor uses and sends no commands.
     */
    public explainCapabilities(device: Z2MDevice, requestedEffect?: string): DiscoveryExplanation {
        const request = requestedEffect === undefined ? undefined : parseEffectRequest({effect: requestedEffect});
        return this.executor.explainDevice(device, request);
    }

    public async executeUniversalEffect(
        entity: Z2MEntity,
        payload: KeyValue,
        endpointName?: string,
    ): Promise<ExecutionReport | undefined> {
        const request = parseEffectRequest(payload);
        if (!request) {
            return undefined;
        }

        return this.executor.execute(entity, request, {endpointName});
    }

    private forgetEntity(entity: Z2MEntity): void {
        if (entity.isDevice()) {
            this.forgetDevice(entity.ieeeAddr);
            return;
        }

        // Device capabilities embed the groups each device belongs to, so a removed group
        // leaves every cached entry pointing at a group that no longer exists.
        this.executor.invalidateCapabilityCache();
    }

    private forgetDevice(deviceId: string): void {
        this.stateStore.removeDevice(deviceId);
        this.executor.cancelEffectCycle(deviceId);
        this.executor.invalidateCapabilityCache(deviceId);
    }

    private getTargetDevices(entity: Z2MEntity): readonly Z2MDevice[] {
        return entity.isGroup() ? [...entity.membersDevices()] : [entity];
    }

    private forwardToStandardSet(entity: Z2MEntity, rawMessage: string, endpointName?: string): void {
        const standardTopic = toStandardSetTopic(this.baseTopic, entity.name, endpointName);
        this.stateStore.markInternalCommandDispatched(standardTopic, rawMessage);
        this.eventBus.emitMQTTMessage({topic: standardTopic, message: rawMessage});
    }

    private answerDiagnostics(entity: Z2MEntity, query: unknown): void {
        const requestedEffect = typeof query === "string" && query.trim().length > 0 ? query.trim() : undefined;

        // A group resolves per member, so answer per member instead of pretending one answer covers it.
        const explanations = this.getTargetDevices(entity).map((device) =>
            this.explainCapabilities(device, requestedEffect),
        );
        const response = {
            entity: entity.name,
            ...(requestedEffect === undefined ? {} : {effect: requestedEffect}),
            explanations,
            ...(explanations.length === 0
                ? {reason: `Entity '${entity.name}' has no member devices to explain.`}
                : {}),
        };
        this.diagnostics.info(
            `Diagnostics requested for '${entity.name}' (${explanations.length} device(s)).`,
        );
        for (const explanation of explanations) {
            this.diagnostics.logDiscoveryExplanation(explanation);
        }

        // Best effort: the reply is what a user asked for, so a failed publish is logged, not thrown.
        this.runEventHandler("diagnostics reply", entity.name, () =>
            this.mqtt.publish(`${entity.name}/${TOPIC_CONSTANTS.DIAGNOSTICS_SEGMENT}`, JSON.stringify(response), {
                baseTopic: this.baseTopic,
            }),
        );
    }

    /**
     * Applies a Zigbee2MQTT availability message to the logical store.
     * Returns true when the topic was an availability topic for a known device.
     */
    private handleAvailabilityMessage(topic: string, payload: string): boolean {
        const availabilityEntity = parseAvailabilityTopic(topic, this.baseTopic, this.zigbee);
        if (!availabilityEntity?.isDevice()) {
            return false;
        }

        const isOnline = parseAvailabilityPayload(payload);
        if (isOnline !== undefined) {
            this.stateStore.setDeviceAvailability(availabilityEntity.ieeeAddr, isOnline);
            if (!isOnline) {
                // No point holding a schedule for a bulb Zigbee2MQTT cannot reach.
                this.executor.cancelEffectCycle(availabilityEntity.ieeeAddr);
            }
        }
        return true;
    }

    private reportHandlerFailure(description: string, context: string, error: unknown): void {
        const reason = error instanceof Error ? error.message : String(error);
        this.diagnostics.error(`Failed to handle ${description} for '${context}': ${reason}`);
    }

    /**
     * Runs an event handler so a thrown error or rejected promise can never escape. Zigbee2MQTT's
     * EventBus ignores the promise a listener returns, which would turn a failed publish into an
     * unhandled rejection instead of a diagnostic line naming what failed.
     */
    private async runEventHandler(
        description: string,
        context: string,
        run: () => void | Promise<void>,
    ): Promise<void> {
        try {
            await run();
        } catch (error) {
            this.reportHandlerFailure(description, context, error);
        }
    }

    private async handleMQTTMessage(data: Z2MMqttMessageEvent): Promise<void> {
        if (await this.handleRetainedDiscoveryMessage(data.topic, data.message)) {
            return;
        }

        if (this.handleAvailabilityMessage(data.topic, data.message)) {
            return;
        }

        const parsedTopic = parseCommandTopic(data.topic, this.baseTopic, this.zigbee);
        if (!parsedTopic) {
            return;
        }

        if (parsedTopic.kind === "set") {
            // Ignore /set dispatches originated by our own extension; reconcile external manual /set commands.
            if (this.stateStore.consumeInternalCommand(data.topic, data.message)) {
                return;
            }
            const payload = parseJsonObject(data.message);
            if (!payload) {
                return;
            }
            // A universal effect that reaches the standard command topic (Home Assistant still holding
            // an unpatched discovery config, or a direct MQTT publish) is translated here. Forwarding it
            // would only reach the converter's own effect values, so a bulb without that effect silently
            // ignores the request and merely turns on.
            if (this.isUniversalEffectCommand(payload)) {
                await this.dispatchUniversalEffect(parsedTopic.entity, payload, parsedTopic.endpointName);
                return;
            }
            for (const device of this.getTargetDevices(parsedTopic.entity)) {
                this.reconcileManualDeviceCommand(device.ieeeAddr, payload);
            }
            return;
        }

        // Handle commands arriving on `<base_topic>/<entity>[/<endpoint>]/universal_effect`.
        const payload = parseJsonObject(data.message);
        if (!payload) {
            this.forwardToStandardSet(parsedTopic.entity, data.message, parsedTopic.endpointName);
            return;
        }

        const diagnosticQuery = payload[DIAGNOSTICS_REQUEST_KEY];
        if (diagnosticQuery !== undefined) {
            // Answer on `<base_topic>/<entity>/diagnostics` instead of controlling the light.
            this.answerDiagnostics(parsedTopic.entity, diagnosticQuery);
            return;
        }

        if (!this.isUniversalEffectCommand(payload)) {
            // Preserve all normal Zigbee2MQTT light commands (on/off, brightness, RGB/XY/HS, CT, transition, etc.).
            for (const device of this.getTargetDevices(parsedTopic.entity)) {
                this.reconcileManualDeviceCommand(device.ieeeAddr, payload);
            }
            if (this.isStopEffectCommand(payload)) {
                await this.forwardStopEffectCommand(parsedTopic.entity, payload, parsedTopic.endpointName);
                return;
            }
            this.forwardToStandardSet(parsedTopic.entity, data.message, parsedTopic.endpointName);
            return;
        }

        await this.dispatchUniversalEffect(parsedTopic.entity, payload, parsedTopic.endpointName);
    }

    private reconcileManualDeviceCommand(deviceId: string, payload: KeyValue): void {
        const result = reconcileManualCommand(deviceId, payload, this.stateStore);
        if (result.action === "cleared" || result.action === "updated") {
            this.executor.cancelEffectCycle(deviceId);
            this.stateStore.clearDeferredBrightnessRestore(deviceId);
            return;
        }

        const manualBrightness = extractUserBrightness(payload);
        if (manualBrightness !== undefined) {
            this.stateStore.clearDeferredBrightnessRestore(deviceId);
            this.executor.updateEffectCycleBrightness(deviceId, manualBrightness);
        }
    }

    private isUniversalEffectCommand(payload: KeyValue): boolean {
        const rawEffect = payload[LIGHT_PROPERTY.EFFECT];
        return typeof rawEffect === "string" && isUniversalEffect(rawEffect.trim());
    }

    private isStopEffectCommand(payload: KeyValue): boolean {
        const rawEffect = payload[LIGHT_PROPERTY.EFFECT];
        return typeof rawEffect === "string" && STOP_EFFECT_VALUE_SET.has(rawEffect.trim().toLowerCase());
    }

    private async forwardStopEffectCommand(
        entity: Z2MEntity,
        payload: KeyValue,
        endpointName?: string,
    ): Promise<void> {
        const requestedEffect = String(payload[LIGHT_PROPERTY.EFFECT]).trim();

        if (entity.isDevice()) {
            const stopEffect = resolveStopEffectCommand(
                this.explainCapabilities(entity).capabilities.advertisedEffects,
                requestedEffect,
            );
            const nextPayload = buildStopEffectPayload(payload, stopEffect);
            await this.forwardTranslatedOrPublishState(entity, nextPayload, endpointName);
            return;
        }

        const pureStop = isPureStopEffectPayload(payload);
        // Pure stop commands only need to reach available (and, when stopping without turning on,
        // currently-on) members so an offline or off nightlight cannot force a 20+ device unicast
        // fan-out across a whole-home group.
        const activeDevices = this.getTargetDevices(entity).filter((device) => {
            if (!this.stateStore.isDeviceAvailable(device.ieeeAddr)) {
                return false;
            }
            if (pureStop && this.state.exists(device) && this.state.get(device)?.[LIGHT_PROPERTY.STATE] === LIGHT_STATES.OFF) {
                return false;
            }
            return true;
        });

        if (activeDevices.length === 0) {
            if (this.state.exists(entity)) {
                await this.publishEntityState(entity, this.state.get(entity), STATE_CHANGE_REASON_UNIVERSAL_EFFECT);
            }
            return;
        }

        const activeResolved = activeDevices.map((device) => ({
            device,
            stopEffect: resolveStopEffectCommand(
                this.explainCapabilities(device).capabilities.advertisedEffects,
                requestedEffect,
            ),
        }));

        const uniqueStopEffects = new Set(activeResolved.map((entry) => entry.stopEffect));
        if (uniqueStopEffects.size <= 1) {
            const nextPayload = buildStopEffectPayload(payload, activeResolved[0]?.stopEffect);
            await this.forwardTranslatedOrPublishState(entity, nextPayload, endpointName);
            return;
        }

        if (pureStop) {
            const groupStopEffect = findMajorityGroupStopEffect(activeResolved);
            if (groupStopEffect !== undefined) {
                await this.forwardTranslatedOrPublishState(
                    entity,
                    buildStopEffectPayload(payload, groupStopEffect),
                    endpointName,
                );
                for (const {device, stopEffect} of activeResolved) {
                    if (stopEffect === groupStopEffect || stopEffect === undefined) {
                        continue;
                    }
                    this.forwardToStandardSet(device, JSON.stringify(buildStopEffectPayload(payload, stopEffect)));
                }
                return;
            }
        }

        let forwardedAny = false;
        for (const {device, stopEffect} of activeResolved) {
            const nextPayload = buildStopEffectPayload(payload, stopEffect);
            if (Object.keys(nextPayload).length > 0) {
                this.forwardToStandardSet(device, JSON.stringify(nextPayload));
                forwardedAny = true;
            }
        }
        if (!forwardedAny && this.state.exists(entity)) {
            await this.publishEntityState(entity, this.state.get(entity), STATE_CHANGE_REASON_UNIVERSAL_EFFECT);
        }
    }

    private async forwardTranslatedOrPublishState(
        entity: Z2MEntity,
        nextPayload: KeyValue,
        endpointName?: string,
    ): Promise<void> {
        if (Object.keys(nextPayload).length > 0) {
            this.forwardToStandardSet(entity, JSON.stringify(nextPayload), endpointName);
            return;
        }
        if (this.state.exists(entity)) {
            await this.publishEntityState(entity, this.state.get(entity), STATE_CHANGE_REASON_UNIVERSAL_EFFECT);
        }
    }

    /**
     * Executes a universal effect request from either command topic and reports the normalized
     * logical effect when every physical command was deduplicated away.
     */
    private async dispatchUniversalEffect(
        entity: Z2MEntity,
        payload: KeyValue,
        endpointName?: string,
    ): Promise<void> {
        const report = await this.executeUniversalEffect(entity, payload, endpointName);
        if (!report || report.resolvedPlans.length === 0) {
            return;
        }

        // Ensure Home Assistant receives the normalized logical effect even when all commands were deduplicated.
        if (report.deduplicatedCount > 0 && this.state.exists(entity)) {
            await this.publishEntityState(entity, this.state.get(entity), STATE_CHANGE_REASON_UNIVERSAL_EFFECT);
        }
    }

    /** Republishes a patched discovery config on its retained topic. */
    private async publishPatchedDiscovery(patched: {relativeTopic: string; payload: string}): Promise<void> {
        // `skipReceive` keeps the republished config from coming back to this extension as a command.
        await this.mqtt.publish(patched.relativeTopic, patched.payload, {
            clientOptions: {retain: true, qos: HA_DISCOVERY_QOS},
            baseTopic: this.discoveryTopic,
            skipReceive: true,
        });
    }

    /**
     * Patches a retained Home Assistant light discovery config delivered by the broker. Returns true
     * for every light discovery topic, so it is never mistaken for a command.
     */
    private async handleRetainedDiscoveryMessage(topic: string, payload: string): Promise<boolean> {
        if (!extractLightDiscoveryRelativeTopic(topic, this.discoveryTopic)) {
            return false;
        }

        // Leave a retained config for an entity Zigbee2MQTT no longer knows alone, so its own
        // discovery cleanup can remove it instead of the patch keeping a dead entity alive.
        const config = parseJsonObject(payload);
        const commandTopic = config?.[TOPIC_CONSTANTS.HA_COMMAND_TOPIC_PROPERTY];
        if (
            typeof commandTopic !== "string" ||
            !parseCommandTopic(commandTopic, this.baseTopic, this.zigbee)
        ) {
            this.diagnostics.debug(
                `Ignoring retained discovery config ${topic}: its command topic does not belong to a known entity.`,
            );
            return true;
        }

        const patched = patchLightDiscoveryMessage(topic, payload, this.discoveryTopic, this.baseTopic);
        if (patched?.patched) {
            await this.publishPatchedDiscovery(patched);
        }
        return true;
    }

    private async handleStateChange(data: Z2MStateChangeEvent): Promise<void> {
        if (!data.entity.isDevice()) {
            return;
        }

        const update = Object.keys(data.update).length > 0 ? data.update : data.to;
        const result = reconcileStateReport(data.entity.ieeeAddr, update, this.stateStore);
        if (result.action === "cleared") {
            // The bulb left the effect (turned off, or a manual colour/brightness change), so its
            // palette cycle stops instead of fighting the user, and a queued brightness is dropped.
            this.executor.cancelEffectCycle(data.entity.ieeeAddr);
            this.stateStore.clearDeferredBrightnessRestore(data.entity.ieeeAddr);
            return;
        }

        // The bulb has just reported an effect, which is the point a Hue bulb has finished resetting
        // brightness. Sending it now follows the effect instead of racing Zigbee2MQTT's converters.
        await this.executor.flushDeferredBrightness(data.entity.ieeeAddr, update);
    }

    private async handleMQTTMessagePublished(data: Z2MMqttMessagePublishedEvent): Promise<void> {
        // Observe availability updates published by Zigbee2MQTT's availability extension.
        if (this.handleAvailabilityMessage(data.topic, data.payload)) {
            return;
        }

        // Patch Home Assistant light discovery configs to expose the universal effects list.
        const patched = patchLightDiscoveryMessage(
            data.topic,
            data.payload,
            this.discoveryTopic,
            this.baseTopic,
        );

        if (!patched?.patched) {
            return;
        }

        // Zigbee2MQTT emits `mqttMessagePublished` *before* it hands the payload to the MQTT
        // client (lib/mqtt.ts). Publishing the patch from inside this listener would therefore put
        // it on the wire first, and the original retained config published right after would
        // overwrite it on the same topic, leaving Home Assistant with an unpatched command topic.
        // One microtask later the original publish has been queued, so the patched payload is the
        // message that lands last. Not a timer: nothing is scheduled against wall-clock time.
        const patchedMessage = patched;
        queueMicrotask(() => {
            void this.runEventHandler("published message", data.topic, () =>
                this.publishPatchedDiscovery(patchedMessage),
            );
        });
    }
}

export default UniversalLightEffectsExtension;
