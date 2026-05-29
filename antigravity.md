# Antigravity Developer Instructions

## Git Synchronization
- **Auto-Commit and Push**: Whenever you (the AI agent) make a modification to any file in this workspace, you must automatically stage the changes (`git add -A`), commit them with a descriptive commit message (`git commit -m ...`), and push them to the remote repository (`git push origin main`).
- **Post-Commit Hook**: A git `post-commit` hook is configured in this repository to automatically push all local commits to the remote GitHub repository on `main`.
