// Privacy notice (Req 17.10). Plain text only.
export function PrivacyNotice() {
  return (
    <details className="privacy-notice">
      <summary>Privacy notice</summary>
      <p>
        Sign-in and the database are provided by Supabase. Your projects and your choices about
        suggestions are stored in our Supabase project. If you create an account, Supabase stores
        your email address. Guests are stored without an email.
      </p>
    </details>
  );
}
