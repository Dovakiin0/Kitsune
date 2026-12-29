import posthog from "posthog-js";

const token = process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN?.trim();
const host =
  process.env.NEXT_PUBLIC_POSTHOG_HOST?.trim() || "https://eu.i.posthog.com";

if (token) {
  posthog.init(token, {
    api_host: host,
    ui_host: host.includes("eu.")
      ? "https://eu.posthog.com"
      : "https://us.posthog.com",
    defaults: "2026-08-30",
    // Web analytics & product analytics only
    capture_pageview: "history_change",
    capture_pageleave: "if_capture_pageview",
    autocapture: true,
    person_profiles: "identified_only",
    // Disable all other PostHog products and external scripts
    capture_exceptions: false,
    disable_session_recording: true,
    disable_surveys: true,
    disable_surveys_automatic_display: true,
    disable_conversations: true,
    disable_web_experiments: true,
    capture_heatmaps: false,
    capture_dead_clicks: false,
    capture_performance: false,
    advanced_disable_flags: true,
    advanced_disable_feature_flags: true,
    disable_external_dependency_loading: true,
    debug: process.env.NODE_ENV === "development",
  });
}
