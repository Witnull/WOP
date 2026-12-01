export type DotActivityState = "idle" | "running" | "ready" | "error";

export interface DotQueueItem {
    id: string;
    title: string;
    subtitle?: string;
    status: "queued" | "downloading" | "transcribing" | "highlighting" | "ready" | "error";
    progress: number;
    timestamp: number;
    errorMessage?: string;
    /** True for items created/run in the current Obsidian session; false for persisted disk history. */
    isSession?: boolean;
}

export interface DotActivityUpdate {
    state: DotActivityState;
    /** Overall progress percentage from 0 to 100 while running. */
    progress: number;
    /** Unread completed items count shown as a badge on the dot. */
    unreadCount: number;
    /** Optional short label describing the current stage. */
    stageLabel?: string;
    /** Top recent items displayed inside this mode's panel. */
    items?: DotQueueItem[];
}

export interface DotModePanelConfig {
    /** Placeholder for single-line input box (e.g. video URL). */
    inputPlaceholder: string;
    /** Action button label (e.g. "Transcribe"). */
    submitLabel: string;
    /** Empty-state text when no recent items exist. */
    emptyListText?: string;
    /** Empty-state text when no saved history items exist. */
    emptyHistoryText?: string;
    /** Handler called immediately when the user submits input; card collapses right away. */
    onSubmit: (value: string) => void | Promise<void>;
    /** Handler called when the user clicks an item in the recent list. */
    onItemClick: (itemId: string) => void | Promise<void>;
    /** Optional handler called when the user clicks Retry on a failed item. */
    onItemRetry?: (itemId: string) => void | Promise<void>;
}

export interface AssistantDotMode {
    id: string;
    label: string;
    /** Short icon glyph or emoji shown in the compact dot menu. */
    icon: string;
    /** Lower numbers appear first in the floating menu. */
    order: number;
    /** Triggered when the mode is a direct action (e.g. Insta Note). */
    onTrigger?: () => void | Promise<void>;
    /** If provided, selecting this mode opens an inline compact action card inside the dot window. */
    panel?: DotModePanelConfig;
}

export interface SerializedDotMode {
    id: string;
    label: string;
    icon: string;
    order: number;
    hasPanel: boolean;
    hasRetry: boolean;
    unreadCount: number;
    inputPlaceholder?: string;
    submitLabel?: string;
    emptyListText?: string;
    emptyHistoryText?: string;
}

export interface DotBridgeSnapshot {
    modes: SerializedDotMode[];
    activity: {
        state: DotActivityState;
        progress: number;
        unreadCount: number;
        stageLabel: string;
    };
    itemsByMode: Record<string, DotQueueItem[]>;
    appearance: {
        dotSize: number;
        opacity: number;
    };
    isExpanded: boolean;
}
