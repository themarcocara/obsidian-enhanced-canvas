export const MIN_SPLIT_CELL_SIZE = 50;
export const MAX_SPLIT_CELL_SIZE = 5000;
export const MIN_SPLIT_COLUMNS = 2;
export const MAX_SPLIT_COLUMNS = 6;

export interface EnhancedCanvasSettings {
    showReleaseNotes: boolean;
    previousRelease: string;
    enableFrontmatter: boolean;
    enableCustomCSS: boolean;

    defaultTextNodeWidth: number;
    defaultTextNodeHeight: number;
    defaultFileNodeWidth: number;
    defaultFileNodeHeight: number;

    autoResizeOnSplit: boolean;
    chooseHeadingLevelOnSplit: boolean;
    maxAutoResizeHeight: number;
    /** Largest side (px) of an attachment cell in the attachment split. */
    splitCellSize: number;
    /** Columns per group, counting the text column. */
    splitColumnCount: number;

    enableImageTextSearch: boolean;
    imageTextInCoreSearch: boolean;
    /** imageTextInCoreSearch was turned on once for users who had the old default (off) saved. */
    coreSearchTurnedOn: boolean;
}

export const DEFAULT_SETTINGS: EnhancedCanvasSettings = {
    showReleaseNotes: true,
    previousRelease: "0.0.0",
    enableFrontmatter: true,
    enableCustomCSS: true,

    defaultTextNodeWidth: 250,
    defaultTextNodeHeight: 60,
    defaultFileNodeWidth: 400,
    defaultFileNodeHeight: 400,

    autoResizeOnSplit: true,
    chooseHeadingLevelOnSplit: false,
    maxAutoResizeHeight: 1000,
    splitCellSize: 400,
    splitColumnCount: 3,

    enableImageTextSearch: true,
    imageTextInCoreSearch: true,
    coreSearchTurnedOn: false,
};
