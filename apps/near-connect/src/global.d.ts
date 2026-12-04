interface Window {
    selector: {
        providers: { mainnet?: string[]; testnet?: string[] };
        location: string;

        outerWidth: number;
        outerHeight: number;
        screenX: number;
        screenY: number;

        ready: (wallet: unknown) => void;

        external: (entity: string, key: string, ...args: unknown[]) => Promise<unknown>;

        ui: {
            whenApprove: (options: { title: string; button: string }) => Promise<void>;
            showIframe: () => Promise<void>;
            hideIframe: () => Promise<void>;
        };

        open: (
            url: string,
            newTab?: boolean | string,
            options?: string,
        ) => {
            close: () => Promise<void>;
            windowIdPromise: Promise<string | null>;
            closed: boolean;
        };

        storage: {
            set: (key: string, value: string) => Promise<void>;
            get: (key: string) => Promise<string | null>;
        };
    };
}
