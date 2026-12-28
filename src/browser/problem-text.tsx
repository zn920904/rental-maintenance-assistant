import { SIGNED_OUT } from "./request";

// What went wrong, with the way out if the tenant only has to sign in again
export const ProblemText = ({ message }: { message: string }) => (
  <>
    {message}
    {message === SIGNED_OUT && (
      <>
        {" "}
        <a href="/sign-in" target="_blank">
          Sign in
        </a>
      </>
    )}
  </>
);
