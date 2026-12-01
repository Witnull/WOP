import * as crypto from "crypto";
import * as http from "http";
import { App, Notice, Platform } from "obsidian";
import { buildFloatingDotHtml } from "./dotHtml";
import type { AssistantDotSettings } from "./settings";
import type {
    AssistantDotMode,
    DotActivityState,
    DotActivityUpdate,
    DotBridgeSnapshot,
    DotQueueItem,
} from "./types";

interface ElectronBounds {
    x: number;
    y: number;
    width: number;
    height: number;
}

interface ElectronBrowserWindowLike {
    loadURL: (url: string) => Promise<void> | void;
    show: () => void;
    hide: () => void;
    focus: () => void;
    restore: () => void;
    isMinimized: () => boolean;
    isDestroyed: () => boolean;
    destroy: () => void;
    setAlwaysOnTop: (flag: boolean, level?: string) => void;
    setBounds: (bounds: ElectronBounds) => void;
    getBounds: () => ElectronBounds;
    setOpacity?: (opacity: number) => void;
    setResizable?: (resizable: boolean) => void;
    on: (event: string, listener: (...args: unknown[]) => void) => void;
    removeListener?: (event: string, listener: (...args: unknown[]) => void) => void;
}

interface ElectronScreenLike {
    getPrimaryDisplay: () => { workArea: ElectronBounds };
    getDisplayMatching?: (bounds: ElectronBounds) => { workArea: ElectronBounds };
}

interface ElectronRemoteLike {
    BrowserWindow: new (options: Record<string, unknown>) => ElectronBrowserWindowLike;
    screen: ElectronScreenLike;
    getCurrentWindow: () => ElectronBrowserWindowLike;
}

interface AssistantDotPluginApi {
    app: App;
    settings: {
        assistantDot: AssistantDotSettings;
    };
    saveSettings: () => Promise<void>;
    addCommand: (command: { id: string; name: string; callback: () => void }) => unknown;
}

const EXPANDED_WIDTH = 340;
const EXPANDED_HEIGHT = 290;
const DOT_WINDOW_PADDING = 14;

/**
 * Resolves @electron/remote safely across Obsidian desktop Electron versions.
 */
export function getElectronRemote(targetWin: Window = window): ElectronRemoteLike | null {
    if (!Platform.isDesktopApp) {
        return null;
    }

    const nodeRequire = (targetWin as unknown as { require?: (id: string) => unknown }).require;
    if (typeof nodeRequire !== "function") {
        return null;
    }

    try {
        const remoteMod = nodeRequire("@electron/remote") as ElectronRemoteLike | undefined;
        if (typeof remoteMod?.BrowserWindow === "function" && typeof remoteMod?.getCurrentWindow === "function") {
            return remoteMod;
        }
    } catch {
        // Fallback to legacy electron.remote below.
    }

    try {
        const electronMod = nodeRequire("electron") as { remote?: ElectronRemoteLike } | undefined;
        if (typeof electronMod?.remote?.BrowserWindow === "function" && typeof electronMod?.remote?.getCurrentWindow === "function") {
            return electronMod.remote;
        }
    } catch {
        // Unavailable in this environment.
    }

    return null;
}

/**
 * Reliably unminimizes and focuses the main Obsidian window on Windows/macOS/Linux.
 */
export function focusMainObsidianWindow(): void {
    const remote = getElectronRemote(window);
    if (!remote) {
        window.focus();
        return;
    }

    try {
        const mainWin = remote.getCurrentWindow();
        if (mainWin.isMinimized()) {
            mainWin.restore();
        }
        mainWin.show();
        // Brief always-on-top pulse bypasses Windows foreground lock.
        mainWin.setAlwaysOnTop(true);
        mainWin.focus();
        mainWin.setAlwaysOnTop(false);
    } catch {
        window.focus();
    }
}

export class AssistantDotModule {
    private readonly plugin: AssistantDotPluginApi;
    private readonly modes = new Map<string, AssistantDotMode>();
    private readonly activityByMode = new Map<string, DotActivityUpdate>();
    private readonly sseClients = new Set<http.ServerResponse>();
    private readonly bridgeToken = crypto.randomBytes(16).toString("hex");

    private server: http.Server | null = null;
    private bridgePort = 0;
    private dotWindow: ElectronBrowserWindowLike | null = null;
    private isExpanded = false;
    private collapsedAnchor: { x: number; y: number } | null = null;

    constructor(plugin: AssistantDotPluginApi) {
        this.plugin = plugin;
    }

