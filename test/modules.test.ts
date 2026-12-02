import {readdirSync, readFileSync, statSync} from "node:fs";
import path from "node:path";
import {describe, expect, it} from "vitest";

const SRC_ROOT = path.resolve(process.cwd(), "src");
const CORE_ROOT = path.join(SRC_ROOT, "core");

/** Shared, dependency-free layers a core module is allowed to use. */
const ALLOWED_LAYERS = ["core", "constants", "types", "utils"];

const IMPORT_SPECIFIER = /(?:from\s*|import\s*|import\(\s*)"([^"]+)"/g;

function listSourceFiles(dir: string): string[] {
    const files: string[] = [];
    for (const entry of readdirSync(dir)) {
        const full = path.join(dir, entry);
        if (statSync(full).isDirectory()) {
            files.push(...listSourceFiles(full));
        } else if (full.endsWith(".ts")) {
            files.push(full);
        }
    }
    return files;
}

function importSpecifiers(file: string): string[] {
    return [...readFileSync(file, "utf8").matchAll(IMPORT_SPECIFIER)].map((match) => match[1]!);
}

describe("Module boundary: core translation vs runtime", () => {
    it("keeps every src/core import inside the pure layers", () => {
        const files = listSourceFiles(CORE_ROOT);
        expect(files.length).toBeGreaterThan(10);

        const offenders: string[] = [];
        for (const file of files) {
            for (const specifier of importSpecifiers(file)) {
                const name = path.relative(SRC_ROOT, file);
                if (!specifier.startsWith(".")) {
                    offenders.push(`${name} -> ${specifier} (bare import)`);
                    continue;
                }
                const layer = path.relative(SRC_ROOT, path.resolve(path.dirname(file), specifier)).split(path.sep)[0];
                if (!ALLOWED_LAYERS.includes(layer!)) {
                    offenders.push(`${name} -> ${specifier}`);
                }
            }
        }

        // A core module reaching into the runtime would invert the dependency: the translation half
        // would then need the timer, MQTT and state half to be understood or tested.
        expect(offenders).toEqual([]);
    });

    it("keeps the palette timer in the runtime", () => {
        const timers = [/\bsetTimeout\s*\(/, /\bsetInterval\s*\(/];
        const offenders = listSourceFiles(CORE_ROOT)
            .filter((file) => {
                const content = readFileSync(file, "utf8");
                return timers.some((pattern) => pattern.test(content));
            })
            .map((file) => path.relative(SRC_ROOT, file));

        expect(offenders).toEqual([]);
    });
});
