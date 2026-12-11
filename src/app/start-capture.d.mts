export interface KakomareStartCapture {
  enabled: boolean;
  recordStart(): void;
  dispose(): void;
}
export declare function createKakomareStartCapture(options?: { host?: typeof globalThis; enabled?: boolean }): KakomareStartCapture;
export declare function createKakomareLegacyAnonymousCapture(options?: { host?: typeof globalThis }): KakomareStartCapture;
