// Account-isolation helpers for browser-local caches (cart, wishlist, the
// local order-history fallback).
//
// Why this file exists: localStorage belongs to the BROWSER ORIGIN, not to
// whichever Firebase user happens to be signed in right now. A plain key
// like `bookstore_cart` is shared by every account that ever signs into
// this browser — so without scoping, User B can open the same browser and
// see User A's cart/wishlist/local order cache. This module gives every
// piece of client-cached, per-account data a key that includes the
// Firebase Auth UID, so accounts can never read each other's cached data.
//
// Guests (no signed-in user) get their own fixed "guest" bucket, separate
// from every real account, so anonymous browsing still works exactly as
// before.

const GUEST_SUFFIX = 'guest';

const buildKey = (prefix, uid) => `${prefix}_${uid || GUEST_SUFFIX}`;

export const getCartStorageKey = (uid) => buildKey('bookstore_cart', uid);
export const getWishlistStorageKey = (uid) => buildKey('bookstore_wishlist', uid);
export const getOrderCacheStorageKey = (uid) => buildKey('nova_orders', uid);

/** Safe JSON read from localStorage; returns `fallback` on any failure. */
export const readJSON = (key, fallback) => {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    const parsed = JSON.parse(raw);
    return parsed === null || parsed === undefined ? fallback : parsed;
  } catch (err) {
    return fallback;
  }
};

/** Safe JSON write to localStorage; silently no-ops on failure (e.g. quota, private mode). */
export const writeJSON = (key, value) => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (err) {
    // Non-fatal: worst case this piece of data just doesn't persist locally.
  }
};

export const removeKey = (key) => {
  try {
    localStorage.removeItem(key);
  } catch (err) {
    // ignore
  }
};

/**
 * One-time migration for a pre-existing, unscoped legacy key (e.g. the old
 * global `bookstore_cart`) into the new guest-scoped key. This preserves
 * whatever a returning guest already had saved instead of silently losing
 * it when this fix ships — see PRESERVE EXISTING CART KEY COMPATIBILITY.
 *
 * Only ever migrates into the GUEST bucket: a legacy unscoped key was never
 * tied to any particular account, so it must never be assumed to belong to
 * whichever user happens to sign in first after this ships.
 */
export const migrateLegacyKeyToGuest = (legacyKey, guestKey) => {
  try {
    const legacyRaw = localStorage.getItem(legacyKey);
    if (legacyRaw === null) return;
    const guestRaw = localStorage.getItem(guestKey);
    if (guestRaw === null) {
      localStorage.setItem(guestKey, legacyRaw);
    }
    localStorage.removeItem(legacyKey);
  } catch (err) {
    // ignore — worst case the legacy key just lingers unused
  }
};

/**
 * Merge a guest-cart array into a user-cart array, summing quantities for
 * matching (id, selectedSize) lines rather than blindly overwriting either
 * side. Caller is responsible for clamping to available stock elsewhere
 * (this module has no product/stock knowledge).
 */
export const mergeCartItems = (userItems, guestItems) => {
  if (!guestItems || guestItems.length === 0) return userItems || [];
  if (!userItems || userItems.length === 0) return guestItems;

  const merged = userItems.map((item) => ({ ...item }));
  guestItems.forEach((guestItem) => {
    const match = merged.find(
      (item) => item.id === guestItem.id && item.selectedSize === guestItem.selectedSize
    );
    if (match) {
      match.quantity = (match.quantity || 0) + (guestItem.quantity || 0);
    } else {
      merged.push({ ...guestItem });
    }
  });
  return merged;
};

/**
 * The old `nova_orders` key was written to directly (never through a
 * per-identity key) and, unlike cart/wishlist, was never actually read back
 * anywhere in the app — but it could still contain another account's order
 * history (shipping address, items, payment id) sitting in this browser's
 * storage. There's no safe "guest" bucket to migrate it into (it may belong
 * to whichever account last checked out on this browser, not the current
 * visitor), so it is simply purged once rather than migrated. Call this
 * once at app startup.
 */
export const purgeLegacyUnscopedOrderCache = () => removeKey('nova_orders');

/** Merge a guest-wishlist array into a user-wishlist array, de-duplicated by id. */
export const mergeWishlistItems = (userItems, guestItems) => {
  if (!guestItems || guestItems.length === 0) return userItems || [];
  if (!userItems || userItems.length === 0) return guestItems;

  const merged = [...userItems];
  guestItems.forEach((guestItem) => {
    if (!merged.find((item) => item.id === guestItem.id)) {
      merged.push(guestItem);
    }
  });
  return merged;
};
