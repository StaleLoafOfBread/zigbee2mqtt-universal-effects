import {EventEmitter} from "node:events";
import UniversalLightEffectsExtension from "../src/index.js";
import type {PartialUniversalEffectsConfig} from "../src/types/config.js";
import type {CommandTransport, PhysicalCommandPayload} from "../src/types/execution.js";
import type {
    KeyValue,
    Z2MDevice,
    Z2MDeviceDefinition,
    Z2MDeviceLeaveEvent,
    Z2MEntity,
    Z2MEntityRemovedEvent,
    Z2MEntityRenamedEvent,
    Z2MEventBus,
    Z2MExpose,
    Z2MExposesChangedEvent,
    Z2MGroup,
    Z2MGroupMembersChangedEvent,
    Z2MLogger,
    Z2MMqtt,
    Z2MMqttMessageEvent,
    Z2MMqttMessagePublishedEvent,
    Z2MMqttPublishOptions,
    Z2MSettings,
    Z2MState,
    Z2MStateChangeEvent,
    Z2MZigbee,
} from "../src/types/z2m.js";

/**
 * Effects a Philips Hue bulb really advertises in Zigbee2MQTT. The extension's animated palette
 * names are software-defined, so they are deliberately absent: no bulb implements them natively.
 */
export const HUE_NATIVE_EFFECTS = [
    "none",
    "finish_effect",
    "stop_effect",
    "stop_hue_effect",
    "blink",
    "breathe",
    "okay",
    "colorloop",
    "candle",
    "fireplace",
    "prism",
    "sparkle",
    "opal",
    "glisten",
    "cosmos",
    "underwater",
    "sunbeam",
    "enchant",
    "sunset",
    "sunrise",
] as const;

export interface MockDeviceSpec {
    readonly ieeeAddr: string;
    readonly name: string;
    readonly manufacturerName?: string;
    readonly modelID?: string;
    readonly definitionModel?: string;
    readonly softwareBuildID?: string;
    readonly exposes: readonly Z2MExpose[];
}

export function createMockDevice(spec: MockDeviceSpec): Z2MDevice {
    const endpoint = {ID: 1, deviceIeeeAddress: spec.ieeeAddr};
    const definition: Z2MDeviceDefinition = {
        model: spec.definitionModel ?? spec.modelID,
        vendor: spec.manufacturerName,
        exposes: spec.exposes,
    };

    const device: Z2MDevice = {
        ID: spec.ieeeAddr,
        ieeeAddr: spec.ieeeAddr,
        name: spec.name,
        zh: {
            ieeeAddr: spec.ieeeAddr,
            type: "Router",
            manufacturerName: spec.manufacturerName,
            modelID: spec.modelID,
            softwareBuildID: spec.softwareBuildID,
            endpoints: [endpoint],
        },
        definition,
        exposes: () => spec.exposes,
        isDevice: (): this is Z2MDevice => true,
        isGroup: (): this is Z2MGroup => false,
    };

    return device;
}

export function createNewHueBulb(
    ieeeAddr = "0x0017880100000001",
    name = "New Hue Bulb",
    firmware = "1.122.2",
): Z2MDevice {
    return createMockDevice({
        ieeeAddr,
        name,
        manufacturerName: "Signify Netherlands B.V.",
        modelID: "9290012573A",
        definitionModel: "9290012573A",
        softwareBuildID: firmware,
        exposes: [
            {
                type: "light",
                features: [
                    {type: "binary", name: "state"},
                    {type: "numeric", name: "brightness"},
                    {type: "numeric", name: "color_temp", value_min: 153, value_max: 500},
                    {type: "composite", name: "color_xy"},
                    {type: "composite", name: "color_hs"},
                ],
            },
            {
                type: "enum",
                name: "effect",
                property: "effect",
                values: [...HUE_NATIVE_EFFECTS],
            },
        ],
    });
}

export function createLegacyHueBulb(
    ieeeAddr = "0x0017880100000002",
    name = "Legacy Hue Bulb",
    firmware = "1.104.2",
): Z2MDevice {
    return createMockDevice({
        ieeeAddr,
        name,
        manufacturerName: "Philips",
        modelID: "9290012573A",
        definitionModel: "9290012573A",
        softwareBuildID: firmware,
        exposes: [
            {
                type: "light",
                features: [
                    {type: "binary", name: "state"},
                    {type: "numeric", name: "brightness"},
                    {type: "numeric", name: "color_temp", value_min: 153, value_max: 500},
                    {type: "composite", name: "color_xy"},
                ],
            },
            {
                type: "enum",
                name: "effect",
                property: "effect",
                values: [...HUE_NATIVE_EFFECTS],
            },
        ],
    });
}

