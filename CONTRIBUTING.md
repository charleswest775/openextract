# Contributing to OpenExtract

Use synthetic examples in issues, tests and screenshots. Report security problems through [private disclosure](SECURITY.md).

## Getting started

1. Fork OpenExtract on GitHub.
2. Clone your fork alongside [ios-backup-core](https://github.com/charleswest775/ios-backup-core). Replace `YOUR_USERNAME` with your GitHub username.

   ```bash
   git clone https://github.com/charleswest775/ios-backup-core.git
   git clone https://github.com/YOUR_USERNAME/openextract.git
   cd openextract
   git switch -c feature/your-feature-name
   ```

3. Set up your environment below, make the change and run the checks before opening a pull request.

## Development setup

Use Node.js 20, npm and Python 3.11. Start in the OpenExtract repository root. The checkout commands below assume a fresh sibling clone. If you already have work in `ios-backup-core`, keep that checkout intact and set up a separate pair of clones to match CI.

**macOS and Linux**

```bash
git -C ../ios-backup-core checkout --detach "$(cat ios-backup-core.ref)"
npm ci
python3.11 -m venv .venv
source .venv/bin/activate
cd python
python -m pip install -r requirements.txt -r requirements-dev.txt
cd ..
npm run dev
```

**Windows PowerShell**

```powershell
git -C ../ios-backup-core checkout --detach (Get-Content ios-backup-core.ref)
npm ci
py -3.11 -m venv .venv
.\.venv\Scripts\Activate.ps1
Set-Location python
python -m pip install -r requirements.txt -r requirements-dev.txt
Set-Location ..
npm run dev
```

Run pip from `python/` because the local dependency in `requirements.txt` resolves relative to that directory. If you see `ModuleNotFoundError: No module named 'ios_backup_core'`, confirm that the two repositories are siblings and repeat the pip step with the environment active.

## Before You Open a Pull Request

These are the checks CI runs on every pull request. Running them first saves a round trip:

```bash
npx tsc --noEmit                          # renderer types
npx tsc --noEmit -p tsconfig.electron.json  # Electron main-process types
ruff check python/ corpus/                # Python lint
pytest python/tests/ -v                   # Python tests
npm test                                  # JavaScript tests
npm run build                             # build check
```

CI also drives the real app end to end on Linux, macOS and Windows. [docs/TESTING.md](docs/TESTING.md)
explains every layer, how to run the end-to-end suites yourself, and what to add when you add a
screen, an export, an IPC channel or an engine method (CI tells you if you forget).

Changes to backup parsing can also be checked against real public iPhone backups.
See `corpus/README.md` for how to fetch them, then run
`pytest python/tests/corpus -m corpus -v`.

A few more asks:

- Fill in the pull request template, and link the issue you're fixing (`Closes #123`).
- If people using the app will notice the change, add a line to `CHANGELOG.md` under **Unreleased**.
- New parsing logic needs a test. Use a small made-up fixture, never data from a real person's
  backup, and redact screenshots and logs too.
- The parsing engine lives in [ios-backup-core](https://github.com/charleswest775/ios-backup-core).
  If a bug is in how a database is read (calls, contacts, voicemail and so on), the fix may belong there.
  CI here builds the ios-backup-core commit pinned in `ios-backup-core.ref`: once the library fix
  has merged, move the pin with `scripts/bump-ios-backup-core.sh` in the app's PR
  ([docs/TESTING.md](docs/TESTING.md#which-ios-backup-core)).

## Questions and Ideas

Not sure where to start, or want to talk an idea through before writing code? Open a thread in
[GitHub Discussions](https://github.com/charleswest775/openextract/discussions). Issues labeled
`good first issue` are a good place to begin.

## Commit Convention

We use [Conventional Commits](https://www.conventionalcommits.org/):

- `feat:` — New feature
- `fix:` — Bug fix
- `docs:` — Documentation changes
- `style:` — Formatting, no code change
- `refactor:` — Code restructuring, no feature change
- `test:` — Adding or updating tests
- `chore:` — Build, CI, dependency updates

Examples:
- `feat: add voicemail playback component`
- `fix: handle nanosecond timestamps in iOS 17 backups`
- `docs: add Windows setup instructions`
- `refactor: extract date utilities into shared module`

## Branch Naming

- `feature/description` — New features
- `fix/description` — Bug fixes
- `docs/description` — Documentation
- `refactor/description` — Code improvements

## Pull Requests

- Keep PRs focused on a single concern
- Include a clear description of what and why
- Reference any related issues
- Ensure the app builds and runs before submitting

## Code Style

- **TypeScript/React**: Follow existing patterns, use functional components with hooks
- **Python**: Follow PEP 8, use type hints, docstrings on public functions
- **General**: Descriptive variable names, comments for "why" not "what"

## Reporting Issues

Use GitHub Issues with these labels:
- `bug` — Something isn't working
- `enhancement` — Feature request
- `good first issue` — Good for newcomers
- `help wanted` — Extra attention needed

## License

By contributing, you agree that your contributions will be licensed under the MIT License.
