import { ChildProcess, spawn } from "child_process";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { requestUrl } from "obsidian";
import type { TranscribeSettings } from "./settings";
import type { TranscribeJobStatus, TranscriptSegment } from "./types";

const UTF8_SPAWN_ENV: NodeJS.ProcessEnv = {
    ...process.env,
    PYTHONUTF8: "1",
    PYTHONIOENCODING: "utf-8",
    LANG: "C.UTF-8",
    LC_ALL: "C.UTF-8",
};

export interface PipelineProgressEvent {
    status: TranscribeJobStatus;
    progress: number;
    stageLabel: string;
    title?: string;
}

export interface PipelineResult {
    title: string;
    segments: TranscriptSegment[];
}

export interface ExecutableTestResult {
    ok: boolean;
    message: string;
}

export function formatTimestamp(seconds: number): string {
    const safe = Math.max(0, Math.floor(seconds));
    const hrs = Math.floor(safe / 3600);
    const mins = Math.floor((safe % 3600) / 60);
    const secs = safe % 60;
    const pad = (n: number): string => String(n).padStart(2, "0");
    return hrs > 0 ? `${pad(hrs)}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

function parseWhisperTimeToSec(raw: string): number {
    const clean = raw.trim().replace(",", ".");
    const parts = clean.split(":").map(Number);
    if (parts.length === 3 && parts.every((n) => Number.isFinite(n))) {
        return (parts[0] ?? 0) * 3600 + (parts[1] ?? 0) * 60 + (parts[2] ?? 0);
    }
    if (parts.length === 2 && parts.every((n) => Number.isFinite(n))) {
        return (parts[0] ?? 0) * 60 + (parts[1] ?? 0);
    }
    const asNum = Number(clean);
    return Number.isFinite(asNum) ? asNum : 0;
}

export function parseHighlightedIds(rawText: string): Set<number> {
    const ids = new Set<number>();
    const trimmed = rawText.trim();
    if (!trimmed) {
        return ids;
    }

    const tryParseArray = (candidate: string): boolean => {
        try {
            const parsed: unknown = JSON.parse(candidate);
            if (Array.isArray(parsed)) {
                for (const item of parsed) {
                    const n = Number(item);
                    if (Number.isInteger(n) && n > 0) {
                        ids.add(n);
                    }
                }
                return true;
            }
        } catch {
            // Continue to fallback extraction.
        }
        return false;
    };

    if (tryParseArray(trimmed)) {
        return ids;
    }

    const arrayMatch = trimmed.match(/\[\s*\d+(?:\s*,\s*\d+)*\s*\]/);
    if (arrayMatch && tryParseArray(arrayMatch[0])) {
        return ids;
    }

    return ids;
}

/**
 * Forcefully terminates a spawned process AND its entire child tree (critical on Windows
 * to release CUDA VRAM held by llama-server / whisper-cli / Python faster-whisper).
 */
export function killProcessTree(child: ChildProcess | null | undefined): Promise<void> {
    if (!child || child.killed || child.exitCode !== null) {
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

        try {
            child.kill("SIGTERM");
        } catch {
            resolve();
            return;
        }

        const timer = setTimeout(() => {
            if (child.exitCode === null) {
                try {
                    child.kill("SIGKILL");
                } catch {
                    // Ignore.
                }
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
        const child = spawn(command, args, { windowsHide: true, env: UTF8_SPAWN_ENV });
        let stdout = "";
        let stderr = "";
        let settled = false;

        const finalizeKill = async (): Promise<void> => {
            await killProcessTree(child);
        };

        const timer = setTimeout(() => {
            if (!settled) {
                settled = true;
                void finalizeKill().finally(() => {
                    reject(new Error(`Timed out running "${command}" after ${Math.round(timeoutMs / 1000)}s.`));
                });
            }
        }, timeoutMs);

        child.stdout.on("data", (chunk: Buffer) => {
            stdout += chunk.toString("utf8");
        });
        child.stderr.on("data", (chunk: Buffer) => {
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
        const firstLine = res.stdout.trim().split(/\r?\n/)[0]?.trim();
        const mib = Number(firstLine);
        return Number.isFinite(mib) && mib > 0 ? mib : null;
    } catch {
        return null;
    }
}

async function resolveWhisperParallelWorkers(settings: TranscribeSettings): Promise<{
    workers: number;
    batchSize: number;
}> {
    if (settings.whisperParallelMode !== "auto") {
        const manual = Math.max(1, Math.min(4, Number(settings.whisperParallelMode) || 1));
        return { workers: manual, batchSize: manual * 8 };
    }

    const freeMiB = await detectFreeVramMiB();
    if (freeMiB === null || freeMiB < 4096) {
        return { workers: 1, batchSize: 8 };
    }
    if (freeMiB < 7680) {
        return { workers: 2, batchSize: 16 };
    }
    if (freeMiB < 11500) {
        return { workers: 3, batchSize: 24 };
    }
    return { workers: 4, batchSize: 32 };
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

export async function testWhisperCli(settings: TranscribeSettings): Promise<ExecutableTestResult> {
    if (!settings.whisperCliPath) {
        return { ok: false, message: "whisper-cli path is empty." };
    }
    const res = await runQuickCommand(settings.whisperCliPath, ["--help"]);
    if (res.code !== 0 && !res.stdout.includes("usage") && !res.stderr.includes("usage")) {
        return { ok: false, message: `whisper-cli failed: ${res.stderr.trim() || `exit ${String(res.code)}`}` };
    }
    if (!settings.whisperModelPath) {
        return { ok: false, message: "whisper-cli OK, but model path is empty." };
    }
    if (!(await fileExists(settings.whisperModelPath))) {
        return { ok: false, message: `Model file not found: ${settings.whisperModelPath}` };
    }
    const { workers } = await resolveWhisperParallelWorkers(settings);
    return {
        ok: true,
        message: `whisper-cli & ${path.basename(settings.whisperModelPath)} ready (${workers} parallel worker${workers > 1 ? "s" : ""}).`,
    };
}

export async function testWhisperServer(settings: TranscribeSettings): Promise<ExecutableTestResult> {
    const target = settings.whisperServerUrl.trim();
    if (!target) {
        return { ok: false, message: "whisper-server URL is empty." };
    }
    const origin = new URL(target).origin;
    const res = await requestUrl({ url: `${origin}/`, method: "GET", throw: false });
    if (res.status >= 200 && res.status < 500) {
        return { ok: true, message: `whisper-server reachable at ${origin} (HTTP ${res.status}).` };
    }
    return { ok: false, message: `whisper-server unreachable at ${origin} (HTTP ${res.status}).` };
}

export async function testFasterWhisper(settings: TranscribeSettings): Promise<ExecutableTestResult> {
    const checkScript = [
        "import gc, faster_whisper, ctranslate2",
        "cuda = ctranslate2.get_cuda_device_count()",
        "print(f'faster-whisper {faster_whisper.__version__}, CUDA GPUs: {cuda}')",
        "gc.collect()",
    ].join("; ");

    const res = await runQuickCommand(settings.fasterWhisperPythonPath, ["-c", checkScript], 20000);
    if (res.code !== 0) {
        return { ok: false, message: res.stderr.trim().slice(-240) || `Python exited with ${String(res.code)}` };
    }
    const { batchSize } = await resolveWhisperParallelWorkers(settings);
    return { ok: true, message: `${res.stdout.trim() || "faster-whisper OK"} (batch=${batchSize})` };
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
        return { ok: true, message: checks.join(" • ") };
    }

    const endpoint = `${settings.llamaServerUrl.replace(/\/+$/, "")}/health`;
    const res = await requestUrl({ url: endpoint, method: "GET", throw: false });
    if (res.status === 200) {
        return { ok: true, message: `External llama-server healthy at ${settings.llamaServerUrl}.` };
    }
    return { ok: false, message: `llama-server health check failed (HTTP ${res.status}) at ${endpoint}.` };
}

export async function testLlamaCli(settings: TranscribeSettings): Promise<ExecutableTestResult> {
    if (!settings.llamaCliPath) {
        return { ok: false, message: "llama-cli executable path is empty." };
    }
    const ver = await runQuickCommand(settings.llamaCliPath, ["--version"]);
    if (ver.code !== 0) {
        return { ok: false, message: `llama-cli failed: ${ver.stderr.trim() || `exit ${String(ver.code)}`}` };
    }
    if (!(await fileExists(settings.llamaModelPath))) {
        return { ok: false, message: `Main GGUF model not found: ${settings.llamaModelPath || "(empty)"}` };
    }
    return { ok: true, message: `llama-cli & model (${path.basename(settings.llamaModelPath)}) ready.` };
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

    // Latest llama.cpp (2026) speculative MTP flags: --spec-type draft-mtp & --spec-draft-n-max.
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

export class TranscribePipelineRunner {
    private readonly activeProcesses = new Set<ChildProcess>();

    async killAll(): Promise<void> {
        const procs = Array.from(this.activeProcesses);
        this.activeProcesses.clear();
        await Promise.all(procs.map((proc) => killProcessTree(proc)));
    }

    /**
     * Strict VRAM-safe sequential lifecycle:
     * 1. yt-dlp (with ffmpeg-location)
     * 2. Load Whisper at max optimal parallelism
     * 3. Unload Whisper + release VRAM + delete temp audio
     * 4. Load llama-server at max GPU layers (MTP enabled)
     * 5. Unload llama-server + release 100% VRAM
     * 6. Emit Ready state & notification
     */
    async runJob(
        url: string,
        settings: TranscribeSettings,
        onProgress: (evt: PipelineProgressEvent) => void,
    ): Promise<PipelineResult> {
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "wop-transcribe-"));

        try {
            // Stage 1: yt-dlp audio ingestion (0% -> 15%)
            onProgress({ status: "downloading", progress: 2, stageLabel: "yt-dlp: Fetching metadata" });
            const title = await this.fetchTitle(url, settings);
            onProgress({ status: "downloading", progress: 5, stageLabel: "yt-dlp: Downloading audio", title });

            const audioPath = await this.downloadAudio(url, tempDir, settings, (dlPct) => {
                const mapped = 5 + (dlPct / 100) * 10;
                onProgress({ status: "downloading", progress: mapped, stageLabel: "yt-dlp: Downloading audio", title });
            });

            // Stage 2: Load Whisper at max optimal VRAM parallelism (15% -> 75%)
            const parallel = await resolveWhisperParallelWorkers(settings);
            onProgress({
                status: "transcribing",
                progress: 16,
                stageLabel: `Whisper (${parallel.workers}x parallel): Transcribing`,
                title,
            });
            const rawSegments = await this.runStt(audioPath, tempDir, settings, parallel, (sttPct) => {
                const mapped = 16 + (sttPct / 100) * 59;
                onProgress({
                    status: "transcribing",
                    progress: mapped,
                    stageLabel: `Whisper (${parallel.workers}x): Transcribing`,
                    title,
                });
            });

            // Stage 3: Explicitly unload Whisper & reclaim VRAM before loading LLM (75% -> 78%)
            onProgress({ status: "transcribing", progress: 76, stageLabel: "Unloading Whisper & freeing VRAM", title });
            await this.killAll();
            await fs.rm(audioPath, { force: true }).catch(() => undefined);
            // Brief settle pause so Windows CUDA driver releases Whisper VRAM before LLM loads.
            await new Promise((resolve) => setTimeout(resolve, 500));

            // Stage 4 & 5: Load LLM max (llama-server + MTP) -> score -> unload LLM (78% -> 100%)
            onProgress({ status: "highlighting", progress: 79, stageLabel: "Loading LLM (llama-server)", title });
            const segments = await this.runHighlighting(rawSegments, settings, (hlPct, label) => {
                const mapped = 80 + (hlPct / 100) * 18;
                onProgress({ status: "highlighting", progress: mapped, stageLabel: label, title });
            });

            onProgress({ status: "highlighting", progress: 99, stageLabel: "Unloading LLM & freeing VRAM", title });
            await this.killAll();

            onProgress({ status: "ready", progress: 100, stageLabel: "Done", title });
            return { title, segments };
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
        return new Promise((resolve, reject) => {
            const child = spawn(command, args, { windowsHide: true, env: UTF8_SPAWN_ENV });
            this.activeProcesses.add(child);

            let stdout = "";
            let stderr = "";
            let stdoutBuf = "";
            let stderrBuf = "";

            child.stdout.on("data", (chunk: Buffer) => {
                const text = chunk.toString("utf8");
                stdout += text;
                if (options.onStdoutLine) {
                    stdoutBuf += text;
                    const lines = stdoutBuf.split(/\r?\n/);
                    stdoutBuf = lines.pop() ?? "";
                    lines.forEach((line) => options.onStdoutLine?.(line));
                }
            });

            child.stderr.on("data", (chunk: Buffer) => {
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
                void killProcessTree(child);
                reject(new Error(formatSpawnError(command, err)));
            });

            child.on("close", (code) => {
                this.activeProcesses.delete(child);
                if (stdoutBuf && options.onStdoutLine) {
                    options.onStdoutLine(stdoutBuf);
                }
                if (stderrBuf && options.onStderrLine) {
                    options.onStderrLine(stderrBuf);
                }
                void killProcessTree(child).finally(() => {
                    if (code === 0) {
                        resolve({ stdout, stderr });
                    } else {
                        reject(new Error(`${command} exited with code ${String(code)}: ${stderr.slice(-400)}`));
                    }
                });
            });
        });
    }

    private async fetchTitle(url: string, settings: TranscribeSettings): Promise<string> {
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
            const meta = JSON.parse(stdout) as { title?: unknown; fulltitle?: unknown };
            const title = String(meta.title ?? meta.fulltitle ?? "").trim();
            if (title) {
                return title;
            }
        } catch {
            // Fallback to URL-derived title.
        }
        return url.replace(/^https?:\/\//i, "").slice(0, 64);
    }

    private async downloadAudio(
        url: string,
        tempDir: string,
        settings: TranscribeSettings,
        onPercent: (pct: number) => void,
    ): Promise<string> {
        const useWav = settings.sttEngine !== "faster-whisper";
        const ext = useWav ? "wav" : "opus";
        const outTemplate = path.join(tempDir, `audio.%(ext)s`);

        const args = ["--no-playlist", "--newline", "-x", "--audio-format", ext];
        if (settings.ffmpegPath && settings.ffmpegPath !== "ffmpeg") {
            args.push("--ffmpeg-location", settings.ffmpegPath);
        }
        if (useWav) {
            args.push("--postprocessor-args", "ffmpeg:-ar 16000 -ac 1");
        }
        args.push("-o", outTemplate, url);

        await this.spawnTracked(settings.ytDlpPath, args, {
            onStdoutLine: (line) => {
                const match = line.match(/\[download\]\s+(\d+(?:\.\d+)?)%/);
                if (match && match[1]) {
                    const pct = Number(match[1]);
                    if (Number.isFinite(pct)) {
                        onPercent(Math.max(0, Math.min(100, pct)));
                    }
                }
            },
        });

        const expectedPath = path.join(tempDir, `audio.${ext}`);
        if (await fileExists(expectedPath)) {
            return expectedPath;
        }
        const entries = await fs.readdir(tempDir);
        const fallback = entries.find((name) => name.startsWith("audio."));
        if (fallback) {
            return path.join(tempDir, fallback);
        }
        throw new Error("yt-dlp did not produce an audio file.");
    }

    private async runStt(
        audioPath: string,
        tempDir: string,
        settings: TranscribeSettings,
        parallel: { workers: number; batchSize: number },
        onPercent: (pct: number) => void,
    ): Promise<TranscriptSegment[]> {
        if (settings.sttEngine === "whisper-cli") {
            return this.runWhisperCli(audioPath, tempDir, settings, parallel.workers, onPercent);
        }
        if (settings.sttEngine === "whisper-server") {
            return this.runWhisperServer(audioPath, settings, onPercent);
        }
        return this.runFasterWhisper(audioPath, settings, parallel.batchSize, onPercent);
    }

    private async runWhisperCli(
        audioPath: string,
        tempDir: string,
        settings: TranscribeSettings,
        workers: number,
        onPercent: (pct: number) => void,
    ): Promise<TranscriptSegment[]> {
        if (!settings.whisperModelPath) {
            throw new Error("Configure the whisper.cpp GGML/GGUF model path in WOP → Transcribe settings.");
        }

        const outBase = path.join(tempDir, "transcript");
        const threadsPerWorker = Math.max(1, Math.floor(settings.llamaThreads / Math.max(1, workers)));
        const args = [
            "-m",
            settings.whisperModelPath,
            "-f",
            audioPath,
            "-p",
            String(workers),
            "-t",
            String(threadsPerWorker),
            "-oj",
            "-of",
            outBase,
            "--print-progress",
        ];
        if (settings.whisperLanguage && settings.whisperLanguage !== "auto") {
            args.push("-l", settings.whisperLanguage);
        }

        await this.spawnTracked(settings.whisperCliPath, args, {
            onStderrLine: (line) => {
                const match = line.match(/progress\s*=\s*(\d+)%/i);
                if (match && match[1]) {
                    const pct = Number(match[1]);
                    if (Number.isFinite(pct)) {
                        onPercent(Math.max(0, Math.min(100, pct)));
                    }
                }
            },
        });

        const jsonRaw = await fs.readFile(`${outBase}.json`, "utf8");
        const parsed = JSON.parse(jsonRaw) as {
            transcription?: Array<{
                timestamps?: { from?: string; to?: string };
                offsets?: { from?: number; to?: number };
                text?: string;
            }>;
        };

        const segments: TranscriptSegment[] = [];
        for (const item of parsed.transcription ?? []) {
            const text = (item.text ?? "").trim();
            if (!text) {
                continue;
            }
            const startSec =
                typeof item.offsets?.from === "number"
                    ? item.offsets.from / 1000
                    : parseWhisperTimeToSec(item.timestamps?.from ?? "0");
            const endSec =
                typeof item.offsets?.to === "number"
                    ? item.offsets.to / 1000
                    : parseWhisperTimeToSec(item.timestamps?.to ?? String(startSec));

            segments.push({
                id: segments.length + 1,
                startSec,
                endSec,
                timestamp: formatTimestamp(startSec),
                text,
                highlight: false,
            });
        }

        onPercent(100);
        return segments;
    }

    private async runWhisperServer(
        audioPath: string,
        settings: TranscribeSettings,
        onPercent: (pct: number) => void,
    ): Promise<TranscriptSegment[]> {
        const audioBytes = await fs.readFile(audioPath);
        const boundary = `----WopWhisperBoundary${Date.now().toString(16)}`;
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
        if (settings.whisperLanguage && settings.whisperLanguage !== "auto") {
            pushField("language", settings.whisperLanguage);
        }

        parts.push(
            Buffer.from(
                `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${path.basename(audioPath)}"\r\nContent-Type: audio/wav\r\n\r\n`,
                "utf8",
            ),
        );
        parts.push(audioBytes);
        parts.push(Buffer.from(`\r\n--${boundary}--\r\n`, "utf8"));

        const bodyBuf = Buffer.concat(parts);
        const arrayBuffer = bodyBuf.buffer.slice(bodyBuf.byteOffset, bodyBuf.byteOffset + bodyBuf.byteLength);

        onPercent(30);
        const response = await requestUrl({
            url: settings.whisperServerUrl,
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
            const startSec = Number(seg.start) || 0;
            const endSec = Number(seg.end) || startSec;
            segments.push({
                id: segments.length + 1,
                startSec,
                endSec,
                timestamp: formatTimestamp(startSec),
                text,
                highlight: false,
            });
        }

        if (segments.length === 0 && parsed.text?.trim()) {
            segments.push({
                id: 1,
                startSec: 0,
                endSec: 0,
                timestamp: "00:00",
                text: parsed.text.trim(),
                highlight: false,
            });
        }

        onPercent(100);
        return segments;
    }

    private async runFasterWhisper(
        audioPath: string,
        settings: TranscribeSettings,
        batchSize: number,
        onPercent: (pct: number) => void,
    ): Promise<TranscriptSegment[]> {
        // Uses BatchedInferencePipeline (when available) for parallel GPU throughput + explicit VRAM cleanup.
        const pyScript = [
            "import gc, json, sys",
            "from faster_whisper import WhisperModel",
            "try:",
            "    from faster_whisper import BatchedInferencePipeline",
            "except Exception:",
            "    BatchedInferencePipeline = None",
            "audio_path, model_name, compute_type, lang, batch_sz = sys.argv[1:6]",
            "batch_sz = int(batch_sz)",
            "model = WhisperModel(model_name, device='auto', compute_type=compute_type)",
            "pipe = BatchedInferencePipeline(model=model) if (BatchedInferencePipeline and batch_sz > 1) else None",
            "try:",
            "    kw = {} if lang == 'auto' else {'language': lang}",
            "    if pipe is not None:",
            "        segments, info = pipe.transcribe(audio_path, batch_size=batch_sz, **kw)",
            "    else:",
            "        segments, info = model.transcribe(audio_path, beam_size=5, **kw)",
            "    dur = float(getattr(info, 'duration', 0.0) or 0.0)",
            "    for seg in segments:",
            "        pct = min(100.0, (seg.end / dur) * 100.0) if dur > 0 else 50.0",
            "        print(json.dumps({'type':'seg','start':seg.start,'end':seg.end,'text':seg.text.strip(),'pct':pct}), flush=True)",
            "finally:",
            "    del pipe",
            "    del model",
            "    gc.collect()",
        ].join("\n");

        const segments: TranscriptSegment[] = [];
        await this.spawnTracked(
            settings.fasterWhisperPythonPath,
            [
                "-c",
                pyScript,
                audioPath,
                settings.fasterWhisperModel,
                settings.fasterWhisperComputeType,
                settings.whisperLanguage,
                String(batchSize),
            ],
            {
                onStdoutLine: (line) => {
                    try {
                        const evt = JSON.parse(line) as {
                            type?: string;
                            start?: number;
                            end?: number;
                            text?: string;
                            pct?: number;
                        };
                        if (evt.type === "seg" && evt.text) {
                            const startSec = Number(evt.start) || 0;
                            const endSec = Number(evt.end) || startSec;
                            segments.push({
                                id: segments.length + 1,
                                startSec,
                                endSec,
                                timestamp: formatTimestamp(startSec),
                                text: evt.text,
                                highlight: false,
                            });
                            if (typeof evt.pct === "number") {
                                onPercent(evt.pct);
                            }
                        }
                    } catch {
                        // Ignore non-JSON log lines.
                    }
                },
            },
        );

        onPercent(100);
        return segments;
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

    private async startManagedLlamaServer(settings: TranscribeSettings): Promise<ChildProcess> {
        if (!settings.llamaModelPath) {
            throw new Error("Configure the main GGUF model path in WOP → Transcribe settings.");
        }
        if (settings.llamaMtpMode === "separate" && !settings.llamaMtpModelPath) {
            throw new Error("Configure the separate MTP GGUF path in WOP → Transcribe settings.");
        }

        const parsed = new URL(settings.llamaServerUrl);
        const host = parsed.hostname || "127.0.0.1";
        const port = parsed.port || "8080";
        const args = buildLlamaServerArgs(settings, host, port);

        const serverProc = spawn(settings.llamaServerPath, args, { windowsHide: true, env: UTF8_SPAWN_ENV });
        this.activeProcesses.add(serverProc);

        let stderrTail = "";
        serverProc.stderr.on("data", (chunk: Buffer) => {
            stderrTail = (stderrTail + chunk.toString("utf8")).slice(-600);
        });

        let exitedEarly = false;
        serverProc.on("exit", () => {
            exitedEarly = true;
            this.activeProcesses.delete(serverProc);
        });

        const deadline = Date.now() + 90000;
        while (Date.now() < deadline) {
            if (exitedEarly) {
                throw new Error(`llama-server exited during startup: ${stderrTail}`);
            }
            if (await this.isLlamaServerHealthy(settings.llamaServerUrl)) {
                return serverProc;
            }
            await new Promise((resolve) => setTimeout(resolve, 500));
        }

        await killProcessTree(serverProc);
        this.activeProcesses.delete(serverProc);
        throw new Error(`Timed out waiting for llama-server to become healthy: ${stderrTail}`);
    }

    private async runHighlighting(
        segments: TranscriptSegment[],
        settings: TranscribeSettings,
        onPercent: (pct: number, label: string) => void,
    ): Promise<TranscriptSegment[]> {
        if (segments.length === 0) {
            onPercent(100, "Done");
            return segments;
        }

        let managedServer: ChildProcess | null = null;

        try {
            if (
                settings.llmMode === "llama-server" &&
                settings.llamaServerAutoManage &&
                !(await this.isLlamaServerHealthy(settings.llamaServerUrl))
            ) {
                onPercent(5, "Loading llama-server (max GPU)");
                managedServer = await this.startManagedLlamaServer(settings);
            }

            const batchSize = Math.max(20, settings.highlightBatchSize);
            const totalBatches = Math.ceil(segments.length / batchSize);
            const highlightedIds = new Set<number>();

            for (let b = 0; b < totalBatches; b++) {
                const slice = segments.slice(b * batchSize, (b + 1) * batchSize);
                const numberedBlock = slice.map((seg) => `${seg.id}: [${seg.timestamp}] ${seg.text}`).join("\n");
                const fullPrompt = `${settings.highlightPrompt}\n\n${numberedBlock}\n\nJSON array:`;

                let rawOutput = "";
                try {
                    if (settings.llmMode === "llama-server") {
                        rawOutput = await this.callLlamaServer(fullPrompt, settings);
                    } else {
                        rawOutput = await this.callLlamaCli(fullPrompt, settings);
                    }
                } catch {
                    rawOutput = "[]";
                }

                const batchIds = parseHighlightedIds(rawOutput);
                batchIds.forEach((id) => highlightedIds.add(id));
                onPercent(10 + ((b + 1) / totalBatches) * 90, `LLM highlighting (${b + 1}/${totalBatches})`);
            }

            return segments.map((seg) => ({
                ...seg,
                highlight: highlightedIds.has(seg.id),
            }));
        } finally {
            if (managedServer) {
                this.activeProcesses.delete(managedServer);
                await killProcessTree(managedServer);
            }
        }
    }

    private async callLlamaServer(prompt: string, settings: TranscribeSettings): Promise<string> {
        const endpoint = `${settings.llamaServerUrl.replace(/\/+$/, "")}/v1/chat/completions`;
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

    private async callLlamaCli(prompt: string, settings: TranscribeSettings): Promise<string> {
        if (!settings.llamaModelPath) {
            throw new Error("Configure the llama.cpp GGUF model path in WOP → Transcribe settings.");
        }

        const args = [
            "-m",
            settings.llamaModelPath,
            "-ngl",
            String(settings.llamaNgl),
            "-c",
            String(settings.llamaContextSize),
            "-t",
            String(settings.llamaThreads),
            "--temp",
            "0.1",
            "--no-display-prompt",
            "-n",
            "512",
            "-p",
            prompt,
        ];
        if (settings.llamaFlashAttn) {
            args.push("-fa", "on");
        }

        const { stdout } = await this.spawnTracked(settings.llamaCliPath, args);
        return stdout;
    }
}