export function createIkeaRgbBulb(
    ieeeAddr = "0x0017880100000003",
    name = "IKEA RGB Bulb",
    advertisedEffects: readonly string[] = ["blink", "breathe", "okay"],
): Z2MDevice {
    const exposes: Z2MExpose[] = [
        {
            type: "light",
            features: [
                {type: "binary", name: "state"},
                {type: "numeric", name: "brightness"},
                {type: "numeric", name: "color_temp", value_min: 250, value_max: 454},
                {type: "composite", name: "color_xy"},
            ],
        },
    ];

    if (advertisedEffects.length > 0) {
        exposes.push({
            type: "enum",
            name: "effect",
            property: "effect",
            values: advertisedEffects,
        });
    }

    return createMockDevice({
        ieeeAddr,
        name,
        manufacturerName: "IKEA of Sweden",
        modelID: "TRADFRI bulb E27 CWS globe 806lm",
        definitionModel: "LED1924G9",
        softwareBuildID: "1.0.021",
        exposes,
    });
}

export function createTunableWhiteBulb(
    ieeeAddr = "0x0017880100000004",
    name = "Tunable White Bulb",
    minMireds = 250,
    maxMireds = 454,
): Z2MDevice {
    return createMockDevice({
        ieeeAddr,
        name,
        manufacturerName: "IKEA of Sweden",
        modelID: "TRADFRI bulb E27 WS 1055lm",
        definitionModel: "LED2003G10",
        softwareBuildID: "1.0.012",
        exposes: [
            {
                type: "light",
                features: [
                    {type: "binary", name: "state"},
                    {type: "numeric", name: "brightness"},
                    {type: "numeric", name: "color_temp", value_min: minMireds, value_max: maxMireds},
                ],
            },
        ],
    });
}

export function createBrightnessOnlyBulb(
    ieeeAddr = "0x0017880100000005",
    name = "Dimmable Bulb",
): Z2MDevice {
    return createMockDevice({
        ieeeAddr,
        name,
        manufacturerName: "IKEA of Sweden",
        modelID: "TRADFRI bulb E27 W opal 1000lm",
        definitionModel: "LED1623G12",
        exposes: [
            {
                type: "light",
                features: [
                    {type: "binary", name: "state"},
                    {type: "numeric", name: "brightness"},
                ],
            },
        ],
    });
}

export function createOnOffLight(
    ieeeAddr = "0x0017880100000006",
    name = "OnOff Light",
): Z2MDevice {
    return createMockDevice({
        ieeeAddr,
        name,
        manufacturerName: "Generic",
        modelID: "ONOFF_LIGHT",
        exposes: [
            {
                type: "light",
                features: [{type: "binary", name: "state"}],
            },
        ],
    });
}

export function createNonLightDevice(
    ieeeAddr = "0x0017880100000099",
    name = "Temp Sensor",
): Z2MDevice {
    return createMockDevice({
        ieeeAddr,
        name,
        manufacturerName: "LUMI",
        modelID: "lumi.weather",
        exposes: [{type: "numeric", name: "temperature"}],
    });
}

export function createMockGroup(groupID: number, name: string, devices: readonly Z2MDevice[]): Z2MGroup {
    const members = devices.map((d) => d.zh.endpoints[0]!);
    const group: Z2MGroup = {
        ID: groupID,
        name,
        zh: {
            groupID,
            members,
        },
        hasMember: (device: Z2MDevice) => devices.some((d) => d.ieeeAddr === device.ieeeAddr),
        membersDevices: () => devices,
        membersDefinitions: () => devices.flatMap((d) => (d.definition ? [d.definition] : [])),
        isDevice: (): this is Z2MDevice => false,
        isGroup: (): this is Z2MGroup => true,
    };
    return group;
}

export interface RecordedCommand {
    readonly kind: "device" | "group";
    readonly targetId: string | number;
    readonly targetName: string;
    readonly endpointName?: string;
    readonly payload: PhysicalCommandPayload;
}

export class RecordingTransport implements CommandTransport {
    public readonly commands: RecordedCommand[] = [];
    public failForTargets = new Set<string | number>();

