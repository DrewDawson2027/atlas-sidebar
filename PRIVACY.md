# Atlas privacy policy

Last updated: December 2, 2026

Atlas is a Chrome extension. It has no account, no server and no analytics, and it does not collect, sell or share any data about you.

## What Atlas stores

Your projects, notes (Pages), reminders and sidebar settings are saved with Chrome's extension storage on your own computer. They never leave it unless you choose a folder with "Save Pages to this computer", which writes your Pages there as Markdown files, or you make a backup yourself (see Backups).

When you choose that folder, Atlas also reads the Markdown files in it, so a note you edit in another app comes back into Atlas. It only reads and writes inside the folder you picked, and you can turn it off at any time with Stop saving in Settings. The files stay where they are.

## Backups

Atlas keeps saved copies of your projects, Pages, pictures and reminders inside Chrome, on your own computer, so you can go back to one. Projects and Pages you remove are kept in Recently removed for 30 days, and you can delete them there sooner. Atlas also saves backup files (the newest, the one before it, and one for each day of the week) to a folder you choose, or one file as a download when you press Download. A backup file is not encrypted, so anyone who can open it can read it. It is only ever written where you chose, and Stop in Settings turns the folder off.

## What Atlas reads

- **Your tabs and tab groups** (the `tabs` and `tabGroups` permissions), to show your open tabs in the sidebar and keep projects in step with Chrome's tab groups.
- **The address of the site you are on**, inside your browser only, to show the notes you wrote about that site.
- **Site icons**, so the sidebar can show each tab's icon. Atlas uses the icon address Chrome already reports for the tab, and Chrome's own icon store (`favicon`) when there is none.
- **Files you pick to import.** When you use Import notes, Atlas reads only the Markdown and text files you choose, on your computer, and turns them into Pages.

None of this is sent anywhere.

## Network

Atlas never sends your data anywhere, and the extension's own pages are blocked from fetching or posting anything over the network. The one thing the sidebar loads from the internet is each tab's icon, the same picture Chrome already shows on that tab, from the address the site gave for it. That request carries nothing from Atlas. Atlas does not replace Chrome's new tab page.

## Notifications and alarms

Reminders you set use Chrome's alarms and notifications. A reminder about a tab or site keeps that tab's or site's address, title and the line you wrote, on your computer. They are created on your computer and are not shared.

## Contact

Questions about this policy: open an issue at https://github.com/DrewDawson2027/atlas-sidebar/issues.
