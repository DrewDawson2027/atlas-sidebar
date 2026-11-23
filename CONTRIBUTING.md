# Contributing

Thanks for helping. Small, focused pull requests are the easiest to review and merge.

## Before you start

- For anything bigger than a small fix, open an issue first so we can agree on the approach.
- Look at [docs/starter-issues.md](docs/starter-issues.md) if you want a place to begin.

## Making a change

1. Fork the repository and create a branch from `main`.
2. Run `npm install` and `npm run setup:chrome` once.
3. Make your change. Keep the extension free of network calls, accounts and tracking, because everything Atlas stores stays on the user's computer.
4. Add or update a test for what you changed. Browser behavior goes in a `*-browser.test.mjs` file that loads the real extension.
5. Run `npm test` and make sure everything passes.
6. Open a pull request that says what changed and how you checked it. Screenshots help for anything visible.

## Permissions

Atlas asks Chrome for as few permissions as it can. A change that needs a new permission should explain why in the pull request.

## Code of conduct

Be kind and assume good intent. Harassment of any kind is not welcome.
