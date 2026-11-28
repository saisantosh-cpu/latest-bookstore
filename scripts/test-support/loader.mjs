// Resolve hook: swap the Firebase Admin wrapper for the in-memory fake.
export async function resolve(specifier, context, nextResolve) {
  const r = await nextResolve(specifier, context);
  if (r.url.endsWith('/api/_lib/firebaseAdmin.js')) {
    return { url: new URL('./fake-firebase-admin.mjs', import.meta.url).href, shortCircuit: true };
  }
  return r;
}
