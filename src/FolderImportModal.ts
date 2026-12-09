import {
	AbstractInputSuggest,
	App,
	ButtonComponent,
	Modal,
	Notice,
	Setting,
	TextComponent,
	TFolder,
	normalizePath,
} from 'obsidian';

import type EnhancedCanvas from '../main';
import { Canvas, Position } from '../Canvas';
import { addFilesToCanvas } from './CanvasFileImport';

class FolderSuggest extends AbstractInputSuggest<TFolder> {
	isOpen = false;

	constructor(app: App, inputEl: HTMLInputElement, private folders: TFolder[]) {
		super(app, inputEl);
		this.limit = 20;
	}

	open() {
		super.open();
		this.isOpen = true;
	}

	close() {
		super.close();
		this.isOpen = false;
	}

	protected getSuggestions(value: string): TFolder[] {
		const query = value.trim().toLowerCase();
		if (!query) return this.folders;
		return this.folders.filter((folder) => {
			const label = folder.path === '/' ? '/ vault root' : folder.path;
			return label.toLowerCase().includes(query);
		});
	}

	renderSuggestion(folder: TFolder, el: HTMLElement): void {
		el.setText(folder.path === '/' ? '/ (vault root)' : folder.path);
	}

	selectSuggestion(folder: TFolder): void {
		this.setValue(folder.path);
		this.close();
	}
}

/** Adds every Markdown note in a selected folder (optionally recursive) to the Canvas. */
export class FolderImportModal extends Modal {
	private plugin: EnhancedCanvas;
	private canvas: Canvas;
	private position: Position;
	private inputComponent: TextComponent | null = null;
	private folderSuggest: FolderSuggest | null = null;
	private includeSubfolders = true;

	constructor(app: App, plugin: EnhancedCanvas, canvas: Canvas, position: Position) {
		super(app);
		this.plugin = plugin;
		this.canvas = canvas;
		this.position = position;
	}

	onOpen() {
		const { contentEl, titleEl } = this;
		titleEl.setText("Add notes from folder");

		contentEl.createEl("p", {
			text: "Choose a folder. Turn on Include subfolders to add every note below it.",
			cls: "setting-item-description",
		});

		// Reuse the tag modal's inline input + button layout.
		const inputContainer = contentEl.createDiv({ cls: "advanced-tag-input-container" });
		const input = new TextComponent(inputContainer);
		input.setPlaceholder("Folder path");
		const suggest = new FolderSuggest(this.app, input.inputEl, this.getFolders());
		this.inputComponent = input;
		this.folderSuggest = suggest;

		input.inputEl.addEventListener("keydown", (e: KeyboardEvent) => {
			if (e.key === "Enter" && !e.isComposing && !e.defaultPrevented && !suggest.isOpen) {
				this.executeImport();
			}
		});
		input.inputEl.addEventListener("focus", () => suggest.open());

		new ButtonComponent(inputContainer)
			.setButtonText("Import")
			.setCta()
			.onClick(() => this.executeImport());

		new Setting(contentEl)
			.setName("Include subfolders")
			.setDesc("Add notes in subfolders too.")
			.addToggle((toggle) =>
				toggle
					.setValue(this.includeSubfolders)
					.onChange((value) => {
						this.includeSubfolders = value;
					})
			);

		input.inputEl.focus();
	}

	private getFolders(): TFolder[] {
		return this.app.vault.getAllLoadedFiles()
			.filter((file): file is TFolder => file instanceof TFolder)
			.sort((a, b) => a.path.localeCompare(b.path));
	}

	private executeImport() {
		const value = this.inputComponent?.getValue().trim() ?? "";
		if (!value) {
			new Notice("Choose a folder first.");
			return;
		}

		const folder = value === '/'
			? this.app.vault.getRoot()
			: this.app.vault.getAbstractFileByPath(normalizePath(value));
		if (!(folder instanceof TFolder)) {
			new Notice(`Folder not found: ${value}`);
			return;
		}

		const rootPath = folder.path === '/' ? '' : folder.path;
		const cache = this.app.metadataCache;
		const files = this.app.vault.getMarkdownFiles()
			.filter((file) => {
				if (cache.isUserIgnored?.(file.path)) return false;
				if (this.includeSubfolders) {
					return rootPath === '' || file.path.startsWith(rootPath + '/');
				}
				return file.parent?.path === folder.path;
			})
			.sort((a, b) => a.path.localeCompare(b.path));

		if (files.length === 0) {
			new Notice(`No notes found in ${value}.`);
			return;
		}

		addFilesToCanvas(this.plugin, this.canvas, this.position, files);
		this.close();
	}

	onClose() {
		this.folderSuggest?.close();
		this.folderSuggest = null;
		this.inputComponent = null;
		this.contentEl.empty();
	}
}
