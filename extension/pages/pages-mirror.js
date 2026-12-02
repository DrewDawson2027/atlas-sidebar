// Writing a Page into the notes folder (BLD-65), the one place that does it. The open Page tab
// calls mirrorPage after each saved change; the service worker calls mirrorSaved after it saves
// for a Page that closed before it could (BLD-109), so the file does not wait for the next edit.
import * as Folder from './pages-folder.js';

// Pages deleted anywhere (the Page, the rail, Ask) leave the folder for its Atlas trash folder.
export async function mirrorPage(handle, storage, doc) {
  await Folder.tidyDeleted(handle, storage).catch(() => {});
  return Folder.writePage(handle, storage, doc);
}

// Mirrors doc into the remembered folder when Chrome still lets Atlas write there (after a
// restart it asks first, and only a click in a Page can answer). Resolves whether it wrote.
export async function mirrorSaved(storage, doc) {
  const handle = await Folder.savedFolder().catch(() => null);
  if (!handle || (await Folder.permission(handle)) !== 'granted') return false;
  await mirrorPage(handle, storage, doc);
  return true;
}
