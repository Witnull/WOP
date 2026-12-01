export type TranscribeJobStatus =
    | "queued"
    | "downloading"
    | "transcribing"
    | "highlighting"
    | "ready"
    | "error";

export interface TranscriptSegment {
    id: number;
    startSec: number;
    endSec: number;
    timestamp: string;
    text: string;
    highlight: boolean;
}

export interface CachedTranscriptPayload {
    jobId: string;
    url: string;
    title: string;
    createdAt: number;
    sttEngine: string;
    llmEngine: string;
    notePath?: string;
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
