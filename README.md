# Atlas

Atlas is a Chrome extension that puts your projects, open tabs and notes in a sidebar on every website. It is not affiliated with Google or with OpenAI's ChatGPT Atlas browser.

- **Projects** are Chrome tab groups. Make one from the site you are on, add tabs to it, close it, and open it again later with the same tabs.
- **Pages** are notes that open beside the website instead of in a new tab. The same Page stays open as you move from site to site, so you can keep writing while you read.
- **Reminders and recall.** Write "before Friday" and Atlas offers a reminder. Come back to a site you wrote about, and the sidebar shows the line you wrote.
- **Search inside Pages.** Search finds the words you wrote, not just Page titles, and opens the Page at that line.
- **Open tabs.** Tabs in no project are listed under the projects, and New tab opens Chrome's own new tab at the end of the window.
- **A new tab with the sidebar.** Chrome lets no extension draw on its own new tab, so Atlas's new tab copies Chrome's layout (Google logo, search box and shortcuts) and keeps the sidebar.
- **Stays out of the way.** The sidebar folds to a 52px strip and pushes the site over instead of covering it. Hide turns it off on every site, and a small Show Atlas button in the bottom-left corner brings it back.
- **Import from Arc.** Bring your Arc spaces and pinned tabs over as projects.

Everything is stored in Chrome on your own computer. Atlas has no account, no server and no tracking, and the extension's own pages are not allowed to connect to the internet. See [PRIVACY.md](PRIVACY.md).

## Install from source

1. Download or clone this repository.
2. Open `chrome://extensions` in Chrome and turn on **Developer mode**.
3. Click **Load unpacked** and pick the `extension` folder.
4. Press **Alt+Shift+S** on any website, or click the Atlas button in the toolbar, to show the sidebar.

## Develop

You need Node 22 or newer.

```sh
npm install
npm run setup:chrome   # downloads Chrome for Testing for the browser tests
npm test
```

The browser tests load the extension into Chrome for Testing with a throwaway profile. If Chrome for Testing is somewhere else on your machine, set `ATLAS_TEST_CHROME` to its executable.

## Layout

| Folder | What it holds |
|---|---|
| `extension/onpage` | The sidebar and the note panel that sit on every website |
| `extension/pages` | The Page editor, storage, reminders, search and saving to a folder |
| `extension/projects` | Projects, Welcome back after a restart, and the settings page |
| `extension/newtab` | The new tab page, laid out like Chrome's, with the sidebar |
| `extension/sessions` | Import from Arc |
| `extension/native-rail` | The index of Pages (the name is left over from an older version) |
| `test` | Unit tests and browser tests |
| `store` | Chrome Web Store listing text, screenshots and promo tile |

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Good first tasks are listed in [docs/starter-issues.md](docs/starter-issues.md).

## License

MIT. See [LICENSE](LICENSE).
