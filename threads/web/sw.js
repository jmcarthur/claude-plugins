// The page's service worker, which shows its notifications, also while no page is open. The server's push
// holds no words: it wakes this, which asks the server what to show. It keeps nothing and answers no request.
"use strict";

// How long to wait for the server, which a phone may not reach: a browser gives a push about half a minute.
const SERVER_WAIT = 10000;

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

const ask = (what, body) =>
  fetch(`/api/push/${what}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(SERVER_WAIT),
  }).then((r) => {
    if (!r.ok) throw new Error(String(r.status));
    return r.json();
  });

const show = (n, more = {}) =>
  self.registration.showNotification(n.title, {
    body: n.body,
    tag: n.tag,
    icon: "/icons/192.png",
    // The small one in a phone's status bar, which draws its shape alone.
    badge: "/icons/badge.png",
    data: {
      url: n.url,
      kind: n.kind,
      session: n.session,
      question: n.question,
    },
    ...more,
  });

const windows = () =>
  self.clients.matchAll({ type: "window", includeUncontrolled: true });

async function onPush() {
  const sub = await self.registration.pushManager.getSubscription();
  let notices;
  try {
    ({ notices } = await ask("take", { endpoint: sub.endpoint }));
  } catch {
    return show({
      title: "threads",
      body: "Something changed in a session. Its details need a connection to your threads server.",
      tag: "threads",
      url: "/",
    });
  }
  // A browser expects each push to show something, so one whose news is over by now says so, quietly.
  if (!notices.length)
    return show(
      {
        title: "threads",
        body: "What this was about is dealt with.",
        tag: "threads",
        url: "/",
      },
      { silent: true },
    );
  // A session the person is looking at needs no notification. Apple's browsers take the permission
  // away from a page that leaves a push without one, so there each shows.
  const apple = /(^|\.)push\.apple\.com$/.test(new URL(sub.endpoint).hostname);
  const looking = new Set(
    (await windows())
      .filter((c) => c.focused && c.visibilityState === "visible")
      .map((c) => new URL(c.url).pathname),
  );
  await Promise.all(
    notices
      .filter(
        (n) =>
          apple ||
          !n.session ||
          !looking.has(`/s/${encodeURIComponent(n.session)}`),
      )
      .map((n) => show(n, { renotify: true })),
  );
}
self.addEventListener("push", (e) => e.waitUntil(onPush()));

// A press goes to the page of the session, in a window that shows it already when there is one.
async function open(url) {
  const to = new URL(url || "/", self.location.origin);
  const shown = (await windows()).find(
    (c) => new URL(c.url).pathname === to.pathname,
  );
  if (!shown) return self.clients.openWindow(to.href);
  shown.postMessage({ go: to.hash });
  return shown.focus();
}
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(open(e.notification.data?.url));
});

// A browser may replace its endpoint on its own: the server goes on with the new one.
self.addEventListener("pushsubscriptionchange", (e) =>
  e.waitUntil(
    (async () => {
      const old = e.oldSubscription;
      const sub =
        e.newSubscription ||
        (old && (await self.registration.pushManager.subscribe(old.options)));
      if (sub)
        await ask("subscribe", { endpoint: sub.endpoint, was: old?.endpoint });
    })(),
  ),
);
