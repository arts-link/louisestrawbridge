# Visitor statistics (PostHog)

The site counts visits with [PostHog](https://posthog.com), project
**louisestrawbridge.com** (ID 777590) in the chill-dogs.com organization.

## Privacy

- **Cookieless.** Nothing is stored on a visitor's device: no cookies, no local
  storage, no person profiles. So there's no consent banner.
- Not collected: session recordings, heatmaps, automatic click capture, IP
  addresses (the project discards them), countries (not available cookieless).
- Each day counts a returning visitor as new, so visitor totals run high and there
  is no "returning visitors" figure.
- The `/admin` editor pages have no statistics.

## Settings

`[params.posthog]` in `config/_default/hugo.toml`:

| Setting | Value | Notes |
|---|---|---|
| `token` | project API key (public) | Empty turns statistics off everywhere. |
| `api_host` | `https://s.louisestrawbridge.com` | PostHog's managed reverse proxy, so ad blockers don't hide visits. |
| `ui_host` | `https://us.posthog.com` | |
| `production_host` | `louisestrawbridge.com` | Events from any other host (local, previews) are tagged `site_env = test`. |

Project settings that must stay on in PostHog: **Cookieless tracking** (Settings →
Web analytics) and **Discard client IP data** (Settings → Privacy). Time zone:
America/New_York.

## Events

Every event carries `site_env` (`production` or `test`) and `page_section`
(`collage`, `sculpture`, `artistsbooks`, `about`, ... or `home`). Album pages also
carry `album` (the album title). Dashboards filter to `site_env = production`.

| Event | When | Extra properties |
|---|---|---|
| `$pageview` | every page | |
| `$pageleave` | leaving a page | |
| `image_opened` | a gallery image is clicked to open it in the lightbox | `image` (file name) |
| `original_downloaded` | the lightbox's download button (full-size original) | `image` |
| `outbound_link_clicked` | a link to another site (Artsy, the gallery, press) | `url`, `domain` |
| `email_link_clicked` | a `mailto:` link | |
| `contact_form_submitted` | the contact form is sent (Formspree) | |

A view of `/thanks/` confirms the message went through. Code:
`layouts/partials/statistics.html` (setup) and `static/js/statistics.js` (events).

## Deploy markers

Each deploy adds an annotation to the PostHog charts (last step of
`.github/workflows/deploy-cloudflare.yml`). It needs the repository secret
`POSTHOG_CI_API_KEY`: a personal API key limited to project 777590 with
**Annotation: Write** only. Without the secret the step is skipped.

## Dashboards

- **Search & Discovery**: Google Search Console (imported into PostHog's data
  warehouse) and how visitors arrive.
- **Visitors**: what people look at, open, download and send.
