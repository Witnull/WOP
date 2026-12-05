import type * as CryptoMod from "crypto";
import type * as HttpMod from "http";
import { App, Notice, Platform } from "obsidian";
import { lazyNodeModule } from "../../utils/nodeModules";

const crypto = lazyNodeModule<typeof CryptoMod>("crypto");
const http = lazyNodeModule<typeof HttpMod>("http");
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
    showInactive?: () => void;
    hide: () => void;
    focus: () => void;
    restore: () => void;
    isMinimized: () => boolean;
    isDestroyed: () => boolean;
    destroy: () => void;
    getTitle?: () => string;
    isAlwaysOnTop?: () => boolean;
    setAlwaysOnTop: (flag: boolean, level?: string) => void;
    setBounds: (bounds: ElectronBounds) => void;
    setSize?: (width: number, height: number) => void;
    setMinimumSize?: (width: number, height: number) => void;
    setMaximumSize?: (width: number, height: number) => void;
    setPosition?: (x: number, y: number) => void;
    getBounds: () => ElectronBounds;
    setOpacity?: (opacity: number) => void;
    setResizable?: (resizable: boolean) => void;
    on: (event: string, listener: (...args: unknown[]) => void) => void;
    removeListener?: (event: string, listener: (...args: unknown[]) => void) => void;
}

interface ElectronBrowserWindowConstructorLike {
    new (options: Record<string, unknown>): ElectronBrowserWindowLike;
    getAllWindows?: () => ElectronBrowserWindowLike[];
}

interface ElectronScreenLike {
    getPrimaryDisplay: () => { workArea: ElectronBounds };
    getDisplayMatching?: (bounds: ElectronBounds) => { workArea: ElectronBounds };
    getAllDisplays?: () => Array<{ workArea: ElectronBounds }>;
    getCursorScreenPoint?: () => { x: number; y: number };
}

interface ElectronRemoteLike {
    BrowserWindow: ElectronBrowserWindowConstructorLike;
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
const DOT_WINDOW_PADDING = 28;
const MAX_POST_BODY_BYTES = 64 * 1024;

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
        const wasAlwaysOnTop = mainWin.isAlwaysOnTop?.() ?? false;
        // Brief always-on-top pulse bypasses Windows foreground lock.
        mainWin.setAlwaysOnTop(true);
        mainWin.focus();
        mainWin.setAlwaysOnTop(wasAlwaysOnTop);
    } catch {
        window.focus();
    }
}

export class AssistantDotModule {
    private readonly plugin: AssistantDotPluginApi;
    private readonly modes = new Map<string, AssistantDotMode>();
    private readonly activityByMode = new Map<string, DotActivityUpdate>();
    private readonly sseClients = new Set<HttpMod.ServerResponse>();
    private readonly bridgeToken = crypto.randomBytes(16).toString("hex");

    private server: HttpMod.Server | null = null;
    private serverStartPromise: Promise<void> | null = null;
    private bridgePort = 0;
    private dotWindow: ElectronBrowserWindowLike | null = null;
    private isExpanded = false;
    private collapsedAnchor: { x: number; y: number } | null = null;
    private dragGrabOffset: { x: number; y: number } | null = null;
    private dragRemote: ElectronRemoteLike | null = null;
    private dragDisplays: ElectronBounds[] = [];
    private destroyed = false;
    private startSeq = 0;

    private readonly boundBeforeUnload = (): void => {
        this.destroyed = true;
        this.startSeq += 1;
        this.destroyDotWindow();
        this.stopBridgeServer();
    };

    constructor(plugin: AssistantDotPluginApi) {
        this.plugin = plugin;
    }