    register(): void {
        this.plugin.addCommand({
            id: "wop-assistant-dot-toggle",
            name: "Assistant dot: Toggle floating dot",
            callback: () => {
                this.plugin.settings.assistantDot.enabled = !this.plugin.settings.assistantDot.enabled;
                void this.plugin.saveSettings();
                this.applySettings();
            },
        });

        this.plugin.addCommand({
            id: "wop-assistant-dot-reset-position",
            name: "Assistant dot: Reset position",
            callback: () => {
                this.plugin.settings.assistantDot.posX = null;
                this.plugin.settings.assistantDot.posY = null;
                void this.plugin.saveSettings();
                this.resetPosition();
            },
        });

        if (this.plugin.settings.assistantDot.enabled) {
            void this.startDotWindow();
        }
    }

    registerMode(mode: AssistantDotMode): void {
        this.modes.set(mode.id, mode);
        this.broadcastSnapshot();
    }

    unregisterMode(modeId: string): void {
        this.modes.delete(modeId);
        this.activityByMode.delete(modeId);
        this.broadcastSnapshot();
    }

    updateActivity(modeId: string, update: DotActivityUpdate): void {
        this.activityByMode.set(modeId, update);
        this.broadcastSnapshot();
    }

    applySettings(): void {
        const cfg = this.plugin.settings.assistantDot;
        if (!cfg.enabled) {
            this.destroyDotWindow();
            return;
        }

        if (!this.dotWindow || this.dotWindow.isDestroyed()) {
            void this.startDotWindow();
            return;
        }

        this.dotWindow.setAlwaysOnTop(cfg.alwaysOnTop, "floating");
        if (!this.isExpanded) {
            const side = this.getCollapsedWindowSize();
            const bounds = this.dotWindow.getBounds();
            this.dotWindow.setBounds({ x: bounds.x, y: bounds.y, width: side, height: side });
        }
        this.broadcastSnapshot();
    }

    resetPosition(): void {
        if (!this.dotWindow || this.dotWindow.isDestroyed()) {
            return;
        }
        const remote = getElectronRemote(window);
        if (!remote) {
            return;
        }
        const workArea = remote.screen.getPrimaryDisplay().workArea;
        const side = this.getCollapsedWindowSize();
        const x = workArea.x + workArea.width - side - 24;
        const y = workArea.y + workArea.height - side - 24;
        this.collapsedAnchor = { x, y };
        this.isExpanded = false;
        this.dotWindow.setBounds({ x, y, width: side, height: side });
    }

    destroy(): void {
        this.destroyDotWindow();
        this.stopBridgeServer();
    }

    private getCollapsedWindowSize(): number {
        return this.plugin.settings.assistantDot.dotSize + DOT_WINDOW_PADDING;
    }

    private async startDotWindow(): Promise<void> {
        if (!Platform.isDesktopApp) {
            return;
        }

        const remote = getElectronRemote(window);
        if (!remote) {
            new Notice("Assistant dot requires Obsidian desktop with Electron remote access.");
            return;
        }

        await this.ensureBridgeServer();
        this.destroyDotWindow();

        const side = this.getCollapsedWindowSize();
        const workArea = remote.screen.getPrimaryDisplay().workArea;
        const x = this.plugin.settings.assistantDot.posX ?? (workArea.x + workArea.width - side - 24);
        const y = this.plugin.settings.assistantDot.posY ?? (workArea.y + workArea.height - side - 24);
        this.collapsedAnchor = { x, y };
        this.isExpanded = false;

        const win = new remote.BrowserWindow({
            x,
            y,
            width: side,
            height: side,
            frame: false,
            transparent: true,
            alwaysOnTop: this.plugin.settings.assistantDot.alwaysOnTop,
            skipTaskbar: true,
            resizable: false,
            hasShadow: false,
            focusable: true,
            webPreferences: {
                contextIsolation: true,
                nodeIntegration: false,
            },
        });

        win.setAlwaysOnTop(this.plugin.settings.assistantDot.alwaysOnTop, "floating");
        win.on("closed", () => {
            if (this.dotWindow === win) {
                this.dotWindow = null;
            }
        });

        this.dotWindow = win;
        const bridgeUrl = `http://127.0.0.1:${this.bridgePort}`;
        const html = buildFloatingDotHtml(bridgeUrl, this.bridgeToken);
        await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    }

