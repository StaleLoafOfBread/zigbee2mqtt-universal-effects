/**
 * Parses and compares dotted numeric firmware version strings (e.g. "1.122.2", "1.104.2_r45").
 */

const NUMERIC_VERSION_REGEX = /v?(\d+(?:\.\d+)*)/i;

export function parseFirmwareVersion(version: string | undefined): readonly number[] | undefined {
    if (!version) {
        return undefined;
    }

    const match = version.trim().match(NUMERIC_VERSION_REGEX);
    if (!match?.[1]) {
        return undefined;
    }

    const segments = match[1].split(".").map((part) => Number.parseInt(part, 10));
    if (segments.some((num) => Number.isNaN(num))) {
        return undefined;
    }

    return segments;
}

/**
 * Compares two firmware version strings.
 * Returns -1 if a < b, 0 if equal, 1 if a > b, or undefined if either cannot be parsed.
 */
export function compareFirmwareVersions(a: string | undefined, b: string | undefined): -1 | 0 | 1 | undefined {
    const parsedA = parseFirmwareVersion(a);
    const parsedB = parseFirmwareVersion(b);

    if (!parsedA || !parsedB) {
        return undefined;
    }

    const maxLength = Math.max(parsedA.length, parsedB.length);
    for (let i = 0; i < maxLength; i++) {
        const segA = parsedA[i] ?? 0;
        const segB = parsedB[i] ?? 0;
        if (segA < segB) {
            return -1;
        }
        if (segA > segB) {
            return 1;
        }
    }

    return 0;
}

export function isFirmwareBelow(actual: string | undefined, threshold: string): boolean {
    const cmp = compareFirmwareVersions(actual, threshold);
    return cmp === -1;
}

export function isFirmwareAtLeast(actual: string | undefined, threshold: string): boolean {
    const cmp = compareFirmwareVersions(actual, threshold);
    return cmp === 0 || cmp === 1;
}
