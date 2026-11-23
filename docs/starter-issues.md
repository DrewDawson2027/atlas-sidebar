# Starter issues

These become GitHub issues when the repository goes public. Each one is small enough for a first contribution.

1. **Wikipedia scrolls sideways with the sidebar open.** With the sidebar showing, wide gallery images on some Wikipedia articles push the page about 19 px past the window, so it scrolls sideways. Find where `onpage/content.js` shifts the site and keep wide images inside the space that is left.
2. **Test saving Pages to a real folder.** Saving a Page to a folder on your computer uses Chrome's folder picker, which the automated tests can't click. Try it by hand on macOS, Windows and Linux and note what happens.
3. **Arc's newer export file.** Arc can now export pinned tabs and favorites from Settings > Advanced > Export Data. Check whether Import from Arc reads that file as well as `StorableSidebar.json`, and add support if it doesn't.
4. **Rename `native-rail` to `pages-index`.** The folder holds the index of Pages and its name is left over from an older version. Rename it and update the imports and tests.
5. **A shortcut for Quick note.** Add a keyboard command that opens the sidebar with the Quick note box focused.
6. **Translations.** Move the visible text in the sidebar into Chrome's `_locales` files so it can be translated.
7. **Store screenshots.** Make the five Chrome Web Store screenshots (1280 x 800) showing projects, a Page beside a site, a reminder, search and Import from Arc.
8. **Firefox.** Find what stops the extension loading in Firefox and list what would need to change.
