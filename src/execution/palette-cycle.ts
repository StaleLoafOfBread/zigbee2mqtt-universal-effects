import {EFFECT_CYCLE_TIMING, NEUTRAL_WHITE_RGB} from "../constants/index.js";
import type {DiagnosticLogger} from "../diagnostics/logger.js";
import {colorsApproximatelyMatch, rgbTupleToNormalizedColor} from "../resolution/color.js";
import type {AnimatedEffectName, NormalizedColor, RgbTuple} from "../types/effects.js";

/**
 * Applies one palette-cycle step: the colour the bulb should now show and how long it should take to
 * fade there.
 */
export type PaletteCycleTickHandler = (color: NormalizedColor, transitionSeconds: number) => Promise<void>;

export interface PaletteCycleColorPair {
    readonly currentColor: NormalizedColor;
    readonly nextColor: NormalizedColor;
}

interface ActivePaletteCycle {
    readonly deviceId: string;
    readonly effectName: AnimatedEffectName;
    readonly palette: readonly NormalizedColor[];
    readonly onTick: PaletteCycleTickHandler;
    readonly randomFn: () => number;
    currentColor: NormalizedColor;
    timer?: ReturnType<typeof setTimeout>;
}

function clampUnitInterval(value: number): number {
    return Math.min(1, Math.max(0, value));
}

function randomBetween(min: number, max: number, randomFn: () => number): number {
    return Math.round(min + clampUnitInterval(randomFn()) * (max - min));
}

function pickRandom<T>(items: readonly T[], randomFn: () => number): T {
    const index = Math.min(items.length - 1, Math.floor(clampUnitInterval(randomFn()) * items.length));
    return items[index]!;
}

/** Normalizes a palette once for scheduling; an empty palette falls back to neutral white. */
export function normalizeCyclePalette(palette: readonly RgbTuple[]): readonly NormalizedColor[] {
    if (palette.length === 0) {
        return [rgbTupleToNormalizedColor(NEUTRAL_WHITE_RGB)];
    }
    return palette.map(rgbTupleToNormalizedColor);
}

function pickInitialCycleColor(
    paletteColors: readonly NormalizedColor[],
    initialColor: NormalizedColor | undefined,
    randomFn: () => number,
): NormalizedColor {
    const matchingColor =
        initialColor === undefined
            ? undefined
            : paletteColors.find((candidate) => colorsApproximatelyMatch(candidate, initialColor));
    return matchingColor ?? pickRandom(paletteColors, randomFn);
}

/**
 * Picks a random palette colour other than the one the bulb is showing, so a two-colour palette
 * such as `christmas` simply alternates while a three-colour palette such as `halloween` or
 * `patriotic` never repeats a colour back to back. Re-picking from the whole palette on every step
 * is what lets a three-colour palette reach all three colours instead of ping-ponging between two.
 */
export function pickNextCycleColor(
    paletteColors: readonly NormalizedColor[],
    currentColor: NormalizedColor,
    randomFn: () => number = Math.random,
): NormalizedColor {
    const alternatives = paletteColors.filter(
        (candidate) => !colorsApproximatelyMatch(candidate, currentColor),
    );
    return alternatives.length > 0 ? pickRandom(alternatives, randomFn) : currentColor;
}

/**
 * Picks the colour a bulb starts on and the colour it moves to next. A plan colour that matches a
 * palette entry starts there, so the request and its first command agree; anything else (an explicit
 * user colour) starts on a random palette colour.
 */
export function resolveCycleColors(
    palette: readonly RgbTuple[],
    initialColor: NormalizedColor | undefined,
    randomFn: () => number = Math.random,
): PaletteCycleColorPair {
    const paletteColors = normalizeCyclePalette(palette);
    const currentColor = pickInitialCycleColor(paletteColors, initialColor, randomFn);
    return {currentColor, nextColor: pickNextCycleColor(paletteColors, currentColor, randomFn)};
}

/**
 * Runs the animated palette effects' per-bulb colour cycling. This is the one module allowed to
 * schedule work: every other effect is a single static command.
 *
 * Each device holds at most one cycle. A cycle moves to its next colour after a random dwell, hands
 * the colour to the executor, then arms the next dwell. Timers are unref'd so a pending 30-minute
 * step can never hold Zigbee2MQTT open during shutdown, and a failing step is logged and retried on
 * the next dwell instead of escaping the timer callback.
 */
export class PaletteCycleScheduler {
    private readonly cycles = new Map<string, ActivePaletteCycle>();

    constructor(private readonly diagnostics: DiagnosticLogger) {}

    public isActive(deviceId: string): boolean {
        return this.cycles.has(deviceId);
    }

    public get activeDeviceIds(): readonly string[] {
        return [...this.cycles.keys()];
    }

    /**
     * Starts (or restarts) a device's cycle. The first colour is the one already commanded by the
     * request, so the bulb is not sent a redundant command before its first step.
     */
    public start(
        deviceId: string,
        effectName: AnimatedEffectName,
        palette: readonly RgbTuple[],
        initialColor: NormalizedColor | undefined,
        onTick: PaletteCycleTickHandler,
        randomFn: () => number = Math.random,
    ): void {
        this.cancel(deviceId);

        const paletteColors = normalizeCyclePalette(palette);
        const cycle: ActivePaletteCycle = {
            deviceId,
            effectName,
            palette: paletteColors,
            onTick,
            randomFn,
            currentColor: pickInitialCycleColor(paletteColors, initialColor, randomFn),
        };
        this.cycles.set(deviceId, cycle);
        this.arm(cycle);
        this.diagnostics.debug(`Palette cycle (${effectName}) started for '${deviceId}'.`);
    }

    public cancel(deviceId: string): boolean {
        const cycle = this.cycles.get(deviceId);
        if (!cycle) {
            return false;
        }

        if (cycle.timer !== undefined) {
            clearTimeout(cycle.timer);
        }
        this.cycles.delete(deviceId);
        return true;
    }

    public cancelAll(): void {
        for (const deviceId of [...this.cycles.keys()]) {
            this.cancel(deviceId);
        }
    }

    private arm(cycle: ActivePaletteCycle): void {
        const dwellMs = randomBetween(
            EFFECT_CYCLE_TIMING.MIN_DWELL_MS,
            EFFECT_CYCLE_TIMING.MAX_DWELL_MS,
            cycle.randomFn,
        );
        const timer = setTimeout(() => {
            void this.advance(cycle);
        }, dwellMs);
        timer.unref?.();
        cycle.timer = timer;
    }

    private async advance(cycle: ActivePaletteCycle): Promise<void> {
        // A restart or cancellation between arming and firing replaces the entry; the stale cycle
        // must not command the bulb or arm itself again.
        if (this.cycles.get(cycle.deviceId) !== cycle) {
            return;
        }

        // Re-pick from the whole palette every step: swapping between two stored colours would trap
        // a three-colour palette in a two-colour loop and never show the third colour.
        const color = pickNextCycleColor(cycle.palette, cycle.currentColor, cycle.randomFn);
        cycle.currentColor = color;

        const transitionSeconds = randomBetween(
            EFFECT_CYCLE_TIMING.MIN_TRANSITION_SECONDS,
            EFFECT_CYCLE_TIMING.MAX_TRANSITION_SECONDS,
            cycle.randomFn,
        );

        try {
            await cycle.onTick(color, transitionSeconds);
        } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            this.diagnostics.error(
                `Palette cycle (${cycle.effectName}) step failed for '${cycle.deviceId}': ${reason}`,
            );
        }

        if (this.cycles.get(cycle.deviceId) !== cycle) {
            return;
        }
        this.arm(cycle);
    }
}
