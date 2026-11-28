import React, { createContext, useState, useContext, useEffect, useRef } from 'react';
import { useAuth } from './AuthContext';
import {
  getWishlistStorageKey,
  readJSON,
  writeJSON,
  migrateLegacyKeyToGuest,
  mergeWishlistItems,
} from '../utils/userScopedStorage';

const WishlistContext = createContext();

const LEGACY_WISHLIST_KEY = 'bookstore_wishlist';

export const WishlistProvider = ({ children }) => {
  const { user, loading: authLoading } = useAuth();
  const [wishlist, setWishlist] = useState([]);

  // undefined = nothing loaded yet, null = guest, otherwise a uid.
  // Same pattern as CartContext — see the comments there for why.
  const loadedForRef = useRef(undefined);

  useEffect(() => {
    if (authLoading) return;

    const nextUid = user?.uid || null;
    const prevUid = loadedForRef.current;

    if (prevUid === nextUid) return;

    migrateLegacyKeyToGuest(LEGACY_WISHLIST_KEY, getWishlistStorageKey(null));

    if (nextUid) {
      const userWishlist = readJSON(getWishlistStorageKey(nextUid), []);
      const cameFromGuest = prevUid === null || prevUid === undefined;

      if (cameFromGuest) {
        const guestWishlist = readJSON(getWishlistStorageKey(null), []);
        if (guestWishlist.length > 0) {
          const merged = mergeWishlistItems(userWishlist, guestWishlist);
          setWishlist(merged);
          writeJSON(getWishlistStorageKey(nextUid), merged);
          writeJSON(getWishlistStorageKey(null), []);
        } else {
          setWishlist(userWishlist);
        }
      } else {
        // Direct account switch (User A -> User B) — never carry A's saved
        // wishlist into B's view.
        setWishlist(userWishlist);
      }
    } else {
      setWishlist(readJSON(getWishlistStorageKey(null), []));
    }

    loadedForRef.current = nextUid;
  }, [user?.uid, authLoading]);

  useEffect(() => {
    if (loadedForRef.current === undefined) return;
    writeJSON(getWishlistStorageKey(loadedForRef.current), wishlist);
  }, [wishlist]);

  const addToWishlist = (book) => {
    setWishlist(prev => {
      if (prev.find(item => item.id === book.id)) return prev;
      return [...prev, book];
    });
  };

  const removeFromWishlist = (bookId) => {
    setWishlist(prev => prev.filter(item => item.id !== bookId));
  };

  const toggleWishlist = (book) => {
    setWishlist(prev => {
      if (prev.find(item => item.id === book.id)) {
        return prev.filter(item => item.id !== book.id);
      }
      return [...prev, book];
    });
  };

  const isInWishlist = (bookId) => {
    return wishlist.some(item => item.id === bookId);
  };

  return (
    <WishlistContext.Provider value={{ 
      wishlist, 
      addToWishlist, 
      removeFromWishlist, 
      toggleWishlist,
      isInWishlist 
    }}>
      {children}
    </WishlistContext.Provider>
  );
};

export const useWishlist = () => useContext(WishlistContext);
