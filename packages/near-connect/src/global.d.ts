// The part of `window.selector`, the API NEAR Connect gives its sandbox, that the wallet uses.
interface Window {
    selector: {
        location: string;
        ready: (wallet: unknown) => void;
        external: (entity: string, key: string) => Promise<unknown>;
        open: (
            url: string,
            target: string,
            features: string,
        ) => { windowIdPromise: Promise<string | null>; closed: boolean; close: () => void };
        ui: { whenApprove: (options: { title: string; button: string }) => Promise<void> };
        storage: {
            get: (key: string) => Promise<string | null>;
            set: (key: string, value: string) => Promise<void>;
            remove: (key: string) => Promise<void>;
        };
    };
}
