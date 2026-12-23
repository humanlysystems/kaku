// The start form's half of the bot check. Turnstile calls these by name once its check passes or its
// token expires. The button stays off until there is a token, and a form marked data-auto-start is
// sent at once, so Try Kaku lands in the admin without a second press.
window.playgroundCheckPassed = () => {
  const form = document.querySelector("form.start");
  if (!form) return;
  form.querySelector("button").disabled = false;
  if (form.hasAttribute("data-auto-start")) form.requestSubmit();
};
window.playgroundCheckExpired = () => {
  const button = document.querySelector("form.start button");
  if (button) button.disabled = true;
};