    register(): void {
        this.destroyed = false;
        window.addEventListener("beforeunload", this.boundBeforeUnload);

        this.plugin.addCommand({
            id: "wop-assistant-dot-toggle",
            name: "Assistant dot: Toggle floating dot",
            callback: () => {
                this.plugin.settings.assistantDot.enabled = !this.plugin.settings.assistantDot.enabled;
                void this.plugin.saveSettings().catch((err) => {
                    console.error("[WOP AssistantDot] Failed to save settings:", err);
                });
                this.applySettings();
            },
        });

        this.plugin.addCommand({
            id: "wop-assistant-dot-reset-position",
            name: "Assistant dot: Reset position",
            callback: () => {
                this.plugin.settings.assistantDot.posX = null;
                this.plugin.settings.assistantDot.posY = null;
                void this.plugin.saveSettings().catch((err) => {
                    console.error("[WOP AssistantDot] Failed to save settings:", err);
                });
                this.resetPosition();
            },
        });

        if (this.plugin.settings.assistantDot.enabled) {
            this.launchDotWindow();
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
            this.startSeq += 1;
            this.destroyDotWindow();
            this.stopBridgeServer();
            return;
        }

        if (!this.dotWindow || this.dotWindow.isDestroyed()) {
            this.launchDotWindow();
            return;
        }

        this.dotWindow.setAlwaysOnTop(cfg.alwaysOnTop, "floating");
        if (!this.isExpanded) {
            const side = this.getCollapsedWindowSize();
            const bounds = this.dotWindow.getBounds();
            const clamped = this.clampBoundsToWorkArea(bounds.x, bounds.y, side, side);
            this.collapsedAnchor = { x: clamped.x, y: clamped.y };
            this.setWindowBounds(this.dotWindow, clamped);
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
        const rawX = workArea.x + workArea.width - side - 24;
        const rawY = workArea.y + workArea.height - side - 24;
        const clamped = this.clampBoundsToWorkArea(rawX, rawY, side, side, remote);
        this.collapsedAnchor = { x: clamped.x, y: clamped.y };
        this.isExpanded = false;
        this.setWindowBounds(this.dotWindow, clamped);
        this.broadcastSseEvent("collapse", "{}");
        this.broadcastSnapshot();
    }

    destroy(): void {
        this.destroyed = true;
        this.startSeq += 1;
        this.stopDragPolling();
        window.removeEventListener("beforeunload", this.boundBeforeUnload);
        this.destroyDotWindow();
        this.stopBridgeServer();
    }

    private getCollapsedWindowSize(): number {
        return this.plugin.settings.assistantDot.dotSize + DOT_WINDOW_PADDING;
    }

    private getDotWindowTag(): string {
        const vaultName = this.plugin.app.vault.getName?.() || "default";
        return `wop-assistant-dot:${vaultName}`;
    }

    private launchDotWindow(): void {
        void this.startDotWindow().catch((err) => {
            console.error("[WOP AssistantDot] Failed to start floating dot window:", err);
        });
    }

    private destroyZombieDotWindows(remote: ElectronRemoteLike): void {
        const tag = this.getDotWindowTag();
        const allWindows = remote.BrowserWindow.getAllWindows?.() ?? [];
        for (const win of allWindows) {
            try {
                if (!win.isDestroyed() && win.getTitle?.() === tag) {
                    win.destroy();
                }
            } catch {
                // Ignore windows already closing or inaccessible.
            }
        }
    }

    private setWindowBounds(win: ElectronBrowserWindowLike, bounds: ElectronBounds): void {
        const x = Math.round(bounds.x);
        const y = Math.round(bounds.y);
        const width = Math.round(bounds.width);
        const height = Math.round(bounds.height);
        try {
            win.setResizable?.(true);
            win.setMinimumSize?.(width, height);
            win.setMaximumSize?.(width, height);
            win.setBounds({ x, y, width, height });
        } finally {
            try {
                if (!win.isDestroyed()) {
                    win.setResizable?.(false);
                }
            } catch {
                // Ignore if window was destroyed mid-resize.
            }
        }
    }

    private clampBoundsToWorkArea(
        x: number,
        y: number,
        width: number,
        height: number,
        remote?: ElectronRemoteLike | null,
    ): ElectronBounds {
        const roundedWidth = Math.round(width);
        const roundedHeight = Math.round(height);
        const roundedX = Math.round(x);
        const roundedY = Math.round(y);
        const resolvedRemote = remote ?? getElectronRemote(window);
        if (!resolvedRemote) {
            return { x: roundedX, y: roundedY, width: roundedWidth, height: roundedHeight };
        }

        const targetRect: ElectronBounds = {
            x: roundedX,
            y: roundedY,
            width: roundedWidth,
            height: roundedHeight,
        };

        let workArea: ElectronBounds | null = null;
        try {
            workArea = resolvedRemote.screen.getDisplayMatching?.(targetRect)?.workArea ?? null;
        } catch {
            workArea = null;
        }

        if (!workArea) {
            try {
                const allDisplays = resolvedRemote.screen.getAllDisplays?.() ?? [];
                const centerX = roundedX + roundedWidth / 2;
                const centerY = roundedY + roundedHeight / 2;
                const containing = allDisplays.find((d) => {
                    const wa = d.workArea;
                    return centerX >= wa.x && centerX <= wa.x + wa.width && centerY >= wa.y && centerY <= wa.y + wa.height;
                });
                workArea = containing?.workArea ?? resolvedRemote.screen.getPrimaryDisplay().workArea;
            } catch {
                workArea = null;
            }
        }

        if (!workArea) {
            return targetRect;
        }

        const maxX = workArea.x + Math.max(0, workArea.width - roundedWidth);
        const maxY = workArea.y + Math.max(0, workArea.height - roundedHeight);
        return {
            x: Math.max(workArea.x, Math.min(roundedX, maxX)),
            y: Math.max(workArea.y, Math.min(roundedY, maxY)),
            width: roundedWidth,
            height: roundedHeight,
        };
    }

    private async startDotWindow(): Promise<void> {
        const seq = ++this.startSeq;
        if (this.destroyed || !this.plugin.settings.assistantDot.enabled || !Platform.isDesktopApp) {
            return;
        }

        const remote = getElectronRemote(window);
        if (!remote) {
            new Notice("Assistant dot requires Obsidian desktop with Electron remote access.");
            return;
        }

        await this.ensureBridgeServer();
        if (this.destroyed || seq !== this.startSeq || !this.plugin.settings.assistantDot.enabled) {
            return;
        }

        this.destroyDotWindow();
        this.destroyZombieDotWindows(remote);

        const side = this.getCollapsedWindowSize();
        const workArea = remote.screen.getPrimaryDisplay().workArea;
        const rawX = this.plugin.settings.assistantDot.posX ?? (workArea.x + workArea.width - side - 24);
        const rawY = this.plugin.settings.assistantDot.posY ?? (workArea.y + workArea.height - side - 24);
        const clamped = this.clampBoundsToWorkArea(rawX, rawY, side, side, remote);
        this.collapsedAnchor = { x: clamped.x, y: clamped.y };
        this.isExpanded = false;

        const win = new remote.BrowserWindow({
            title: this.getDotWindowTag(),
            x: clamped.x,
            y: clamped.y,
            width: clamped.width,
            height: clamped.height,
            minWidth: clamped.width,
            minHeight: clamped.height,
            maxWidth: clamped.width,
            maxHeight: clamped.height,
            show: false,
            frame: false,
            thickFrame: false,
            transparent: true,
            alwaysOnTop: this.plugin.settings.assistantDot.alwaysOnTop,
            skipTaskbar: true,
            resizable: false,
            hasShadow: false,
            focusable: true,
            webPreferences: {
                backgroundThrottling: false,
                contextIsolation: true,
                nodeIntegration: false,
            },
        });

        win.setAlwaysOnTop(this.plugin.settings.assistantDot.alwaysOnTop, "floating");
        win.on("closed", () => {
            if (this.dotWindow === win) {
                this.dotWindow = null;
                this.isExpanded = false;
            }
        });

        this.dotWindow = win;
        const dotUrl = `http://127.0.0.1:${this.bridgePort}/?token=${encodeURIComponent(this.bridgeToken)}`;
        try {
            await win.loadURL(dotUrl);
        } catch (err) {
            if (!win.isDestroyed()) {
                try {
                    win.destroy();
                } catch {
                    // Ignore cleanup errors.
                }
            }
            if (this.dotWindow === win) {
                this.dotWindow = null;
            }
            throw err;
        }

        if (this.destroyed || seq !== this.startSeq || !this.plugin.settings.assistantDot.enabled) {
            if (!win.isDestroyed()) {
                try {
                    win.destroy();
                } catch {
                    // Ignore cleanup errors.
                }
            }
            if (this.dotWindow === win) {
                this.dotWindow = null;
            }
            return;
        }

        if (!win.isDestroyed()) {
            if (typeof win.showInactive === "function") {
                win.showInactive();
            } else {
                win.show();
            }
        }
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
        if (this.serverStartPromise) {
            return this.serverStartPromise;
        }

        const startPromise = new Promise<void>((resolve, reject) => {
            const server = http.createServer((req, res) => {
                this.handleBridgeRequest(req, res);
            });
            server.on("error", (err) => {
                if (this.serverStartPromise === startPromise) {
                    this.serverStartPromise = null;
                }
                reject(err);
            });
            server.listen(0, "127.0.0.1", () => {
                if (this.serverStartPromise === startPromise) {
                    this.serverStartPromise = null;
                }
                if (this.destroyed || !this.plugin.settings.assistantDot.enabled) {
                    try {
                        server.close();
                    } catch {
                        // Ignore close errors.
                    }
                    resolve();
                    return;
                }
                const address = server.address();
                if (address && typeof address !== "string") {
                    this.bridgePort = address.port;
                    this.server = server;
                    resolve();
                } else {
                    try {
                        server.close();
                    } catch {
                        // Ignore close errors.
                    }
                    reject(new Error("Could not bind assistant dot bridge port."));
                }
            });
        });

        this.serverStartPromise = startPromise;
        return startPromise;
    }

    private stopBridgeServer(): void {
        this.serverStartPromise = null;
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

    private handleBridgeRequest(req: HttpMod.IncomingMessage, res: HttpMod.ServerResponse): void {
        req.on("error", () => {
            // Ignore aborted client connections.
        });
        res.on("error", () => {
            this.sseClients.delete(res);
        });

        let parsedUrl: URL;
        try {
            parsedUrl = new URL(req.url ?? "/", `http://127.0.0.1:${this.bridgePort}`);
        } catch {
            res.writeHead(400);
            res.end("Bad request");
            return;
        }

        const headerToken = req.headers["x-wop-token"];
        const queryToken = parsedUrl.searchParams.get("token");
        if (headerToken !== this.bridgeToken && queryToken !== this.bridgeToken) {
            res.writeHead(403);
            res.end("Forbidden");
            return;
        }

        if (req.method === "GET" && parsedUrl.pathname === "/") {
            const bridgeUrl = `http://127.0.0.1:${this.bridgePort}`;
            const html = buildFloatingDotHtml(bridgeUrl, this.bridgeToken);
            res.writeHead(200, {
                "Content-Type": "text/html; charset=utf-8",
                "Cache-Control": "no-store",
            });
            res.end(html);
            return;
        }

        if (req.method === "GET" && parsedUrl.pathname === "/state") {
            res.writeHead(200, {
                "Content-Type": "application/json",
                "Cache-Control": "no-store",
            });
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
            let byteLength = 0;
            let tooLarge = false;

            req.on("data", (chunk: Buffer | string) => {
                if (tooLarge) {
                    return;
                }
                const chunkBytes = Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(chunk);
                byteLength += chunkBytes;
                if (byteLength > MAX_POST_BODY_BYTES) {
                    tooLarge = true;
                    res.writeHead(413);
                    res.end("Payload too large");
                    req.destroy();
                    return;
                }
                raw += chunk.toString();
            });
            req.on("end", () => {
                if (tooLarge) {
                    return;
                }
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

    private runModeCallback(label: string, fn: () => void | Promise<void>): void {
        try {
            const result = fn();
            if (result && typeof (result as Promise<void>).catch === "function") {
                void (result as Promise<void>).catch((err) => {
                    console.error(`[WOP AssistantDot] ${label} failed:`, err);
                });
            }
        } catch (err) {
            console.error(`[WOP AssistantDot] ${label} failed:`, err);
        }
    }

    private dispatchBridgeAction(pathname: string, payload: Record<string, unknown>): void {
        if (pathname === "/ui/expand") {
            this.setDotExpanded(Boolean(payload.expanded));
            return;
        }

        if (pathname === "/ui/drag-start") {
            const offsetX = typeof payload.offsetX === "number" && Number.isFinite(payload.offsetX)
                ? payload.offsetX
                : undefined;
            const offsetY = typeof payload.offsetY === "number" && Number.isFinite(payload.offsetY)
                ? payload.offsetY
                : undefined;
            this.startDragPolling(offsetX, offsetY);
            return;
        }

        if (pathname === "/ui/drag") {
            if (!this.updateDotFromCursor()) {
                if (
                    typeof payload.x === "number"
                    && typeof payload.y === "number"
                    && Number.isFinite(payload.x)
                    && Number.isFinite(payload.y)
                ) {
                    this.moveDotTo(payload.x, payload.y);
                } else {
                    const dx = Number(payload.dx) || 0;
                    const dy = Number(payload.dy) || 0;
                    this.dragDotBy(dx, dy);
                }
            }
            return;
        }

        if (pathname === "/ui/drag-end") {
            this.stopDragPolling();
            if (payload.persist !== false) {
                this.persistDotPosition();
            }
            return;
        }

        const modeId = typeof payload.modeId === "string" ? payload.modeId : "";
        const mode = this.modes.get(modeId);
        if (!mode) {
            return;
        }

        if (pathname === "/mode/trigger" && mode.onTrigger) {
            const trigger = mode.onTrigger;
            this.runModeCallback(`Mode "${mode.id}" onTrigger`, () => trigger());
            return;
        }

        if (pathname === "/mode/submit" && mode.panel) {
            const value = typeof payload.value === "string" ? payload.value : "";
            const panel = mode.panel;
            this.runModeCallback(`Mode "${mode.id}" onSubmit`, () => panel.onSubmit(value));
            return;
        }

        if (pathname === "/mode/item" && mode.panel) {
            const itemId = typeof payload.itemId === "string" ? payload.itemId : "";
            const panel = mode.panel;
            this.runModeCallback(`Mode "${mode.id}" onItemClick`, () => panel.onItemClick(itemId));
            return;
        }

        if (pathname === "/mode/retry" && mode.panel?.onItemRetry) {
            const itemId = typeof payload.itemId === "string" ? payload.itemId : "";
            const retry = mode.panel.onItemRetry;
            this.runModeCallback(`Mode "${mode.id}" onItemRetry`, () => retry(itemId));
        }
    }

    private setDotExpanded(expanded: boolean): void {
        if (!this.dotWindow || this.dotWindow.isDestroyed()) {
            return;
        }
        if (expanded && this.isExpanded) {
            return;
        }

        const remote = getElectronRemote(window);
        const current = this.dotWindow.getBounds();
        const side = this.getCollapsedWindowSize();

        if (expanded) {
            this.stopDragPolling();
            this.collapsedAnchor = { x: current.x, y: current.y };
            const workArea = remote?.screen.getDisplayMatching?.(current)?.workArea
                ?? remote?.screen.getPrimaryDisplay().workArea
                ?? { x: 0, y: 0, width: 1920, height: 1080 };

            // Anchor expansion toward screen center so the card never clips off-screen.
            let nextX = current.x;
            let nextY = current.y;
            if (current.x + EXPANDED_WIDTH > workArea.x + workArea.width) {
                nextX = current.x + side - EXPANDED_WIDTH;
            }
            if (current.y + EXPANDED_HEIGHT > workArea.y + workArea.height) {
                nextY = current.y + side - EXPANDED_HEIGHT;
            }

            const clamped = this.clampBoundsToWorkArea(nextX, nextY, EXPANDED_WIDTH, EXPANDED_HEIGHT, remote);
            this.isExpanded = true;
            this.setWindowBounds(this.dotWindow, clamped);
            this.dotWindow.focus();
        } else {
            const anchor = this.collapsedAnchor ?? { x: current.x, y: current.y };
            const clamped = this.clampBoundsToWorkArea(anchor.x, anchor.y, side, side, remote);
            this.collapsedAnchor = { x: clamped.x, y: clamped.y };
            this.isExpanded = false;
            this.setWindowBounds(this.dotWindow, clamped);
        }
    }

    private startDragPolling(offsetX?: number, offsetY?: number): void {
        this.stopDragPolling();
        if (!this.dotWindow || this.dotWindow.isDestroyed() || this.isExpanded) {
            return;
        }
        const remote = getElectronRemote(window);
        const cursor = remote?.screen.getCursorScreenPoint?.();
        if (!remote || !cursor) {
            return;
        }

        const side = this.getCollapsedWindowSize();
        if (offsetX !== undefined && offsetY !== undefined) {
            this.dragGrabOffset = {
                x: Math.max(0, Math.min(side, Math.round(offsetX))),
                y: Math.max(0, Math.min(side, Math.round(offsetY))),
            };
        } else {
            const bounds = this.dotWindow.getBounds();
            this.dragGrabOffset = {
                x: cursor.x - bounds.x,
                y: cursor.y - bounds.y,
            };
        }

        // Cache remote & display workAreas once so each drag tick does minimal IPC.
        this.dragRemote = remote;
        try {
            const all = remote.screen.getAllDisplays?.() ?? [];
            this.dragDisplays = all.length > 0
                ? all.map((d) => d.workArea)
                : [remote.screen.getPrimaryDisplay().workArea];
        } catch {
            this.dragDisplays = [];
        }

        // Move immediately; subsequent updates are driven by the visible dotWindow's
        // rAF-paced /ui/drag requests so dragging never freezes when Obsidian is minimized.
        this.updateDotFromCursor();
    }

    private stopDragPolling(): void {
        this.dragGrabOffset = null;
        this.dragRemote = null;
        this.dragDisplays = [];
    }

    private clampToCachedDisplays(x: number, y: number, side: number): { x: number; y: number } {
        const rx = Math.round(x);
        const ry = Math.round(y);
        if (this.dragDisplays.length === 0) {
            return { x: rx, y: ry };
        }
        const cx = rx + side / 2;
        const cy = ry + side / 2;
        const workArea =
            this.dragDisplays.find((wa) => cx >= wa.x && cx <= wa.x + wa.width && cy >= wa.y && cy <= wa.y + wa.height)
            ?? this.dragDisplays[0]!;
        const maxX = workArea.x + Math.max(0, workArea.width - side);
        const maxY = workArea.y + Math.max(0, workArea.height - side);
        return {
            x: Math.max(workArea.x, Math.min(rx, maxX)),
            y: Math.max(workArea.y, Math.min(ry, maxY)),
        };
    }

    private updateDotFromCursor(): boolean {
        if (!this.dragGrabOffset || !this.dotWindow || this.dotWindow.isDestroyed() || this.isExpanded) {
            return false;
        }
        const cursor = (this.dragRemote ?? getElectronRemote(window))?.screen.getCursorScreenPoint?.();
        if (!cursor) {
            return false;
        }
        const side = this.getCollapsedWindowSize();
        const clamped = this.clampToCachedDisplays(
            cursor.x - this.dragGrabOffset.x,
            cursor.y - this.dragGrabOffset.y,
            side,
        );
        if (
            this.collapsedAnchor
            && this.collapsedAnchor.x === clamped.x
            && this.collapsedAnchor.y === clamped.y
        ) {
            return true;
        }
        this.collapsedAnchor = { x: clamped.x, y: clamped.y };
        this.dotWindow.setBounds({
            x: clamped.x,
            y: clamped.y,
            width: side,
            height: side,
        });
        return true;
    }

    private moveDotTo(x: number, y: number): void {
        if (!this.dotWindow || this.dotWindow.isDestroyed() || this.isExpanded) {
            return;
        }
        const side = this.getCollapsedWindowSize();
        const clamped = this.clampBoundsToWorkArea(x, y, side, side);
        if (
            this.collapsedAnchor
            && this.collapsedAnchor.x === clamped.x
            && this.collapsedAnchor.y === clamped.y
        ) {
            return;
        }
        this.collapsedAnchor = { x: clamped.x, y: clamped.y };
        // Always pass explicit width/height via setBounds (never bare setPosition) to
        // prevent Electron's Windows DPI rounding bug from growing transparent windows.
        this.dotWindow.setBounds({
            x: clamped.x,
            y: clamped.y,
            width: side,
            height: side,
        });
    }

    private dragDotBy(dx: number, dy: number): void {
        if (!this.dotWindow || this.dotWindow.isDestroyed() || this.isExpanded) {
            return;
        }
        const bounds = this.dotWindow.getBounds();
        this.moveDotTo(bounds.x + dx, bounds.y + dy);
    }

    private persistDotPosition(): void {
        if (!this.collapsedAnchor) {
            return;
        }
        this.plugin.settings.assistantDot.posX = this.collapsedAnchor.x;
        this.plugin.settings.assistantDot.posY = this.collapsedAnchor.y;
        void this.plugin.saveSettings().catch((err) => {
            console.error("[WOP AssistantDot] Failed to save dot position:", err);
        });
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
                hasRetry: Boolean(mode.panel?.onItemRetry),
                unreadCount: Math.max(0, this.activityByMode.get(mode.id)?.unreadCount ?? 0),
                inputPlaceholder: mode.panel?.inputPlaceholder,
                submitLabel: mode.panel?.submitLabel,
                emptyListText: mode.panel?.emptyListText,
                emptyHistoryText: mode.panel?.emptyHistoryText,
            }));

        const itemsByMode: Record<string, DotQueueItem[]> = {};
        let combinedState: DotActivityState = "idle";
        let runningProgress = 0;
        let totalUnread = 0;
        let stageLabel = "";

        for (const [modeId, act] of this.activityByMode) {
            if (act.items) {
                itemsByMode[modeId] = act.items;
            }
            totalUnread += Math.max(0, act.unreadCount);

            if (act.state === "running") {
                combinedState = "running";
                runningProgress = Math.max(runningProgress, Math.max(0, Math.min(100, act.progress)));
                if (act.stageLabel) {
                    stageLabel = act.stageLabel;
                }
            } else if (act.state === "ready" && combinedState !== "running") {
                combinedState = "ready";
            } else if (act.state === "error" && combinedState === "idle") {
                combinedState = "error";
            }
        }

        const combinedProgress = combinedState === "running"
            ? runningProgress
            : combinedState === "ready" || combinedState === "error"
                ? 100
                : 0;

        return {
            modes: sortedModes,
            activity: {
                state: combinedState,
                progress: combinedProgress,
                unreadCount: totalUnread,
                stageLabel,
            },
            itemsByMode,
            appearance: {
                dotSize: this.plugin.settings.assistantDot.dotSize,
                opacity: this.plugin.settings.assistantDot.opacity,
            },
            isExpanded: this.isExpanded,
        };
    }

    private broadcastSseEvent(eventName: string, data: string): void {
        if (this.sseClients.size === 0) {
            return;
        }
        const payload = `event: ${eventName}\ndata: ${data}\n\n`;
        this.sseClients.forEach((client) => {
            try {
                client.write(payload);
            } catch {
                this.sseClients.delete(client);
            }
        });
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
