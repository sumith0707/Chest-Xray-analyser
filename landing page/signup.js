import { auth, db } from "./firebase.js";
import { redirectToDashboard } from "./dashboard-routing.js";
import { createUserWithEmailAndPassword } from "https://www.gstatic.com/firebasejs/12.6.0/firebase-auth.js";
import {
  doc,
  setDoc,
} from "https://www.gstatic.com/firebasejs/12.6.0/firebase-firestore.js";

const signupForm = document.getElementById("signupForm");
const message = document.getElementById("message");
const submitButton = signupForm.querySelector('button[type="submit"]');
const submitLabel = submitButton.querySelector("span");

signupForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  message.textContent = "";
  submitButton.disabled = true;
  submitLabel.textContent = "Creating account...";

  const name = signupForm.elements.name.value.trim();
  const email = signupForm.elements.email.value.trim();
  const password = signupForm.elements.password.value;
  const role = signupForm.elements.role.value;

  try {
    const { user } = await createUserWithEmailAndPassword(auth, email, password);

    await setDoc(doc(db, "users", user.uid), {
      name,
      email,
      role,
      createdAt: new Date(),
    });

    redirectToDashboard(role);
  } catch (error) {
    message.textContent = error.message || "Sign-up failed. Please try again.";
    submitButton.disabled = false;
    submitLabel.textContent = "Create account";
  }
});
