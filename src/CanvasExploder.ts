import {
    App,
    CachedMetadata,
    Menu,
    Notice,
    SuggestModal,
    TFile
} from 'obsidian';
import { AllCanvasNodeData, CanvasEdgeData, CanvasGroupData, CanvasNodeData } from "obsidian/canvas";

import EnhancedCanvas from '../main';
import { Canvas, CanvasNode } from '../Canvas';
import { createMockEvent, getActiveCanvas, isRecord, parseJsonUnknown, selectCanvasNodes } from './CanvasUtils';
import { MAX_SPLIT_CELL_SIZE, MAX_SPLIT_COLUMNS, MIN_SPLIT_CELL_SIZE } from './settings';
import { randomId } from './utils';

const HEADING_LIMIT = 10;
const COMPACT_HEIGHT = 50;
const LEAF_HEIGHT = 170;
const DEFAULT_WIDTH = 400;
const MAX_HEIGHT = 600;
const GAP_Y = 20;
const GAP_X = 20;
const RENDER_TIMEOUT_MS = 2000;
const FALLBACK_MAX_AUTO_RESIZE_HEIGHT = 1000;

const GROUP_PAD = 24;
const GROUP_TOP_PADDING = 36;
// Obsidian draws a group's label above its box, so reserve room before the next group.
const GROUP_LABEL_CLEARANCE = 28;
const GROUP_EMPTY_HEIGHT = 24;
const SECTION_GAP = 40;
const GRID_ROW_GAP = 24;
const SAVE_CHECK_EARLY_MS = 600;
const SAVE_CHECK_MS = 2200;
const ATTACHMENT_TITLE = "Split by headings and attachments";
const EMBED_RE = /!\[\[([^\]]+?)\]\]|!\[([^\]]*)\]\((\s*<[^>]*>[^)]*|[^)]+)\)/g;
const MEDIA_EXT = new Set([
    'png', 'jpg', 'jpeg', 'gif', 'bmp', 'svg', 'webp', 'avif',
    'mp4', 'webm', 'ogv', 'ogg', 'mov', 'm4v', 'mkv',
]);

