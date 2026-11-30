// Named events for docs/statistics.md. Only clicks are listened to; nothing is
// prevented or delayed, so links and the lightbox work the same with PostHog
// blocked.
(function () {
  if (!window.posthog || typeof window.posthog.capture !== "function") return;

  function send(name, props) {
    try {
      window.posthog.capture(name, props || {}, { send_instantly: true });
    } catch (e) {}
  }

  function fileName(href) {
    try {
      var path = new URL(href, location.href).pathname;
      return decodeURIComponent(path.slice(path.lastIndexOf("/") + 1));
    } catch (e) {
      return href;
    }
  }

  document.addEventListener(
    "click",
    function (ev) {
      var t = ev.target;
      if (!t || !t.closest) return;

      // Lightbox download button: the full-size original.
      var dl = t.closest(".pswp__button--download-button");
      if (dl) {
        send("original_downloaded", { image: fileName(dl.href) });
        return;
      }

      // A gallery image opened in the lightbox.
      var item = t.closest("a.gallery-item");
      if (item) {
        send("image_opened", { image: fileName(item.href) });
        return;
      }

      // Links that leave the site (Artsy, the gallery, press, email).
      var a = t.closest("a[href]");
      if (!a) return;
      var url;
      try {
        url = new URL(a.getAttribute("href"), location.href);
      } catch (e) {
        return;
      }
      if (url.protocol === "mailto:") {
        send("email_link_clicked", {});
      } else if (/^https?:$/.test(url.protocol) && url.hostname !== location.hostname) {
        send("outbound_link_clicked", { url: url.href, domain: url.hostname.replace(/^www\./, "") });
      }
    },
    true
  );

  // The contact form (Formspree). The thank-you page view confirms delivery.
  document.addEventListener(
    "submit",
    function (ev) {
      var form = ev.target;
      if (form && /formspree\.io/.test(form.action || "")) send("contact_form_submitted", {});
    },
    true
  );
})();
