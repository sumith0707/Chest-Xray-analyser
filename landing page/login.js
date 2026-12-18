import { auth, db } from "./firebase.js";
import { signInWithEmailAndPassword } from "https://www.gstatic.com/firebasejs/12.6.0/firebase-auth.js";
import { doc, getDoc } from "https://www.gstatic.com/firebasejs/12.6.0/firebase-firestore.js";
import { redirectToDashboard } from "./dashboard-routing.js";

const loginForm = document.getElementById("loginForm");
const message = document.getElementById("message");
const submitButton = loginForm.querySelector('button[type="submit"]');

loginForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  message.textContent = "";
  submitButton.disabled = true;
  submitButton.querySelector("span").textContent = "Logging in...";

  try {
    const { user } = await signInWithEmailAndPassword(
      auth,
      loginForm.elements.email.value.trim(),
      loginForm.elements.password.value,
    );
    const profileSnapshot = await getDoc(doc(db, "users", user.uid));
    if (!profileSnapshot.exists()) {
      throw new Error("Your account profile was not found. Please contact support.");
    }

    redirectToDashboard(profileSnapshot.data().role);
  } catch (error) {
    message.textContent = error.message || "Login failed. Please try again.";
    submitButton.disabled = false;
    submitButton.querySelector("span").textContent = "Log in";
  }
});
