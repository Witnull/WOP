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

export async function openReviewInMainWindow(
    app: App,
    note: TFile,
    state: TranscriptReviewViewState,
    focus = true,
): Promise<WorkspaceLeaf> {
    const workspace = app.workspace;
    const leftLeaf = findMainNoteLeaf(workspace, note.path)
        ?? workspace.createLeafInParent(workspace.rootSplit, 0);
    if (!(leftLeaf.view instanceof MarkdownView) || leftLeaf.view.file?.path !== note.path) {
        await leftLeaf.openFile(note, { active: false });
    }

    const existingReview = workspace.getLeavesOfType(VIEW_TYPE_TRANSCRIPT_REVIEW).find((leaf) => {
        if (leaf.getRoot() !== workspace.rootSplit) return false;
        const existing = leaf.view.getState() as Partial<TranscriptReviewViewState>;
        return existing.notePath === note.path && existing.cachePath === state.cachePath;
    });
    if (!existingReview) {
        const rightLeaf = workspace.createLeafBySplit(leftLeaf, "vertical");
        await rightLeaf.setViewState({ type: VIEW_TYPE_TRANSCRIPT_REVIEW, active: false, state: { ...state } });
    }

    if (focus) {
        workspace.setActiveLeaf(leftLeaf, { focus: true });
        focusMainObsidianWindow();
    }
    return leftLeaf;
}
