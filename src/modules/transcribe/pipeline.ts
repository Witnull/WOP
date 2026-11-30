import { ChildProcess, spawn } from "child_process";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { requestUrl } from "obsidian";
import type { TranscribeSettings } from "./settings";
import type { TranscribeJobStatus, TranscriptSegment } from "./types";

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

export function formatTimestamp(seconds: number): string {
    const safe = Math.max(0, Math.floor(seconds));
    const hrs = Math.floor(safe / 3600);
    const mins = Math.floor((safe % 3600) / 60);
    const secs = safe % 60;
    const pad = (n: number): string => String(n).padStart(2, "0");
    return hrs > 0 ? `${pad(hrs)}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

function parseWhisperTimeToSec(raw: string): number {
    // Handles "00:04:22,150" or "00:04:22.150"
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

    // Attempt direct JSON parse first.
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

    // Extract first JSON integer array inside markdown fences or prose.
    const arrayMatch = trimmed.match(/\[\s*\d+(?:\s*,\s*\d+)*\s*\]/);
    if (arrayMatch && tryParseArray(arrayMatch[0])) {
        return ids;
    }

    return ids;
}

export class TranscribePipelineRunner {
    private readonly activeProcesses = new Set<ChildProcess>();

    killAll(): void {
        this.activeProcesses.forEach((proc) => {
            try {
                proc.kill();
            } catch {
                // Ignore already exited processes.
            }
        });
        this.activeProcesses.clear();
    }

    async runJob(
        url: string,
        settings: TranscribeSettings,
        onProgress: (evt: PipelineProgressEvent) => void,
    ): Promise<PipelineResult> {
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "wop-transcribe-"));

        try {
            // Stage 1: Audio Ingestion (0% -> 20%)
            onProgress({ status: "downloading", progress: 2, stageLabel: "Fetching metadata & audio" });
            const title = await this.fetchTitle(url, settings);
            onProgress({ status: "downloading", progress: 6, stageLabel: "Downloading audio", title });

            const audioPath = await this.downloadAudio(url, tempDir, settings, (dlPct) => {
                const mapped = 6 + (dlPct / 100) * 14;
                onProgress({ status: "downloading", progress: mapped, stageLabel: "Downloading audio", title });
            });

            // Stage 2: Speech-to-Text (20% -> 85%)
            onProgress({ status: "transcribing", progress: 20, stageLabel: "Transcribing audio", title });
            const rawSegments = await this.runStt(audioPath, tempDir, settings, (sttPct) => {
                const mapped = 20 + (sttPct / 100) * 65;
                onProgress({ status: "transcribing", progress: mapped, stageLabel: "Transcribing audio", title });
            });

            // Stage 3: Sentence Highlighting via llama.cpp (85% -> 100%)
            onProgress({ status: "highlighting", progress: 85, stageLabel: "Extracting key highlights", title });
            const segments = await this.runHighlighting(rawSegments, settings, (hlPct) => {
                const mapped = 85 + (hlPct / 100) * 14;
                onProgress({ status: "highlighting", progress: mapped, stageLabel: "Extracting key highlights", title });
            });

            onProgress({ status: "ready", progress: 100, stageLabel: "Ready", title });
            return { title, segments };
        } finally {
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
            const child = spawn(command, args, { windowsHide: true });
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
                reject(err);
            });

            child.on("close", (code) => {
                this.activeProcesses.delete(child);
                if (stdoutBuf && options.onStdoutLine) {
                    options.onStdoutLine(stdoutBuf);
                }
                if (stderrBuf && options.onStderrLine) {
                    options.onStderrLine(stderrBuf);
                }
                if (code === 0) {
                    resolve({ stdout, stderr });
                } else {
                    reject(new Error(`${command} exited with code ${String(code)}: ${stderr.slice(-400)}`));
                }
            });
        });
    }

    private async fetchTitle(url: string, settings: TranscribeSettings): Promise<string> {
        try {
            const { stdout } = await this.spawnTracked(settings.ytDlpPath, [
                "--no-playlist",
                "--print",
                "%(title)s",
                url,
            ]);
            const firstLine = stdout.split(/\r?\n/).find((l) => l.trim().length > 0)?.trim();
            if (firstLine) {
                return firstLine;
            }
        } catch {
            // Fallback to URL-derived title if metadata fetch fails.
        }
        return url.replace(/^https?:\/\//i, "").slice(0, 64);
    }

    private async downloadAudio(
        url: string,
        tempDir: string,
        settings: TranscribeSettings,
        onPercent: (pct: number) => void,
    ): Promise<string> {
        // whisper.cpp binaries natively expect 16kHz mono WAV; faster-whisper reads opus directly.
        const useWav = settings.sttEngine !== "faster-whisper";
        const ext = useWav ? "wav" : "opus";
        const outTemplate = path.join(tempDir, `audio.%(ext)s`);

        const args = ["--no-playlist", "--newline", "-x", "--audio-format", ext];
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
        return expectedPath;
    }

    private async runStt(
        audioPath: string,
        tempDir: string,
        settings: TranscribeSettings,
        onPercent: (pct: number) => void,
    ): Promise<TranscriptSegment[]> {
        if (settings.sttEngine === "whisper-cli") {
            return this.runWhisperCli(audioPath, tempDir, settings, onPercent);
        }
        if (settings.sttEngine === "whisper-server") {
            return this.runWhisperServer(audioPath, settings, onPercent);
        }
        return this.runFasterWhisper(audioPath, settings, onPercent);
    }

    private async runWhisperCli(
        audioPath: string,
        tempDir: string,
        settings: TranscribeSettings,
        onPercent: (pct: number) => void,
    ): Promise<TranscriptSegment[]> {
        if (!settings.whisperModelPath) {
            throw new Error("Configure the whisper.cpp GGML/GGUF model path in WOP → Transcribe settings.");
        }

        const outBase = path.join(tempDir, "transcript");
        const args = [
            "-m",
            settings.whisperModelPath,
            "-f",
            audioPath,
            "-oj",
            "-of",
            outBase,
            "--print-progress",
        ];
        if (settings.whisperLanguage && settings.whisperLanguage !== "auto") {
            args.push("-l", settings.whisperLanguage);
        }

        // whisper-cli prints progress to stderr.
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
        onPercent: (pct: number) => void,
    ): Promise<TranscriptSegment[]> {
        const pyScript = [
            "import json, sys",
            "from faster_whisper import WhisperModel",
            "audio_path, model_name, compute_type, lang = sys.argv[1:5]",
            "model = WhisperModel(model_name, device='auto', compute_type=compute_type)",
            "kw = {} if lang == 'auto' else {'language': lang}",
            "segments, info = model.transcribe(audio_path, beam_size=5, **kw)",
            "dur = float(getattr(info, 'duration', 0.0) or 0.0)",
            "for seg in segments:",
            "    pct = min(100.0, (seg.end / dur) * 100.0) if dur > 0 else 50.0",
            "    print(json.dumps({'type':'seg','start':seg.start,'end':seg.end,'text':seg.text.strip(),'pct':pct}), flush=True)",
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

    private async runHighlighting(
        segments: TranscriptSegment[],
        settings: TranscribeSettings,
        onPercent: (pct: number) => void,
    ): Promise<TranscriptSegment[]> {
        if (segments.length === 0) {
            onPercent(100);
            return segments;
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
                // Keep non-highlighted transcript usable even if llama.cpp fails on a batch.
                rawOutput = "[]";
            }

            const batchIds = parseHighlightedIds(rawOutput);
            batchIds.forEach((id) => highlightedIds.add(id));
            onPercent(((b + 1) / totalBatches) * 100);
        }

        return segments.map((seg) => ({
            ...seg,
            highlight: highlightedIds.has(seg.id),
        }));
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