    public async sendDeviceCommand(
        deviceId: string,
        friendlyName: string,
        payload: PhysicalCommandPayload,
        endpointName?: string,
    ): Promise<void> {
        if (this.failForTargets.has(deviceId) || this.failForTargets.has(friendlyName)) {
            throw new Error(`Simulated failure for device '${friendlyName}'`);
        }
        this.commands.push({
            kind: "device",
            targetId: deviceId,
            targetName: friendlyName,
            endpointName,
            payload: structuredClone(payload),
        });
    }

    public async sendGroupCommand(
        groupId: number,
        groupName: string,
        payload: PhysicalCommandPayload,
    ): Promise<void> {
        if (this.failForTargets.has(groupId) || this.failForTargets.has(groupName)) {
            throw new Error(`Simulated failure for group '${groupName}'`);
        }
        this.commands.push({
            kind: "group",
            targetId: groupId,
            targetName: groupName,
            payload: structuredClone(payload),
        });
    }
}

export interface MockRuntime {
    readonly zigbee: Z2MZigbee;
    readonly mqtt: Z2MMqtt;
    readonly state: Z2MState;
    readonly eventBus: Z2MEventBus & {
        emitStateChange(data: Z2MStateChangeEvent): void;
        emitMQTTMessagePublished(data: Z2MMqttMessagePublishedEvent): void;
        emitEntityRenamed(data: Z2MEntityRenamedEvent): void;
        emitEntityRemoved(data: Z2MEntityRemovedEvent): void;
        emitDeviceLeave(data: Z2MDeviceLeaveEvent): void;
        emitExposesChanged(data: Z2MExposesChangedEvent): void;
        emitGroupMembersChanged(data: Z2MGroupMembersChangedEvent): void;
    };
    readonly settings: Z2MSettings;
    readonly logger: Z2MLogger;
    readonly publishedMqtt: Array<{topic: string; payload: string; options?: Z2MMqttPublishOptions}>;
    readonly subscribedTopics: readonly string[];
    readonly emittedMqttMessages: Z2MMqttMessageEvent[];
    readonly logs: Array<{level: string; message: string}>;
    readonly physicalStates: Map<string | number, KeyValue>;
    publishEntityState(entity: Z2MEntity, payload: KeyValue, reason?: string): Promise<void>;
    simulateEntityStatePublish(entity: Z2MEntity, payload: KeyValue, reason?: string): Promise<KeyValue>;
    attachExtensionAdjuster(adjuster: (entity: Z2MEntity, message: KeyValue) => void): void;
}

export function createExtension(runtime: MockRuntime): UniversalLightEffectsExtension {
    return new UniversalLightEffectsExtension(
        runtime.zigbee,
        runtime.mqtt,
        runtime.state,
        runtime.publishEntityState,
        runtime.eventBus,
        undefined,
        undefined,
        undefined,
        runtime.settings,
        runtime.logger,
    );
}

