/** The parts of libheif-js's WebAssembly bundle the receipt reader uses. */
declare module 'libheif-js/libheif-wasm/libheif-bundle.mjs' {
  interface HeifImage {
    get_width(): number;
    get_height(): number;
    /** Fills `target.data` with RGBA and calls back with it, or with null when decoding fails. */
    display(target: { data: Uint8ClampedArray; width: number; height: number }, done: (result: unknown) => void): void;
    free?(): void;
  }
  interface LibHeif { HeifDecoder: new () => { decode(bytes: Uint8Array): HeifImage[] } }
  const factory: () => Promise<LibHeif>;
  export default factory;
}
