
/**
 * Stock helpers for Firestore.
 *
 * Inventory is stored as one stockQuantity per book document.
 * An order can contain multiple lines for the same book, so quantities
 * must be aggregated before checking or modifying inventory.
 *
 * IMPORTANT:
 * - Call readBooksInTx() inside a Firestore transaction.
 * - Complete all transaction reads before performing writes.
 * - Check stock and decrement it within the SAME transaction.
 */

const BOOKS_COLLECTION = 'store_books';

function isValidQuantity(quantity) {
  return Number.isSafeInteger(quantity) && quantity > 0;
}

function getStockQuantity(snapshot) {
  const raw = snapshot.data()?.stockQuantity;

  // Missing or malformed inventory must never be treated as available stock.
  if (
    typeof raw !== 'number' ||
    !Number.isSafeInteger(raw) ||
    raw < 0
  ) {
    return null;
  }

  return raw;
}

/**
 * lines: [{ id, quantity, title }]
 *
 * Returns:
 * Map(bookId -> { quantity, title })
 */
export function aggregateByBookId(lines) {
  if (!Array.isArray(lines)) {
    throw new TypeError('Stock lines must be an array.');
  }

  const aggregated = new Map();

  for (const line of lines) {
    if (
      !line ||
      typeof line.id !== 'string' ||
      !line.id ||
      !isValidQuantity(line.quantity)
    ) {
      throw new TypeError('Invalid book ID or stock quantity.');
    }

    const existing = aggregated.get(line.id);

    if (existing) {
      const total = existing.quantity + line.quantity;

      if (!Number.isSafeInteger(total)) {
        throw new TypeError('Aggregated stock quantity is too large.');
      }

      existing.quantity = total;
    } else {
      aggregated.set(line.id, {
        quantity: line.quantity,
        title: typeof line.title === 'string' ? line.title : line.id,
      });
    }
  }

  return aggregated;
}

/**
 * Read each distinct book once.
 * All reads must finish before transaction writes begin.
 */
export async function readBooksInTx(tx, db, aggregated) {
  if (!(aggregated instanceof Map)) {
    throw new TypeError('Aggregated stock must be a Map.');
  }

  const entries = [...aggregated.entries()].map(([id, value]) => ({
    id,
    ref: db.collection(BOOKS_COLLECTION).doc(id),
    quantity: value.quantity,
    title: value.title || id,
  }));

  const snapshots = await Promise.all(
    entries.map((entry) => tx.get(entry.ref))
  );

  return entries.map((entry, index) => ({
    ...entry,
    snap: snapshots[index],
  }));
}

/**
 * Throw STOCK_CONFLICT:<title> if a book is missing or inventory
 * is insufficient or invalid.
 */
export function assertStock(entries) {
  for (const entry of entries) {
    if (
      !entry.snap.exists ||
      !isValidQuantity(entry.quantity)
    ) {
      throw new Error(`STOCK_CONFLICT:${entry.title}`);
    }

    const available = getStockQuantity(entry.snap);

    if (available === null || available < entry.quantity) {
      throw new Error(`STOCK_CONFLICT:${entry.title}`);
    }
  }
}

/**
 * Decrement stock once per book.
 *
 * Must be called inside the same transaction as assertStock().
 */
export function decrementStock(tx, entries) {
  // Validate everything before scheduling any writes.
  assertStock(entries);

  for (const entry of entries) {
    const available = getStockQuantity(entry.snap);

    tx.update(entry.ref, {
      stockQuantity: available - entry.quantity,
    });
  }
}

/**
 * Restore stock once per book during cancellation.
 * Deleted book documents are skipped, matching existing behavior.
 */
export function incrementStock(tx, entries) {
  // Validate existing documents before scheduling any writes.
  const updates = [];

  for (const entry of entries) {
    if (!entry.snap.exists) {
      continue;
    }

    if (!isValidQuantity(entry.quantity)) {
      throw new Error(`Invalid stock quantity for ${entry.title}.`);
    }

    const available = getStockQuantity(entry.snap);

    if (available === null) {
      throw new Error(`Invalid stored stock for ${entry.title}.`);
    }

    const restored = available + entry.quantity;

    if (!Number.isSafeInteger(restored)) {
      throw new Error(`Restored stock exceeds the safe limit for ${entry.title}.`);
    }

    updates.push({ ref: entry.ref, stockQuantity: restored });
  }

  for (const update of updates) {
    tx.update(update.ref, {
      stockQuantity: update.stockQuantity,
    });
  }
}
