import React, { createContext, useState, useContext, useEffect } from 'react';
import {
  onAuthStateChanged,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signOut,
  sendPasswordResetEmail,
} from 'firebase/auth';
import { doc, getDoc, setDoc, serverTimestamp } from 'firebase/firestore';
import { auth, db, isFirebaseConfigured } from '../firebase/config';
import { mockUsers } from '../data/mockData';

const AuthContext = createContext();

// Friendlier text for Firebase's auth/* error codes.
const AUTH_ERROR_MESSAGES = {
  'auth/invalid-credential': 'Incorrect email or password.',
  'auth/user-not-found': 'No account found with that email.',
  'auth/wrong-password': 'Incorrect email or password.',
  'auth/email-already-in-use': 'An account with that email already exists.',
  'auth/weak-password': 'Password should be at least 6 characters.',
  'auth/invalid-email': 'That email address looks invalid.',
  'auth/too-many-requests': 'Too many attempts. Please wait a moment and try again.',
};

const friendlyAuthError = (err) => AUTH_ERROR_MESSAGES[err?.code] || err?.message || 'Something went wrong. Please try again.';

// The mock/localStorage login below is a convenience for local development
// ONLY, before a Firebase project is wired up. It grants "admin" purely on
// the client with no server-side check, so it must never be reachable in a
// deployed production build — someone could otherwise craft
// localStorage.bookstore_user themselves and grant their own account admin.
// import.meta.env.PROD is set by Vite automatically for `vite build`/`preview`,
// so this is false for `vite dev` and true for anything actually deployed.
const useMockAuth = !isFirebaseConfigured && !import.meta.env.PROD;

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  // True only when this is a real production build with Firebase missing —
  // i.e. a misconfiguration that should block auth entirely rather than
  // silently falling back to the insecure mock login.
  const configError = !isFirebaseConfigured && import.meta.env.PROD;

  useEffect(() => {
    if (configError) {
      // Do NOT fall back to mock auth in production. Surface the problem
      // loudly (see also the console.warn in firebase/config.js) instead of
      // quietly running with a client-only, spoofable admin flag.
      console.error(
        '[auth] Firebase is not configured in this production build. ' +
        'Sign-in is disabled until VITE_FIREBASE_* environment variables are set on Vercel.'
      );
      setUser(null);
      setLoading(false);
      return;
    }

    if (useMockAuth) {
      // Legacy mock login, kept only as a dev-mode convenience before
      // Firebase is set up. Never active in a production build (see above).
      const storedUser = localStorage.getItem('bookstore_user');
      if (storedUser) setUser(JSON.parse(storedUser));
      setLoading(false);
      return;
    }

    const unsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {
      if (!firebaseUser) {
        setUser(null);
        setLoading(false);
        return;
      }
      try {
        const userDoc = await getDoc(doc(db, 'users', firebaseUser.uid));
        const profile = userDoc.exists() ? userDoc.data() : {};
        setUser({
          uid: firebaseUser.uid,
          email: firebaseUser.email,
          name: profile.name || firebaseUser.email.split('@')[0],
          role: profile.role || 'user',
        });
      } catch (err) {
        console.error('Failed to load user profile:', err);
        setUser({ uid: firebaseUser.uid, email: firebaseUser.email, name: firebaseUser.email.split('@')[0], role: 'user' });
      }
      setLoading(false);
    });

    return () => unsubscribe();
  }, [configError]);

  const login = async (email, password) => {
    if (configError) {
      return { success: false, error: 'Sign-in is temporarily unavailable. Please contact the site admin.' };
    }
    if (useMockAuth) {
      const foundUser = mockUsers.find((u) => u.email === email && u.password === password);
      if (foundUser) {
        const userData = { email: foundUser.email, role: foundUser.role, name: foundUser.name };
        setUser(userData);
        localStorage.setItem('bookstore_user', JSON.stringify(userData));
        return { success: true };
      }
      return { success: false, error: 'Invalid credentials. Please verify your email and password.' };
    }

    try {
      await signInWithEmailAndPassword(auth, email, password);
      return { success: true };
    } catch (err) {
      return { success: false, error: friendlyAuthError(err) };
    }
  };

  const signup = async (email, password, name) => {
    if (!isFirebaseConfigured) {
      return { success: false, error: configError ? 'Sign-up is temporarily unavailable. Please contact the site admin.' : 'Account creation needs Firebase set up first — see README.md.' };
    }
    try {
      const cred = await createUserWithEmailAndPassword(auth, email, password);
      // Every new signup defaults to role "user" — admin access is granted
      // manually in the Firestore console, never through signup itself.
      await setDoc(doc(db, 'users', cred.user.uid), {
        name,
        email,
        role: 'user',
        createdAt: serverTimestamp(),
      });
      return { success: true };
    } catch (err) {
      return { success: false, error: friendlyAuthError(err) };
    }
  };

  const resetPassword = async (email) => {
    if (!isFirebaseConfigured) {
      return { success: false, error: 'Password reset needs Firebase set up first — see README.md.' };
    }
    try {
      await sendPasswordResetEmail(auth, email);
      return { success: true };
    } catch (err) {
      return { success: false, error: friendlyAuthError(err) };
    }
  };

  const logout = async () => {
    if (!isFirebaseConfigured) {
      setUser(null);
      localStorage.removeItem('bookstore_user');
      return;
    }
    await signOut(auth);
  };

  // Surfaced so a top-level banner (see App.jsx) can warn a site admin
  // loudly if this ships to production misconfigured, instead of the
  // failure being invisible until someone notices login is broken.

  const isAdmin = user?.role === 'admin';

  return (
    <AuthContext.Provider value={{ user, login, signup, resetPassword, logout, loading, isAdmin, configError }}>
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => useContext(AuthContext);