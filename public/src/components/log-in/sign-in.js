// Public entry point of the sign-in dialog. Import from here, not from the files behind it:
//   sign-in-markup.js  the dialog HTML
//   sign-in-dialog.js  the behaviour (OTP / OAuth, account switching, admin requests)
//   sign-in.css        the styles
import { openSignInDialog, initSignInDialog } from "./sign-in-dialog.js";
import { dialogMarkup } from "./sign-in-markup.js";

export { openSignInDialog, initSignInDialog };

const modalStyles = "src/components/log-in/sign-in.css";

export function ensureSignInDialog() {
  if (!document.getElementById("adminSignInDialog")) document.body.insertAdjacentHTML("beforeend", dialogMarkup);
  if (!document.querySelector(`link[href="${modalStyles}"]`)) {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = modalStyles;
    document.head.appendChild(link);
  }
  return true;
}

export function mountSignInDialog() {
  if (!ensureSignInDialog()) return;
  initSignInDialog();
}