    private destroyDotWindow(): void {
        if (this.dotWindow && !this.dotWindow.isDestroyed()) {
            try {
                this.dotWindow.destroy();
            } catch {
                // Ignore if already destroyed during Obsidian shutdown.
            }
        }
        this.dotWindow = null;
        this.isExpanded = false;
    }

    private ensureBridgeServer(): Promise<void> {
        if (this.server && this.bridgePort > 0) {
            return Promise.resolve();
        }

        return new Promise((resolve, reject) => {
            const server = http.createServer((req, res) => {
                this.handleBridgeRequest(req, res);
            });
            server.on("error", reject);
            server.listen(0, "127.0.0.1", () => {
                const address = server.address();
                if (address && typeof address !== "string") {
                    this.bridgePort = address.port;
                    this.server = server;
                    resolve();
                } else {
                    reject(new Error("Could not bind assistant dot bridge port."));
                }
            });
        });
    }

    private stopBridgeServer(): void {
        this.sseClients.forEach((client) => {
            try {
                client.end();
            } catch {
                // Ignore closed sockets.
            }
        });
        this.sseClients.clear();

        if (this.server) {
            try {
                this.server.close();
            } catch {
                // Ignore close errors.
            }
            this.server = null;
            this.bridgePort = 0;
        }
    }

