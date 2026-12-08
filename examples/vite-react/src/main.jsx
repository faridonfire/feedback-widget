import { useState } from "react";
import { createRoot } from "react-dom/client";
import { FeedbackProvider, FeedbackWidget, useFeedback } from "@faridonfire/feedback-widget";

const API = import.meta.env.VITE_FEEDBACK_API ?? "http://localhost:8787";

// Stand-in for your auth provider (Clerk / Auth0 / Supabase / NextAuth...).
function useFakeAuth() {
  const [user, setUser] = useState(null);
  return {
    user,
    signIn: () => setUser({ id: "user_123", name: "Ada Lovelace", email: "ada@example.com", orgId: "org_42", role: "admin" }),
    signOut: () => setUser(null),
    // In a real app: Clerk `getToken()`, Auth0 `getAccessTokenSilently()`, etc.
    // The example backend treats the token as the user id.
    getToken: async () => user?.id ?? null,
  };
}

function Page({ auth }) {
  const { open } = useFeedback();
  return (
    <main style={{ padding: 40, maxWidth: 640 }}>
      <h1>feedback-widget example</h1>
      <p>Backend: <code>{API}</code> (run <code>pnpm example:server</code> in the repo root)</p>
      {auth.user ? (
        <p>Signed in as <b>{auth.user.name}</b> <button onClick={auth.signOut}>Sign out</button></p>
      ) : (
        <p>Anonymous <button onClick={auth.signIn}>Sign in</button></p>
      )}
      <button onClick={open}>Open feedback from my own button</button>
    </main>
  );
}

function App() {
  const auth = useFakeAuth();
  return (
    <FeedbackProvider
      apiBase={API}
      getToken={auth.getToken}
      app="example"
      user={auth.user && { id: auth.user.id, name: auth.user.name, email: auth.user.email }}
      context={auth.user ? { orgId: auth.user.orgId, role: auth.user.role } : { anonymous: true }}
      getContext={() => ({ release: "0.1.0", theme: "light" })}
    >
      <Page auth={auth} />
      <FeedbackWidget theme={{ accent: "#0f766e" }} />
    </FeedbackProvider>
  );
}

createRoot(document.getElementById("root")).render(<App />);
