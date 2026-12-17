import { auth } from "./firebase.js";

import {
    onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/12.6.0/firebase-auth.js";

onAuthStateChanged(auth, (user) => {

    if (user) {

        console.log("User is logged in!");
        console.log("Email:", user.email);
        console.log("UID:", user.uid);

    } else {

        console.log("No user is logged in.");

        window.location.href = "login.html";

    }

});