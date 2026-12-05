import type { ChildProcess } from "child_process";
import type * as ChildProcessMod from "child_process";
import type * as FsPromisesMod from "fs/promises";
import type * as PathMod from "path";
import { Platform, requestUrl } from "obsidian";
import { lazyNodeModule } from "../../utils/nodeModules";
import type { LlmSettings } from "./settings";

const childProcess = lazyNodeModule<typeof ChildProcessMod>("child_process");
const fs = lazyNodeModule<typeof FsPromisesMod>("fs/promises");
const path = lazyNodeModule<typeof PathMod>("path");
const spawn = (
    command: string,
    args: readonly string[],
    options?: ChildProcessMod.SpawnOptions,
): ChildProcess => childProcess.spawn(command, args, options ?? {});

export interface LlmTestResult {
    ok: boolean;
    message: string;
}

export type ChatContentPart =
    | { type: "text"; text: string }
    | { type: "image_url"; image_url: { url: string } };

export interface ChatMessage {
    role: "system" | "user" | "assistant";
    content: string | ChatContentPart[];
}

export function killProcessTree(
    child: ChildProcess | null | undefined,
    forceTree = false,
): Promise<void> {
    if (!child) {
        return Promise.resolve();
    }
    if (!forceTree && (child.killed || child.exitCode !== null)) {
        return Promise.resolve();
    }

    return new Promise((resolve) => {
        const pid = child.pid;
        if (!pid) {
            try {
                child.kill();
            } catch {
                // Ignore.
            }
            resolve();
            return;
        }

        if (process.platform === "win32") {
            const killer = spawn("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true });
            killer.on("error", () => {
                try {
                    child.kill("SIGKILL");
                } catch {
                    // Ignore.
                }
                resolve();
            });
            killer.on("close", () => resolve());
            return;
        }

        const signalGroup = (signal: NodeJS.Signals): boolean => {
            try {
                process.kill(-pid, signal);
                return true;
            } catch {
                try {
                    child.kill(signal);
                    return true;
                } catch {
                    return false;
                }
            }
        };

        if (!signalGroup("SIGTERM")) {
            resolve();
            return;
        }

        if (child.exitCode !== null) {
            setTimeout(() => {
                signalGroup("SIGKILL");
                resolve();
            }, 300);
            return;
        }

        const timer = setTimeout(() => {
            if (child.exitCode === null) {
                signalGroup("SIGKILL");
            }
            resolve();
        }, 1200);

        child.once("exit", () => {
            clearTimeout(timer);
            resolve();
        });
    });
}

async function fileExists(filePath: string): Promise<boolean> {
    if (!filePath) {
        return false;
    }
    try {
        await fs.access(filePath);
        return true;
    } catch {
        return false;
    }
}

function runQuickCommand(
    command: string,
    args: string[],
    timeoutMs = 8000,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
    return new Promise((resolve) => {
        const child = spawn(command, args, {
            windowsHide: true,
            stdio: ["ignore", "pipe", "pipe"],
        });

        let stdout = "";
        let stderr = "";
        let settled = false;

        const timer = setTimeout(() => {
            if (!settled) {
                settled = true;
                void killProcessTree(child, true);
                resolve({ code: null, stdout, stderr: `${stderr}\nCommand timed out.`.trim() });
            }
        }, timeoutMs);

        child.stdout?.on("data", (chunk: Buffer) => {
            stdout += chunk.toString("utf8");
        });
        child.stderr?.on("data", (chunk: Buffer) => {
            stderr += chunk.toString("utf8");
        });

        child.on("error", (err) => {
            if (settled) {
                return;
            }
            settled = true;
            clearTimeout(timer);
            resolve({ code: -1, stdout, stderr: formatSpawnError(command, err) });
        });

        child.on("close", (code) => {
            if (settled) {
                return;
            }
            settled = true;
            clearTimeout(timer);
            resolve({ code, stdout, stderr });
        });
    });
}

export function formatSpawnError(command: string, err: unknown): string {
    const code = (err as { code?: string } | null)?.code;
    if (code === "ENOENT") {
        return `Executable not found: "${command}". Use Browse to select the full .exe path or add it to Windows PATH.`;
    }
    if (code === "EACCES" || code === "EPERM") {
        return `Permission denied executing "${command}". Check file permissions or antivirus settings.`;
    }
    return err instanceof Error ? err.message : String(err);
}

export function resolveServerEndpoint(
    rawUrl: string,
    defaultUrl: string,
    defaultPort: string,
): { host: string; port: string; baseUrl: string } {
    const fallback = new URL(defaultUrl);
    try {
        const parsed = new URL(rawUrl.trim() || defaultUrl);
        const host = parsed.hostname || fallback.hostname;
        const port = parsed.port || defaultPort;
        return {
            host,
            port,
            baseUrl: `${parsed.protocol}//${host}:${port}`,
        };
    } catch {
        return {
            host: fallback.hostname,
            port: defaultPort,
            baseUrl: defaultUrl,
        };
    }
}

export async function isLlamaServerHealthy(baseUrl: string): Promise<boolean> {
    const healthUrl = `${baseUrl.replace(/\/+$/, "")}/health`;
    try {
        const res = await requestUrl({ url: healthUrl, method: "GET", throw: false });
        return res.status === 200;
    } catch {
        return false;
    }
}

export function buildLlamaServerArgs(
    settings: LlmSettings,
    host: string,
    port: string,
    includeVision: boolean,
): string[] {
    const args = [
        "-m",
        settings.llamaModelPath,
        "--host",
        host,
        "--port",
        port,
        "-ngl",
        String(settings.llamaNgl),
        "-c",
        String(settings.llamaContextSize),
        "-t",
        String(settings.llamaThreads),
    ];

    if (settings.llamaFlashAttn) {
        args.push("-fa", "on");
    }

    if (settings.llamaKvCacheQuant) {
        args.push("--cache-type-k", "q8_0", "--cache-type-v", "q8_0");
    }

    if (includeVision && settings.llamaMmprojPath.trim()) {
        args.push("--mmproj", settings.llamaMmprojPath.trim());
    }

    if (settings.llamaMtpMode === "separate" && settings.llamaMtpModelPath) {
        args.push(
            "-md",
            settings.llamaMtpModelPath,
            "--spec-type",
            "draft-mtp",
            "--spec-draft-ngl",
            String(settings.llamaNgl),
            "--spec-draft-n-max",
            String(settings.llamaMtpMax),
        );
    } else if (settings.llamaMtpMode === "builtin") {
        args.push(
            "--spec-type",
            "draft-mtp",
            "--spec-draft-n-max",
            String(settings.llamaMtpMax),
        );
    }

    return args;
}

export async function testLlamaServer(
    settings: LlmSettings,
    requireVision = false,
): Promise<LlmTestResult> {
    const checks: string[] = [];

    if (Platform.isDesktopApp && settings.llamaServerAutoManage) {
        if (!settings.llamaServerPath) {
            return { ok: false, message: "llama-server executable path is empty." };
        }
        const ver = await runQuickCommand(settings.llamaServerPath, ["--version"]);
        if (ver.code !== 0) {
            return { ok: false, message: `llama-server failed: ${ver.stderr.trim() || `exit ${String(ver.code)}`}` };
        }
        checks.push("llama-server binary OK");

        if (!(await fileExists(settings.llamaModelPath))) {
            return { ok: false, message: `Main GGUF model not found: ${settings.llamaModelPath || "(empty)"}` };
        }
        checks.push(`model=${path.basename(settings.llamaModelPath)}`);

        if (settings.llamaMtpMode === "separate") {
            if (!(await fileExists(settings.llamaMtpModelPath))) {
                return {
                    ok: false,
                    message: `Separate MTP GGUF not found: ${settings.llamaMtpModelPath || "(empty)"}`,
                };
            }
            checks.push(`MTP=${path.basename(settings.llamaMtpModelPath)} (n-max ${settings.llamaMtpMax})`);
        } else if (settings.llamaMtpMode === "builtin") {
            checks.push(`built-in MTP (n-max ${settings.llamaMtpMax})`);
        }
        if (settings.llamaKvCacheQuant) {
            checks.push("KV q8_0");
        }
        if (settings.llamaMmprojPath.trim()) {
            if (!(await fileExists(settings.llamaMmprojPath))) {
                return { ok: false, message: `mmproj GGUF not found: ${settings.llamaMmprojPath}` };
            }
            checks.push(`mmproj=${path.basename(settings.llamaMmprojPath)}`);
        } else if (requireVision) {
            return { ok: false, message: "Vision is required, but mmproj GGUF path is empty in WOP → LLM." };
        }
        return { ok: true, message: checks.join(" • ") };
    }

    const endpoint = `${settings.llamaServerUrl.replace(/\/+$/, "")}/health`;
    const res = await requestUrl({ url: endpoint, method: "GET", throw: false });
    if (res.status === 200) {
        return { ok: true, message: `External llama-server healthy at ${settings.llamaServerUrl}.` };
    }
    return { ok: false, message: `llama-server health check failed (HTTP ${res.status}) at ${endpoint}.` };
}

export async function startManagedLlamaServer(
    settings: LlmSettings,
    endpoint: { host: string; port: string; baseUrl: string },
    options: {
        includeVision?: boolean;
        isCancelled?: () => boolean;
        onSpawn?: (proc: ChildProcess) => void;
        onExit?: (proc: ChildProcess) => void;
    } = {},
): Promise<ChildProcess> {
    if (!settings.llamaModelPath.trim()) {
        throw new Error("Configure the main GGUF model path in WOP → LLM settings.");
    }
    if (settings.llamaMtpMode === "separate" && !settings.llamaMtpModelPath.trim()) {
        throw new Error("Configure the separate MTP GGUF path in WOP → LLM settings.");
    }

    const args = buildLlamaServerArgs(
        settings,
        endpoint.host,
        endpoint.port,
        Boolean(options.includeVision && settings.llamaMmprojPath.trim()),
    );
    const serverProc = spawn(settings.llamaServerPath, args, {
        windowsHide: true,
        stdio: ["ignore", "ignore", "pipe"],
        detached: process.platform !== "win32",
    });
    options.onSpawn?.(serverProc);

    let stderrTail = "";
    serverProc.stderr?.on("data", (chunk: Buffer) => {
        stderrTail = (stderrTail + chunk.toString("utf8")).slice(-600);
    });

    let exitedEarly = false;
    let spawnErrorMsg = "";
    serverProc.on("error", (err) => {
        exitedEarly = true;
        spawnErrorMsg = formatSpawnError(settings.llamaServerPath, err);
        options.onExit?.(serverProc);
    });
    serverProc.on("exit", () => {
        exitedEarly = true;
        options.onExit?.(serverProc);
    });

    const deadline = Date.now() + 90000;
    while (Date.now() < deadline) {
        if (options.isCancelled?.()) {
            options.onExit?.(serverProc);
            await killProcessTree(serverProc, true);
            throw new Error("LLM request cancelled.");
        }
        if (exitedEarly) {
            throw new Error(spawnErrorMsg || `llama-server exited during startup: ${stderrTail}`);
        }
        if (await isLlamaServerHealthy(endpoint.baseUrl)) {
            return serverProc;
        }
        await new Promise((resolve) => setTimeout(resolve, 500));
    }

    options.onExit?.(serverProc);
    await killProcessTree(serverProc, true);
    throw new Error(`Timed out waiting for llama-server to become healthy: ${stderrTail}`);
}

export async function withLlamaServer<T>(
    settings: LlmSettings,
    options: {
        includeVision?: boolean;
        isCancelled?: () => boolean;
        onSpawn?: (proc: ChildProcess) => void;
        onExit?: (proc: ChildProcess) => void;
    },
    fn: (baseUrl: string) => Promise<T>,
): Promise<T> {
    let managedServer: ChildProcess | null = null;
    const managedEndpoint = Platform.isDesktopApp && settings.llamaServerAutoManage
        ? resolveServerEndpoint(settings.llamaServerUrl, "http://127.0.0.1:8080", "8080")
        : null;
    const effectiveBaseUrl = managedEndpoint
        ? managedEndpoint.baseUrl
        : settings.llamaServerUrl.replace(/\/+$/, "");

    try {
        if (managedEndpoint && !(await isLlamaServerHealthy(managedEndpoint.baseUrl))) {
            managedServer = await startManagedLlamaServer(settings, managedEndpoint, options);
        }
        return await fn(effectiveBaseUrl);
    } finally {
        if (managedServer) {
            options.onExit?.(managedServer);
            await killProcessTree(managedServer, true);
        }
    }
}

export async function callLlamaChat(
    baseUrl: string,
    messages: ChatMessage[],
    options: { temperature?: number; maxTokens?: number; disableThinking?: boolean } = {},
): Promise<string> {
    const endpoint = `${baseUrl.replace(/\/+$/, "")}/v1/chat/completions`;
    const payload: Record<string, unknown> = {
        temperature: options.temperature ?? 0.2,
        messages,
    };
    if (options.maxTokens !== undefined) {
        payload.max_tokens = options.maxTokens;
    }
    if (options.disableThinking) {
        payload.chat_template_kwargs = { enable_thinking: false };
    }

    const response = await requestUrl({
        url: endpoint,
        method: "POST",
        headers: {
            "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
    });

    const data = response.json as {
        choices?: Array<{ message?: { content?: string } }>;
    };
    return data.choices?.[0]?.message?.content ?? "";
}
