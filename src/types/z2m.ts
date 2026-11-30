/**
 * Typed interfaces matching Zigbee2MQTT 2.x external extension runtime APIs.
 * Kept self-contained so the extension has zero runtime dependency on Z2M internals.
 */

export type KeyValue = Record<string, unknown>;

export interface Z2MExpose {
    readonly type: string;
    readonly name?: string;
    readonly property?: string;
    readonly endpoint?: string;
    readonly values?: readonly string[];
    readonly value_min?: number;
    readonly value_max?: number;
    readonly features?: readonly Z2MExpose[];
}

export interface Z2MDeviceDefinition {
    readonly model?: string;
    readonly vendor?: string;
    readonly description?: string;
    readonly exposes?: readonly Z2MExpose[] | ((device: Z2MZhDevice, options: KeyValue) => readonly Z2MExpose[]);
}

export interface Z2MZhEndpoint {
    readonly ID: number;
    readonly deviceIeeeAddress: string;
}

export interface Z2MZhDevice {
    readonly ieeeAddr: string;
    readonly type?: string;
    readonly manufacturerName?: string;
    readonly modelID?: string;
    readonly softwareBuildID?: string;
    readonly endpoints: readonly Z2MZhEndpoint[];
}

export interface Z2MZhGroup {
    readonly groupID: number;
    readonly members: readonly Z2MZhEndpoint[];
}

export interface Z2MDevice {
    readonly ID: string;
    readonly ieeeAddr: string;
    readonly name: string;
    readonly zh: Z2MZhDevice;
    readonly definition?: Z2MDeviceDefinition;
    readonly options?: KeyValue;
    exposes(): readonly Z2MExpose[];
    isDevice(): this is Z2MDevice;
    isGroup(): this is Z2MGroup;
}

export interface Z2MGroup {
    readonly ID: number;
    readonly name: string;
    readonly zh: Z2MZhGroup;
    readonly options?: KeyValue;
    hasMember(device: Z2MDevice): boolean;
    membersDevices(): Iterable<Z2MDevice>;
    membersDefinitions(): readonly Z2MDeviceDefinition[];
    isDevice(): this is Z2MDevice;
    isGroup(): this is Z2MGroup;
}

export type Z2MEntity = Z2MDevice | Z2MGroup;

export interface Z2MZigbee {
    devicesIterator(predicate?: (device: Z2MDevice) => boolean): Iterable<Z2MDevice>;
    groupsIterator(predicate?: (group: Z2MGroup) => boolean): Iterable<Z2MGroup>;
    devicesAndGroupsIterator?(predicate?: (entity: Z2MEntity) => boolean): Iterable<Z2MEntity>;
    resolveEntity(key: string | number): Z2MEntity | undefined;
}

export interface Z2MMqttPublishOptions {
    readonly clientOptions?: {
        readonly retain?: boolean;
        readonly qos?: 0 | 1 | 2;
    };
    readonly baseTopic?: string;
    readonly skipLog?: boolean;
    readonly skipReceive?: boolean;
}

export interface Z2MMqtt {
    publish(topic: string, message: string, options?: Z2MMqttPublishOptions): Promise<void>;
    subscribe?(topic: string): Promise<void>;
    unsubscribe?(topic: string): Promise<void>;
}

export interface Z2MState {
    exists(entity: Z2MEntity): boolean;
    get(entity: Z2MEntity): KeyValue;
}

export type Z2MPublishEntityState = (
    entity: Z2MEntity,
    payload: KeyValue,
    stateChangeReason?: string,
) => Promise<void>;

export interface Z2MMqttMessageEvent {
    readonly topic: string;
    readonly message: string;
}

export interface Z2MMqttMessagePublishedEvent {
    readonly topic: string;
    readonly payload: string;
    readonly options?: Z2MMqttPublishOptions;
}

export interface Z2MStateChangeEvent {
    readonly entity: Z2MEntity;
    readonly from: KeyValue;
    readonly to: KeyValue;
    readonly reason?: string;
    readonly update: KeyValue;
}

export interface Z2MDeviceMessageEvent {
    readonly device: Z2MDevice;
    readonly type: string;
    readonly data: KeyValue;
    readonly endpoint?: Z2MZhEndpoint;
}

export interface Z2MDeviceLeaveEvent {
    readonly ieeeAddr: string;
    readonly name: string;
}

export interface Z2MEntityRemovedEvent {
    readonly entity: Z2MEntity;
}

export interface Z2MEntityRenamedEvent {
    readonly entity: Z2MEntity;
    readonly from: string;
    readonly to: string;
}

export interface Z2MGroupMembersChangedEvent {
    readonly group: Z2MGroup;
    readonly action: string;
    readonly endpoint?: Z2MZhEndpoint;
}

export interface Z2MExposesChangedEvent {
    readonly device: Z2MDevice;
}

export interface Z2MPublishEntityStateEvent {
    readonly entity: Z2MEntity;
    readonly message: KeyValue;
    readonly stateChangeReason?: string;
    readonly payload: KeyValue;
}

export interface Z2MEventBus {
    onMQTTMessage(key: object, callback: (data: Z2MMqttMessageEvent) => void | Promise<void>): void;
    onMQTTMessagePublished?(key: object, callback: (data: Z2MMqttMessagePublishedEvent) => void | Promise<void>): void;
    onStateChange(key: object, callback: (data: Z2MStateChangeEvent) => void | Promise<void>): void;
    onDeviceMessage?(key: object, callback: (data: Z2MDeviceMessageEvent) => void | Promise<void>): void;
    onDeviceLeave?(key: object, callback: (data: Z2MDeviceLeaveEvent) => void | Promise<void>): void;
    onEntityRemoved?(key: object, callback: (data: Z2MEntityRemovedEvent) => void | Promise<void>): void;
    onEntityRenamed?(key: object, callback: (data: Z2MEntityRenamedEvent) => void | Promise<void>): void;
    onGroupMembersChanged?(key: object, callback: (data: Z2MGroupMembersChangedEvent) => void | Promise<void>): void;
    onExposesChanged?(key: object, callback: (data: Z2MExposesChangedEvent) => void | Promise<void>): void;
    onPublishEntityState?(key: object, callback: (data: Z2MPublishEntityStateEvent) => void | Promise<void>): void;
    emitMQTTMessage(data: Z2MMqttMessageEvent): void;
    removeListeners(key: object): void;
}

export interface Z2MSettingsObject {
    readonly mqtt?: {
        readonly base_topic?: string;
    };
    readonly homeassistant?:
        | boolean
        | {
              readonly enabled?: boolean;
              readonly discovery_topic?: string;
          };
    readonly universal_effects?: unknown;
    readonly [key: string]: unknown;
}

export interface Z2MSettings {
    get(): Z2MSettingsObject;
}

export interface Z2MLogger {
    debug(message: string): void;
    info(message: string): void;
    warning?(message: string): void;
    warn?(message: string): void;
    error(message: string): void;
}
