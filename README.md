# Atlas

Atlas is a Chrome extension that puts your projects, open tabs and notes in a sidebar on every website. It is not affiliated with Google or with OpenAI's ChatGPT Atlas browser.

- **Projects** are Chrome tab groups. Make one from the site you are on, add tabs to it, close it, and open it again later with the same tabs.
- **Pages** are notes that open beside the website instead of in a new tab. The same Page stays open as you move from site to site, so you can keep writing while you read.
- **Reminders.** The clock on any tab closes it and brings it back when you said, behind what you are doing. A reminder can also wait for your next visit to a site. Due ones stay in the sidebar until you press Done or Snooze.
- **Where you left off.** Closing a project asks what is next, and shows your answer when you open it again.
- **Backup and Recently removed.** Atlas saves a copy every day and before updates, can keep a backup file in a folder you pick, and keeps removed projects and Pages for 30 days.
- **Recall.** Write "before Friday" in a Page and Atlas offers a reminder. Come back to a site you wrote about, and the sidebar shows the line you wrote.
- **Search inside Pages.** Search finds the words you wrote, not just Page titles, and opens the Page at that line.
- **Open tabs.** Tabs in no project are listed under the projects, and New tab opens Chrome's own new tab at the end of the window.
- **Stays out of the way.** The sidebar folds to a 52px strip and pushes the site over instead of covering it. Hide turns it off on every site, and a small Show Atlas button in the bottom-left corner brings it back.
- **Import notes.** Bring Markdown and text notes in as Pages.

Everything is stored in Chrome on your own computer. Atlas has no account, no server and no tracking, and the extension's own pages cannot send anything over the network. The only thing the sidebar loads from the internet is each tab's own icon. See [PRIVACY.md](PRIVACY.md).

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
| `extension/native-rail` | The index of Pages (the name is left over from an older version) |
| `test` | Unit tests and browser tests |
| `store` | Chrome Web Store listing text, screenshots and promo tile |

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Good first tasks are listed in [docs/starter-issues.md](docs/starter-issues.md).

## License

MIT. See [LICENSE](LICENSE).
