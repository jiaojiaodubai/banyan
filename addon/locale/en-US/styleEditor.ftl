style-editor-title = Banyan Style Editor
style-editor-new = New
style-editor-open = Open
style-editor-template-placeholder = Select Template
style-editor-template-apply = Apply Template
style-editor-refresh = Refresh Preview
style-editor-save = Save As Style
style-editor-status-ready = Ready
style-editor-status-lint-checking = Checking...
style-editor-status-lint-done = Done ({ $count } issues)
style-editor-status-no-items = No selected regular items in library; preview uses placeholder data
style-editor-status-saved = Saved to { $path }
style-editor-status-opened = Opened { $path }
style-editor-status-template = Template applied
style-editor-open-invalid-file = Invalid or unreadable style file: { $path }
style-editor-save-overwrite-indexed = A style index already exists with the same ID ({ $id }) ({ $title }). Overwrite it?
style-editor-save-overwrite-file = Target file already exists: { $path }. Overwrite it?
style-editor-external-change-detected = The style file changed outside the editor: { $path }
  Keep local content, or reload external changes?
style-editor-external-change-conflict = The style file changed outside the editor and local edits are unsaved: { $path }
  Keep local content, or reload external changes and discard unsaved local edits?
style-editor-btn-keep-local = Keep Local
style-editor-btn-reload-external = Reload External
style-editor-status-external-changed-keep-local = External change detected, local content kept: { $path }
style-editor-status-external-changed-reloaded = External change reloaded from disk: { $path }
style-editor-status-style-required-for-citation = Load or write valid style/template code before adding or editing citations
style-editor-editor-hint =
  1. Use the "File" menu to load a template or style.
  2. Use the "Run" menu to refresh the preview or check code.
  3. Use the "Help" menu to inspect helper content in the "Info" pane.
style-editor-preview-title = Preview
style-editor-output-title = Output
style-editor-input-title = Input
style-editor-input-citation-title = Document citations
style-editor-options-title = Global options
style-editor-input-page-column = Page
style-editor-input-cites-column = Cites
style-editor-input-empty-hint = Click + to add a citation row, then double-click row or press Enter to add cites
style-editor-input-cites-placeholder = Double-click row or press Enter to add cites
style-editor-input-add-tooltip = Add citation row
style-editor-input-remove-tooltip = Remove selected row
style-editor-input-move-up-tooltip = Move selected row up
style-editor-input-move-down-tooltip = Move selected row down
style-editor-input-fill-empty-cites-tooltip = Insert cites into the empty citation row first
style-editor-citations-heading = Citations
style-editor-bibliography-heading = Bibliography
style-editor-lint-heading = Info
style-editor-empty-preview = Click "Refresh Preview" to render style output
style-editor-empty-citations = No citation output
style-editor-empty-bibliography = No bibliography output
style-editor-preview-intext-label = In-text
style-editor-preview-note-reference-label = Note reference
style-editor-preview-note-text-label = Note text
style-editor-error-prefix = Error
style-editor-lint-no-issues = No lint issues
style-editor-lint-disabled = ESLint did not run. After setup, choose Run → Check Code to try again.
style-editor-lint-trust = Each check passes your style code through standard input to the local ESLint program in this folder.
  { $dir }
  ESLint loads eslint.config.mjs and plugins outside the style sandbox. Continue only if you trust the program, configuration and plugins in this folder.
style-editor-lint-confirm-manual = Allow manual ESLint checks in this editor window?
style-editor-lint-confirm-auto = Run ESLint automatically when you load or edit a style? Banyan remembers this setting. You can turn it off in the Run menu.
style-editor-lint-group-errors = Errors ({ $count })
style-editor-lint-group-warnings = Warnings ({ $count })
style-editor-preview-findings = Sandbox ({ $count })
style-editor-preview-console = Console
style-editor-lint-btn-open-node = Open Node.js Download
style-editor-lint-btn-retry = Try Again
style-editor-lint-btn-ignore-once = Skip Setup
style-editor-lint-install-eslint = Banyan could not find ESLint at { $path }.
  Code checks are optional. Banyan does not install dependencies automatically. Skipping setup turns off automatic checks. Editing and preview still work.
  1. Make sure Node.js and pnpm are installed.
  2. In a terminal, open { $dir } and check that you trust its package.json and dependencies.
  3. Run pnpm install to download and install dependencies, then return to the editor and choose “Try Again”.

style-editor-menu-file = File
style-editor-menu-file-accesskey = F
style-editor-menu-file-new = New
style-editor-menu-file-load-template = Load Template
style-editor-menu-file-load-style = Load Style
style-editor-menu-file-save-as = Save

style-editor-menu-edit = Edit
style-editor-menu-edit-accesskey = E
style-editor-menu-edit-undo = Undo
style-editor-menu-edit-redo = Redo
style-editor-menu-edit-cut = Cut
style-editor-menu-edit-copy = Copy
style-editor-menu-edit-paste = Paste
style-editor-menu-edit-delete = Delete
style-editor-menu-edit-select-all = Select All
style-editor-menu-edit-find = Find

style-editor-menu-view = View
style-editor-menu-view-accesskey = V
style-editor-menu-view-toggle-input = Input
style-editor-menu-view-toggle-preview = Preview
style-editor-menu-view-toggle-info = Info
style-editor-menu-view-font-size = Editor Font Size
style-editor-menu-view-font-size-increase = Bigger
style-editor-menu-view-font-size-decrease = Smaller
style-editor-menu-view-font-size-reset = Reset

style-editor-menu-run = Run
style-editor-menu-run-accesskey = R
style-editor-menu-run-refresh-preview = Refresh Preview
style-editor-menu-run-lint = Check Code
style-editor-menu-run-auto-lint = Check Code Automatically

style-editor-menu-help = Help
style-editor-menu-help-accesskey = H
style-editor-menu-help-utility-functions = Utility Functions
style-editor-menu-help-item-types = Item Types

style-editor-toolbar-open = Open
style-editor-toolbar-lint = Check Code
style-editor-toolbar-run = Run Code
style-editor-toolbar-save = Save
