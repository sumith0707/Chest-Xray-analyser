import { initializeApp } from "https://www.gstatic.com/firebasejs/12.6.0/firebase-app.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/12.6.0/firebase-auth.js";
import { getFirestore } from
  "https://www.gstatic.com/firebasejs/12.6.0/firebase-firestore.js";

const firebaseConfig = {
  apiKey: "AIzaSyD42t2r9E5eIJTKK6xKYjvC5KT4J1fAg2o",
  authDomain: "thorax-ai-e2b3e.firebaseapp.com",
  projectId: "thorax-ai-e2b3e",
  storageBucket: "thorax-ai-e2b3e.firebasestorage.app",
  messagingSenderId: "753072583713",
  appId: "1:753072583713:web:aedc61268f3d0a4e58df60",
  measurementId: "G-NF54P4RNJV",
};

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);
