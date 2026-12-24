import { wrap } from 'idb';

// Keep the supplied IDBFactory so both stores can use isolated storage in tests.
export function openDatabase(factory, name, upgrade, blockedMessage) {
  const request = factory.open(name, 1);
  request.onupgradeneeded = () => upgrade(wrap(request.result));
  const opening = wrap(request);
  if (!blockedMessage) return opening;
  return new Promise((resolve, reject) => {
    let blocked = false;
    request.onblocked = () => {
      blocked = true;
      reject(new Error(blockedMessage));
    };
    opening.then(db => { if (blocked) db.close(); else resolve(db); }, reject);
  });
}

// Await the commit before publishing, and roll back writes already queued if work throws.
export async function runTransaction(tx, work) {
  const done = tx.done;
  done.catch(() => {}); // A request and its transaction can reject in the same turn.
  try {
    const result = await work(tx);
    await done;
    return result;
  } catch (error) {
    try { tx.abort(); } catch { /* The browser already ended this transaction. */ }
    await done.catch(() => {});
    throw error;
  }
}
