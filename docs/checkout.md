# Checkout scope for handoffs

Start the daemon with the project root you want to share. For a monorepo, this can be a package directory within the Git worktree. A handoff checks staged, unstaged and untracked paths under that directory. Saved paths are relative to the selected root, so a second checkout can verify the same files at a different absolute location.

A rename contributes the visible ends of the change to the selected root. The destination can be checked by its hash when it is a permitted regular file. A missing original path can trigger `dirty_files_require_review` on the receiving device. `.memoryignore` is evaluated within the selected root. Git ignores also apply to untracked files. Paths from sibling packages, hidden files and recognized secret paths are excluded.

Each request checks the current Git branch. Switching branches changes which handoffs and branch-scoped messages are visible. A Git checkout needs a named branch. For a non-Git project, pass `--branch` explicitly. [Context and handoffs](client.md)
