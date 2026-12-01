import { App, Setting } from "obsidian";

export interface PerNoteEncryptSettingsPluginApi {
	app: App;
	settings: {
		perNoteEncrypt: PerNoteEncryptSettings;
	};
	saveSettings: () => Promise<void>;
}

export interface PerNoteEncryptSettings {
	enabled: boolean;
	autoLockMinutes: number;
	fastSyncSeconds: number;
	safeBackupSeconds: number;
	lockOnTabSwitch: boolean;
}

export const DEFAULT_PER_NOTE_ENCRYPT_SETTINGS: PerNoteEncryptSettings = {
	enabled: false,
	autoLockMinutes: 5,
	fastSyncSeconds: 2,
	safeBackupSeconds: 45,
	lockOnTabSwitch: false,
};

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
	const parsed = typeof value === "number" ? value : Number(value);
	if (!Number.isFinite(parsed)) {
		return fallback;
	}
	return Math.min(max, Math.max(min, Math.round(parsed)));
}

export function normalizePerNoteEncryptSettings(
	data: Partial<PerNoteEncryptSettings> | null | undefined,
): PerNoteEncryptSettings {
	return {
		enabled: data?.enabled ?? DEFAULT_PER_NOTE_ENCRYPT_SETTINGS.enabled,
		autoLockMinutes: clampInt(
			data?.autoLockMinutes,
			DEFAULT_PER_NOTE_ENCRYPT_SETTINGS.autoLockMinutes,
			1,
			1440,
		),
		fastSyncSeconds: clampInt(
			data?.fastSyncSeconds,
			DEFAULT_PER_NOTE_ENCRYPT_SETTINGS.fastSyncSeconds,
			1,
			60,
		),
		safeBackupSeconds: clampInt(
			data?.safeBackupSeconds,
			DEFAULT_PER_NOTE_ENCRYPT_SETTINGS.safeBackupSeconds,
			5,
			600,
		),
		lockOnTabSwitch: data?.lockOnTabSwitch ?? DEFAULT_PER_NOTE_ENCRYPT_SETTINGS.lockOnTabSwitch,
	};
}

export class PerNoteEncryptSettingsRenderer {
	private plugin: PerNoteEncryptSettingsPluginApi;

	constructor(plugin: PerNoteEncryptSettingsPluginApi) {
		this.plugin = plugin;
	}

	render(containerEl: HTMLElement, onStatusChange?: () => void): void {
		containerEl.empty();

		new Setting(containerEl)
			.setName("Enable per-note encryption")
			.setDesc(
				"Encrypt individual notes with AES-256-GCM using a password-derived key stored in encrypted vault files under .wop/encrypted with two-tier crash backups in .wop/backups. Passwords are never saved to disk.",
			)
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.perNoteEncrypt.enabled)
					.onChange(async (value) => {
						this.plugin.settings.perNoteEncrypt.enabled = value;
						await this.plugin.saveSettings();
						onStatusChange?.();
					}),
			);

		new Setting(containerEl)
			.setName("Auto-lock after inactivity (minutes)")
			.setDesc("Automatically lock unlocked notes after this many minutes without edits (1–1440).")
			.addText((text) =>
				text
					.setPlaceholder(String(DEFAULT_PER_NOTE_ENCRYPT_SETTINGS.autoLockMinutes))
					.setValue(String(this.plugin.settings.perNoteEncrypt.autoLockMinutes))
					.onChange(async (value) => {
						const next = clampInt(
							value,
							DEFAULT_PER_NOTE_ENCRYPT_SETTINGS.autoLockMinutes,
							1,
							1440,
						);
						this.plugin.settings.perNoteEncrypt.autoLockMinutes = next;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("Fast sync interval (seconds)")
			.setDesc("Delay before encrypting recent edits to the primary encrypted payload (1–60).")
			.addText((text) =>
				text
					.setPlaceholder(String(DEFAULT_PER_NOTE_ENCRYPT_SETTINGS.fastSyncSeconds))
					.setValue(String(this.plugin.settings.perNoteEncrypt.fastSyncSeconds))
					.onChange(async (value) => {
						const next = clampInt(
							value,
							DEFAULT_PER_NOTE_ENCRYPT_SETTINGS.fastSyncSeconds,
							1,
							60,
						);
						this.plugin.settings.perNoteEncrypt.fastSyncSeconds = next;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("Safe backup interval (seconds)")
			.setDesc(
				"Interval for verifying the primary encrypted payload and rotating it into the delayed safe backup (5–600).",
			)
			.addText((text) =>
				text
					.setPlaceholder(String(DEFAULT_PER_NOTE_ENCRYPT_SETTINGS.safeBackupSeconds))
					.setValue(String(this.plugin.settings.perNoteEncrypt.safeBackupSeconds))
					.onChange(async (value) => {
						const next = clampInt(
							value,
							DEFAULT_PER_NOTE_ENCRYPT_SETTINGS.safeBackupSeconds,
							5,
							600,
						);
						this.plugin.settings.perNoteEncrypt.safeBackupSeconds = next;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("Lock note when switching tabs")
			.setDesc("Automatically lock an unlocked note as soon as you switch to another file.")
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.perNoteEncrypt.lockOnTabSwitch)
					.onChange(async (value) => {
						this.plugin.settings.perNoteEncrypt.lockOnTabSwitch = value;
						await this.plugin.saveSettings();
					}),
			);
	}
}
