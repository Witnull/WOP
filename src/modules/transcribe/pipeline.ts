import { ChildProcess, SpawnOptions, spawn } from "child_process";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { Notice, requestUrl } from "obsidian";
import type { TranscribeSettings } from "./settings";
import type { TranscribeJobStatus, TranscriptSegment } from "./types";

const UTF8_SPAWN_ENV: NodeJS.ProcessEnv = {
    ...process.env,
    PYTHONUTF8: "1",
    PYTHONIOENCODING: "utf-8",
    LANG: "C.UTF-8",
    LC_ALL: "C.UTF-8",
};

export class PipelineCancelledError extends Error {
    constructor(message = "Transcription cancelled.") {
        super(message);
        this.name = "PipelineCancelledError";
    }
}

export function isPipelineCancelledError(err: unknown): boolean {
    return err instanceof PipelineCancelledError;
}

export interface PipelineProgressEvent {
    status: TranscribeJobStatus;
    progress: number;
    stageLabel: string;
    title?: string;
}

export interface CapturedFrameResult {
    tempFilePath: string;
    timestampSec: number;
    kind: string;
    caption: string;
}

export interface PipelineResult {
    title: string;
    segments: TranscriptSegment[];
    frames: CapturedFrameResult[];
}

export interface ExecutableTestResult {
    ok: boolean;
    message: string;
}

interface VideoMetadata {
    title: string;
    channel: string;
    tags: string[];
    description: string;
    initialPrompt: string;
}

interface AudioChunk {
    filePath: string;
    startSec: number;
    endSec: number;
    nominalStartSec: number;
    nominalEndSec: number;
}

interface RawFrameCandidate {
    filePath: string;
    timestampSec: number;
}

interface VlmTriageDecision {
    interesting: boolean;
    kind: string;
    caption: string;
}

const VALID_FRAME_KINDS = new Set(["plot", "diagram", "equation", "code", "slide", "concept"]);

export function formatTimestamp(seconds: number): string {
    const safe = Math.max(0, Math.floor(seconds));
    const hrs = Math.floor(safe / 3600);
    const mins = Math.floor((safe % 3600) / 60);
    const secs = safe % 60;
    const pad = (n: number): string => String(n).padStart(2, "0");
    return hrs > 0 ? `${pad(hrs)}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

export function parseHighlightedIds(rawText: string): Set<number> {
    const ids = new Set<number>();
    const cleaned = rawText
        .replace(/<think>[\s\S]*?<\/think>/gi, "")
        .replace(/<think>[\s\S]*$/gi, "")
        .replace(/```(?:json)?\s*/gi, "")
        .replace(/```/g, "")
        .trim();

    if (!cleaned) {
        return ids;
    }

    const parseArray = (candidate: string): number[] | null => {
        try {
            const parsed: unknown = JSON.parse(candidate);
            if (!Array.isArray(parsed)) {
                return null;
            }
            const valid: number[] = [];
            for (const item of parsed) {
                if (typeof item === "number") {
                    if (Number.isInteger(item) && item > 0) {
                        valid.push(item);
                    } else {
                        return null;
                    }
                } else if (typeof item === "string" && /^\s*\d+\s*$/.test(item)) {
                    const n = Number(item.trim());
                    if (Number.isInteger(n) && n > 0) {
                        valid.push(n);
                    } else {
                        return null;
                    }
                } else {
                    return null;
                }
            }
            return valid;
        } catch {
            return null;
        }
    };

    const direct = parseArray(cleaned);
    if (direct !== null) {
        direct.forEach((n) => ids.add(n));
        return ids;
    }

    const matches = cleaned.match(/\[\s*(?:(?:"\d+"|\d+)(?:\s*,\s*(?:"\d+"|\d+))*)?\s*\]/g);
    if (matches) {
        for (let i = matches.length - 1; i >= 0; i--) {
            const candidate = matches[i];
            if (!candidate) {
                continue;
            }
            const parsed = parseArray(candidate);
            if (parsed !== null) {
                parsed.forEach((n) => ids.add(n));
                return ids;
            }
        }
    }

    return ids;
}

function parseVlmTriageJson(rawText: string): VlmTriageDecision | null {
    const cleaned = rawText
        .replace(/<think>[\s\S]*?<\/think>/gi, "")
        .replace(/<think>[\s\S]*$/gi, "")
        .replace(/```(?:json)?\s*/gi, "")
        .replace(/```/g, "")
        .trim();

    if (!cleaned) {
        return null;
    }

    const tryParse = (candidate: string): VlmTriageDecision | null => {
        try {
            const parsed = JSON.parse(candidate) as Record<string, unknown>;
            if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
                return null;
            }
            const interesting = parsed.interesting === true;
            const rawKind = typeof parsed.kind === "string" ? parsed.kind.trim().toLowerCase() : "none";
            const kind = VALID_FRAME_KINDS.has(rawKind) ? rawKind : "none";
            const caption = typeof parsed.caption === "string" ? parsed.caption.replace(/\s+/g, " ").trim() : "";
            return { interesting: interesting && kind !== "none", kind, caption };
        } catch {
            return null;
        }
    };

    const direct = tryParse(cleaned);
    if (direct !== null) {
        return direct;
    }

    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start >= 0 && end > start) {
        return tryParse(cleaned.slice(start, end + 1));
    }
    return null;
}

function spawnCommand(
    command: string,
    args: string[],
    options: SpawnOptions = {},
): ChildProcess {
    const baseOptions: SpawnOptions = {
        windowsHide: true,
        env: UTF8_SPAWN_ENV,
        ...options,
    };

    if (process.platform === "win32") {
        if (/\.(bat|cmd)$/i.test(command)) {
            const comspec = process.env.ComSpec || "cmd.exe";
            return spawn(comspec, ["/d", "/s", "/c", command, ...args], baseOptions);
        }
        return spawn(command, args, baseOptions);
    }

    return spawn(command, args, {
        ...baseOptions,
        detached: true,
    });
}

function resolveServerEndpoint(
    rawUrl: string,
    defaultUrl: string,
    defaultPort: string,
): { host: string; port: string; baseUrl: string; fullUrl: string } {
    const trimmed = rawUrl.trim() || defaultUrl;
    const parsed = new URL(trimmed);
    const protocol = parsed.protocol || "http:";
    const host = parsed.hostname || "127.0.0.1";
    const port = parsed.port || defaultPort;
    const hostForUrl = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
    const baseUrl = `${protocol}//${hostForUrl}:${port}`;
    return {
        host,
        port,
        baseUrl,
        fullUrl: parsed.toString(),
    };
}

function isFatalHighlightError(err: unknown): boolean {
    if (isPipelineCancelledError(err)) {
        return true;
    }
    const code = (err as { code?: string } | null)?.code;
    if (
        code === "ENOENT" ||
        code === "EACCES" ||
        code === "EPERM" ||
        code === "ECONNREFUSED" ||
        code === "ENOTFOUND"
    ) {
        return true;
    }
    const msg = err instanceof Error ? err.message : String(err);
    return (
        /Configure the .*model path/i.test(msg) ||
        /Executable not found/i.test(msg) ||
        /Permission denied/i.test(msg) ||
        /ENOENT|EACCES|EPERM|ECONNREFUSED|ERR_CONNECTION_REFUSED|ENOTFOUND|net::ERR_/i.test(msg)
    );
}