export function createMockRuntime(
    devices: readonly Z2MDevice[],
    groups: readonly Z2MGroup[] = [],
    universalConfig?: PartialUniversalEffectsConfig,
): MockRuntime {
    const emitter = new EventEmitter();
    const callbacksByKey = new Map<object, Array<{event: string; fn: (...args: unknown[]) => void}>>();
    const physicalStates = new Map<string | number, KeyValue>();
    const publishedMqtt: Array<{topic: string; payload: string; options?: Z2MMqttPublishOptions}> = [];
    const subscribedTopics: string[] = [];
    const emittedMqttMessages: Z2MMqttMessageEvent[] = [];
    const logs: Array<{level: string; message: string}> = [];
    let extensionAdjuster: ((entity: Z2MEntity, message: KeyValue) => void) | undefined;

    function register(key: object, event: string, cb: (...args: unknown[]) => void): void {
        const list = callbacksByKey.get(key) ?? [];
        list.push({event, fn: cb});
        callbacksByKey.set(key, list);
        emitter.on(event, cb);
    }

    const zigbee: Z2MZigbee = {
        devicesIterator: (predicate) => (predicate ? devices.filter(predicate) : devices),
        groupsIterator: (predicate) => (predicate ? groups.filter(predicate) : groups),
        devicesAndGroupsIterator: (predicate) => {
            const all: Z2MEntity[] = [...devices, ...groups];
            return predicate ? all.filter(predicate) : all;
        },
        resolveEntity: (key) => {
            const keyStr = String(key);
            const foundDevice = devices.find((d) => d.ieeeAddr === keyStr || d.name === keyStr);
            if (foundDevice) {
                return foundDevice;
            }
            return groups.find((g) => String(g.ID) === keyStr || g.name === keyStr);
        },
    };

    const eventBus: MockRuntime["eventBus"] = {
        onMQTTMessage: (key, cb) => register(key, "mqttMessage", cb as (...args: unknown[]) => void),
        onMQTTMessagePublished: (key, cb) =>
            register(key, "mqttMessagePublished", cb as (...args: unknown[]) => void),
        onStateChange: (key, cb) => register(key, "stateChange", cb as (...args: unknown[]) => void),
        onDeviceLeave: (key, cb) => register(key, "deviceLeave", cb as (...args: unknown[]) => void),
        onEntityRemoved: (key, cb) => register(key, "entityRemoved", cb as (...args: unknown[]) => void),
        onEntityRenamed: (key, cb) => register(key, "entityRenamed", cb as (...args: unknown[]) => void),
        onExposesChanged: (key, cb) => register(key, "exposesChanged", cb as (...args: unknown[]) => void),
        onGroupMembersChanged: (key, cb) =>
            register(key, "groupMembersChanged", cb as (...args: unknown[]) => void),
        emitMQTTMessage: (data) => {
            emittedMqttMessages.push(data);
            emitter.emit("mqttMessage", data);
        },
        emitStateChange: (data) => {
            emitter.emit("stateChange", data);
        },
        emitMQTTMessagePublished: (data) => {
            emitter.emit("mqttMessagePublished", data);
        },
        emitEntityRenamed: (data) => {
            emitter.emit("entityRenamed", data);
        },
        emitEntityRemoved: (data) => {
            emitter.emit("entityRemoved", data);
        },
        emitDeviceLeave: (data) => {
            emitter.emit("deviceLeave", data);
        },
        emitExposesChanged: (data) => {
            emitter.emit("exposesChanged", data);
        },
        emitGroupMembersChanged: (data) => {
            emitter.emit("groupMembersChanged", data);
        },
        removeListeners: (key) => {
            const list = callbacksByKey.get(key) ?? [];
            for (const item of list) {
                emitter.removeListener(item.event, item.fn);
            }
            callbacksByKey.delete(key);
        },
    };

    const mqtt: Z2MMqtt = {
        publish: async (topic, payload, options) => {
            const fullTopic = options?.baseTopic ? `${options.baseTopic}/${topic}` : `zigbee2mqtt/${topic}`;
            publishedMqtt.push({topic: fullTopic, payload, options});
            eventBus.emitMQTTMessagePublished({topic: fullTopic, payload, options});
        },
        subscribe: async (topic) => {
            subscribedTopics.push(topic);
        },
        unsubscribe: async () => {},
    };

    const state: Z2MState = {
        exists: (entity) => physicalStates.has(entity.ID),
        get: (entity) => physicalStates.get(entity.ID) ?? {},
    };

    const settings: Z2MSettings = {
        get: () => ({
            mqtt: {base_topic: "zigbee2mqtt"},
            homeassistant: {enabled: true, discovery_topic: "homeassistant"},
            ...(universalConfig ? {universal_effects: universalConfig} : {}),
        }),
    };

    const logger: Z2MLogger = {
        debug: (message) => logs.push({level: "debug", message}),
        info: (message) => logs.push({level: "info", message}),
        warning: (message) => logs.push({level: "warn", message}),
        error: (message) => logs.push({level: "error", message}),
    };

    async function simulateEntityStatePublish(
        entity: Z2MEntity,
        payload: KeyValue,
        reason?: string,
    ): Promise<KeyValue> {
        const from = {...(physicalStates.get(entity.ID) ?? {})};
        const merged = {...from, ...payload};
        physicalStates.set(entity.ID, {...merged});

        // Mirrors Controller.publishEntityState: message is a cloned object passed to adjustMessageBeforePublish.
        const outgoing: KeyValue = {...merged};
        extensionAdjuster?.(entity, outgoing);

        await mqtt.publish(entity.name, JSON.stringify(outgoing));
        eventBus.emitStateChange({entity, from, to: merged, update: payload, reason});
        return outgoing;
    }

    async function publishEntityState(entity: Z2MEntity, payload: KeyValue, reason?: string): Promise<void> {
        await simulateEntityStatePublish(entity, payload, reason);
    }

    return {
        zigbee,
        mqtt,
        state,
        eventBus,
        settings,
        logger,
        publishedMqtt,
        subscribedTopics,
        emittedMqttMessages,
        logs,
        physicalStates,
        publishEntityState,
        simulateEntityStatePublish,
        attachExtensionAdjuster: (adjuster) => {
            extensionAdjuster = adjuster;
        },
    };
}
