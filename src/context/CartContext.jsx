import React, { createContext, useState, useEffect, useRef } from 'react';
import { useAuth } from './AuthContext';
import {
  getCartStorageKey,
  readJSON,
  writeJSON,
  migrateLegacyKeyToGuest,
  mergeCartItems,
} from '../utils/userScopedStorage';

export const CartContext = createContext();

const LEGACY_CART_KEY = 'bookstore_cart';

export const CartProvider = ({ children }) => {
  const { user, loading: authLoading } = useAuth();
  const [cart, setCart] = useState([]);

  // Which identity (uid, or null for guest) is currently loaded into React
  // state. `undefined` means "nothing loaded yet" — we use that distinct
  // value to detect the very first load vs. a real account switch, and to
  // stop the persist-effect below from writing anything before we've
  // actually loaded the right person's cart.
  const loadedForRef = useRef(undefined);

  // Load (and, when transitioning from guest, merge) the correct cart
  // whenever the signed-in identity changes.
  useEffect(() => {
    // Wait for Firebase Auth to resolve first. Loading the guest cart and
    // then immediately swapping to a signed-in user's cart would flash the
    // wrong cart on screen and risks briefly persisting a guest cart under
    // an incorrect key.
    if (authLoading) return;

    const nextUid = user?.uid || null;
    const prevUid = loadedForRef.current;

    if (prevUid === nextUid) return; // already loaded for this identity

    // One-time migration of the old unscoped key, kept for backward
    // compatibility — a returning guest's cart must not be lost by this fix.
    migrateLegacyKeyToGuest(LEGACY_CART_KEY, getCartStorageKey(null));

    if (nextUid) {
      const userCart = readJSON(getCartStorageKey(nextUid), []);
      const cameFromGuest = prevUid === null || prevUid === undefined;

      if (cameFromGuest) {
        const guestCart = readJSON(getCartStorageKey(null), []);
        if (guestCart.length > 0) {
          const merged = mergeCartItems(userCart, guestCart);
          setCart(merged);
          writeJSON(getCartStorageKey(nextUid), merged);
          writeJSON(getCartStorageKey(null), []); // guest cart has been migrated in
        } else {
          setCart(userCart);
        }
      } else {
        // Switched directly from one signed-in user to another — load B's
        // cart fresh. Never carry A's cart over.
        setCart(userCart);
      }
    } else {
      // Logged out (or first load with nobody signed in): show only the
      // guest bucket. The previous user's cart stays safely in their own
      // storage key, untouched, ready for their next login.
      setCart(readJSON(getCartStorageKey(null), []));
    }

    loadedForRef.current = nextUid;
  }, [user?.uid, authLoading]);

  // Persist on every change — but only once we know whose cart this is.
  useEffect(() => {
    if (loadedForRef.current === undefined) return;
    writeJSON(getCartStorageKey(loadedForRef.current), cart);
  }, [cart]);

  const addToCart = (book, selectedSize) => {
    setCart(prev => {
      const existing = prev.find(item => item.id === book.id && item.selectedSize === selectedSize);
      if (existing) {
        return prev.map(item =>
          item.id === book.id && item.selectedSize === selectedSize ? { ...item, quantity: item.quantity + 1 } : item
        );
      }
      return [...prev, { ...book, selectedSize, quantity: 1 }];
    });
  };
  const removeFromCart = (bookId, selectedSize) => {
    setCart(prev => prev.filter(item => !(item.id === bookId && item.selectedSize === selectedSize)));
  };
  const updateQuantity = (bookId, quantity, selectedSize) => {
    if (quantity < 1) return;
    setCart(prev => prev.map(item =>
      item.id === bookId && item.selectedSize === selectedSize ? { ...item, quantity } : item
    ));
  };
  const clearCart = () => setCart([]);
  const getCartTotal = () => {
    return cart.reduce((total, item) => total + (item.price * item.quantity), 0);
  };
  const getCartCount = () => {
    return cart.reduce((count, item) => count + item.quantity, 0);
  };
  return (
    <CartContext.Provider value={{
      cart,
      addToCart,
      removeFromCart,
      updateQuantity,
      clearCart,
      getCartTotal,
      getCartCount
    }}>
      {children}
    </CartContext.Provider>
  );
};