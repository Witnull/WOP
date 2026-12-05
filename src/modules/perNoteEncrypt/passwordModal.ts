import { App, Modal, setIcon } from "obsidian";

export type CrashRecoveryChoice = "keep-disk" | "restore-backup" | "cancel";

function createPasswordField(
	parent: HTMLElement,
	options: { placeholder: string; autocomplete: string; marginBottom: string },
): { input: HTMLInputElement; toggleBtn: HTMLButtonElement } {
	const wrap = parent.createDiv({ cls: "wop-pw-input-wrap" });
	wrap.setCssStyles({ marginBottom: options.marginBottom });

	const input = wrap.createEl("input", {
		type: "password",
		cls: "wop-pw-input",
		attr: {
			placeholder: options.placeholder,
			autocomplete: options.autocomplete,
		},
	});

	const toggleBtn = wrap.createEl("button", {
		type: "button",
		cls: "clickable-icon wop-pw-toggle-btn",
		attr: {
			"aria-label": "Show password",
			"aria-pressed": "false",
			title: "Show password",
			tabindex: "-1",
		},
	});
	setIcon(toggleBtn, "eye");

	let visible = false;
	toggleBtn.addEventListener("click", () => {
		visible = !visible;
		input.type = visible ? "text" : "password";
		setIcon(toggleBtn, visible ? "eye-off" : "eye");
		const label = visible ? "Hide password" : "Show password";
		toggleBtn.setAttribute("aria-label", label);
		toggleBtn.setAttribute("aria-pressed", String(visible));
		toggleBtn.setAttribute("title", label);
		input.focus();
	});

	return { input, toggleBtn };
}


export class PasswordModal extends Modal {
	private titleText: string;
	private submitText: string;
	private descriptionText?: string;
	private callback: (password: string) => Promise<boolean | string>;
	private onCancelCallback?: () => void;
	private submitted = false;

	constructor(
		app: App,
		title: string,
		submitText: string,
		callback: (password: string) => Promise<boolean | string>,
		options?: {
			description?: string;
			onCancel?: () => void;
		},
	) {
		super(app);
		this.titleText = title;
		this.submitText = submitText;
		this.callback = callback;
		this.descriptionText = options?.description;
		this.onCancelCallback = options?.onCancel;
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();

		contentEl.createEl("h2", { text: this.titleText });

		if (this.descriptionText) {
			contentEl.createEl("p", {
				text: this.descriptionText,
				cls: "setting-item-description",
			});
		}

		const form = contentEl.createEl("form");
		const { input, toggleBtn } = createPasswordField(form, {
			placeholder: "Password",
			autocomplete: "current-password",
			marginBottom: "0.75rem",
		});

		const errorEl = form.createDiv({ cls: "mod-warning" });
		errorEl.setCssStyles({ minHeight: "1.25rem", marginBottom: "0.75rem" });

		const actionsEl = form.createDiv();
		actionsEl.setCssStyles({ display: "flex", justifyContent: "flex-end", gap: "0.5rem" });

		const cancelBtn = actionsEl.createEl("button", {
			type: "button",
			text: "Cancel",
		});
		cancelBtn.addEventListener("click", () => {
			this.close();
		});

		const submitBtn = actionsEl.createEl("button", {
			type: "submit",
			text: this.submitText,
			cls: "mod-cta",
		});

		let busy = false;

		form.addEventListener("submit", (event) => {
			event.preventDefault();
			if (busy) {
				return;
			}
			const password = input.value;
			if (password.length === 0) {
				errorEl.setText("Enter a password.");
				input.focus();
				return;
			}

			busy = true;
			submitBtn.disabled = true;
			input.disabled = true;
			toggleBtn.disabled = true;
			errorEl.setText("");

			void (async () => {
				try {
					const result = await this.callback(password);
					if (result === true) {
						this.submitted = true;
						this.close();
						return;
					}
					errorEl.setText(typeof result === "string" ? result : "Invalid password.");
				} catch (error) {
					errorEl.setText(
						error instanceof Error ? error.message : "Operation failed.",
					);
				} finally {
					busy = false;
					submitBtn.disabled = false;
					input.disabled = false;
					toggleBtn.disabled = false;
					if (!this.submitted) {
						input.focus();
						input.select();
					}
				}
			})();
		});

		window.setTimeout(() => {
			input.focus();
		}, 0);
	}

	onClose(): void {
		this.contentEl.empty();
		if (!this.submitted) {
			this.onCancelCallback?.();
		}
	}
}

export class SetPasswordModal extends Modal {
	private titleText: string;
	private submitLabel: string;
	private callback: (password: string) => Promise<boolean | string>;
	private onCancelCallback?: () => void;
	private submitted = false;

