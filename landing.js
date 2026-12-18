const dialog = document.querySelector('#auth-dialog');
const formView = document.querySelector('#auth-form-view');
const successView = document.querySelector('#auth-success');
const form = document.querySelector('#auth-form');
const nameField = document.querySelector('#name-field');
const eyebrow = document.querySelector('#auth-eyebrow');
const title = document.querySelector('#auth-title');
const subtitle = document.querySelector('#auth-subtitle');
const submitLabel = document.querySelector('#submit-label');
const message = document.querySelector('#form-message');
const tabs = [...document.querySelectorAll('[data-auth-tab]')];
let currentMode = 'login';

function setMode(mode) {
  currentMode = mode;
  const isSignup = mode === 'signup';
  nameField.hidden = !isSignup;
  nameField.querySelector('input').required = isSignup;
  eyebrow.textContent = isSignup ? 'CREATE YOUR DEMO ACCESS' : 'WELCOME BACK';
  title.textContent = isSignup ? 'Create your account' : 'Login to your workspace';
  subtitle.textContent = isSignup ? 'Enter a few details to continue to the analyzer.' : 'Enter your details to continue to the analyzer.';
  submitLabel.textContent = isSignup ? 'Create account' : 'Login';
  form.elements.password.autocomplete = isSignup ? 'new-password' : 'current-password';
  tabs.forEach(tab => tab.classList.toggle('active', tab.dataset.authTab === mode));
  message.textContent = '';
}

function openAuth(mode) {
  form.reset();
  formView.hidden = false;
  successView.hidden = true;
  setMode(mode);
  if (!dialog.open) dialog.showModal();
}

document.querySelectorAll('[data-open-auth]').forEach(button => {
  button.addEventListener('click', () => openAuth(button.dataset.openAuth));
});
document.querySelectorAll('[data-close-auth]').forEach(button => {
  button.addEventListener('click', () => dialog.close());
});
tabs.forEach(tab => tab.addEventListener('click', () => setMode(tab.dataset.authTab)));

form.addEventListener('submit', event => {
  event.preventDefault();
  if (!form.reportValidity()) return;
  formView.hidden = true;
  successView.hidden = false;
  document.querySelector('#success-title').textContent =
    currentMode === 'signup' ? 'Your demo account is ready.' : 'Login successful.';
});

dialog.addEventListener('click', event => {
  if (event.target === dialog) dialog.close();
});
