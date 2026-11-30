# Chrome Web Store listing

Everything the Web Store developer dashboard asks for, ready to paste. Publisher: the theatlastechnology Google account.

## Package

`store/atlas-0.4.0.zip` is the `extension` folder zipped, with `manifest.json` at the top. Rebuild it after any change:

```sh
cd extension && zip -r -X ../store/atlas-0.4.0.zip . -x '.DS_Store'
```

## Store listing

**Name:** Atlas

**Summary** (from the manifest, 132 characters at most): Projects and notes in a sidebar on every website. Notes open beside the page and stay on your computer.

**Category:** Productivity, Workflow & Planning

**Language:** English

**Description:**

Atlas puts your projects, open tabs and notes in a sidebar on every website, so your work stays beside the page you are reading.

Projects are Chrome tab groups. Make one from the site you are on, add tabs to it, close it when you are done, and open it again later with the same tabs.

Pages are notes that open beside the website instead of in a new tab. Write with headings, to-dos, callouts and tables, and the same Page stays open as you move from site to site.

Atlas helps you come back to what you wrote. Write "call the hotel before Friday" and it offers a reminder. Visit a site you wrote about and the sidebar shows the line you wrote. Search finds the words inside your Pages, not just their titles.

Your open tabs are listed under your projects, and New tab opens Chrome's own new tab. New tabs keep the sidebar too, laid out like Chrome's own new tab with a search box and your shortcuts.

The sidebar folds to a thin strip and moves the site over instead of covering it. Hide turns it off everywhere, and a small Show Atlas button in the corner brings it back.

Coming from Arc? Import your spaces and pinned tabs as projects.

Everything stays on your computer. Atlas has no account, no server and no tracking, and it is open source under the MIT license: https://github.com/DrewDawson2027/atlas-sidebar

Atlas is not affiliated with Google or with OpenAI's ChatGPT Atlas.

**Screenshots** (1280 by 800): `store/screenshots/1-projects.png`, `2-note.png`, `3-newtab.png`

**Small promo tile** (440 by 280): `store/promo-small-440x280.png`

**Icon** (128 by 128): `extension/icons/atlas-128.png`

**Homepage:** https://github.com/DrewDawson2027/atlas-sidebar

**Support:** https://github.com/DrewDawson2027/atlas-sidebar/issues

## Privacy practices

**Single purpose:** Keep a person's projects, open tabs and notes in a sidebar beside the websites they visit.

**Permission justifications:**

| Permission | Why Atlas needs it |
|---|---|
| storage | Saves projects, Pages, reminders and sidebar settings on the computer. |
| unlimitedStorage | Pages can hold long notes and images, which can pass the default storage limit. |
| tabs | Lists the open tabs in the sidebar and moves tabs in and out of projects. |
| tabGroups | Projects are Chrome tab groups: Atlas creates, names, colors, closes and reopens them. |
| alarms | Fires the reminders a person sets on a line in a Page. |
| notifications | Shows a reminder when its time comes. |
| favicon | Shows each tab's site icon in the sidebar from Chrome's own icon store. |
| search | The new tab's search box sends what is typed to the default search engine through Chrome. |
| topSites | The new tab shows the most visited sites as shortcuts, like Chrome's own new tab. |
| Content script on all sites | The sidebar is drawn beside every website, and recall reads the site's address to show notes about it. Atlas never reads the page's content; it only moves the page over to make room for the sidebar. |
| New tab override | Chrome does not let extensions draw on its own new tab, so Atlas supplies a new tab with the same layout and the sidebar. The search goes to the user's default engine through chrome.search. |

**Remote code:** No. All code is in the package.

**Submitted:** 2026-11-29, item ID kiejbgnhaelhnjpgpkefalakbgnjafne, publisher display name Atlas, non-trader, free, public, all regions, publish automatically after review. Google flagged broad host permissions for an in-depth review, which the sidebar on every site needs.

**Data usage:** Tick Web history only. Atlas keeps tab addresses and titles in projects and reads site addresses for recall, all on the computer; Google's user data FAQ says data handled only on the device must still be declared. Certify all three statements (no selling, no unrelated use, no creditworthiness or lending use).

**Privacy policy URL:** https://drewdawson2027.github.io/atlas-sidebar/PRIVACY.html (GitHub Pages; the store's checker could not reach the github.com file page)
