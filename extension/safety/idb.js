// Resolve on transaction completion, not request success: a write can still abort at commit.
export function transaction(indexedDB, name, stores, names, mode, run) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(name, 1);
    open.onupgradeneeded = () => { for (const name of stores) open.result.createObjectStore(name); };
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      let tx;
      try {
        tx = db.transaction(names, mode);
        const read = run(name => tx.objectStore(name));
        tx.oncomplete = () => {
          db.close();
          try { resolve(read?.()); } catch (error) { reject(error); }
        };
        tx.onabort = () => { db.close(); reject(tx.error || new Error('Atlas could not save to this browser.')); };
      } catch (error) {
        try { tx?.abort(); } catch { /* already inactive */ }
        db.close();
        reject(error);
      }
    };
  });
}
