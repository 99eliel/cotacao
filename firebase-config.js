import { initializeApp } from "https://www.gstatic.com/firebasejs/12.11.0/firebase-app.js";
import { getAnalytics, isSupported } from "https://www.gstatic.com/firebasejs/12.11.0/firebase-analytics.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/12.11.0/firebase-auth.js";
import { getFirestore } from "https://www.gstatic.com/firebasejs/12.11.0/firebase-firestore.js";

const firebaseConfig = {
  apiKey: "AIzaSyCkx2ZVsgLXUovuVDpIpHcs6Sm7lt4IYFw",
  authDomain: "cotacao-78d9f.firebaseapp.com",
  projectId: "cotacao-78d9f",
  storageBucket: "cotacao-78d9f.firebasestorage.app",
  messagingSenderId: "338296297774",
  appId: "1:338296297774:web:6eea8d574e79ded6ac42bf",
  measurementId: "G-PF9RQ4XWJT"
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

isSupported()
  .then((supported) => supported && getAnalytics(app))
  .catch(() => null);

export { app, auth, db, firebaseConfig };
