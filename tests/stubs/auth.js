export const getAuth = () => ({ currentUser: { email: "me@x.com" } });
export const onAuthStateChanged = (a, cb) => { setTimeout(() => cb({ email: "me@x.com" })); return () => {}; };
export class GoogleAuthProvider { setCustomParameters() {} }
export const signInWithPopup = async () => ({}), signOut = async () => {};
