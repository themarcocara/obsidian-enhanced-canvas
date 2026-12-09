// Shown after an update, above the feature guide. Replace it each release.
export const whatsNew = `
## What's new

- **Add notes from folder**: right-click an empty spot on the Canvas → **Add notes from folder...**; subfolders are included by default.
- **Split by headings and attachments**: right-click a note card or text card → **Split by headings and attachments** to get one group per heading, with each embedded file on its own live card.
- **Search text in images and PDFs**: run the command *Search text in images and PDFs* or click the ribbon icon. On Windows and Linux, click **Download** in the notice first (60 MB, once). On phones, turn on *Search text in images and PDFs* in Settings; image text comes from your computers through sync.
- **Image and PDF results in Search**: core Search lists images and PDFs whose text matches, with a preview of each image. Type a word in Search to try it.
- **Show only images and PDFs**: add \`-file:.md -file:.canvas\` to your search.
- **Hide them**: Settings → Enhanced Canvas → turn off *Show image and PDF results in Search*.
- **Page preview**: in *Search text in images and PDFs*, hover a result to preview the image or the matching PDF page. If Settings → Page preview → *Search* requires Cmd/Ctrl, hold that key while you hover.
`;

// Shown on first install and after every update. Add an entry when a feature ships.
export const featureGuide = `
## Features

### Canvas properties
Notes on a Canvas get a \`canvas\` property linking back to it, and an edge between two notes links the target in a property named after the Canvas.
- **Try it:** drag a note into a Canvas, connect it to another note, then open the note's properties.
- **Settings:** *Enable Frontmatter Synchronization* (turning it off removes every property this plugin added).

### Focus card from links
Click a Canvas link in a note's properties, backlinks, or search results, and the Canvas opens zoomed to that note's card.
- **Try it:** click the \`canvas\` property of a note that's on a Canvas.

### Split by headings
Break a note or text card into a tree of cards, one per heading.
- **Where:** right-click a note card or a text card → **Split by headings**.
- **Settings:** *Auto-resize leaf cards on split*, *Choose heading level on split*, *Max auto-resize height*.

### Split by headings and attachments
Break a note or text card into one group per heading, then into cards at every embedded file. Each embedded file becomes its own live card; text before it and after it becomes text cards.
- **Where:** right-click a note card or a text card → **Split by headings and attachments**.
- **Groups:** the note title (or "Text card") is the outer group; top-level headings are its children. Headings become nested group nodes; child groups sit flush left with standard padding. Each text card starts a section and its attachments sit in a three-column grid to its right. Images keep their aspect ratio (largest side one cell); text cards grow to fit their content. A group with no text cards starts its grid at the left padding; a group with text that starts with an attachment keeps that first grid in the text column, leaving empty space to its left. The note title (or "Text card") labels content before the first heading.
- **Settings:** *Attachment cell size* sets the largest side of an image, video or PDF cell (text cards use this width); *Columns per group* counts the text column (3 = 1 text + 2 attachments, or 3 attachments with no text).
- **Refresh:** splitting is one-time. Re-run it after you add, remove, or move headings/embeds. Renaming a heading in the note doesn't update the group label; renaming an embedded file updates its card.
- **Conflict:** disable **Kurotsuki Sync** before splitting. It keeps a stale copy of the canvas and overwrites the split when you leave the canvas.

### Add notes by tag
Add every note matching a tag query: \`#a #b\` needs both tags, \`#a OR #b\` either, \`-#c\` excludes.
- **Where:** right-click an empty spot on the Canvas → **Add notes by tag...**

### Add notes from folder
Add every Markdown note in a folder, with subfolders included by default.
- **Where:** right-click an empty spot on the Canvas → **Add notes from folder...**
- **Pick:** type to filter the folder list; the vault root is \`/ (vault root)\`.
- **Subfolders:** use the **Include subfolders** toggle in the dialog.

### Find in canvas
Search words or a \`[[link]]\` across the Canvas: \`a b\` needs both words, \`a OR b\` either, \`"a b"\` the exact phrase. Matching cards are highlighted and the view zooms to fit.
- **Where:** Cmd/Ctrl+F in a Canvas (the *Search current file* hotkey), or right-click selected text in a card → **Find in canvas**.
- **Clear:** click an empty spot on the Canvas.

### Search text in images and PDFs
Search the text inside every image (OCR) and PDF in your vault. *Find in canvas* also matches image and PDF cards.
- **Where:** command *Search text in images and PDFs* or the ribbon icon.
- **Preview:** hover a result to see the image or the matching PDF page (Settings → Page preview → *Search* sets whether Cmd/Ctrl is needed).
- **Settings:** *Search text in images and PDFs* (on by default), *Show image and PDF results in Search* (on by default; adds them to core Search, turn it off to hide them), *OCR engine* (Windows; **Built-in** is the default).
- **Windows, Linux:** click **Download** in the notice (60 MB, once).
- **Locked PDFs:** click **Unlock…** in the notice after indexing, on each device.
- **Mobile:** turn on the same setting. PDFs are read on the device; image text comes from your computers through sync.
- **Other devices:** images read on one computer are searchable on the others through sync. For a computer you no longer use, run *Remove image text from other devices…*.

### Send to Canvas
Add the current note to a Canvas; later notes can go straight to the same one.
- **Commands:** *Send to Canvas*, *Send to Selected Canvas*, *Clear selected Canvas file*.

### Auto-resize card
Double-click a card's bottom edge, and its height follows the content as you edit the text or change the width. Dragging the bottom edge turns it off.

### Default card size
Set the width and height of new text and file cards.
- **Settings:** *Default card size*.

### Edge commands
Search "edges" in the command palette to draw edges from the links in your notes, re-route them, or delete them.

### Hide properties in Canvas cards
Hides the properties panel inside Canvas cards and embedded notes.
- **Settings:** *Hide properties in Canvas cards*.

Reopen this guide anytime with the **Show feature guide** command.

[Details on GitHub](https://github.com/themarcocara/obsidian-enhanced-canvas)
`;
