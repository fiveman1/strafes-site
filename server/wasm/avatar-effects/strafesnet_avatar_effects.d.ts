/* tslint:disable */
/* eslint-disable */

/**
 * An accessory with effects, waiting for its files.
 */
export class AccessoryReader {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Its effects, from its handle's mesh file and the textures it asked for, each a PNG, in the order of
     * `texture_ids`. Leave out ones that couldn't be downloaded.
     */
    finish(mesh: Uint8Array | number[], texture_ids: string[], textures: Uint8Array[]): Uint8Array;
    /**
     * Its handle's mesh's asset id.
     */
    readonly mesh: string;
    /**
     * The asset ids of the textures finish wants.
     */
    readonly textures: string[];
}

/**
 * The format version of the bytes finish returns, which caches should be kept by.
 */
export function effects_version(): number;

/**
 * The accessory or gear in a model file, or undefined when it has no effects that can be placed.
 */
export function read_accessory(file: Uint8Array | number[]): AccessoryReader | undefined;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_accessoryreader_free: (a: number, b: number) => void;
    readonly accessoryreader_finish: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => void;
    readonly accessoryreader_mesh: (a: number, b: number) => void;
    readonly accessoryreader_textures: (a: number, b: number) => void;
    readonly effects_version: () => number;
    readonly read_accessory: (a: number, b: number, c: number) => void;
    readonly __wbindgen_export: (a: number, b: number) => number;
    readonly __wbindgen_export2: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_export3: (a: number, b: number, c: number) => void;
    readonly __wbindgen_export4: (a: number) => void;
    readonly __wbindgen_export5: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_add_to_stack_pointer: (a: number) => number;
    readonly __wbindgen_export6: (a: number, b: number) => void;
    readonly __wbindgen_export7: (a: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
