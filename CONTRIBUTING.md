# Contributing

Thanks for contributing to Scope for Vally.

## Before you start

Open an issue before substantial changes so the approach can be agreed before implementation. For small fixes, a pull request is welcome directly.

## Development

Requirements:

- Node.js 22.14 or later
- GitHub Copilot authentication for live evaluation workflows

Install dependencies, build, and run the test suite:

```sh
npm install
npm run build
npm test
```

Tests should not require live Copilot calls. Keep build output, evaluation results, workspaces, credentials, and dependency directories out of commits; the repository `.gitignore` excludes them.

## Pull requests

Keep changes focused and include tests for behavior changes. Update public documentation when configuration, readout contracts, or setup steps change, and confirm `npm test` passes before opening the pull request.

By participating, you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).
