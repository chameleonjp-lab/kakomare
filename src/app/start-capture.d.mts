export interface KakomareStartCapture {
  enabled: boolean;
  recordStart(): void;
  dispose(): void;
}
export declare function createKakomareStartCapture(options?: { host?: typeof globalThis; enabled?: boolean }): KakomareStartCapture;
