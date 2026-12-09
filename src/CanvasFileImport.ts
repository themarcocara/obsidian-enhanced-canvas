import { Notice, TFile } from 'obsidian';

import type EnhancedCanvas from '../main';
import { Canvas, CanvasNode, Position } from '../Canvas';
import { selectCanvasNodes } from './CanvasUtils';

const NODE_GAP = 20;

/** Adds file cards in a near-square grid starting at `position` and selects them. */
export function addFilesToCanvas(
	plugin: EnhancedCanvas,
	canvas: Canvas,
	position: Position,
	files: TFile[],
): void {
	const width = plugin.settings.defaultFileNodeWidth;
	const height = plugin.settings.defaultFileNodeHeight;

	const columns = Math.ceil(Math.sqrt(files.length));
	const createdNodes: CanvasNode[] = [];

	files.forEach((file, index) => {
		const x = position.x + (index % columns) * (width + NODE_GAP);
		const y = position.y + Math.floor(index / columns) * (height + NODE_GAP);

		try {
			const node = canvas.createFileNode({
				file,
				pos: { x, y },
				size: { width, height },
				save: false,
				focus: false,
			});

			if (node) createdNodes.push(node);
		} catch (error) {
			console.error(`Enhanced Canvas: failed to create Canvas node for ${file.path}`, error);
		}
	});

	if (createdNodes.length === 0) {
		new Notice("Failed to add notes to Canvas.");
		return;
	}

	selectCanvasNodes(canvas, createdNodes);
	canvas.requestSave();
	new Notice(`Added ${createdNodes.length} card${createdNodes.length === 1 ? "" : "s"}.`);
}
