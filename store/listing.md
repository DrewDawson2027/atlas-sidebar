# Chrome Web Store listing

Everything the Web Store developer dashboard asks for, ready to paste. Publisher: the theatlastechnology Google account.

## Package

`store/atlas-0.5.0.zip` is the `extension` folder zipped, with `manifest.json` at the top. Rebuild it after any change:

```sh
cd extension && zip -r -X ../store/atlas-0.5.0.zip . -x '*.DS_Store'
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

Remind yourself about a tab: pick a time, and Atlas closes it and brings it back then, behind what you are doing. Or leave a line for the next time you visit a site. Reminders that are due stay in the sidebar until you press Done or Snooze.

When you close a project, write what is next, and see it when you come back.

Atlas saves a copy of everything each day and before updates, keeps removed projects and Pages for 30 days, and can keep a backup file in a folder you choose.

Your open tabs are listed under your projects, and New tab opens Chrome's own new tab.

The sidebar folds to a thin strip and moves the site over instead of covering it. Hide turns it off everywhere, and a small Show Atlas button in the corner brings it back.

Everything stays on your computer. Atlas has no account, no server and no tracking, and it is open source under the MIT license: https://github.com/DrewDawson2027/atlas-sidebar

Atlas is not affiliated with Google or with OpenAI's ChatGPT Atlas.

**Screenshots** (1280 by 800): `store/screenshots/1-projects.png`, `2-note.png`, `3-search.png`, `4-remind.png` (all four taken 2026-12-02)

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
| tabs | Lists the open tabs in the sidebar, moves tabs in and out of projects, and closes and reopens a tab the person set a reminder on. |
| tabGroups | Projects are Chrome tab groups: Atlas creates, names, colors, closes and reopens them. |
| alarms | Fires the reminders a person sets on a Page line or a tab, and makes the daily saved copy. |
| notifications | Shows a reminder when its time comes, with Snooze and Done. |
| favicon | Shows each tab's site icon in the sidebar from Chrome's own icon store. |
| scripting | Adds the sidebar to tabs that were already open when Atlas was installed or updated, so they work without a reload. |
| Host access (http and https sites) | The sidebar is drawn beside every website, including tabs already open at install, which needs access to those sites. |
| Content script on all sites | The sidebar is drawn beside every website, and recall reads the site's address to show notes about it. Atlas never reads the page's content; it only moves the page over to make room for the sidebar. |

**Remote code:** No. All code is in the package.

**Submitted:** 2026-11-29, item ID kiejbgnhaelhnjpgpkefalakbgnjafne, publisher display name Atlas, non-trader, free, public, all regions, publish automatically after review. Google flagged broad host permissions for an in-depth review, which the sidebar on every site needs.

**Version 0.4.1** (submitted 2026-11-30, replacing 0.4.0 in review; published, read in the dashboard 2026-12-01): Atlas no longer replaces the new tab page, so Chrome shows no "Atlas / Customize Chrome" bar and no "Change back to Google?" box. The search and topSites permissions and the new tab override are gone, and the third screenshot is now search. Package: `store/atlas-0.4.1.zip`.

**Version 0.4.2** (submitted 2026-12-01 with the new icon, promo tile and scripting reason; pending review, publish automatically): new icon, a blue globe with no tile in Loom's blue #1868DB, picked by Drew from 20 options (design/icon-round6-twenty-2026-12-01, option 8). The promo tile shows the new icon. Also carries the two fixes made after 0.4.1 (tabs already open at install or update get the sidebar, and Import from Arc is retired) and the 2026-12-01 audit fixes: the notes folder never overwrites, renames or deletes a person's own files and keeps outside edits; typing is kept when a Page closes right away; long pastes and imports are no longer cut short silently; Pages in no project show in the sidebar and search; the toolbar button works on PDFs and error pages; pinned bars and most full-window sites fit beside the sidebar, and centred dialogs centre beside it; the sidebar draws before it reads every Page; front matter and line ends in the notes folder are kept. Some wide sites still scroll sideways (BLD-107).

**Version 0.5.0** (submitted 2026-12-02, replacing 0.4.2 in review; pending review, publish automatically): the sidebar layout with pin and unpin, reminders on tabs and sites with Snooze and Done, Where I left off, Backup, and Recently removed. No new permissions. Package: `store/atlas-0.5.0.zip`.

**Data usage:** Tick Web history only. Atlas keeps tab addresses and titles in projects and reads site addresses for recall, all on the computer; Google's user data FAQ says data handled only on the device must still be declared. Certify all three statements (no selling, no unrelated use, no creditworthiness or lending use).

**Privacy policy URL:** https://drewdawson2027.github.io/atlas-sidebar/PRIVACY.html (GitHub Pages; the store's checker could not reach the github.com file page)
