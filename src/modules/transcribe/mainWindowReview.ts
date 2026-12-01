import { MarkdownView, type App, type TFile, type Workspace, type WorkspaceLeaf } from "obsidian";
import { focusMainObsidianWindow } from "../assistantDot/assistantDot";
import type { TranscriptReviewViewState } from "./reviewView";
import { VIEW_TYPE_TRANSCRIPT_REVIEW } from "./types";

export function findMainNoteLeaf(workspace: Workspace, notePath: string): WorkspaceLeaf | null {
    return workspace.getLeavesOfType("markdown").find((leaf) =>
        leaf.getRoot() === workspace.rootSplit &&
        leaf.view instanceof MarkdownView && leaf.view.file?.path === notePath,
    ) ?? null;
}

export function detachNonMainReviewLeaves(workspace: Workspace): void {
    const strayLeaves = workspace
        .getLeavesOfType(VIEW_TYPE_TRANSCRIPT_REVIEW)
        .filter((leaf) => leaf.getRoot() !== workspace.rootSplit);
    for (const leaf of strayLeaves) {
        leaf.detach();
    }
}

function getOrCreateMainWindowLeaf(workspace: Workspace, notePath: string): WorkspaceLeaf {
    const existingNoteLeaf = findMainNoteLeaf(workspace, notePath);
    if (existingNoteLeaf) {
        return existingNoteLeaf;
    }

    const emptyMainLeaf = workspace.getLeavesOfType("empty").find(
        (leaf) => leaf.getRoot() === workspace.rootSplit,
    );
    if (emptyMainLeaf) {
        return emptyMainLeaf;
    }

    // Always anchor tab creation in rootSplit so Transcribe never opens inside
    // an active Insta Note or other popout window.
    const mainAnchor = workspace.getMostRecentLeaf(workspace.rootSplit);
    if (mainAnchor) {
        workspace.setActiveLeaf(mainAnchor, { focus: false });
        const tabLeaf = workspace.getLeaf("tab");
        if (tabLeaf.getRoot() === workspace.rootSplit) {
            return tabLeaf;
        }
        tabLeaf.detach();
    }

    return workspace.createLeafInParent(workspace.rootSplit, 0);
}

function readReviewState(leaf: WorkspaceLeaf): Partial<TranscriptReviewViewState> {
    const serialized = leaf.getViewState().state as Partial<TranscriptReviewViewState> | undefined;
    if (serialized?.notePath || serialized?.cachePath || serialized?.jobId) {
        return serialized;
    }
    return leaf.view.getState() as Partial<TranscriptReviewViewState>;
}

export async function openReviewInMainWindow(
    app: App,
    note: TFile,
    state: TranscriptReviewViewState,
    focus = true,
): Promise<WorkspaceLeaf> {
    const workspace = app.workspace;
    detachNonMainReviewLeaves(workspace);

    const leftLeaf = getOrCreateMainWindowLeaf(workspace, note.path);

    if (!(leftLeaf.view instanceof MarkdownView) || leftLeaf.view.file?.path !== note.path) {
        await leftLeaf.openFile(note, { active: false });
    }

    const rootReviewLeaves = workspace.getLeavesOfType(VIEW_TYPE_TRANSCRIPT_REVIEW).filter(
        (leaf) => leaf.getRoot() === workspace.rootSplit,
    );
    const exactMatch = rootReviewLeaves.find((leaf) => {
        const existing = readReviewState(leaf);
        return existing.notePath === note.path && existing.cachePath === state.cachePath;
    });
    const reviewLeaf = exactMatch ?? rootReviewLeaves[0] ?? null;

    if (reviewLeaf) {
        if (!exactMatch) {
            await reviewLeaf.setViewState({
                type: VIEW_TYPE_TRANSCRIPT_REVIEW,
                active: false,
                state: { ...state },
            });
        }
        await workspace.revealLeaf(reviewLeaf);
    } else {
        const rightLeaf = workspace.createLeafBySplit(leftLeaf, "vertical");
        await rightLeaf.setViewState({
            type: VIEW_TYPE_TRANSCRIPT_REVIEW,
            active: false,
            state: { ...state },
        });
        await workspace.revealLeaf(rightLeaf);
    }

    if (focus) {
        workspace.setActiveLeaf(leftLeaf, { focus: true });
        focusMainObsidianWindow();
    }
    return leftLeaf;
}