	constructor(
		app: App,
		title: string,
		submitLabel: string,
		callback: (password: string) => Promise<boolean | string>,
		onCancel?: () => void,
	) {
		super(app);
		this.titleText = title;
		this.submitLabel = submitLabel;
		this.callback = callback;
		this.onCancelCallback = onCancel;
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();

		contentEl.createEl("h2", { text: this.titleText });

		const form = contentEl.createEl("form");

		const { input: firstInput, toggleBtn: firstToggle } = createPasswordField(form, {
			placeholder: "New password",
			autocomplete: "new-password",
			marginBottom: "0.5rem",
		});

		const { input: confirmInput, toggleBtn: confirmToggle } = createPasswordField(form, {
			placeholder: "Confirm password",
			autocomplete: "new-password",
			marginBottom: "0.75rem",
		});

		const errorEl = form.createDiv({ cls: "mod-warning" });
		errorEl.setCssStyles({ minHeight: "1.25rem", marginBottom: "0.75rem" });

		const actionsEl = form.createDiv();
		actionsEl.setCssStyles({ display: "flex", justifyContent: "flex-end", gap: "0.5rem" });

		const cancelBtn = actionsEl.createEl("button", {
			type: "button",
			text: "Cancel",
		});
		cancelBtn.addEventListener("click", () => {
			this.close();
		});

		const submitBtn = actionsEl.createEl("button", {
			type: "submit",
			text: this.submitLabel,
			cls: "mod-cta",
		});

		let busy = false;

		form.addEventListener("submit", (event) => {
			event.preventDefault();
			if (busy) {
				return;
			}

			if (firstInput.value.length < 4) {
				errorEl.setText("Password must be at least 4 characters.");
				firstInput.focus();
				return;
			}

			if (firstInput.value !== confirmInput.value) {
				errorEl.setText("Passwords do not match.");
				confirmInput.focus();
				return;
			}

			busy = true;
			submitBtn.disabled = true;
			firstInput.disabled = true;
			confirmInput.disabled = true;
			firstToggle.disabled = true;
			confirmToggle.disabled = true;
			errorEl.setText("");

			void (async () => {
				try {
					const result = await this.callback(firstInput.value);
					if (result === true) {
						this.submitted = true;
						this.close();
						return;
					}
					errorEl.setText(typeof result === "string" ? result : "Failed to save password.");
				} catch (error) {
					errorEl.setText(
						error instanceof Error ? error.message : "Failed to save password.",
					);
				} finally {
					busy = false;
					submitBtn.disabled = false;
					firstInput.disabled = false;
					confirmInput.disabled = false;
					firstToggle.disabled = false;
					confirmToggle.disabled = false;
					if (!this.submitted) {
						firstInput.focus();
					}
				}
			})();
		});

		window.setTimeout(() => {
			firstInput.focus();
		}, 0);
	}

	onClose(): void {
		this.contentEl.empty();
		if (!this.submitted) {
			this.onCancelCallback?.();
		}
	}
}

export class CrashRecoveryModal extends Modal {
	private noteName: string;
	private resolveChoice: (choice: CrashRecoveryChoice) => void;
	private resolved = false;

	constructor(
		app: App,
		noteName: string,
		resolveChoice: (choice: CrashRecoveryChoice) => void,
	) {
		super(app);
		this.noteName = noteName;
		this.resolveChoice = resolveChoice;
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();

		contentEl.createEl("h2", { text: "Recover encrypted note" });
		contentEl.createEl("p", {
			text: `"${this.noteName}" contains unencrypted text on disk that differs from the last encrypted backup. This can happen after an unexpected exit while the note was unlocked.`,
		});
		contentEl.createEl("p", {
			text: "Choose which version to keep.",
			cls: "setting-item-description",
		});

		const actionsEl = contentEl.createDiv();
		actionsEl.setCssStyles({
			display: "flex",
			flexWrap: "wrap",
			justifyContent: "flex-end",
			gap: "0.5rem",
			marginTop: "1rem",
		});

		const restoreBtn = actionsEl.createEl("button", {
			type: "button",
			text: "Restore last encrypted backup",
		});
		restoreBtn.addEventListener("click", () => {
			this.finish("restore-backup");
		});

		const keepDiskBtn = actionsEl.createEl("button", {
			type: "button",
			text: "Keep newer disk text and re-encrypt",
			cls: "mod-cta",
		});
		keepDiskBtn.addEventListener("click", () => {
			this.finish("keep-disk");
		});

		window.setTimeout(() => {
			keepDiskBtn.focus();
		}, 0);
	}

	onClose(): void {
		this.contentEl.empty();
		if (!this.resolved) {
			this.resolved = true;
			this.resolveChoice("cancel");
		}
	}

	private finish(choice: CrashRecoveryChoice): void {
		if (this.resolved) {
			return;
		}
		this.resolved = true;
		this.resolveChoice(choice);
		this.close();
	}
}

export function promptCrashRecovery(app: App, noteName: string): Promise<CrashRecoveryChoice> {
	return new Promise<CrashRecoveryChoice>((resolve) => {
		new CrashRecoveryModal(app, noteName, resolve).open();
	});
}