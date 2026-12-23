import { Show, createEffect, createSignal, onCleanup, onMount } from "solid-js";
import type { Clerk as ClerkInstance } from "@clerk/clerk-js";

type ClerkUser = {
  primaryEmailAddress?: { emailAddress: string } | null;
  firstName?: string | null;
  username?: string | null;
};

const publishableKey = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY?.trim();

function displayName(user: ClerkUser | null | undefined): string {
  return (
    user?.firstName?.trim() ||
    user?.username?.trim() ||
    user?.primaryEmailAddress?.emailAddress ||
    "there"
  );
}

export default function App() {
  const [email, setEmail] = createSignal("");
  const [password, setPassword] = createSignal("");
  const [demoSignedIn, setDemoSignedIn] = createSignal(false);
  const [clerk, setClerk] = createSignal<ClerkInstance | null>(null);
  const [clerkUser, setClerkUser] = createSignal<ClerkUser | null>(null);
  const [clerkError, setClerkError] = createSignal<string | null>(null);
  const [clerkLoading, setClerkLoading] = createSignal(Boolean(publishableKey));
  const [status, setStatus] = createSignal<string | null>(null);

  let welcomeTitle: HTMLHeadingElement | undefined;
  let signInMount: HTMLDivElement | undefined;
  let signInMounted = false;

  const clerkEnabled = Boolean(publishableKey);
  const signedIn = () => (clerkEnabled ? Boolean(clerkUser()) : demoSignedIn());

  onMount(async () => {
    if (!publishableKey) return;

    try {
      const { Clerk } = await import("@clerk/clerk-js");
      const instance = new Clerk(publishableKey);
      await instance.load();
      setClerk(instance);
      setClerkUser(instance.user ?? null);
      setClerkError(null);

      const unsubscribe = instance.addListener?.(({ user }) => {
        setClerkUser(user ?? null);
      });

      onCleanup(() => {
        if (typeof unsubscribe === "function") unsubscribe();
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Clerk could not be initialized.";
      setClerkError(message);
    } finally {
      setClerkLoading(false);
    }
  });

  createEffect(() => {
    const instance = clerk();
    const node = signInMount;
    if (!instance || !node || !instance.mountSignIn) return;

    if (clerkUser()) {
      if (signInMounted && instance.unmountSignIn) {
        instance.unmountSignIn(node);
        signInMounted = false;
      }
      return;
    }

    if (!signInMounted) {
      node.innerHTML = "";
      instance.mountSignIn(node, {
        // Draft wiring: Clerk handles auth UI/flow. Backend API must still verify
        // the Clerk session/JWT and derive user identity server-side.
        appearance: {
          variables: {
            colorPrimary: "#526b55",
            colorText: "#242a24",
            colorBackground: "#fffefa",
          },
        },
      });
      signInMounted = true;
    }
  });

  createEffect(() => {
    if (signedIn()) {
      queueMicrotask(() => welcomeTitle?.focus());
    }
  });

  onCleanup(() => {
    const instance = clerk();
    if (instance?.unmountSignIn && signInMount && signInMounted) {
      instance.unmountSignIn(signInMount);
    }
  });

  const handleDemoSubmit = (event: SubmitEvent) => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    if (!form.reportValidity()) return;

    // Demo-only fallback used when VITE_CLERK_PUBLISHABLE_KEY is not configured.
    // It does not authenticate, store, or send credentials.
    setStatus("Demo sign-in only. Configure Clerk to enable real authentication.");
    setDemoSignedIn(true);
  };

  const handleSignOut = async () => {
    setStatus(null);
    const instance = clerk();
    if (instance?.signOut && clerkUser()) {
      await instance.signOut();
      setClerkUser(null);
      return;
    }

    setDemoSignedIn(false);
    setEmail("");
    setPassword("");
    queueMicrotask(() => document.getElementById("email")?.focus());
  };

  return (
    <main class="page-shell">
      <header class="wordmark" aria-label="munjuttu home">
        <span class="wordmark-mark" aria-hidden="true">
          m
        </span>
        <span>munjuttu</span>
      </header>

      <Show when={!signedIn()}>
        <section class="auth-card" aria-labelledby="login-title">
          <div class="eyebrow">
            <span class="eyebrow-dot" />
            A little space for you
          </div>
          <h1 id="login-title">Welcome back.</h1>
          <p class="intro">Pick up where your thoughts left off.</p>

          <Show when={clerkEnabled}>
            <Show
              when={!clerkLoading()}
              fallback={<p class="status-note" role="status">Loading sign-in…</p>}
            >
              <Show
                when={!clerkError()}
                fallback={
                  <p class="error-note" role="alert">
                    Clerk could not be loaded. Check the publishable key and network access.
                    <br />
                    <span>{clerkError()}</span>
                  </p>
                }
              >
                <div class="clerk-mount" ref={signInMount} aria-label="Clerk sign in" />
                <p class="prototype-note">
                  Clerk draft: this UI mounts Clerk sign-in when <code>VITE_CLERK_PUBLISHABLE_KEY</code> is set.
                  The API must verify Clerk tokens and derive the user ID server-side.
                </p>
              </Show>
            </Show>
          </Show>

          <Show when={!clerkEnabled}>
            <form class="auth-form" onSubmit={handleDemoSubmit}>
              <label for="email">Email address</label>
              <input
                id="email"
                name="email"
                type="email"
                autocomplete="username"
                placeholder="you@example.com"
                required
                value={email()}
                onInput={(e) => setEmail(e.currentTarget.value)}
              />

              <div class="password-label">
                <label for="password">Password</label>
                <span class="quiet-note">Your account stays yours</span>
              </div>
              <input
                id="password"
                name="password"
                type="password"
                autocomplete="current-password"
                placeholder="Enter your password"
                required
                value={password()}
                onInput={(e) => setPassword(e.currentTarget.value)}
              />

              <button class="primary-button" type="submit">
                Sign in <span aria-hidden="true">→</span>
              </button>
            </form>

            <p class="prototype-note">
              Frontend preview: any valid email and non-empty password will continue.
              Set <code>VITE_CLERK_PUBLISHABLE_KEY</code> to mount Clerk sign-in instead.
            </p>
            <p class="signup-prompt">
              New to munjuttu? <a href="#email">Create an account</a>
            </p>
          </Show>
        </section>
      </Show>

      <Show when={signedIn()}>
        <section class="auth-card welcome-card" aria-labelledby="welcome-title" aria-live="polite">
          <div class="welcome-icon" aria-hidden="true">
            ✦
          </div>
          <div class="eyebrow">
            <span class="eyebrow-dot" />
            Your space is ready
          </div>
          <h1 id="welcome-title" ref={welcomeTitle} tabIndex={-1}>
            Welcome{clerkUser() ? `, ${displayName(clerkUser())}` : " world"}!
          </h1>
          <p class="intro">
            {clerkUser()
              ? "You’re signed in with Clerk. Diary data should load through an API that verifies your Clerk session."
              : "A fresh page is waiting for you."}
          </p>

          <Show when={status()}>
            <p class="status-note" role="status">{status()}</p>
          </Show>

          <button class="secondary-button" type="button" onClick={handleSignOut}>
            {clerkUser() ? "Sign out" : "Back to sign in"}
          </button>
        </section>
      </Show>

      <footer class="page-footer">
        <span>Private by nature.</span>
        <span>Take your time.</span>
      </footer>
    </main>
  );
}