/**
 * Forcefully terminates a spawned process AND its entire child tree (critical on Windows
 * to release CUDA VRAM held by whisper-server / llama-server).
 */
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

function formatSpawnError(command: string, err: unknown): string {
    const code = (err as { code?: string } | null)?.code;
    if (code === "ENOENT") {
        return `Executable not found: "${command}". Use Browse to select the full .exe path or add it to Windows PATH.`;
    }
    if (code === "EACCES" || code === "EPERM") {
        return `Permission denied executing "${command}". Check file permissions or antivirus settings.`;
    }
    return err instanceof Error ? err.message : String(err);
}

function runQuickCommand(
    command: string,
    args: string[],
    timeoutMs = 15000,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
    return new Promise((resolve, reject) => {
        const child = spawnCommand(command, args, { stdio: ["ignore", "pipe", "pipe"] });
        let stdout = "";
        let stderr = "";
        let settled = false;

        const finalizeKill = async (): Promise<void> => {
            await killProcessTree(child, true);
        };

        const timer = setTimeout(() => {
            if (!settled) {
                settled = true;
                void finalizeKill().finally(() => {
                    reject(new Error(`Timed out running "${command}" after ${Math.round(timeoutMs / 1000)}s.`));
                });
            }
        }, timeoutMs);

        child.stdout?.on("data", (chunk: Buffer) => {
            stdout += chunk.toString("utf8");
        });
        child.stderr?.on("data", (chunk: Buffer) => {
            stderr += chunk.toString("utf8");
        });
        child.on("error", (err) => {
            if (!settled) {
                settled = true;
                clearTimeout(timer);
                void finalizeKill().finally(() => {
                    reject(new Error(formatSpawnError(command, err)));
                });
            }
        });
        child.on("close", (code) => {
            if (!settled) {
                settled = true;
                clearTimeout(timer);
                void finalizeKill().finally(() => {
                    resolve({ code, stdout, stderr });
                });
            }
        });
    });
}

function runQuickCommandBinary(
    command: string,
    args: string[],
    timeoutMs = 10000,
): Promise<{ code: number | null; stdout: Buffer; stderr: string }> {
    return new Promise((resolve, reject) => {
        const child = spawnCommand(command, args, { stdio: ["ignore", "pipe", "pipe"] });
        const chunks: Buffer[] = [];
        let stderr = "";
        let settled = false;

        const finalizeKill = async (): Promise<void> => {
            await killProcessTree(child, true);
        };

        const timer = setTimeout(() => {
            if (!settled) {
                settled = true;
                void finalizeKill().finally(() => {
                    reject(new Error(`Timed out running "${command}".`));
                });
            }
        }, timeoutMs);

        child.stdout?.on("data", (chunk: Buffer) => {
            chunks.push(chunk);
        });
        child.stderr?.on("data", (chunk: Buffer) => {
            stderr += chunk.toString("utf8");
        });
        child.on("error", (err) => {
            if (!settled) {
                settled = true;
                clearTimeout(timer);
                void finalizeKill().finally(() => {
                    reject(new Error(formatSpawnError(command, err)));
                });
            }
        });
        child.on("close", (code) => {
            if (!settled) {
                settled = true;
                clearTimeout(timer);
                void finalizeKill().finally(() => {
                    resolve({ code, stdout: Buffer.concat(chunks), stderr });
                });
            }
        });
    });
}

async function fileExists(filePath: string): Promise<boolean> {
    if (!filePath.trim()) {
        return false;
    }
    try {
        await fs.access(filePath);
        return true;
    } catch {
        return false;
    }
}

/**
 * Queries free NVIDIA GPU VRAM (in MiB) using nvidia-smi without allocating any CUDA context.
 */
async function detectFreeVramMiB(): Promise<number | null> {
    try {
        const res = await runQuickCommand(
            "nvidia-smi",
            ["--query-gpu=memory.free", "--format=csv,noheader,nounits"],
            5000,
        );
        if (res.code !== 0) {
            return null;
        }
        const firstLine = res.stdout.trim().split(/\r?\n/)[0]?.trim() ?? "";
        const mib = Number(firstLine);
        return Number.isFinite(mib) && mib > 0 ? mib : null;
    } catch {
        return null;
    }
}

async function resolveSttParallelWorkers(settings: TranscribeSettings): Promise<number> {
    if (settings.sttParallelRequests > 0) {
        return Math.max(1, Math.min(4, Math.floor(settings.sttParallelRequests)));
    }

    const freeMiB = await detectFreeVramMiB();
    if (freeMiB === null || freeMiB < 4096) {
        return 1;
    }
    if (freeMiB < 7680) {
        return 2;
    }
    if (freeMiB < 11500) {
        return 3;
    }
    return 4;
}

export async function testYtDlp(settings: TranscribeSettings): Promise<ExecutableTestResult> {
    const res = await runQuickCommand(settings.ytDlpPath, ["--version"]);
    if (res.code !== 0) {
        return { ok: false, message: `yt-dlp failed: ${res.stderr.trim() || `exit ${String(res.code)}`}` };
    }
    const ytVer = res.stdout.trim().split(/\r?\n/)[0] ?? "unknown";
    return { ok: true, message: `yt-dlp ${ytVer} ready.` };
}

export async function testFfmpeg(settings: TranscribeSettings): Promise<ExecutableTestResult> {
    const res = await runQuickCommand(settings.ffmpegPath, ["-version"]);
    if (res.code !== 0) {
        return { ok: false, message: `ffmpeg failed: ${res.stderr.trim() || `exit ${String(res.code)}`}` };
    }
    const line = res.stdout.trim().split(/\r?\n/)[0] ?? "found";
    return { ok: true, message: line.slice(0, 72) };
}

export async function testSttServer(settings: TranscribeSettings): Promise<ExecutableTestResult> {
    const workers = await resolveSttParallelWorkers(settings);
    if (settings.sttServerAutoManage) {
        if (!settings.sttServerPath.trim()) {
            return { ok: false, message: "STT server executable path is empty." };
        }
        const res = await runQuickCommand(settings.sttServerPath, ["--help"]);
        const combined = `${res.stdout}\n${res.stderr}`.toLowerCase();
        if (res.code !== 0 && !combined.includes("usage") && !combined.includes("port") && !combined.includes("host")) {
            return { ok: false, message: `STT server failed: ${res.stderr.trim() || `exit ${String(res.code)}`}` };
        }
        if (!settings.sttModelPath.trim()) {
            return { ok: false, message: "STT server binary OK, but model path is empty." };
        }
        if (!(await fileExists(settings.sttModelPath))) {
            return { ok: false, message: `STT model file not found: ${settings.sttModelPath}` };
        }
        const parts = [
            `${settings.sttServerKind} binary OK`,
            `model=${path.basename(settings.sttModelPath)}`,
            `${workers}x parallel`,
        ];
        if (settings.sttServerKind === "whisper-server" && settings.sttVadModelPath.trim()) {
            if (!(await fileExists(settings.sttVadModelPath))) {
                return { ok: false, message: `Silero VAD model not found: ${settings.sttVadModelPath}` };
            }
            parts.push(`VAD=${path.basename(settings.sttVadModelPath)}`);
        }
        return { ok: true, message: parts.join(" • ") };
    }

    const target = settings.sttServerUrl.trim();
    if (!target) {
        return { ok: false, message: "STT server URL is empty." };
    }
    const origin = new URL(target).origin;
    const healthRes = await requestUrl({ url: `${origin}/health`, method: "GET", throw: false });
    if (healthRes.status >= 200 && healthRes.status < 500) {
        return {
            ok: true,
            message: `STT server reachable at ${origin} (HTTP ${healthRes.status}, ${workers}x parallel).`,
        };
    }
    const rootRes = await requestUrl({ url: `${origin}/`, method: "GET", throw: false });
    if (rootRes.status >= 200 && rootRes.status < 500) {
        return {
            ok: true,
            message: `STT server reachable at ${origin} (HTTP ${rootRes.status}, ${workers}x parallel).`,
        };
    }
    return { ok: false, message: `STT server unreachable at ${origin} (HTTP ${rootRes.status}).` };
}

