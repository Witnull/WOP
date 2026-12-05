export type TranscribeJobStatus =
    | "queued"
    | "downloading"
    | "transcribing"
    | "highlighting"
    | "ready"
    | "error";

export interface TranscriptFrame {
    id: string;
    path: string; // Vault-relative path in .obsidian/transcripts-cache/<jobId>-frames/<file>.jpg
    timestampSec: number;
    timestamp: string;
    kind: string; // plot | diagram | equation | code | slide | concept
    caption: string;
}

export interface TranscriptSegment {
    id: number;
    startSec: number;
    endSec: number;
    timestamp: string;
    text: string;
    highlight: boolean;
    images?: TranscriptFrame[];
}

export interface TranscriptSummaryPoint {
    timestamp?: string;
    text: string;
}

export interface TranscriptSummary {
    coreThesis: string;
    points: TranscriptSummaryPoint[];
    assumptions: string[];
    challenges: string[];
    entities: string[];
}

export interface CachedTranscriptPayload {
    jobId: string;
    url: string;
    title: string;
    createdAt: number;
    sttEngine: string;
    llmEngine: string;
    notePath?: string;
    summary?: TranscriptSummary;
    segments: TranscriptSegment[];
}

export interface TranscribeJob {
    id: string;
    url: string;
    title: string;
    status: TranscribeJobStatus;
    progress: number;
    timestamp: number;
    cachePath: string;
    notePath?: string;
    unread: boolean;
    errorMessage?: string;
    isSession?: boolean;
}

export const VIEW_TYPE_TRANSCRIPT_REVIEW = "wop-transcript-review";
