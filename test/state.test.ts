import {describe, expect, it} from "vitest";
import {discoverDeviceCapabilities} from "../src/capabilities/discovery.js";
import {DEFAULT_CONFIG} from "../src/config/defaults.js";
import {validateConfig} from "../src/config/validation.js";
import {parseEffectRequest} from "../src/resolution/color.js";
import {resolveEffectForDevice} from "../src/resolution/resolver.js";
import {LogicalStateStore} from "../src/state/logical-state.js";
import {
    normalizeMessageBeforePublish,
    reconcileManualCommand,
    reconcileStateReport,
} from "../src/state/normalization.js";
import {
    createIkeaRgbBulb,
    createLegacyHueBulb,
    createMockGroup,
    createNewHueBulb,
    createTunableWhiteBulb,
} from "./fixtures.js";

describe("Logical Effect State Normalization (§9.8 & §14.5)", () => {
    const firstConfig = validateConfig({palette_selection: {strategy: "first"}});

    it("preserves logical requested effect 'cosmos' when legacy Hue reports physical 'candle'", () => {
        const legacyHue = createLegacyHueBulb("0x01", "Legacy Hue");
        const caps = discoverDeviceCapabilities(legacyHue, firstConfig);
        const plan = resolveEffectForDevice(parseEffectRequest({effect: "cosmos"})!, caps, {
            config: firstConfig,
        });
        expect(plan.ok).toBe(true);
        if (!plan.ok) return;

        const store = new LogicalStateStore();
        store.recordCommandPending(plan.plan, "cmd-1", plan.plan.payload, 1000);
        store.markCommandSent("0x01", "cmd-1", 1005);

        // Internal echo from bulb reporting physical substitute 'candle' confirms command and keeps 'cosmos'.
        const echo = reconcileStateReport("0x01", {state: "ON", effect: "candle"}, store, 1200);
        expect(echo.action).toBe("confirmed");
        expect(echo.state.requested_effect).toBe("cosmos");
        expect(echo.state.physical_effect).toBe("candle");
        expect(echo.state.command_status).toBe("confirmed");

        // Outgoing Home Assistant message is normalized to 'cosmos' without altering internal physical_effect.
        const outgoing: Record<string, unknown> = {state: "ON", effect: "candle", brightness: 178};
        const normalized = normalizeMessageBeforePublish(legacyHue, outgoing, store, DEFAULT_CONFIG);
        expect(normalized).toBe(true);
        expect(outgoing.effect).toBe("cosmos");
        expect(store.getDeviceState("0x01")?.physical_effect).toBe("candle");
    });

    it("normalizes native effect, static RGB fallback, and color-temperature fallback states", () => {
        const newHue = createNewHueBulb("0x01", "New Hue");
        const ikea = createIkeaRgbBulb("0x02", "IKEA", []);
        const ct = createTunableWhiteBulb("0x03", "CT");
        const store = new LogicalStateStore();

        const huePlan = resolveEffectForDevice(
            parseEffectRequest({effect: "cosmos"})!,
            discoverDeviceCapabilities(newHue, firstConfig),
            {config: firstConfig},
        );
        const ikeaPlan = resolveEffectForDevice(
            parseEffectRequest({effect: "cosmos"})!,
            discoverDeviceCapabilities(ikea, firstConfig),
            {config: firstConfig},
        );
        const ctPlan = resolveEffectForDevice(
            parseEffectRequest({effect: "cosmos"})!,
            discoverDeviceCapabilities(ct, firstConfig),
            {config: firstConfig},
        );

        expect(huePlan.ok && ikeaPlan.ok && ctPlan.ok).toBe(true);
        if (!huePlan.ok || !ikeaPlan.ok || !ctPlan.ok) return;

        store.recordCommandPending(huePlan.plan, "c1", huePlan.plan.payload, 1000);
        store.recordCommandPending(ikeaPlan.plan, "c2", ikeaPlan.plan.payload, 1000);
        store.recordCommandPending(ctPlan.plan, "c3", ctPlan.plan.payload, 1000);

        // Echoes confirm each distinct physical strategy.
        expect(reconcileStateReport("0x01", {state: "ON", effect: "cosmos"}, store, 1100).action).toBe("confirmed");
        expect(
            reconcileStateReport("0x02", {state: "ON", color: {r: 55, g: 20, b: 145}, brightness: 178}, store, 1100)
                .action,
        ).toBe("confirmed");
        expect(reconcileStateReport("0x03", {state: "ON", color_temp: 250, brightness: 114}, store, 1100).action).toBe(
            "confirmed",
        );

        // Group message normalizes to shared logical effect 'cosmos'.
        const group = createMockGroup(1, "Mixed", [newHue, ikea, ct]);
        const groupOut: Record<string, unknown> = {state: "ON"};
        expect(normalizeMessageBeforePublish(group, groupOut, store, DEFAULT_CONFIG)).toBe(true);
        expect(groupOut.effect).toBe("cosmos");
    });

    it("updates logical state when device reports a different physical effect", () => {
        const legacyHue = createLegacyHueBulb("0x01", "Legacy Hue");
        const plan = resolveEffectForDevice(
            parseEffectRequest({effect: "cosmos"})!,
            discoverDeviceCapabilities(legacyHue, firstConfig),
            {config: firstConfig},
        );
        if (!plan.ok) throw new Error("Expected plan");

        const store = new LogicalStateStore();
        store.recordCommandPending(plan.plan, "c1", plan.plan.payload, 1000);
        reconcileStateReport("0x01", {state: "ON", effect: "candle"}, store, 1100);

        // External report of 'fireplace' replaces logical state.
        const external = reconcileStateReport("0x01", {state: "ON", effect: "fireplace"}, store, 2000);
        expect(external.action).toBe("updated");
        expect(external.state.requested_effect).toBe("fireplace");
        expect(external.state.physical_effect).toBe("fireplace");
    });

    it("keeps the logical effect through brightness ramps, effect flicker, and cross-colour-space reports", () => {
        const legacyHue = createLegacyHueBulb("0x01", "Legacy Hue");
        const plan = resolveEffectForDevice(
            parseEffectRequest({effect: "cosmos"})!,
            discoverDeviceCapabilities(legacyHue, firstConfig),
            {config: firstConfig},
        );
        if (!plan.ok) throw new Error("Expected plan");

        const store = new LogicalStateStore();
        store.recordCommandPending(plan.plan, "c1", plan.plan.payload, 1000);
        expect(reconcileStateReport("0x01", {state: "ON", effect: "candle"}, store, 1100).action).toBe("confirmed");

        // The bulb ramps toward the commanded brightness, reporting intermediate levels.
        const ramp = reconcileStateReport("0x01", {state: "ON", brightness: 57}, store, 1300);
        expect(ramp.action).toBe("kept");
        expect(ramp.state.requested_effect).toBe("cosmos");

        // A running candle effect keeps varying brightness long after the echo window.
        const flicker = reconcileStateReport("0x01", {state: "ON", brightness: 140}, store, 60_000);
        expect(flicker.action).toBe("kept");
        expect(flicker.state.requested_effect).toBe("cosmos");

        // The bulb echoes the palette colour back as XY, which cannot be compared with our RGB command.
        const crossSpace = reconcileStateReport("0x01", {state: "ON", color: {x: 0.24, y: 0.1}}, store, 60_100);
        expect(crossSpace.action).toBe("kept");
        expect(crossSpace.state.requested_effect).toBe("cosmos");

        const outgoing: Record<string, unknown> = {state: "ON", effect: "candle", brightness: 140};
        expect(normalizeMessageBeforePublish(legacyHue, outgoing, store, DEFAULT_CONFIG)).toBe(true);
        expect(outgoing.effect).toBe("cosmos");
    });

    it("clears when a comparable external color change contradicts the effect", () => {
        const ikea = createIkeaRgbBulb("0x02", "IKEA", []);
        const plan = resolveEffectForDevice(
            parseEffectRequest({effect: "cosmos"})!,
            discoverDeviceCapabilities(ikea, firstConfig),
            {config: firstConfig},
        );
        if (!plan.ok) throw new Error("Expected plan");

        const store = new LogicalStateStore();
        store.recordCommandPending(plan.plan, "c1", plan.plan.payload, 1000);
        const echo = reconcileStateReport(
            "0x02",
            {state: "ON", color: {r: 55, g: 20, b: 145}, brightness: 178},
            store,
            1100,
        );
        expect(echo.action).toBe("confirmed");

        // Same colour space, outside the echo window: a genuine external override still clears.
        const external = reconcileStateReport("0x02", {state: "ON", color: {r: 0, g: 255, b: 0}}, store, 20_000);
        expect(external.action).toBe("cleared");
        expect(external.state.requested_effect).toBeNull();
    });

    it("clears logical effect on external manual color change, turn off, or unavailability", () => {
        const ikea = createIkeaRgbBulb("0x02", "IKEA", []);
        const plan = resolveEffectForDevice(
            parseEffectRequest({effect: "cosmos"})!,
            discoverDeviceCapabilities(ikea, firstConfig),
            {config: firstConfig},
        );
        if (!plan.ok) throw new Error("Expected plan");

        const store = new LogicalStateStore();
        store.recordCommandPending(plan.plan, "c1", plan.plan.payload, 1000);
        reconcileStateReport("0x02", {state: "ON", color: {r: 55, g: 20, b: 145}, brightness: 178}, store, 1100);

        // Manual color change clears logical effect.
        const manualColor = reconcileManualCommand("0x02", {color: {r: 0, g: 255, b: 0}}, store, 2000);
        expect(manualColor.action).toBe("cleared");
        expect(manualColor.state.requested_effect).toBeNull();

        // Re-activate, then turn off.
        store.recordCommandPending(plan.plan, "c2", plan.plan.payload, 3000);
        const offResult = reconcileStateReport("0x02", {state: "OFF"}, store, 3200);
        expect(offResult.action).toBe("cleared");
        expect(offResult.state.requested_effect).toBeNull();

        // Re-activate, then mark unavailable.
        store.recordCommandPending(plan.plan, "c3", plan.plan.payload, 4000);
        const offlineState = store.setDeviceAvailability("0x02", false, 4500);
        expect(offlineState.available).toBe(false);
        expect(offlineState.requested_effect).toBeNull();
        expect(offlineState.command_status).toBe("unknown");

        const outgoing: Record<string, unknown> = {state: "ON"};
        expect(normalizeMessageBeforePublish(ikea, outgoing, store, DEFAULT_CONFIG)).toBe(false);
        expect(outgoing.effect).toBeUndefined();
    });

    it("starts clean on restart without falsely restoring unconfirmed effects", () => {
        const store = new LogicalStateStore();
        const hue = createNewHueBulb("0x01", "Hue");
        const plan = resolveEffectForDevice(
            parseEffectRequest({effect: "cosmos"})!,
            discoverDeviceCapabilities(hue, DEFAULT_CONFIG),
            {config: DEFAULT_CONFIG},
        );
        if (!plan.ok) throw new Error("Expected plan");

        store.recordCommandPending(plan.plan, "c1", plan.plan.payload, 1000);
        store.reset();

        expect(store.getDeviceState("0x01")).toBeUndefined();
        const outgoing: Record<string, unknown> = {state: "ON"};
        expect(normalizeMessageBeforePublish(hue, outgoing, store, DEFAULT_CONFIG)).toBe(false);
        expect(outgoing.effect).toBeUndefined();
    });
});