export async function testLlamaServer(settings: TranscribeSettings): Promise<ExecutableTestResult> {
    const checks: string[] = [];

    if (settings.llamaServerAutoManage) {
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
        if (settings.captureInterestingImages) {
            if (!settings.llamaMmprojPath.trim()) {
                return { ok: false, message: "Visual frame capture is enabled, but mmproj GGUF path is empty." };
            }
            if (!(await fileExists(settings.llamaMmprojPath))) {
                return { ok: false, message: `mmproj GGUF not found: ${settings.llamaMmprojPath}` };
            }
            checks.push(`mmproj=${path.basename(settings.llamaMmprojPath)}`);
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

function buildSttServerArgs(settings: TranscribeSettings, host: string, port: string): string[] {
    const args = [
        "-m",
        settings.sttModelPath,
        "--host",
        host,
        "--port",
        port,
        "-t",
        String(settings.llamaThreads),
    ];

    if (settings.sttServerKind === "whisper-server" && settings.sttVadModelPath.trim()) {
        args.push("--vad", "--vad-model", settings.sttVadModelPath.trim());
    }

    return args;
}

function buildLlamaServerArgs(settings: TranscribeSettings, host: string, port: string): string[] {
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

    if (settings.captureInterestingImages && settings.llamaMmprojPath.trim()) {
        args.push("--mmproj", settings.llamaMmprojPath.trim());
    }

    // Latest llama.cpp speculative MTP flags: --spec-type draft-mtp & --spec-draft-n-max.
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

function buildInitialPrompt(
    title: string,
    channel: string,
    tags: string[],
    settings: TranscribeSettings,
): string {
    const parts: string[] = [];
    if (settings.sttUseMetadataPrompt) {
        if (title) {
            parts.push(title);
        }
        if (channel) {
            parts.push(channel);
        }
        const topTags = tags
            .map((t) => t.trim())
            .filter((t) => t.length > 1)
            .slice(0, 6);
        if (topTags.length > 0) {
            parts.push(topTags.join(", "));
        }
    }
    if (settings.sttCustomGlossary.trim()) {
        parts.push(settings.sttCustomGlossary.trim());
    }
    const joined = parts.join(". ").replace(/\s+/g, " ").trim();
    if (joined.length <= 180) {
        return joined;
    }
    return joined.slice(0, 180).replace(/\s+\S*$/, "").trim();
}

function normalizeForDedupe(text: string): string {
    return text
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s]+/gu, "")
        .replace(/\s+/g, " ")
        .trim();
}

function isDuplicateBoundarySegment(prev: TranscriptSegment, next: TranscriptSegment): boolean {
    if (next.startSec > prev.endSec + 1.5) {
        return false;
    }
    const a = normalizeForDedupe(prev.text);
    const b = normalizeForDedupe(next.text);
    if (!a || !b) {
        return false;
    }
    if (a === b || a.includes(b) || b.includes(a)) {
        return true;
    }
    const wordsA = a.split(" ");
    const wordsB = b.split(" ");
    const setA = new Set(wordsA);
    let shared = 0;
    for (const w of wordsB) {
        if (setA.has(w)) {
            shared += 1;
        }
    }
    const overlapRatio = shared / Math.max(1, Math.min(wordsA.length, wordsB.length));
    return overlapRatio >= 0.75 && Math.abs(next.startSec - prev.startSec) < 2.5;
}

function computeGrayMse(a: Buffer, b: Buffer): number {
    const len = Math.min(a.length, b.length);
    if (len === 0) {
        return 9999;
    }
    let sumSq = 0;
    for (let i = 0; i < len; i++) {
        const diff = (a[i] ?? 0) - (b[i] ?? 0);
        sumSq += diff * diff;
    }
    return sumSq / len;
}

async function splitAudioOnSilence(
    audioPath: string,
    tempDir: string,
    ffmpegPath: string,
    maxChunks: number,
    spawnTracked: (
        command: string,
        args: string[],
        options?: { onStdoutLine?: (line: string) => void; onStderrLine?: (line: string) => void },
    ) => Promise<{ stdout: string; stderr: string }>,
): Promise<AudioChunk[]> {
    if (maxChunks <= 1) {
        return [
            {
                filePath: audioPath,
                startSec: 0,
                endSec: 0,
                nominalStartSec: 0,
                nominalEndSec: Number.POSITIVE_INFINITY,
            },
        ];
    }

    let durationSec = 0;
    const silenceMidpoints: number[] = [];
    let pendingSilenceStart: number | null = null;

    try {
        await spawnTracked(
            ffmpegPath,
            ["-i", audioPath, "-af", "silencedetect=noise=-35dB:d=0.45", "-f", "null", "-"],
            {
                onStderrLine: (line) => {
                    const durMatch = line.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
                    if (durMatch) {
                        const h = Number(durMatch[1] ?? 0);
                        const m = Number(durMatch[2] ?? 0);
                        const s = Number(durMatch[3] ?? 0);
                        if (Number.isFinite(h) && Number.isFinite(m) && Number.isFinite(s)) {
                            durationSec = h * 3600 + m * 60 + s;
                        }
                    }
                    const startMatch = line.match(/silence_start:\s*([\d.]+)/);
                    if (startMatch) {
                        const val = Number(startMatch[1] ?? "");
                        if (Number.isFinite(val)) {
                            pendingSilenceStart = val;
                        }
                    }
                    const endMatch = line.match(/silence_end:\s*([\d.]+)/);
                    if (endMatch) {
                        const endVal = Number(endMatch[1] ?? "");
                        if (Number.isFinite(endVal)) {
                            const startVal = pendingSilenceStart ?? endVal;
                            silenceMidpoints.push((startVal + endVal) / 2);
                            pendingSilenceStart = null;
                        }
                    }
                },
            },
        );
    } catch {
        // If silencedetect fails, fall back cleanly to single full-file transcription.
        return [
            {
                filePath: audioPath,
                startSec: 0,
                endSec: 0,
                nominalStartSec: 0,
                nominalEndSec: Number.POSITIVE_INFINITY,
            },
        ];
    }

    if (!Number.isFinite(durationSec) || durationSec <= 90) {
        return [
            {
                filePath: audioPath,
                startSec: 0,
                endSec: durationSec,
                nominalStartSec: 0,
                nominalEndSec: Number.POSITIVE_INFINITY,
            },
        ];
    }

    const chunkCount = Math.max(2, Math.min(maxChunks, Math.floor(durationSec / 45)));
    const cutPoints: number[] = [];
    for (let i = 1; i < chunkCount; i++) {
        const target = (durationSec * i) / chunkCount;
        let best = target;
        let bestDist = 20; // Snap to silence midpoint within ±20s of target.
        for (const mid of silenceMidpoints) {
            const dist = Math.abs(mid - target);
            if (dist < bestDist) {
                bestDist = dist;
                best = mid;
            }
        }
        const prevCut = cutPoints[cutPoints.length - 1] ?? 0;
        if (best > prevCut + 15 && best < durationSec - 15) {
            cutPoints.push(best);
        }
    }

    if (cutPoints.length === 0) {
        return [
            {
                filePath: audioPath,
                startSec: 0,
                endSec: durationSec,
                nominalStartSec: 0,
                nominalEndSec: Number.POSITIVE_INFINITY,
            },
        ];
    }

    const overlapHalfSec = 0.5; // 1.0s total overlap across each cut boundary.
    const chunksDir = path.join(tempDir, "chunks");
    await fs.mkdir(chunksDir, { recursive: true });

    const boundaries = [0, ...cutPoints, durationSec];
    const chunks: AudioChunk[] = [];

    for (let i = 0; i < boundaries.length - 1; i++) {
        const nominalStart = boundaries[i] ?? 0;
        const nominalEnd = boundaries[i + 1] ?? durationSec;
        const startSec = i === 0 ? 0 : Math.max(0, nominalStart - overlapHalfSec);
        const endSec = i === boundaries.length - 2 ? durationSec : Math.min(durationSec, nominalEnd + overlapHalfSec);
        const segDuration = Math.max(0.5, endSec - startSec);
        const chunkPath = path.join(chunksDir, `chunk_${String(i).padStart(2, "0")}.wav`);

        await spawnTracked(ffmpegPath, [
            "-y",
            "-ss",
            startSec.toFixed(3),
            "-t",
            segDuration.toFixed(3),
            "-i",
            audioPath,
            "-acodec",
            "pcm_s16le",
            "-ar",
            "16000",
            "-ac",
            "1",
            chunkPath,
        ]);

        chunks.push({
            filePath: chunkPath,
            startSec,
            endSec,
            nominalStartSec: nominalStart,
            nominalEndSec: i === boundaries.length - 2 ? Number.POSITIVE_INFINITY : nominalEnd,
        });
    }

    return chunks;
}

export class TranscribePipelineRunner {
    private readonly activeProcesses = new Set<ChildProcess>();
    private cancelled = false;

    private assertNotCancelled(): void {
        if (this.cancelled) {
            throw new PipelineCancelledError();
        }
    }

    async killAll(): Promise<void> {
        const procs = Array.from(this.activeProcesses);
        this.activeProcesses.clear();
        await Promise.all(procs.map((proc) => killProcessTree(proc, true)));
    }

    async cancelAll(): Promise<void> {
        this.cancelled = true;
        await this.killAll();
    }

    /**
     * Strict VRAM-safe sequential GPU lifecycle with parallel CPU frame extraction:
     * 1. yt-dlp metadata + normalized 16 kHz mono WAV audio ingestion
     * 2. Parallel: (GPU) auto-managed STT server on silence-split chunks + (CPU) scene-change frame extraction
     * 3. Unload STT server + release 100% VRAM + delete temp audio
     * 4. Load llama-server (KV q8_0 + optional mmproj) -> highlight batches + Gemma 4 VLM frame triage
     * 5. Unload llama-server + release 100% VRAM
     * 6. Invoke optional onBeforeCleanup so caller persists kept frames before tempDir removal
     */
    async runJob(
        url: string,
        settings: TranscribeSettings,
        onProgress: (evt: PipelineProgressEvent) => void,
        onBeforeCleanup?: (result: PipelineResult) => Promise<void>,
    ): Promise<PipelineResult> {
        this.assertNotCancelled();
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "wop-transcribe-"));

        try {
            // Stage 1: yt-dlp metadata & audio ingestion (0% -> 15%)
            this.assertNotCancelled();
            onProgress({ status: "downloading", progress: 2, stageLabel: "yt-dlp: Fetching metadata" });
            const metadata = await this.fetchVideoMetadata(url, settings);
            const title = metadata.title;

            this.assertNotCancelled();
            onProgress({ status: "downloading", progress: 5, stageLabel: "yt-dlp: Downloading audio", title });

            const audioPath = await this.downloadAudio(url, tempDir, settings, (dlPct) => {
                const mapped = 5 + (dlPct / 100) * 10;
                onProgress({ status: "downloading", progress: mapped, stageLabel: "yt-dlp: Downloading audio", title });
            });

            // Stage 2: Parallel GPU STT server + CPU scene-change frame extraction (15% -> 75%)
            this.assertNotCancelled();
            const parallelWorkers = await resolveSttParallelWorkers(settings);
            this.assertNotCancelled();
            const wantFrames = settings.captureInterestingImages && Boolean(settings.llamaMmprojPath.trim());

            onProgress({
                status: "transcribing",
                progress: 16,
                stageLabel: wantFrames
                    ? `STT (${parallelWorkers}x) + CPU frame scan`
                    : `STT server (${parallelWorkers}x parallel): Transcribing`,
                title,
            });

            const sttPromise = this.runParallelSttServer(
                audioPath,
                tempDir,
                settings,
                parallelWorkers,
                metadata.initialPrompt,
                (sttPct) => {
                    const mapped = 16 + (sttPct / 100) * 59;
                    onProgress({
                        status: "transcribing",
                        progress: mapped,
                        stageLabel: `STT server (${parallelWorkers}x): Transcribing`,
                        title,
                    });
                },
            );

            const frameExtractPromise: Promise<RawFrameCandidate[]> = wantFrames
                ? this.extractCandidateFrames(url, tempDir, settings)
                : Promise.resolve([]);

            const [rawSegments, candidateFrames] = await Promise.all([sttPromise, frameExtractPromise]);

            // Stage 3: Explicitly unload STT server & reclaim 100% VRAM before loading LLM (75% -> 78%)
            this.assertNotCancelled();
            onProgress({ status: "transcribing", progress: 76, stageLabel: "Unloading STT & freeing VRAM", title });
            await this.killAll();
            await fs.rm(audioPath, { force: true }).catch(() => undefined);
            await fs.rm(path.join(tempDir, "chunks"), { recursive: true, force: true }).catch(() => undefined);
            // Brief settle pause so Windows CUDA driver releases STT VRAM before llama-server loads.
            await new Promise((resolve) => setTimeout(resolve, 500));

            // Stage 4 & 5: Load llama-server (with optional --mmproj + KV q8_0) -> highlight + VLM triage -> unload (78% -> 99%)
            this.assertNotCancelled();
            onProgress({ status: "highlighting", progress: 79, stageLabel: "Loading llama-server", title });
            const { segments, frames } = await this.runHighlightingAndVision(
                rawSegments,
                candidateFrames,
                settings,
                (hlPct, label) => {
                    const mapped = 80 + (hlPct / 100) * 18;
                    onProgress({ status: "highlighting", progress: mapped, stageLabel: label, title });
                },
            );

            this.assertNotCancelled();
            onProgress({ status: "highlighting", progress: 99, stageLabel: "Unloading LLM & freeing VRAM", title });
            await this.killAll();

            this.assertNotCancelled();
            const result: PipelineResult = { title, segments, frames };
            if (onBeforeCleanup) {
                await onBeforeCleanup(result);
            }
            return result;
        } finally {
            await this.killAll();
            await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
        }
    }

    private spawnTracked(
        command: string,
        args: string[],
        options: {
            onStdoutLine?: (line: string) => void;
            onStderrLine?: (line: string) => void;
        } = {},
    ): Promise<{ stdout: string; stderr: string }> {
        if (this.cancelled) {
            return Promise.reject(new PipelineCancelledError());
        }

        return new Promise((resolve, reject) => {
            const child = spawnCommand(command, args, { stdio: ["ignore", "pipe", "pipe"] });
            this.activeProcesses.add(child);

            let stdout = "";
            let stderr = "";
            let stdoutBuf = "";
            let stderrBuf = "";

            child.stdout?.on("data", (chunk: Buffer) => {
                const text = chunk.toString("utf8");
                stdout += text;
                if (options.onStdoutLine) {
                    stdoutBuf += text;
                    const lines = stdoutBuf.split(/\r?\n/);
                    stdoutBuf = lines.pop() ?? "";
                    lines.forEach((line) => options.onStdoutLine?.(line));
                }
            });

            child.stderr?.on("data", (chunk: Buffer) => {
                const text = chunk.toString("utf8");
                stderr += text;
                if (options.onStderrLine) {
                    stderrBuf += text;
                    const lines = stderrBuf.split(/\r?\n/);
                    stderrBuf = lines.pop() ?? "";
                    lines.forEach((line) => options.onStderrLine?.(line));
                }
            });

            child.on("error", (err) => {
                this.activeProcesses.delete(child);
                void killProcessTree(child, true);
                if (this.cancelled) {
                    reject(new PipelineCancelledError());
                } else {
                    reject(new Error(formatSpawnError(command, err)));
                }
            });

            child.on("close", (code) => {
                this.activeProcesses.delete(child);
                if (stdoutBuf && options.onStdoutLine) {
                    options.onStdoutLine(stdoutBuf);
                }
                if (stderrBuf && options.onStderrLine) {
                    options.onStderrLine(stderrBuf);
                }
                void killProcessTree(child, true).finally(() => {
                    if (this.cancelled) {
                        reject(new PipelineCancelledError());
                    } else if (code === 0) {
                        resolve({ stdout, stderr });
                    } else {
                        reject(new Error(`${command} exited with code ${String(code)}: ${stderr.slice(-400)}`));
                    }
                });
            });
        });
    }

    private async fetchVideoMetadata(url: string, settings: TranscribeSettings): Promise<VideoMetadata> {
        this.assertNotCancelled();
        const fallbackTitle = url.replace(/^https?:\/\//i, "").slice(0, 64);
        try {
            // --dump-single-json emits ASCII-escaped Unicode (\uXXXX), preventing Windows ANSI/CP1252 mojibake.
            const { stdout } = await this.spawnTracked(settings.ytDlpPath, [
                "--no-playlist",
                "--skip-download",
                "--dump-single-json",
                "--encoding",
                "utf-8",
                url,
            ]);
            const meta = JSON.parse(stdout) as {
                title?: unknown;
                fulltitle?: unknown;
                channel?: unknown;
                uploader?: unknown;
                tags?: unknown;
                description?: unknown;
            };
            const title = String(meta.title ?? meta.fulltitle ?? "").trim() || fallbackTitle;
            const channel = String(meta.channel ?? meta.uploader ?? "").trim();
            const tags = Array.isArray(meta.tags)
                ? meta.tags.filter((t): t is string => typeof t === "string" && t.trim().length > 0)
                : [];
            const description = typeof meta.description === "string" ? meta.description.trim() : "";
            const initialPrompt = buildInitialPrompt(title, channel, tags, settings);
            return { title, channel, tags, description, initialPrompt };
        } catch (err) {
            if (isPipelineCancelledError(err) || this.cancelled) {
                throw err instanceof PipelineCancelledError ? err : new PipelineCancelledError();
            }
            return {
                title: fallbackTitle,
                channel: "",
                tags: [],
                description: "",
                initialPrompt: buildInitialPrompt("", "", [], settings),
            };
        }
    }

    private async downloadAudio(
        url: string,
        tempDir: string,
        settings: TranscribeSettings,
        onPercent: (pct: number) => void,
    ): Promise<string> {
        this.assertNotCancelled();
        const outTemplate = path.join(tempDir, "audio.%(ext)s");

        const args = ["--no-playlist", "--newline", "-x", "--audio-format", "wav"];
        if (settings.ffmpegPath && settings.ffmpegPath !== "ffmpeg") {
            args.push("--ffmpeg-location", settings.ffmpegPath);
        }
        const ffmpegPostArgs = settings.sttAudioNormalize
            ? "ffmpeg:-ar 16000 -ac 1 -af highpass=f=80,loudnorm=I=-16:TP=-1.5:LRA=11"
            : "ffmpeg:-ar 16000 -ac 1";
        args.push("--postprocessor-args", ffmpegPostArgs);
        args.push("-o", outTemplate, url);

        await this.spawnTracked(settings.ytDlpPath, args, {
            onStdoutLine: (line) => {
                const match = line.match(/\[download\]\s+(\d+(?:\.\d+)?)%/);
                const pctRaw = match?.[1];
                if (pctRaw) {
                    const pct = Number(pctRaw);
                    if (Number.isFinite(pct)) {
                        onPercent(Math.max(0, Math.min(100, pct)));
                    }
                }
            },
        });

        const expectedPath = path.join(tempDir, "audio.wav");
        if (await fileExists(expectedPath)) {
            return expectedPath;
        }
        const entries = await fs.readdir(tempDir);
        const fallback = entries.find(
            (name) => name.startsWith("audio.") && !/\.(part|ytdl|tmp)$/i.test(name),
        );
        if (fallback) {
            return path.join(tempDir, fallback);
        }
        throw new Error("yt-dlp did not produce an audio file.");
    }

    private async isSttServerHealthy(baseUrl: string): Promise<boolean> {
        const cleanBase = baseUrl.replace(/\/+$/, "");
        try {
            const res = await requestUrl({ url: `${cleanBase}/health`, method: "GET", throw: false });
            if (res.status >= 200 && res.status < 400) {
                return true;
            }
        } catch {
            // Fall through to root check.
        }
        try {
            const rootRes = await requestUrl({ url: `${cleanBase}/`, method: "GET", throw: false });
            return rootRes.status >= 200 && rootRes.status < 500;
        } catch {
            return false;
        }
    }

    private async startManagedSttServer(
        settings: TranscribeSettings,
        endpoint: { host: string; port: string; baseUrl: string },
    ): Promise<ChildProcess> {
        this.assertNotCancelled();
        if (!settings.sttModelPath.trim()) {
            throw new Error("Configure the STT GGML/GGUF model path in WOP → Transcribe settings.");
        }

        const args = buildSttServerArgs(settings, endpoint.host, endpoint.port);
        const serverProc = spawnCommand(settings.sttServerPath, args, {
            stdio: ["ignore", "ignore", "pipe"],
        });
        this.activeProcesses.add(serverProc);

        let stderrTail = "";
        serverProc.stderr?.on("data", (chunk: Buffer) => {
            stderrTail = (stderrTail + chunk.toString("utf8")).slice(-600);
        });

        let exitedEarly = false;
        let spawnErrorMsg = "";
        serverProc.on("error", (err) => {
            exitedEarly = true;
            spawnErrorMsg = formatSpawnError(settings.sttServerPath, err);
            this.activeProcesses.delete(serverProc);
        });
        serverProc.on("exit", () => {
            exitedEarly = true;
            this.activeProcesses.delete(serverProc);
        });

        const deadline = Date.now() + 60000;
        while (Date.now() < deadline) {
            if (this.cancelled) {
                this.activeProcesses.delete(serverProc);
                await killProcessTree(serverProc, true);
                throw new PipelineCancelledError();
            }
            if (exitedEarly) {
                throw new Error(spawnErrorMsg || `STT server exited during startup: ${stderrTail}`);
            }
            if (await this.isSttServerHealthy(endpoint.baseUrl)) {
                return serverProc;
            }
            await new Promise((resolve) => setTimeout(resolve, 400));
        }

        this.activeProcesses.delete(serverProc);
        await killProcessTree(serverProc, true);
        throw new Error(`Timed out waiting for STT server to become healthy: ${stderrTail}`);
    }

    private async transcribeSingleChunk(
        chunk: AudioChunk,
        endpointUrl: string,
        settings: TranscribeSettings,
        initialPrompt: string,
    ): Promise<TranscriptSegment[]> {
        this.assertNotCancelled();
        const audioBytes = await fs.readFile(chunk.filePath);
        const boundary = `----WopSttBoundary${Date.now().toString(16)}${Math.random().toString(16).slice(2, 8)}`;
        const parts: Buffer[] = [];

        const pushField = (name: string, value: string): void => {
            parts.push(
                Buffer.from(
                    `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
                    "utf8",
                ),
            );
        };

        pushField("response_format", "verbose_json");
        pushField("temperature", "0.0");
        if (settings.sttLanguage && settings.sttLanguage !== "auto") {
            pushField("language", settings.sttLanguage);
        }
        if (initialPrompt) {
            pushField("prompt", initialPrompt);
        }

        parts.push(
            Buffer.from(
                `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${path.basename(chunk.filePath)}"\r\nContent-Type: audio/wav\r\n\r\n`,
                "utf8",
            ),
        );
        parts.push(audioBytes);
        parts.push(Buffer.from(`\r\n--${boundary}--\r\n`, "utf8"));

        const bodyBuf = Buffer.concat(parts);
        const arrayBuffer = bodyBuf.buffer.slice(bodyBuf.byteOffset, bodyBuf.byteOffset + bodyBuf.byteLength);

        const response = await requestUrl({
            url: endpointUrl,
            method: "POST",
            headers: {
                "Content-Type": `multipart/form-data; boundary=${boundary}`,
            },
            body: arrayBuffer,
        });

        const parsed = response.json as {
            segments?: Array<{ start?: number; end?: number; text?: string }>;
            text?: string;
        };

        const segments: TranscriptSegment[] = [];
        for (const seg of parsed.segments ?? []) {
            const text = (seg.text ?? "").trim();
            if (!text) {
                continue;
            }
            const startSec = chunk.startSec + (Number(seg.start) || 0);
            const endSec = chunk.startSec + (Number(seg.end) || Number(seg.start) || 0);
            segments.push({
                id: 0,
                startSec,
                endSec,
                timestamp: formatTimestamp(startSec),
                text,
                highlight: false,
            });
        }

        if (segments.length === 0 && parsed.text?.trim()) {
            segments.push({
                id: 0,
                startSec: chunk.startSec,
                endSec: chunk.endSec || chunk.startSec,
                timestamp: formatTimestamp(chunk.startSec),
                text: parsed.text.trim(),
                highlight: false,
            });
        }

        return segments;
    }

    private async runParallelSttServer(
        audioPath: string,
        tempDir: string,
        settings: TranscribeSettings,
        parallelWorkers: number,
        initialPrompt: string,
        onPercent: (pct: number) => void,
    ): Promise<TranscriptSegment[]> {
        this.assertNotCancelled();
        const endpoint = resolveServerEndpoint(
            settings.sttServerUrl,
            "http://127.0.0.1:8178/inference",
            "8178",
        );

        onPercent(5);
        const chunks = await splitAudioOnSilence(
            audioPath,
            tempDir,
            settings.ffmpegPath,
            parallelWorkers,
            (cmd, args, opts) => this.spawnTracked(cmd, args, opts),
        );
        this.assertNotCancelled();
        onPercent(15);

        let managedSttServer: ChildProcess | null = null;
        try {
            if (settings.sttServerAutoManage && !(await this.isSttServerHealthy(endpoint.baseUrl))) {
                this.assertNotCancelled();
                managedSttServer = await this.startManagedSttServer(settings, endpoint);
            }
            this.assertNotCancelled();
            onPercent(25);

            const chunkResults: TranscriptSegment[][] = chunks.map(() => []);
            let nextIndex = 0;
            let completed = 0;
            const concurrency = Math.max(1, Math.min(parallelWorkers, chunks.length));

            const workerLoop = async (): Promise<void> => {
                while (nextIndex < chunks.length) {
                    this.assertNotCancelled();
                    const idx = nextIndex;
                    nextIndex += 1;
                    const chunk = chunks[idx];
                    if (!chunk) {
                        continue;
                    }
                    const segs = await this.transcribeSingleChunk(
                        chunk,
                        endpoint.fullUrl,
                        settings,
                        initialPrompt,
                    );
                    chunkResults[idx] = segs;
                    completed += 1;
                    onPercent(25 + (completed / chunks.length) * 75);
                }
            };

            const workers: Promise<void>[] = [];
            for (let w = 0; w < concurrency; w++) {
                workers.push(workerLoop());
            }
            await Promise.all(workers);

            // Merge chunks in order, keeping segments owned by each chunk's nominal window and deduplicating overlaps.
            const merged: TranscriptSegment[] = [];
            for (let i = 0; i < chunks.length; i++) {
                const chunk = chunks[i];
                const segs = chunkResults[i] ?? [];
                if (!chunk) {
                    continue;
                }
                for (const seg of segs) {
                    const midSec = (seg.startSec + seg.endSec) / 2;
                    if (chunks.length > 1) {
                        if (i > 0 && midSec < chunk.nominalStartSec - 0.15) {
                            continue;
                        }
                        if (i < chunks.length - 1 && midSec > chunk.nominalEndSec + 0.15) {
                            continue;
                        }
                    }
                    const prev = merged[merged.length - 1];
                    if (prev && isDuplicateBoundarySegment(prev, seg)) {
                        continue;
                    }
                    merged.push({
                        ...seg,
                        id: merged.length + 1,
                        timestamp: formatTimestamp(seg.startSec),
                    });
                }
            }

            onPercent(100);
            return merged;
        } finally {
            if (managedSttServer) {
                this.activeProcesses.delete(managedSttServer);
                await killProcessTree(managedSttServer, true);
            }
        }
    }

    private async extractCandidateFrames(
        url: string,
        tempDir: string,
        settings: TranscribeSettings,
    ): Promise<RawFrameCandidate[]> {
        try {
            this.assertNotCancelled();
            const streamRes = await this.spawnTracked(settings.ytDlpPath, [
                "-f",
                "bestvideo[height<=720][ext=mp4]/best[height<=720]",
                "--get-url",
                "--no-playlist",
                url,
            ]);
            const videoUrl = streamRes.stdout
                .split(/\r?\n/)
                .map((l) => l.trim())
                .find((l) => /^https?:\/\//i.test(l));
            if (!videoUrl) {
                return [];
            }

            const framesDir = path.join(tempDir, "frames");
            await fs.mkdir(framesDir, { recursive: true });
            const outPattern = path.join(framesDir, "cand_%04d.jpg");

            const timestamps: number[] = [];
            await this.spawnTracked(
                settings.ffmpegPath,
                [
                    "-i",
                    videoUrl,
                    "-vf",
                    "fps=1,select='gt(scene,0.32)',scale='min(1024,iw)':-2,showinfo",
                    "-vsync",
                    "vfr",
                    "-q:v",
                    "3",
                    outPattern,
                ],
                {
                    onStderrLine: (line) => {
                        const match = line.match(/pts_time:([\d.]+)/);
                        const rawPts = match?.[1];
                        if (rawPts) {
                            const val = Number(rawPts);
                            if (Number.isFinite(val)) {
                                timestamps.push(val);
                            }
                        }
                    },
                },
            );

            this.assertNotCancelled();
            const entries = (await fs.readdir(framesDir))
                .filter((name) => /^cand_\d+\.jpg$/i.test(name))
                .sort();

            const rawCandidates: RawFrameCandidate[] = [];
            for (let i = 0; i < entries.length; i++) {
                const name = entries[i];
                if (!name) {
                    continue;
                }
                const ts = timestamps[i] ?? i * 10;
                rawCandidates.push({
                    filePath: path.join(framesDir, name),
                    timestampSec: ts,
                });
            }

            // Deduplicate on CPU: minimum 6-second spacing + 16x9 rawgray luminance MSE check, capped at 15 candidates.
            const kept: RawFrameCandidate[] = [];
            const keptThumbs: Buffer[] = [];

            for (const cand of rawCandidates) {
                this.assertNotCancelled();
                const last = kept[kept.length - 1];
                if (last && cand.timestampSec - last.timestampSec < 6) {
                    continue;
                }
                let thumb: Buffer | null = null;
                try {
                    const grayRes = await runQuickCommandBinary(
                        settings.ffmpegPath,
                        ["-i", cand.filePath, "-vf", "scale=16:9,format=gray", "-f", "rawvideo", "-"],
                        6000,
                    );
                    if (grayRes.code === 0 && grayRes.stdout.length >= 144) {
                        thumb = grayRes.stdout.subarray(0, 144);
                    }
                } catch {
                    // If thumbnail extraction fails, keep candidate based on spacing alone.
                }

                if (thumb) {
                    const validThumb = thumb;
                    const isNearDup = keptThumbs.some((prevThumb) => computeGrayMse(prevThumb, validThumb) < 120);
                    if (isNearDup) {
                        continue;
                    }
                    keptThumbs.push(validThumb);
                }
                kept.push(cand);
            }

            if (kept.length <= 15) {
                return kept;
            }

            // Uniformly sample down to 15 candidates across the video timeline.
            const sampled: RawFrameCandidate[] = [];
            for (let i = 0; i < 15; i++) {
                const idx = Math.min(kept.length - 1, Math.floor((i * kept.length) / 15));
                const item = kept[idx];
                if (item) {
                    sampled.push(item);
                }
            }
            return sampled;
        } catch (err) {
            if (isPipelineCancelledError(err) || this.cancelled) {
                throw err instanceof PipelineCancelledError ? err : new PipelineCancelledError();
            }
            // Gracefully skip frame capture on stream/ffmpeg errors without failing the transcript.
            return [];
        }
    }

    private async isLlamaServerHealthy(baseUrl: string): Promise<boolean> {
        try {
            const res = await requestUrl({
                url: `${baseUrl.replace(/\/+$/, "")}/health`,
                method: "GET",
                throw: false,
            });
            return res.status === 200;
        } catch {
            return false;
        }
    }

    private async startManagedLlamaServer(
        settings: TranscribeSettings,
        endpoint: { host: string; port: string; baseUrl: string },
    ): Promise<ChildProcess> {
        this.assertNotCancelled();
        if (!settings.llamaModelPath) {
            throw new Error("Configure the main GGUF model path in WOP → Transcribe settings.");
        }
        if (settings.llamaMtpMode === "separate" && !settings.llamaMtpModelPath) {
            throw new Error("Configure the separate MTP GGUF path in WOP → Transcribe settings.");
        }

        const args = buildLlamaServerArgs(settings, endpoint.host, endpoint.port);
        const serverProc = spawnCommand(settings.llamaServerPath, args, {
            stdio: ["ignore", "ignore", "pipe"],
        });
        this.activeProcesses.add(serverProc);

        let stderrTail = "";
        serverProc.stderr?.on("data", (chunk: Buffer) => {
            stderrTail = (stderrTail + chunk.toString("utf8")).slice(-600);
        });

        let exitedEarly = false;
        let spawnErrorMsg = "";
        serverProc.on("error", (err) => {
            exitedEarly = true;
            spawnErrorMsg = formatSpawnError(settings.llamaServerPath, err);
            this.activeProcesses.delete(serverProc);
        });
        serverProc.on("exit", () => {
            exitedEarly = true;
            this.activeProcesses.delete(serverProc);
        });

        const deadline = Date.now() + 90000;
        while (Date.now() < deadline) {
            if (this.cancelled) {
                this.activeProcesses.delete(serverProc);
                await killProcessTree(serverProc, true);
                throw new PipelineCancelledError();
            }
            if (exitedEarly) {
                throw new Error(spawnErrorMsg || `llama-server exited during startup: ${stderrTail}`);
            }
            if (await this.isLlamaServerHealthy(endpoint.baseUrl)) {
                return serverProc;
            }
            await new Promise((resolve) => setTimeout(resolve, 500));
        }

        this.activeProcesses.delete(serverProc);
        await killProcessTree(serverProc, true);
        throw new Error(`Timed out waiting for llama-server to become healthy: ${stderrTail}`);
    }

    private async runHighlightingAndVision(
        segments: TranscriptSegment[],
        candidateFrames: RawFrameCandidate[],
        settings: TranscribeSettings,
        onPercent: (pct: number, label: string) => void,
    ): Promise<{ segments: TranscriptSegment[]; frames: CapturedFrameResult[] }> {
        this.assertNotCancelled();
        if (segments.length === 0 && candidateFrames.length === 0) {
            onPercent(100, "Done");
            return { segments, frames: [] };
        }

        let managedServer: ChildProcess | null = null;
        const managedEndpoint = settings.llamaServerAutoManage
            ? resolveServerEndpoint(settings.llamaServerUrl, "http://127.0.0.1:8080", "8080")
            : null;
        const effectiveBaseUrl = managedEndpoint
            ? managedEndpoint.baseUrl
            : settings.llamaServerUrl.replace(/\/+$/, "");

        try {
            if (managedEndpoint && !(await this.isLlamaServerHealthy(managedEndpoint.baseUrl))) {
                this.assertNotCancelled();
                onPercent(5, "Loading llama-server (max GPU)");
                managedServer = await this.startManagedLlamaServer(settings, managedEndpoint);
            }

            const wantVlm = settings.captureInterestingImages && candidateFrames.length > 0;
            const highlightWeight = wantVlm ? 65 : 90;

            const batchSize = Math.max(20, settings.highlightBatchSize);
            const totalBatches = Math.ceil(segments.length / batchSize);
            const highlightedIds = new Set<number>();
            let failedBatches = 0;
            let lastBatchError = "";

            for (let b = 0; b < totalBatches; b++) {
                this.assertNotCancelled();
                const slice = segments.slice(b * batchSize, (b + 1) * batchSize);
                const numberedBlock = slice.map((seg) => `${seg.id}: [${seg.timestamp}] ${seg.text}`).join("\n");
                const fullPrompt = `${settings.highlightPrompt}\n\n${numberedBlock}\n\nJSON array:`;

                let rawOutput = "";
                try {
                    rawOutput = await this.callLlamaServer(fullPrompt, effectiveBaseUrl);
                } catch (err) {
                    if (this.cancelled || isFatalHighlightError(err)) {
                        throw err;
                    }
                    failedBatches += 1;
                    lastBatchError = err instanceof Error ? err.message : String(err);
                    rawOutput = "[]";
                }

                this.assertNotCancelled();
                const batchIds = parseHighlightedIds(rawOutput);
                batchIds.forEach((id) => highlightedIds.add(id));
                onPercent(
                    10 + ((b + 1) / Math.max(1, totalBatches)) * highlightWeight,
                    `LLM highlighting (${b + 1}/${totalBatches})`,
                );
            }

            if (failedBatches > 0) {
                new Notice(
                    `Highlight scoring failed for ${failedBatches}/${totalBatches} batch(es): ${lastBatchError}`,
                    8000,
                );
            }

            const scoredSegments = segments.map((seg) => ({
                ...seg,
                highlight: highlightedIds.has(seg.id),
            }));

            const keptFrames: CapturedFrameResult[] = [];
            if (wantVlm) {
                const maxFrames = Math.max(1, Math.min(20, settings.maxInterestingImages));
                for (let i = 0; i < candidateFrames.length; i++) {
                    this.assertNotCancelled();
                    if (keptFrames.length >= maxFrames) {
                        break;
                    }
                    const cand = candidateFrames[i];
                    if (!cand) {
                        continue;
                    }
                    onPercent(
                        75 + ((i + 1) / candidateFrames.length) * 24,
                        `Gemma 4 VLM frame triage (${i + 1}/${candidateFrames.length})`,
                    );
                    const contextText = scoredSegments
                        .filter((s) => Math.abs(s.startSec - cand.timestampSec) <= 20)
                        .map((s) => `[${s.timestamp}] ${s.text}`)
                        .join(" ")
                        .slice(0, 420);

                    try {
                        const decision = await this.triageFrameWithVlm(
                            cand.filePath,
                            cand.timestampSec,
                            contextText,
                            effectiveBaseUrl,
                        );
                        if (decision && decision.interesting && decision.caption) {
                            keptFrames.push({
                                tempFilePath: cand.filePath,
                                timestampSec: cand.timestampSec,
                                kind: decision.kind,
                                caption: decision.caption,
                            });
                        }
                    } catch (err) {
                        if (this.cancelled || isFatalHighlightError(err)) {
                            throw err;
                        }
                        // Skip individual frame triage errors cleanly.
                    }
                }
            }

            onPercent(100, "Done");
            return { segments: scoredSegments, frames: keptFrames };
        } finally {
            if (managedServer) {
                this.activeProcesses.delete(managedServer);
                await killProcessTree(managedServer, true);
            }
        }
    }

    private async callLlamaServer(prompt: string, baseUrl: string): Promise<string> {
        const endpoint = `${baseUrl.replace(/\/+$/, "")}/v1/chat/completions`;
        const response = await requestUrl({
            url: endpoint,
            method: "POST",
            headers: {
                "Content-Type": "application/json",
            },
            body: JSON.stringify({
                temperature: 0.1,
                messages: [
                    {
                        role: "system",
                        content: "You extract key sentence IDs and return strictly a JSON array of integers.",
                    },
                    {
                        role: "user",
                        content: prompt,
                    },
                ],
            }),
        });

        const data = response.json as {
            choices?: Array<{ message?: { content?: string } }>;
        };
        return data.choices?.[0]?.message?.content ?? "[]";
    }

    private async triageFrameWithVlm(
        framePath: string,
        timestampSec: number,
        nearbyTranscript: string,
        baseUrl: string,
    ): Promise<VlmTriageDecision | null> {
        const bytes = await fs.readFile(framePath);
        const base64 = bytes.toString("base64");
        const endpoint = `${baseUrl.replace(/\/+$/, "")}/v1/chat/completions`;

        const userText = [
            `Timestamp: ${formatTimestamp(timestampSec)}.`,
            nearbyTranscript ? `Nearby transcript: ${nearbyTranscript}` : "",
            'Decide if this video frame is visually informative for study notes (e.g. a plot, diagram, equation, code snippet, technical slide, or visual concept). Reject talking heads, webcams, intros/outros, blank screens, and sponsor segments.',
            'Return ONLY strict JSON: {"interesting": boolean, "kind": "plot"|"diagram"|"equation"|"code"|"slide"|"concept"|"none", "caption": "<1 concise learning takeaway>"}',
        ]
            .filter(Boolean)
            .join("\n");

        const response = await requestUrl({
            url: endpoint,
            method: "POST",
            headers: {
                "Content-Type": "application/json",
            },
            body: JSON.stringify({
                temperature: 0.1,
                max_tokens: 180,
                messages: [
                    {
                        role: "system",
                        content:
                            "You triage video frames for study notes and return strictly a single JSON object with keys interesting, kind, and caption.",
                    },
                    {
                        role: "user",
                        content: [
                            {
                                type: "image_url",
                                image_url: {
                                    url: `data:image/jpeg;base64,${base64}`,
                                },
                            },
                            {
                                type: "text",
                                text: userText,
                            },
                        ],
                    },
                ],
            }),
        });

        const data = response.json as {
            choices?: Array<{ message?: { content?: string } }>;
        };
        const content = data.choices?.[0]?.message?.content ?? "";
        return parseVlmTriageJson(content);
    }
}