    private handleBridgeRequest(req: http.IncomingMessage, res: http.ServerResponse): void {
        res.setHeader("Access-Control-Allow-Origin", "*");
        res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Wop-Token");
        res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");

        if (req.method === "OPTIONS") {
            res.writeHead(204);
            res.end();
            return;
        }

        const parsedUrl = new URL(req.url ?? "/", `http://127.0.0.1:${this.bridgePort}`);
        const headerToken = req.headers["x-wop-token"];
        const queryToken = parsedUrl.searchParams.get("token");
        if (headerToken !== this.bridgeToken && queryToken !== this.bridgeToken) {
            res.writeHead(403);
            res.end("Forbidden");
            return;
        }

        if (req.method === "GET" && parsedUrl.pathname === "/state") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify(this.buildSnapshot()));
            return;
        }

        if (req.method === "GET" && parsedUrl.pathname === "/events") {
            res.writeHead(200, {
                "Content-Type": "text/event-stream",
                "Cache-Control": "no-cache",
                Connection: "keep-alive",
            });
            res.write(`data: ${JSON.stringify(this.buildSnapshot())}\n\n`);
            this.sseClients.add(res);
            req.on("close", () => {
                this.sseClients.delete(res);
            });
            return;
        }

        if (req.method === "POST") {
            let raw = "";
            req.on("data", (chunk: Buffer | string) => {
                raw += chunk.toString();
            });
            req.on("end", () => {
                let payload: Record<string, unknown> = {};
                try {
                    payload = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
                } catch {
                    res.writeHead(400);
                    res.end("Invalid JSON");
                    return;
                }

                this.dispatchBridgeAction(parsedUrl.pathname, payload);
                res.writeHead(200, { "Content-Type": "application/json" });
                res.end('{"ok":true}');
            });
            return;
        }

        res.writeHead(404);
        res.end("Not found");
    }

    private dispatchBridgeAction(pathname: string, payload: Record<string, unknown>): void {
        if (pathname === "/ui/expand") {
            this.setDotExpanded(Boolean(payload.expanded));
            return;
        }

        if (pathname === "/ui/drag") {
            const dx = Number(payload.dx) || 0;
            const dy = Number(payload.dy) || 0;
            this.dragDotBy(dx, dy);
            return;
        }

        if (pathname === "/ui/drag-end") {
            this.persistDotPosition();
            return;
        }

        const modeId = typeof payload.modeId === "string" ? payload.modeId : "";
        const mode = this.modes.get(modeId);
        if (!mode) {
            return;
        }

        if (pathname === "/mode/trigger") {
            void mode.onTrigger?.();
            return;
        }

        if (pathname === "/mode/submit" && mode.panel) {
            const value = typeof payload.value === "string" ? payload.value : "";
            void mode.panel.onSubmit(value);
            return;
        }

        if (pathname === "/mode/item" && mode.panel) {
            const itemId = typeof payload.itemId === "string" ? payload.itemId : "";
            void mode.panel.onItemClick(itemId);
            return;
        }

        if (pathname === "/mode/retry" && mode.panel?.onItemRetry) {
            const itemId = typeof payload.itemId === "string" ? payload.itemId : "";
            void mode.panel.onItemRetry(itemId);
        }
    }

    private setDotExpanded(expanded: boolean): void {
        if (!this.dotWindow || this.dotWindow.isDestroyed()) {
            return;
        }
        if (this.isExpanded === expanded) {
            return;
        }

        const remote = getElectronRemote(window);
        const current = this.dotWindow.getBounds();
        const side = this.getCollapsedWindowSize();

        if (expanded) {
            this.collapsedAnchor = { x: current.x, y: current.y };
            const workArea = remote?.screen.getDisplayMatching?.(current).workArea
                ?? remote?.screen.getPrimaryDisplay().workArea
                ?? { x: 0, y: 0, width: 1920, height: 1080 };

            // Anchor expansion toward screen center so the card never clips off-screen.
            let nextX = current.x;
            let nextY = current.y;
            if (current.x + EXPANDED_WIDTH > workArea.x + workArea.width) {
                nextX = Math.max(workArea.x + 8, current.x + side - EXPANDED_WIDTH);
            }
            if (current.y + EXPANDED_HEIGHT > workArea.y + workArea.height) {
                nextY = Math.max(workArea.y + 8, current.y + side - EXPANDED_HEIGHT);
            }

            this.isExpanded = true;
            this.dotWindow.setBounds({
                x: Math.round(nextX),
                y: Math.round(nextY),
                width: EXPANDED_WIDTH,
                height: EXPANDED_HEIGHT,
            });
            this.dotWindow.focus();
        } else {
            const anchor = this.collapsedAnchor ?? { x: current.x, y: current.y };
            this.isExpanded = false;
            this.dotWindow.setBounds({
                x: Math.round(anchor.x),
                y: Math.round(anchor.y),
                width: side,
                height: side,
            });
        }
    }

    private dragDotBy(dx: number, dy: number): void {
        if (!this.dotWindow || this.dotWindow.isDestroyed() || this.isExpanded) {
            return;
        }
        const bounds = this.dotWindow.getBounds();
        const nextX = Math.round(bounds.x + dx);
        const nextY = Math.round(bounds.y + dy);
        this.collapsedAnchor = { x: nextX, y: nextY };
        this.dotWindow.setBounds({ x: nextX, y: nextY, width: bounds.width, height: bounds.height });
    }

    private persistDotPosition(): void {
        if (!this.collapsedAnchor) {
            return;
        }
        this.plugin.settings.assistantDot.posX = this.collapsedAnchor.x;
        this.plugin.settings.assistantDot.posY = this.collapsedAnchor.y;
        void this.plugin.saveSettings();
    }

    private buildSnapshot(): DotBridgeSnapshot {
        const sortedModes = Array.from(this.modes.values())
            .sort((a, b) => a.order - b.order)
            .map((mode) => ({
                id: mode.id,
                label: mode.label,
                icon: mode.icon,
                order: mode.order,
                hasPanel: Boolean(mode.panel),
                inputPlaceholder: mode.panel?.inputPlaceholder,
                submitLabel: mode.panel?.submitLabel,
                emptyListText: mode.panel?.emptyListText,
            }));

        const itemsByMode: Record<string, DotQueueItem[]> = {};
        let combinedState: DotActivityState = "idle";
        let maxProgress = 0;
        let totalUnread = 0;
        let stageLabel = "";

        this.activityByMode.forEach((act, modeId) => {
            if (act.items) {
                itemsByMode[modeId] = act.items;
            }
            totalUnread += Math.max(0, act.unreadCount);

            if (act.state === "running") {
                combinedState = "running";
                maxProgress = Math.max(maxProgress, act.progress);
                if (act.stageLabel) {
                    stageLabel = act.stageLabel;
                }
            } else if (act.state === "ready" && combinedState !== "running") {
                combinedState = "ready";
                maxProgress = 100;
            } else if (act.state === "error" && combinedState === "idle") {
                combinedState = "error";
            }
        });

        return {
            modes: sortedModes,
            activity: {
                state: combinedState,
                progress: maxProgress,
                unreadCount: totalUnread,
                stageLabel,
            },
            itemsByMode,
            appearance: {
                dotSize: this.plugin.settings.assistantDot.dotSize,
                opacity: this.plugin.settings.assistantDot.opacity,
            },
        };
    }

    private broadcastSnapshot(): void {
        if (this.sseClients.size === 0) {
            return;
        }
        const payload = `data: ${JSON.stringify(this.buildSnapshot())}\n\n`;
        this.sseClients.forEach((client) => {
            try {
                client.write(payload);
            } catch {
                this.sseClients.delete(client);
            }
        });
    }
}
