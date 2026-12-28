import { signOutAction } from "./actions";
import type { User } from "./identity";

export const Account = ({ user }: { user: User }) => (
  <form action={signOutAction} className="account">
    <span>Signed in as {user.name}</span>
    <button type="submit" className="quiet">
      Sign out
    </button>
  </form>
);