function isMediaPath(path: string): boolean {
    const clean = path.split(/[|#?]/)[0].trim();
    const dot = clean.lastIndexOf('.');
    return dot !== -1 && MEDIA_EXT.has(clean.slice(dot + 1).toLowerCase());
}

interface ResolvedEmbed {
    line: number;
    file: TFile;
    subpath?: string;
    original: string;
}

// shortcut: chunk boundaries are whole lines, so prose sharing a line with an embed moves
// into that attachment's chunk. Upgrade to column-level splitting if that ever matters.
interface AttachmentChunk {
    text: string;
    attachments: { file: TFile; subpath?: string }[];
}

interface ExplodeGroup {
    label: string;
    level: number;
    chunks: AttachmentChunk[];
    children: ExplodeGroup[];
}

/** One group in the layout tree, with its canvas data and already-sized cards. */
interface LayoutNode {
    groupData: CanvasGroupData;
    cards: AllCanvasNodeData[];
    children: LayoutNode[];
}

interface LayoutSection {
    text?: AllCanvasNodeData;
    files: AllCanvasNodeData[];
}

/** Picks the deepest heading level to split down to (Infinity = all levels). */
class HeadingLevelModal extends SuggestModal<number> {
    constructor(app: App, private levels: number[], private onPick: (maxLevel: number) => void) {
        super(app);
        this.setPlaceholder("Split down to heading level…");
    }

    getSuggestions(query: string): number[] {
        // The deepest level present equals "all levels", so it's offered only as that.
        const options = [Infinity, ...this.levels.slice(0, -1)];
        return options.filter((l) => this.label(l).toLowerCase().includes(query.toLowerCase()));
    }

    label(level: number): string {
        return level === Infinity ? `All levels (H${this.levels[this.levels.length - 1]})` : `H${level}`;
    }

    renderSuggestion(level: number, el: HTMLElement) {
        el.setText(this.label(level));
    }

    onChooseSuggestion(level: number) {
        this.onPick(level);
    }
}

/**
 * Manages the interactive decomposition of file nodes, enabling the visualization of 
 * a document's internal outline as a connected, hierarchical tree structure directly
 * on the canvas.
 */
export class CanvasExploder {
    private plugin: EnhancedCanvas;

    constructor(plugin: EnhancedCanvas) {
        this.plugin = plugin;
    }

    checkAndAddMenu(menu: Menu, title: string) {
        const canvas = getActiveCanvas(this.plugin.app);
        if (!canvas || canvas.selection.size !== 1) return;

        const [node] = Array.from(canvas.selection);
        if (!node) return;

        // File Node or Text Node (for editor-menu when editing)
        if (node.file || node.text !== undefined) {
            menu.addItem((item) => {
                item
                    .setTitle(title)
                    .onClick(() => this.split(canvas, node));
            });
            if (node.text !== undefined || (node.file?.extension === 'md' && !node.subpath)) {
                menu.addItem((item) => {
                    item
                        .setTitle(ATTACHMENT_TITLE)
                        .onClick(() => void this.splitWithAttachments(canvas, node));
                });
            }
        }
    }

    /**
     * Adds "Split by headings" to a node's context menu (canvas:node-menu).
     * File nodes that already target a subpath are skipped, as before (Obsidian's
     * own file-menu only fires for whole-file nodes).
     */
    addNodeMenu(menu: Menu, node: CanvasNode) {
        const canvas = node.canvas;
        if (!canvas || canvas.readonly) return;

        // Only markdown files have headings; images/PDFs are file nodes too.
        if (node.file ? node.file.extension !== 'md' || node.subpath : node.text === undefined) return;

        menu.addItem((item) => {
            item
                .setTitle("Split by headings")
                .onClick(() => this.split(canvas, node));
        });
        menu.addItem((item) => {
            item
                .setTitle(ATTACHMENT_TITLE)
                .onClick(() => void this.splitWithAttachments(canvas, node));
        });
    }

    /** Splits a file/text node, first asking for the heading level when the setting is on. */
    split(canvas: Canvas, node: CanvasNode) {
        const explode = (max: number) => node.file
            ? this.explodeFileNode(canvas, node, max)
            : this.explodeTextNode(canvas, node, max);
        if (!this.plugin.settings.chooseHeadingLevelOnSplit) return explode(Infinity);

        const cache = node.file ? this.plugin.app.metadataCache.getFileCache(node.file) : null;
        const sectionsAt = (max: number) => cache
            ? this.fileSections(cache, max)
            : this.parseMarkdownHeadings(node.text ?? '', max);
        const distinct = [...new Set(sectionsAt(Infinity).map((s) => s.level))].sort((a, b) => a - b);
        // Only offer levels that yield 2+ cards; with <2 such levels there's nothing
        // to choose, and explode handles the no-headings notice.
        const levels = distinct.filter((l) => sectionsAt(l).length >= 2);
        if (levels.length < 2) return explode(Infinity);
        new HeadingLevelModal(this.plugin.app, levels, explode).open();
    }

    sanitizeHeading(rawHeading: string): string {
        let text = rawHeading.replace(/\[\[|\]\]/g, "");

        text = text.replace(/[[\](){}<>|#:]/g, " ");
        text = text.replace(/\s+/g, " ");
        return text.trim();
    }

    /**
     * Parses raw markdown text into structured sections based on headings.
     */
    parseMarkdownHeadings(rawText: string, maxLevel = Infinity): { level: number, content: string }[] {
        // Split by newlines to process line by line
        const lines = rawText.split(/\r?\n/);
        const sections: { level: number, content: string }[] = [];
        const preamble: string[] = [];

        let currentSection: { level: number, lines: string[] } | null = null;

        // Regex to detect headings (e.g., "## My Title")
        const headingRegex = /^(#{1,6})\s+(.*)/;

        for (const line of lines) {
            const match = line.match(headingRegex);

            // Headings deeper than maxLevel stay as content of the current section.
            if (match && match[1].length <= maxLevel) {
                // If we have an existing section, push it to results
                if (currentSection) {
                    sections.push({
                        level: currentSection.level,
                        content: currentSection.lines.join('\n')
                    });
                }

                // Start a new section
                currentSection = {
                    level: match[1].length, // Number of hashes
                    lines: [line] // Keep the heading in the content
                };
            } else if (currentSection) {
                currentSection.lines.push(line);
            } else {
                preamble.push(line);
            }
        }

        // Push the final section
        if (currentSection) {
            sections.push({
                level: currentSection.level,
                content: currentSection.lines.join('\n')
            });
        }

        // Text before the first heading becomes its own card, a sibling of the
        // first heading placed above it (so it is always a leaf, never compacted).
        const preambleText = preamble.join('\n').trim();
        if (preambleText && sections.length > 0) {
            sections.unshift({ level: sections[0].level, content: preambleText });
        }

        return sections;
    }

	/**
	 * Deconstructs a single file node into a hierarchical tree of connected nodes representing its internal headings,
	 * replacing the original node to visualize the document's structure directly on the canvas.
	 */
	explodeFileNode(canvas: Canvas, originalNode: CanvasNode, maxLevel = Infinity) {
		const targetFile = originalNode.file;
		if (!targetFile) return;

		const cache = this.plugin.app.metadataCache.getFileCache(targetFile);
		if (!cache || !cache.headings || cache.headings.length === 0) {
			new Notice(`File "${targetFile.basename}" has no headings to split.`);
			return;
		}

		const sections = this.fileSections(cache, maxLevel);
		if (sections.length < 2 && maxLevel !== Infinity) {
			new Notice("Only one card at this heading level, nothing to split.");
			return;
		}

		const createdCount = this.buildSectionTree(
			canvas,
			originalNode,
			sections,
			(section) => ({
				type: 'file',
				file: targetFile.path,
				// ponytail: no subpath can target "before the first heading", so the
				// preamble node embeds the whole note (preamble renders at the top).
				// Explicit undefined overrides any subpath inherited from originalData.
				subpath: section.heading === undefined ? undefined : `#${this.sanitizeHeading(section.heading)}`,
			}),
			COMPACT_HEIGHT,
		);

		new Notice(`Split complete, created ${createdCount} cards.`);
	}

	/** File-node sections: headings <= maxLevel, plus a preamble entry (no heading) if content precedes them. */
	private fileSections(cache: CachedMetadata, maxLevel: number): { level: number, heading?: string }[] {
		// A heading subpath embeds its deeper subheadings too, so dropping them loses nothing.
		const kept = (cache.headings ?? []).filter((h) => h.level <= maxLevel);
		if (kept.length === 0) return [];

		const sections: { level: number, heading?: string }[] = kept.map((h) => ({ level: h.level, heading: h.heading }));

		// Content (or deeper headings) before the first kept heading, frontmatter
		// excluded, gets its own node, mirroring parseMarkdownHeadings.
		const firstHeadingLine = kept[0].position.start.line;
		if (cache.sections?.some((s) => s.type !== 'yaml' && s.position.start.line < firstHeadingLine)) {
			sections.unshift({ level: sections[0].level });
		}
		return sections;
	}

	/**
	 * Shared explode core: lays out one node per section (indented by heading
	 * level), connects each section to its nearest shallower parent, then swaps
	 * the original node for the new tree and selects it.
	 *
	 * @param nodePayload - Per-section node fields (e.g. file+subpath, or text).
	 * @param fallbackLeafHeight - Leaf height when the original node has no usable height.
	 * @returns The number of nodes created.
	 */
	private buildSectionTree<S extends { level: number }>(
		canvas: Canvas,
		originalNode: CanvasNode,
		sections: S[],
		nodePayload: (section: S) => Partial<AllCanvasNodeData>,
		fallbackLeafHeight: number,
	): number {
		const isCompactMode = sections.length > HEADING_LIMIT;

		const baseX = originalNode.x;
		let currentY = originalNode.y;
		const originalHeight = originalNode.height;

		const width = Math.max(originalNode.width ?? 0, DEFAULT_WIDTH);
		const minLevel = Math.min(...sections.map((s) => s.level));

		const currentData = canvas.getData();
		const originalData: Partial<CanvasNodeData> = currentData.nodes.find((n: CanvasNodeData) => n.id === originalNode.id) ?? {};

		const nodeStack: { level: number, nodeId: string }[] = [];
		const newNodesData: AllCanvasNodeData[] = [];
		const newEdgesData: CanvasEdgeData[] = [];
		const createdNodeMeta: { id: string; isParent: boolean }[] = [];

		for (let i = 0; i < sections.length; i++) {
			const section = sections[i];

			const nextSection = sections[i + 1];
			const isParent = Boolean(nextSection && nextSection.level > section.level);

			let nodeHeight: number;
			if (isParent) {
				nodeHeight = COMPACT_HEIGHT;
			} else if (isCompactMode) {
				nodeHeight = LEAF_HEIGHT;
			} else {
				nodeHeight = (typeof originalHeight === 'number' && originalHeight > COMPACT_HEIGHT)
					? Math.min(MAX_HEIGHT, originalHeight)
					: fallbackLeafHeight;
			}

			const levelOffset = section.level - minLevel;
			const currentX = baseX + (levelOffset * (width + GAP_X));

			const newNodeId = randomId();
			createdNodeMeta.push({ id: newNodeId, isParent });
			newNodesData.push({
				...originalData,
				...nodePayload(section),
				id: newNodeId,
				x: currentX,
				y: currentY,
				width: width,
				height: nodeHeight
			} as AllCanvasNodeData);

			while (nodeStack.length > 0) {
				const lastEntry = nodeStack[nodeStack.length - 1];
				if (lastEntry.level >= section.level) {
					nodeStack.pop();
				} else {
					break;
				}
			}

			if (nodeStack.length > 0) {
				const parentEntry = nodeStack[nodeStack.length - 1];
				newEdgesData.push({
					id: randomId(),
					fromNode: parentEntry.nodeId,
					fromSide: 'bottom',
					toNode: newNodeId,
					toSide: 'left'
				});
			}

			nodeStack.push({
				level: section.level,
				nodeId: newNodeId
			});

			currentY += nodeHeight + GAP_Y;
		}

		currentData.nodes = currentData.nodes.filter((n: CanvasNodeData) => n.id !== originalNode.id);
		currentData.edges = currentData.edges.filter((e: CanvasEdgeData) =>
			e.fromNode !== originalNode.id && e.toNode !== originalNode.id
		);

		currentData.nodes.push(...newNodesData);
		currentData.edges.push(...newEdgesData);

		canvas.setData(currentData);
		canvas.requestSave(false);

		const newNodes = newNodesData
			.map((n) => canvas.nodes.get(n.id))
			.filter((n): n is CanvasNode => n !== undefined);
		selectCanvasNodes(canvas, newNodes);
		canvas.zoomToSelection();

		if (this.plugin.settings.autoResizeOnSplit) {
			this.realignTreeAfterAutoResize(canvas, originalNode.y, createdNodeMeta, newNodesData).catch(console.error);
		}

		return newNodesData.length;
	}

	/**
	 * Mounts a node's content regardless of viewport/zoom and resolves once it has rendered.
	 * Sets alwaysKeepLoaded so the canvas doesn't cull it before we measure; caller resets it.
	 */
	private async mountAndWaitForRender(node: CanvasNode): Promise<void> {
		node.alwaysKeepLoaded = true;
		node.attach?.();
		node.render?.();
		node.mountContent?.();

		const child = node.child;
		// File nodes: render() kicked off an async loadFile(); the preview is shown but empty
		// until it lands. Re-awaiting it is a cached read and no-ops if contents already loaded.
		if (node.file) await child?.loadFile?.();
		const renderer = child?.previewMode?.renderer;
		if (!renderer) return;
		// Content was just set, which queued a render, so onRendered waits for it.
		// Timeout guards against a render that never completes (e.g. element not laid out).
		await new Promise<void>((resolve) => {
			const timer = window.setTimeout(resolve, RENDER_TIMEOUT_MS);
			renderer.onRendered(() => {
				window.clearTimeout(timer);
				resolve();
			});
		});
	}

	/**
	 * Fits leaf nodes to their content via auto-resize and restacks the tree vertically
	 * based on each node's resulting height (clamped by maxAutoResizeHeight; capped leaves get no auto-fit).
	 */
	private async realignTreeAfterAutoResize(
		canvas: Canvas,
		baseY: number,
		createdNodes: { id: string; isParent: boolean }[],
		createdData: AllCanvasNodeData[],
	): Promise<void> {
		if (!canvas || !canvas.nodes) return;
		const view = canvas.view;
		const file = view?.file;

		const mockEvent = createMockEvent();

		const leaves = createdNodes
			.filter((meta) => !meta.isParent)
			.map((meta) => canvas.nodes.get(meta.id))
			.filter((node): node is CanvasNode => !!node);

		// 1. Force-mount every leaf (even off-screen / below the zoom breakpoint) and wait
		// until its markdown has rendered, so the native auto-resize has something to measure.
		try {
			await Promise.all(leaves.map((node) => this.mountAndWaitForRender(node)));

			// Bail if the view closed/switched file, or the user touched any new node meanwhile.
			if (canvas.view !== view || view?.file !== file || !view?.containerEl.isConnected) return;
			const untouched = createdData.every((d) => {
				const live = canvas.nodes.get(d.id);
				return live && live.x === d.x && live.y === d.y && live.width === d.width && live.height === d.height;
			});
			if (!untouched) return;

			for (const node of leaves) {
				if (node.isContentMounted && typeof node.onResizeDblclick === 'function') {
					node.onResizeDblclick(mockEvent, "bottom");
				}
				node.autoHeightEnabled = true;
			}
		} finally {
			// Hand culling back to the canvas.
			for (const node of leaves) node.alwaysKeepLoaded = false;
		}

		// 2. Measure heights and recalculate stacked Y positions
		const maxHeight = this.plugin.settings.maxAutoResizeHeight || FALLBACK_MAX_AUTO_RESIZE_HEIGHT;
		let currentY = baseY;
		const nodeYMap = new Map<string, number>();
		const nodeHeightMap = new Map<string, number>();
		// Leaves capped at maxHeight: no auto-fit afterwards, or the next blur would grow them past the cap.
		const clampedIds = new Set<string>();

		for (const meta of createdNodes) {
			const liveNode = canvas.nodes.get(meta.id);
			let nodeHeight: number;
			if (meta.isParent) {
				nodeHeight = COMPACT_HEIGHT;
			} else {
				const rawHeight = (liveNode && liveNode.height > 0)
					? liveNode.height
					: (liveNode?.nodeEl?.offsetHeight || LEAF_HEIGHT);
				nodeHeight = Math.min(rawHeight, maxHeight);
				if (rawHeight > maxHeight) clampedIds.add(meta.id);
			}

			nodeHeightMap.set(meta.id, nodeHeight);
			nodeYMap.set(meta.id, currentY);
			currentY += nodeHeight + GAP_Y;
		}

		// 3. Apply new coordinates and heights to canvas data
		const currentData = canvas.getData();
		let modified = false;
		for (const nodeData of currentData.nodes) {
			const newY = nodeYMap.get(nodeData.id);
			const newHeight = nodeHeightMap.get(nodeData.id);
			if (newY !== undefined && newHeight !== undefined) {
				nodeData.y = newY;
				nodeData.height = newHeight;
				modified = true;
			}
		}

		if (modified) {
			// The native fits above queued a debounced history push of the pre-restack layout;
			// drop it so it can't land on top of the snapshot setData pushes.
			canvas.requestPushHistory?.cancel();
			canvas.setData(currentData);
			canvas.requestSave(false);
		}

		// 4. Set autoHeightEnabled on live leaf nodes after setData (off for capped ones)
		for (const meta of createdNodes) {
			if (!meta.isParent) {
				const liveNode = canvas.nodes.get(meta.id);
				if (liveNode) {
					liveNode.autoHeightEnabled = !clampedIds.has(meta.id);
				}
			}
		}

		// 5. Re-select and zoom to the updated selection bounds
		const selectedNodes = createdNodes
			.map((n) => canvas.nodes.get(n.id))
			.filter((n): n is CanvasNode => n !== undefined);
		selectCanvasNodes(canvas, selectedNodes);
		canvas.zoomToSelection();
	}

	/**
	 * Deconstructs a single text node into a hierarchical tree of connected nodes representing its internal headings,
	 * replacing the original node to visualize the card's structure directly on the canvas.
	 */
	explodeTextNode(canvas: Canvas, originalNode: CanvasNode, maxLevel = Infinity) {
		const sections = this.parseMarkdownHeadings(originalNode.text ?? '', maxLevel);

		if (sections.length === 0) {
			new Notice("No headings found to split.");
			return;
		}
		if (sections.length < 2 && maxLevel !== Infinity) {
			new Notice("Only one card at this heading level, nothing to split.");
			return;
		}

		const createdCount = this.buildSectionTree(
			canvas,
			originalNode,
			sections,
			(section) => ({
				type: 'text',
				text: section.content,
			}),
			LEAF_HEIGHT,
		);

		new Notice(`Split complete, created ${createdCount} cards.`);
	}

	/** Splits a file/text node at every heading, then at every attachment inside each heading group. */
	async splitWithAttachments(canvas: Canvas, node: CanvasNode): Promise<void> {
		if (node.file && (node.file.extension !== 'md' || node.subpath)) return;
		if (!node.file && node.text === undefined) return;
		if (this.isKurotsukiSyncEnabled()) {
			// Kurotsuki Sync 1.2.7 keeps a Yjs doc per .canvas, skips local updates while
			// the canvas is open, then flushes the stale doc on active-file change and
			// overwrites the split (and can wipe the source note). Refuse until fixed.
			new Notice("Kurotsuki Sync is enabled. It overwrites Canvas files when the active file changes. Disable Kurotsuki Sync before splitting.");
			return;
		}
		try {
			const groups = node.file
				? await this.fileAttachmentGroups(node.file)
				: this.textAttachmentGroups(node.text ?? '', canvas.view?.file?.path ?? '');
			if (groups.length === 0 || !this.hasAttachmentSplit(groups)) {
				new Notice("Nothing to split.");
				return;
			}
			const counts = this.buildAttachmentTree(canvas, node, groups);
			new Notice(`Split complete, created ${counts.cards} cards in ${counts.groups} groups.`);
		} catch (error) {
			console.error('Enhanced Canvas: split by attachments failed', error);
			new Notice("Could not split the card.");
		}
	}

	private async fileAttachmentGroups(file: TFile): Promise<ExplodeGroup[]> {
		const raw = await this.plugin.app.vault.cachedRead(file);
		const cache = this.plugin.app.metadataCache.getFileCache(file);
		if (!cache) return this.textAttachmentGroups(raw, file.path, file.basename);
		const lines = raw.split(/\r?\n/);
		const bodyStart = (cache.frontmatterPosition?.end.line ?? -1) + 1;
		const embeds = (cache.embeds ?? [])
			.filter((embed) => embed.position.start.line >= bodyStart)
			.map((embed): ResolvedEmbed | null => {
				const { path, subpath } = this.splitLinkSubpath(embed.link);
				let decoded = path;
				try {
					decoded = decodeURI(path);
				} catch {
					// keep the raw path
				}
				const target = this.plugin.app.metadataCache.getFirstLinkpathDest(decoded.trim(), file.path);
				return target
					? { line: embed.position.start.line, file: target, subpath, original: embed.original }
					: null;
			})
			.filter((embed): embed is ResolvedEmbed => embed !== null);
		const headings = [...(cache.headings ?? [])].sort((a, b) => a.position.start.line - b.position.start.line);
		const sections: { label: string; level: number; chunks: AttachmentChunk[] }[] = [];

		if (headings.length === 0) {
			const chunks = this.fileChunks(lines, bodyStart, lines.length - 1, embeds);
			if (chunks.length > 0) sections.push({ label: file.basename, level: 1, chunks });
			return this.buildGroups(sections);
		}

		const firstHeadingLine = headings[0].position.start.line;
		const preamble = this.fileChunks(lines, bodyStart, firstHeadingLine - 1, embeds);
		// The note title (page) group is always the root and parent of every
		// top-level heading, even when there is no preamble text.
		sections.push({ label: file.basename, level: 0, chunks: preamble });
		headings.forEach((heading, index) => {
			const nextLine = headings[index + 1]?.position.start.line ?? lines.length;
			// Setext headings span two lines; skip the underline too. Guard against a
			// cache position that would start the body before the heading line.
			const bodyStartLine = Math.max(heading.position.start.line + 1, heading.position.end.line + 1);
			sections.push({
				label: heading.heading,
				level: heading.level,
				chunks: this.fileChunks(lines, bodyStartLine, nextLine - 1, embeds),
			});
		});
		return this.buildGroups(sections);
	}

	private textAttachmentGroups(raw: string, sourcePath: string, label = "Text card"): ExplodeGroup[] {
		const lines = raw.split(/\r?\n/);
		const headings: { line: number; level: number; heading: string }[] = [];
		let inFence = false;
		for (let i = 0; i < lines.length; i++) {
			const line = lines[i];
			if (/^\s*(```|~~~)/.test(line)) {
				inFence = !inFence;
				continue;
			}
			if (inFence) continue;
			const match = line.match(/^(#{1,6})\s+(.*)/);
			if (match) headings.push({ line: i, level: match[1].length, heading: match[2] });
		}

		const sections: { label: string; level: number; chunks: AttachmentChunk[] }[] = [];
		const chunksFor = (start: number, end: number) => this.textChunks(lines, start, end, sourcePath);

		if (headings.length === 0) {
			const chunks = chunksFor(0, lines.length - 1);
			if (chunks.length > 0) sections.push({ label, level: 1, chunks });
			return this.buildGroups(sections);
		}

		const preamble = chunksFor(0, headings[0].line - 1);
		// The card title group is always the root and parent of every
		// top-level heading.
		sections.push({ label, level: 0, chunks: preamble });
		headings.forEach((heading, index) => {
			const nextLine = headings[index + 1]?.line ?? lines.length;
			sections.push({
				label: heading.heading,
				level: heading.level,
				chunks: chunksFor(heading.line + 1, nextLine - 1),
			});
		});
		return this.buildGroups(sections);
	}

	/** Builds the heading tree from flat document-order sections. */
	private buildGroups(sections: { label: string; level: number; chunks: AttachmentChunk[] }[]): ExplodeGroup[] {
		const roots: ExplodeGroup[] = [];
		const stack: ExplodeGroup[] = [];

		for (const section of sections) {
			const group: ExplodeGroup = { ...section, children: [] };
			while (stack.length > 0 && stack[stack.length - 1].level >= group.level) stack.pop();
			if (stack.length > 0) stack[stack.length - 1].children.push(group);
			else roots.push(group);
			stack.push(group);
		}
		return roots;
	}

	/** True when there is something to split: an attachment anywhere, or more than one heading group. */
	private hasAttachmentSplit(groups: ExplodeGroup[]): boolean {
		let count = 0;
		let hasAttachment = false;
		const visit = (group: ExplodeGroup) => {
			count++;
			if (group.chunks.some((chunk) => chunk.attachments.length > 0)) hasAttachment = true;
			for (const child of group.children) visit(child);
		};
		for (const group of groups) visit(group);
		return hasAttachment || count > 1;
	}

	private fileChunks(lines: string[], start: number, end: number, embeds: ResolvedEmbed[]): AttachmentChunk[] {
		const from = Math.max(0, start);
		const to = Math.min(lines.length - 1, end);
		if (from > to) return [];

		const byLine = new Map<number, ResolvedEmbed[]>();
		for (const embed of embeds) {
			if (embed.line < from || embed.line > to) continue;
			const list = byLine.get(embed.line);
			if (list) list.push(embed);
			else byLine.set(embed.line, [embed]);
		}

		const chunks: AttachmentChunk[] = [];
		let current: AttachmentChunk = { text: '', attachments: [] };
		let textLines: string[] = [];

		for (let i = from; i <= to; i++) {
			const lineEmbeds = byLine.get(i);
			if (!lineEmbeds) {
				textLines.push(lines[i] ?? '');
				continue;
			}
			current.text = textLines.join('\n');
			chunks.push(current);
			current = {
				text: '',
				attachments: lineEmbeds.map((embed) => ({ file: embed.file, subpath: embed.subpath })),
			};
			textLines = [this.stripFileEmbeds(lines[i] ?? '', lineEmbeds)];
		}

		current.text = textLines.join('\n');
		chunks.push(current);
		return this.normalizeChunks(chunks);
	}

	private textChunks(lines: string[], start: number, end: number, sourcePath: string): AttachmentChunk[] {
		const from = Math.max(0, start);
		const to = Math.min(lines.length - 1, end);
		if (from > to) return [];

		const chunks: AttachmentChunk[] = [];
		let current: AttachmentChunk = { text: '', attachments: [] };
		let textLines: string[] = [];
		let inFence = false;

		for (let i = from; i <= to; i++) {
			const line = lines[i] ?? '';
			if (/^\s*(```|~~~)/.test(line)) {
				inFence = !inFence;
				textLines.push(line);
				continue;
			}
			if (inFence) {
				textLines.push(line);
				continue;
			}
			const embeds = this.textLineEmbeds(line, sourcePath);
			if (embeds.length === 0) {
				textLines.push(line);
				continue;
			}
			current.text = textLines.join('\n');
			chunks.push(current);
			current = {
				text: '',
				attachments: embeds.map((embed) => ({ file: embed.file, subpath: embed.subpath })),
			};
			textLines = [this.stripTextEmbeds(line, embeds)];
		}

		current.text = textLines.join('\n');
		chunks.push(current);
		return this.normalizeChunks(chunks);
	}

	private textLineEmbeds(line: string, sourcePath: string): { file: TFile; subpath?: string; text: string; index: number }[] {
		const found: { file: TFile; subpath?: string; text: string; index: number }[] = [];
		for (const match of line.matchAll(EMBED_RE)) {
			const raw = match[0];
			let target: string | undefined;
			if (match[1] !== undefined) {
				target = match[1].split('|')[0];
			} else if (match[3] !== undefined) {
				let dest = match[3].trim();
				if (dest.startsWith('<')) {
					const close = dest.indexOf('>');
					dest = close === -1 ? dest.slice(1) : dest.slice(1, close);
				} else {
					dest = dest.split(/\s/)[0];
				}
				if (dest.includes('://')) continue;
				target = dest;
			}
			if (!target) continue;
			const { path, subpath } = this.splitLinkSubpath(target);
			let decoded = path;
			try {
				decoded = decodeURI(path);
			} catch {
				// keep the raw path
			}
			const file = this.plugin.app.metadataCache.getFirstLinkpathDest(decoded.trim(), sourcePath);
			if (file) found.push({ file, subpath, text: raw, index: match.index ?? 0 });
		}
		return found;
	}

	private stripFileEmbeds(line: string, embeds: ResolvedEmbed[]): string {
		let out = line;
		for (const embed of embeds) out = out.replace(embed.original, '');
		return out;
	}

	private stripTextEmbeds(line: string, embeds: { index: number; text: string }[]): string {
		let out = line;
		for (const embed of [...embeds].sort((a, b) => b.index - a.index)) {
			out = out.slice(0, embed.index) + out.slice(embed.index + embed.text.length);
		}
		return out;
	}

	private splitLinkSubpath(link: string): { path: string; subpath?: string } {
		const hash = link.indexOf('#');
		return hash === -1 ? { path: link } : { path: link.slice(0, hash), subpath: link.slice(hash) };
	}

	private normalizeChunks(chunks: AttachmentChunk[]): AttachmentChunk[] {
		return chunks
			.map((chunk) => ({
				text: chunk.text.replace(/^(?:[ \t]*\r?\n)+/, '').replace(/\s+$/, ''),
				attachments: chunk.attachments,
			}))
			.filter((chunk) => chunk.text.length > 0 || chunk.attachments.length > 0);
	}

	private buildAttachmentTree(
		canvas: Canvas,
		originalNode: CanvasNode,
		groups: ExplodeGroup[],
	): { cards: number; groups: number } {
		const currentData = canvas.getData();
		const originalData: Partial<CanvasNodeData> = currentData.nodes.find((node) => node.id === originalNode.id) ?? {};
		const width = Math.max(
			MIN_SPLIT_CELL_SIZE,
			Math.min(MAX_SPLIT_CELL_SIZE, this.plugin.settings.splitCellSize),
		);
		const baseX = originalNode.x;
		const baseY = originalNode.y;
		const layoutRoots = groups.map((group) => this.buildLayoutGroup(group, originalData, width));

		let rootY = baseY;
		for (const root of layoutRoots) {
			this.positionLayoutNode(root, baseX, rootY, width);
			rootY = root.groupData.y + root.groupData.height + GROUP_LABEL_CLEARANCE + SECTION_GAP;
		}

		const groupsData: CanvasGroupData[] = [];
		const cardsData: AllCanvasNodeData[] = [];
		for (const root of layoutRoots) this.collectLayout(root, groupsData, cardsData);

		currentData.nodes = currentData.nodes.filter((node) => node.id !== originalNode.id);
		currentData.edges = currentData.edges.filter((edge) =>
			edge.fromNode !== originalNode.id && edge.toNode !== originalNode.id
		);
		currentData.nodes.push(...groupsData, ...cardsData);
		canvas.setData(currentData);
		canvas.requestSave(false);

		const createdData: AllCanvasNodeData[] = [...groupsData, ...cardsData];

		// Always measure: text cards must fit their content and image cards must be
		// aspect-fitted before the section/grid layout is final.
		this.realignAttachmentGroups(canvas, baseX, baseY, width, layoutRoots, createdData, currentData.edges).catch(console.error);

		return { cards: cardsData.length, groups: groupsData.length };
	}

	private buildLayoutGroup(group: ExplodeGroup, originalData: Partial<CanvasNodeData>, width: number): LayoutNode {
		// Group labels are snapshots: a heading rename in the note won't update them.
		const groupData: CanvasGroupData = {
			id: randomId(),
			type: 'group',
			label: group.label,
			x: 0,
			y: 0,
			width: 0,
			height: 0,
		};
		const cards: AllCanvasNodeData[] = [];
		const color = typeof originalData.color === 'string' ? originalData.color : undefined;

		for (const chunk of group.chunks) {
			for (const attachment of chunk.attachments) {
				// Build each card from scratch: a text node must not carry a `file` key
				// (even undefined), or Obsidian may classify it as an empty file node.
				cards.push({
					id: randomId(),
					type: 'file',
					file: attachment.file.path,
					...(attachment.subpath ? { subpath: attachment.subpath } : {}),
					x: 0,
					y: 0,
					width,
					height: width,
					...(color ? { color } : {}),
				});
			}
			const text = chunk.text.trim();
			if (text) {
				cards.push({
					id: randomId(),
					type: 'text',
					text,
					x: 0,
					y: 0,
					width,
					height: LEAF_HEIGHT,
					...(color ? { color } : {}),
				});
			}
		}

		const children = group.children.map((child) => this.buildLayoutGroup(child, originalData, width));
		return { groupData, cards, children };
	}

	/**
	 * Each text card starts a section. Attachments that follow it sit in a tight
	 * grid to its right; the next text card starts below that grid. Child groups
	 * are stacked flush left with the parent's content padding.
	 */
	private positionLayoutNode(layout: LayoutNode, x: number, y: number, width: number): void {
		const group = layout.groupData;
		group.x = x;
		group.y = y;
		const contentX = x + GROUP_PAD;
		const contentY = y + GROUP_TOP_PADDING;
		let maxRight = contentX + width;
		let sectionTop = contentY;
		const sections = this.buildLayoutSections(layout.cards);
		const hasText = sections.some((section) => section.text !== undefined);
		const totalColumns = Math.max(2, Math.min(MAX_SPLIT_COLUMNS, this.plugin.settings.splitColumnCount));
		// The setting counts the text column: 3 means 1 text + 2 attachments, or
		// 3 attachment columns when the group has no text.
		const attachmentColumns = Math.max(1, totalColumns - (hasText ? 1 : 0));
		const gridColumnX = contentX + width + GAP_X;

		for (const section of sections) {
			const text = section.text;
			let textBottom = sectionTop;
			if (text) {
				text.x = contentX;
				text.y = sectionTop;
				textBottom = text.y + text.height;
				maxRight = Math.max(maxRight, text.x + text.width);
			}

			// No text nodes at all: attachments use the full width from the left padding.
			// With text nodes, every grid aligns in the text column; a leading attachment
			// (no preamble text) leaves the text column empty to its left.
			const gridX = text
				? contentX + text.width + GAP_X
				: hasText
					? gridColumnX
					: contentX;
			let rowTop = sectionTop;
			let rowHeight = 0;
			let columns = 0;
			let cursorX = gridX;
			let gridBottom = sectionTop;

			for (const file of section.files) {
				if (columns === attachmentColumns) {
					columns = 0;
					cursorX = gridX;
					rowTop += rowHeight + GRID_ROW_GAP;
					rowHeight = 0;
				}
				file.x = cursorX;
				file.y = rowTop;
				cursorX += file.width + GAP_X;
				rowHeight = Math.max(rowHeight, file.height);
				maxRight = Math.max(maxRight, file.x + file.width);
				gridBottom = rowTop + rowHeight;
				columns++;
			}

			sectionTop = Math.max(textBottom, gridBottom) + SECTION_GAP;
		}

		let contentBottom = sections.length > 0 ? sectionTop - SECTION_GAP : contentY;
		let childY = contentBottom + GROUP_LABEL_CLEARANCE + SECTION_GAP;
		const childX = contentX;
		for (const child of layout.children) {
			this.positionLayoutNode(child, childX, childY, width);
			maxRight = Math.max(maxRight, child.groupData.x + child.groupData.width);
			contentBottom = child.groupData.y + child.groupData.height;
			childY = contentBottom + GROUP_LABEL_CLEARANCE + SECTION_GAP;
		}

		group.width = Math.max(maxRight - x + GROUP_PAD, width + GROUP_PAD * 2);
		group.height = Math.max(
			contentBottom - y + GROUP_PAD,
			GROUP_TOP_PADDING + GROUP_EMPTY_HEIGHT + GROUP_PAD,
		);
	}

	private buildLayoutSections(cards: AllCanvasNodeData[]): LayoutSection[] {
		const sections: LayoutSection[] = [];
		let current: LayoutSection | null = null;
		for (const card of cards) {
			if (card.type === 'text') {
				current = { text: card, files: [] };
				sections.push(current);
			} else {
				if (!current) {
					current = { files: [] };
					sections.push(current);
				}
				current.files.push(card);
			}
		}
		return sections;
	}

	private collectLayout(layout: LayoutNode, groups: CanvasGroupData[], cards: AllCanvasNodeData[]): void {
		groups.push(layout.groupData);
		cards.push(...layout.cards);
		for (const child of layout.children) this.collectLayout(child, groups, cards);
	}

	/** Fits text chunk cards to their content, then recomputes the group boxes around them. */
	private async realignAttachmentGroups(
		canvas: Canvas,
		baseX: number,
		baseY: number,
		width: number,
		layoutRoots: LayoutNode[],
		createdData: AllCanvasNodeData[],
		edges: CanvasEdgeData[],
	): Promise<void> {
		if (!canvas || !canvas.nodes) return;
		const view = canvas.view;
		const file = view?.file;
		const leafData = createdData.filter((data) => data.type === 'text' || data.type === 'file');
		const textData = leafData.filter((data) => data.type === 'text');
		const leaves = leafData
			.map((data) => canvas.nodes.get(data.id))
			.filter((node): node is CanvasNode => node !== undefined);
		if (leaves.length === 0) return;

		const mockEvent = createMockEvent();

		try {
			await Promise.all(leaves.map((node) => this.mountAndWaitForRender(node)));
			// Wait for text content and image elements to mount. The canvas can defer
			// both when the view is zoomed out, and measuring before they exist leaves
			// every card at its default 400/170 box (the old "row too tall" bug).
			const readyBy = Date.now() + 2500;
			const isReady = () => leafData.every((data) => {
				const node = canvas.nodes.get(data.id);
				if (!node) return false;
				if (data.type === 'text') return node.isContentMounted === true;
				if (!isMediaPath(data.file ?? '')) return true;
				const media = node.nodeEl?.querySelector<HTMLImageElement | HTMLVideoElement>('img, video');
				if (!media) return false;
				return media instanceof HTMLVideoElement ? media.readyState >= 1 && media.videoWidth > 0 : true;
			});
			while (!isReady() && Date.now() < readyBy) {
				await new Promise<void>((resolve) => window.setTimeout(resolve, 50));
			}

			if (canvas.view !== view || view?.file !== file || !view?.containerEl.isConnected) return;
			if (!createdData.every((data) => canvas.nodes.has(data.id))) return;

			// Text cards are the section headers and must fit their full content. This
			// feature deliberately ignores maxAutoResizeHeight for text.
			for (const data of textData) {
				const node = canvas.nodes.get(data.id);
				if (!node) continue;
				if (node.isContentMounted && typeof node.onResizeDblclick === 'function') {
					node.onResizeDblclick(mockEvent, "bottom");
				}
				node.autoHeightEnabled = true;
			}
		} finally {
			for (const node of leaves) node.alwaysKeepLoaded = false;
		}

		const maxCell = width;
		for (const data of leafData) {
			const live = canvas.nodes.get(data.id);
			const fallback = data.type === 'text' ? LEAF_HEIGHT : data.height;
			const rawHeight = (live && live.height > 0)
				? live.height
				: (live?.nodeEl?.offsetHeight || fallback);

			if (data.type === 'text') {
				data.width = width;
				data.height = Math.max(1, rawHeight);
				continue;
			}

			// Constrain the larger media dimension to one cell size so a landscape
			// image/video is 400px wide and a portrait one is 400px tall, preserving
			// ratio. Videos need their own intrinsic size, not the 400px default box.
			const media = isMediaPath(data.file ?? '')
				? live?.nodeEl?.querySelector<HTMLImageElement | HTMLVideoElement>('img, video')
				: null;
			let naturalWidth = 0;
			let naturalHeight = 0;
			if (media instanceof HTMLVideoElement) {
				naturalWidth = media.videoWidth;
				naturalHeight = media.videoHeight;
			} else if (media) {
				naturalWidth = media.naturalWidth;
				naturalHeight = media.naturalHeight;
			}
			if ((!naturalWidth || !naturalHeight) && media) {
				const rect = media.getBoundingClientRect();
				naturalWidth = rect.width;
				naturalHeight = rect.height;
			}

			if (naturalWidth > 0 && naturalHeight > 0) {
				const ratio = naturalWidth / naturalHeight;
				if (ratio >= 1) {
					data.width = maxCell;
					data.height = Math.max(1, Math.round(maxCell / ratio));
				} else {
					data.height = maxCell;
					data.width = Math.max(1, Math.round(maxCell * ratio));
				}
			} else {
				data.width = maxCell;
				data.height = Math.max(1, rawHeight);
			}
		}

		let rootY = baseY;
		for (const root of layoutRoots) {
			this.positionLayoutNode(root, baseX, rootY, width);
			rootY = root.groupData.y + root.groupData.height + GROUP_LABEL_CLEARANCE + SECTION_GAP;
		}

		// Move/resize the live nodes in place. Replacing the whole data object a
		// second time during the async resize was the save race that could wipe the
		// canvas on mobile: a second setData while the view is reloading writes an
		// empty snapshot. One data write, then geometry updates on live nodes.
		let modified = false;
		for (const data of createdData) {
			const live = canvas.nodes.get(data.id);
			if (!live) continue;
			if (live.x === data.x && live.y === data.y && live.width === data.width && live.height === data.height) continue;
			live.moveAndResize({ x: data.x, y: data.y, width: data.width, height: data.height });
			modified = true;
		}

		const expectedJson = JSON.stringify({ nodes: createdData, edges });
		if (modified) {
			canvas.requestPushHistory?.cancel();
			canvas.requestSave(false);
		}
		this.scheduleCanvasSaveCheck(canvas, expectedJson);

		// Text cards keep fitting their content as they are edited.
		for (const data of textData) {
			const live = canvas.nodes.get(data.id);
			if (live) live.autoHeightEnabled = true;
		}

		const selected = createdData
			.filter((data) => data.type !== 'group')
			.map((data) => canvas.nodes.get(data.id))
			.filter((node): node is CanvasNode => node !== undefined);
		selectCanvasNodes(canvas, selected);
		canvas.zoomToSelection();
	}

	private isKurotsukiSyncEnabled(): boolean {
		const appRecord: unknown = this.plugin.app;
		if (!isRecord(appRecord)) return false;
		const manager = appRecord.plugins;
		if (!isRecord(manager)) return false;
		const plugins = manager.plugins;
		if (!isRecord(plugins)) return false;
		return isRecord(plugins['kurotsuki-sync']);
	}

	/**
	 * Safety net for a save that is overwritten by another plugin (Kurotsuki Sync
	 * flushes a stale canvas doc) or lands while the view is reloading. If the
	 * file lost the split's nodes, write the split result back and sync the
	 * third-party doc. Never repairs a canvas that still has at least as many
	 * nodes as the split (so user additions survive).
	 */
	private scheduleCanvasSaveCheck(canvas: Canvas, expected: string): void {
		void this.runCanvasSaveCheck(canvas, expected, SAVE_CHECK_EARLY_MS);
		void this.runCanvasSaveCheck(canvas, expected, SAVE_CHECK_MS);
	}

	private async runCanvasSaveCheck(canvas: Canvas, expected: string, delay: number): Promise<void> {
		await new Promise<void>((resolve) => window.setTimeout(resolve, delay));
		const file = canvas.view?.file;
		if (!file) return;
		const target = this.plugin.app.vault.getAbstractFileByPath(file.path);
		if (!(target instanceof TFile)) return;
		const expectedParsed = parseJsonUnknown(expected);
		if (!isRecord(expectedParsed) || !Array.isArray(expectedParsed.nodes)) return;
		const expectedCount = expectedParsed.nodes.length;
		try {
			const parsed = parseJsonUnknown(await this.plugin.app.vault.read(target));
			if (isRecord(parsed) && Array.isArray(parsed.nodes) && parsed.nodes.length >= expectedCount) return;
		} catch {
			// fall through to the repair
		}
		console.warn('Enhanced Canvas: canvas save was overwritten or unreadable; restoring the split result.');
		await this.plugin.app.vault.modify(target, expected);
	}
}
